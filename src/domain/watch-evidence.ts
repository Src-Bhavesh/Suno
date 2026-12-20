import type { WatchDecision } from '../shared/protocol';

const SAMPLES_PER_MS = 16;
const PADDING = 16_000;
const RING_SAMPLES = 30 * PADDING;
const REPEAT_MS = 30_000;

type EvidencePlan = { from: number; to: number; cueAt: number; text: string };
type Clip = EvidencePlan & { url: string };
type EvidenceOutcome =
  | { kind: 'silent'; lastConfirmedAt: number | undefined }
  | { kind: 'confirmed' | 'review'; lastConfirmedAt: number | undefined; clip: Clip };

/** Browser boundary: only the scoped excerpt and interval the v2 matcher supplies. */
export function planWatchEvidence(decision: unknown, sampledThrough: number, ai = false): EvidencePlan | null {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return null;
  const { status, reason, utterance, span } = decision as Partial<WatchDecision>;
  const validLabel = ai ? status === 'candidate' && reason === 'ai-important'
    : (status === 'candidate' && reason === 'exact-timed-watch') || (status === 'review' && reason === 'weak-watch-evidence');
  if (!validLabel || Object.keys(decision).length !== 4 || !Object.hasOwn(decision, 'span') ||
      typeof utterance !== 'string' || !utterance.trim() || utterance.length > 600 ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(utterance) || !Array.isArray(span) || span.length !== 2) return null;
  const [start, end] = span;
  if (!Number.isSafeInteger(sampledThrough) || !Number.isInteger(start) || !Number.isInteger(end) ||
      start < 0 || end <= start || end - start > (ai ? 24_000 : 12_000) || end * SAMPLES_PER_MS > sampledThrough) return null;
  const oldest = Math.max(0, sampledThrough - RING_SAMPLES);
  const cueStart = start * SAMPLES_PER_MS;
  if (cueStart < oldest) return null;
  return { from: Math.max(oldest, cueStart - PADDING),
    to: Math.min(sampledThrough, end * SAMPLES_PER_MS + PADDING), cueAt: start, text: utterance };
}

/** One watch per session. Only a successfully retained same-epoch clip can change its repeat clock. */
export function applyWatchEvidence(
  lastConfirmedAt: number | undefined,
  decision: unknown,
  sampledThrough: number,
  epochStartedAt: number,
  clip: Clip | undefined, ai = false,
): EvidenceOutcome {
  const expected = planWatchEvidence(decision, sampledThrough, ai);
  const silent = { kind: 'silent', lastConfirmedAt } as const;
  if (!expected || !clip?.url.startsWith('blob:') || !Number.isFinite(epochStartedAt) ||
      expected.from !== clip.from || expected.to !== clip.to || expected.cueAt !== clip.cueAt ||
      expected.text !== clip.text) return silent;

  if ((decision as WatchDecision).status === 'review') return { kind: 'review', lastConfirmedAt, clip };
  const cueAt = epochStartedAt + clip.cueAt;
  if (lastConfirmedAt !== undefined && cueAt - lastConfirmedAt < REPEAT_MS) return silent;
  return { kind: 'confirmed', lastConfirmedAt: cueAt, clip };
}
