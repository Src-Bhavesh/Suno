export type Mode = 'hi-IN' | 'en-IN' | 'multi';

export type Token = {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
};

// Final provider words only, timed relative to sample zero of epoch.
export type FinalResult = {
  id: string;
  epoch: string;
  startMs: number;
  endMs: number;
  tokens: Token[];
  text: string;
};

export const PCM_FRAME_BYTES = 3200;

export type WatchInput =
  | { kind: 'phrase'; cue: string }
  | { kind: 'context-id'; cue: string; context: string };

export type ListenInput = WatchInput | { kind: 'important' };
export type ListenProfile = WatchProfile | { readonly kind: 'important'; readonly mode: Mode };

export type WatchProfile =
  | { readonly kind: 'phrase'; readonly cue: string; readonly mode: Mode; readonly cueTokens: readonly string[] }
  | { readonly kind: 'context-id'; readonly cue: string; readonly mode: Mode; readonly cueTokens: readonly [string];
      readonly context: string; readonly contextTokens: readonly string[] };

// A candidate is not a confirmation. An original same-epoch replay clip is still required.
export type WatchDecision = {
  status: 'silence' | 'review' | 'candidate';
  reason: string;
  utterance?: string;
  span?: [number, number];
};

export const WATCH_PROTOCOL_VERSION = 2;
export const MAX_CONTROL_BYTES = 512;

// WS text commands are exactly these JSON objects, with one start per socket.
// Epoch is 1–128 ASCII letters, digits, "_" or "-"; binary frames stay 3200 bytes.
// HTTP POST /api/suno/stop is unchanged: a same-origin { "epoch": "..." } object.
export type WatchStartMessage = { type: 'start'; v: 2; epoch: string; mode: Mode; watch: ListenInput };
export type WatchControlMessage = { type: 'pause' | 'stop'; v: 2; epoch: string };
export type WatchClientMessage = WatchStartMessage | WatchControlMessage;
// A rejected malformed start closes without a message (no trusted epoch).
// A valid start may yield a versioned error; stop/pause acknowledge by WS close.
export type WatchServerMessage =
  | { type: 'ready'; v: 2; epoch: string }
  | { type: 'result'; v: 2; epoch: string; decision: WatchDecision }
  | { type: 'error'; v: 2; epoch: string; code: string };

// Browser preflight: validate the watch separately and retain this exact wire
// string for the epoch. Reject oversized UTF-8; do not slice or rewrite the cue.
export function serializeWatchStart(epoch: string, mode: Mode, watch: ListenInput): string | null {
  const message: WatchStartMessage = { type: 'start', v: WATCH_PROTOCOL_VERSION, epoch, mode, watch };
  const wire = JSON.stringify(message);
  return new TextEncoder().encode(wire).length <= MAX_CONTROL_BYTES ? wire : null;
}
