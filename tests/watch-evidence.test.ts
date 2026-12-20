import { expect, test } from 'vitest';
import { applyWatchEvidence, planWatchEvidence } from '../src/domain/watch-evidence';

const candidate = (start: number, end: number) => ({ status: 'candidate', reason: 'exact-timed-watch',
  span: [start, end], utterance: 'Now serving 47' });
const clip = (start: number, end: number, through: number) => ({
  ...planWatchEvidence(candidate(start, end), through)!, url: 'blob:fixture',
});
const rate = 16;

test('requires an original clip with the same padded interval, cue time and excerpt', () => {
  const decision = candidate(50, 100);
  const through = 200 * rate;
  const bound = clip(50, 100, through);
  expect(bound).toEqual({ cueAt: 50, from: 0, to: through, text: 'Now serving 47', url: 'blob:fixture' });
  for (const rejected of [undefined, { ...bound, from: 1 }, { ...bound, to: through - 1 },
    { ...bound, cueAt: 51 }, { ...bound, text: 'Now serving 74' }, { ...bound, url: 'data:audio/wav' }]) {
    expect(applyWatchEvidence(undefined, decision, through, 1_000, rejected)).toEqual({
      kind: 'silent', lastConfirmedAt: undefined,
    });
  }
  expect(applyWatchEvidence(undefined, decision, through, 1_000, bound)).toMatchObject({
    kind: 'confirmed', lastConfirmedAt: 1050,
  });
});

test('rejects future, malformed, wide and expired intervals and excludes expired padding', () => {
  expect(planWatchEvidence(candidate(99, 101), 100 * rate)).toBeNull();
  expect(planWatchEvidence(candidate(0, 12_001), 13_000 * rate)).toBeNull();
  expect(planWatchEvidence(candidate(1.25, 7), 100 * rate)).toBeNull();
  expect(planWatchEvidence(candidate(999, 1100), 31_000 * rate)).toBeNull();
  expect(planWatchEvidence(candidate(1000, 1100), 31_000 * rate)).toMatchObject({
    from: 1000 * rate, to: 2100 * rate,
  });
});

test('only confirmed cues advance cooldown; review needs replay and the exact 30-second boundary can confirm', () => {
  const decision = candidate(25, 50);
  const through = 100 * rate;
  const bound = clip(25, 50, through);
  const review = { ...decision, status: 'review', reason: 'weak-watch-evidence' };
  expect(applyWatchEvidence(25, review, through, 30_001, undefined).kind).toBe('silent');
  expect(applyWatchEvidence(25, review, through, 30_001, bound)).toMatchObject({
    kind: 'review', lastConfirmedAt: 25,
  });
  expect(applyWatchEvidence(25, decision, through, 29_999, bound)).toMatchObject({
    kind: 'silent', lastConfirmedAt: 25,
  });
  expect(applyWatchEvidence(25, decision, through, 30_000, bound)).toMatchObject({
    kind: 'confirmed', lastConfirmedAt: 30_025,
  });
});

test('fail quiet on mixed-schema and unsupported evidence text or reason', () => {
  const decision = candidate(25, 50);
  for (const unsupported of [
    { ...decision, event: { kind: 'other', value: '47' } }, { ...decision, reason: 'spoofed' },
    { ...decision, utterance: '' }, { ...decision, utterance: 'Now\nserving 47' },
    { ...decision, utterance: 'a'.repeat(601) },
  ]) expect(planWatchEvidence(unsupported, 100 * rate)).toBeNull();
});
