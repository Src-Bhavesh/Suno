import {
  StartStreamTranscriptionCommand, TranscribeStreamingClient,
  type AudioStream, type Result, type StartStreamTranscriptionCommandInput,
} from '@aws-sdk/client-transcribe-streaming';
import { PCM_FRAME_BYTES, type FinalResult, type Mode, type Token } from '../shared/protocol';

export const AWS_REGION = 'ap-south-1';
export const EVIDENCE_GAP = Symbol('final-without-timed-evidence');
export type ProviderResult = FinalResult | typeof EVIDENCE_GAP;

export type StartProvider = (
  mode: Mode, epoch: string, frames: AsyncIterable<Uint8Array>, signal: AbortSignal,
) => Promise<AsyncIterable<ProviderResult>>;

async function* audio(frames: AsyncIterable<Uint8Array>, signal: AbortSignal): AsyncGenerator<AudioStream> {
  for await (const frame of frames) {
    if (signal.aborted) return;
    if (frame.byteLength !== PCM_FRAME_BYTES) throw new Error('invalid-frame');
    yield { AudioEvent: { AudioChunk: frame } };
  }
}

export function awsRequest(mode: Mode, frames: AsyncIterable<Uint8Array>, signal: AbortSignal):
  StartStreamTranscriptionCommandInput {
  if (mode !== 'hi-IN' && mode !== 'en-IN' && mode !== 'multi') throw new Error('unsupported-mode');
  return {
    MediaEncoding: 'pcm',
    MediaSampleRateHertz: 16_000,
    AudioStream: audio(frames, signal),
    ...(mode === 'multi'
      ? { IdentifyMultipleLanguages: true, LanguageOptions: 'hi-IN,en-IN' }
      : { LanguageCode: mode }),
  };
}

export function finalFromAws(result: Result, epoch: string): FinalResult | null {
  const primary = result.Alternatives?.[0];
  if (result.IsPartial !== false || !result.ResultId || result.ResultId.length > 128 ||
      !primary?.Transcript?.trim() || primary.Transcript.length > 600 || !primary.Items?.length ||
      primary.Items.length > 100) return null;
  const tokens: Token[] = [];
  let lastEnd = 0;
  for (const item of primary.Items) {
    // Clause punctuation is still present in Transcript; only spoken words need times.
    if (item.Type === 'punctuation') continue;
    const { Content, StartTime, EndTime, Confidence } = item;
    if (item.Type !== 'pronunciation' || !Content?.trim() || Content.length > 80 ||
        typeof StartTime !== 'number' || typeof EndTime !== 'number' ||
        !Number.isFinite(StartTime) || !Number.isFinite(EndTime) ||
        StartTime < 0 || EndTime > 600 || EndTime <= StartTime) return null;
    const startMs = Math.round(StartTime * 1000);
    const endMs = Math.round(EndTime * 1000);
    if (startMs < lastEnd || endMs <= startMs) return null;
    const confidence = typeof Confidence === 'number' && Number.isFinite(Confidence) &&
      Confidence >= 0 && Confidence <= 1 ? Confidence : null;
    tokens.push({ text: Content, startMs, endMs, confidence });
    lastEnd = endMs;
  }
  return tokens.length ? {
    id: result.ResultId, epoch, text: primary.Transcript, tokens,
    startMs: tokens[0].startMs, endMs: lastEnd,
  } : null;
}

export function createAwsProvider(region: string): StartProvider {
  if (region !== AWS_REGION) throw new Error('unsupported-region');
  return async (mode, epoch, frames, signal) => {
    signal.throwIfAborted();
    // Leave credentials unspecified: the SDK's Node default credential chain
    // picks up the operator's runtime role. Do not retry non-replayable PCM.
    const client = new TranscribeStreamingClient({
      region, endpoint: `https://transcribestreaming.${region}.amazonaws.com`, maxAttempts: 1,
    });
    const dispose = () => {
      signal.removeEventListener('abort', dispose);
      client.destroy();
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      const reply = await client.send(new StartStreamTranscriptionCommand(awsRequest(mode, frames, signal)),
        { abortSignal: signal });
      signal.throwIfAborted();
      const events = reply.TranscriptResultStream;
      if (!events) throw new Error('provider-unavailable');
      return (async function* () {
        try {
          for await (const event of events) {
            if (signal.aborted) return;
            for (const result of event.TranscriptEvent?.Transcript?.Results ?? []) {
              if (signal.aborted) return;
              const final = finalFromAws(result, epoch);
              if (final) yield final;
              else if (result.IsPartial === false) yield EVIDENCE_GAP;
            }
          }
        } finally {
          dispose();
        }
      })();
    } catch (error) {
      dispose();
      throw error;
    }
  };
}

export async function* recognize(mode: Mode, epoch: string, frames: AsyncIterable<Uint8Array>, signal: AbortSignal):
  AsyncGenerator<FinalResult> {
  for await (const result of await createAwsProvider(AWS_REGION)(mode, epoch, frames, signal)) {
    if (result !== EVIDENCE_GAP) yield result;
  }
}
