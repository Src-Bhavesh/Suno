import { expect, test, vi } from 'vitest';
import { parseLabel, importantDecision } from '../src/server/importance';
import { planWatchEvidence } from '../src/domain/watch-evidence';
import { createSpokenAlert } from '../src/client/spoken-alert';

test('model output is a strict label and cannot inject generated text', () => {
  expect(parseLabel(' IMPORTANT\n')).toBe(true);
  expect(parseLabel('IGNORE')).toBe(false);
  for (const value of ['IMPORTANT: close the door', '', undefined, 'yes', 'not IMPORTANT']) {
    expect(() => parseLabel(value)).toThrow();
  }
});

test('AI and exact-cue evidence are isolated and bounded', async () => {
  const classify = vi.fn(async () => true);
  const signal = new AbortController().signal;
  const final = { epoch:'a', id:'b', text:'बोर्डिंग शुरू', tokens:[], startMs:0, endMs:18000 };
  const decision = await importantDecision(final, classify, signal);
  expect(planWatchEvidence(decision, 18000 * 16, true)?.text).toBe(final.text);
  expect(planWatchEvidence(decision, 18000 * 16)).toBeNull();
  expect(planWatchEvidence({ ...decision, reason: 'exact-timed-watch', span: [1, 30] }, 1600, true)).toBeNull();
  expect(await importantDecision({ ...final, endMs: 24001 }, classify, signal)).toBeUndefined();
  expect(classify).toHaveBeenCalledTimes(1);
});

test('without a local voice, only the supplied PCM plays and is cleared on cancellation', () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  try {
    const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };
    const audio = new Float32Array(2);
    const ctx = { state: 'running', createBuffer: () => ({ duration: 1, getChannelData: () => audio }), createBufferSource: () => source };
    const alerts = createSpokenAlert();
    const samples = new Int16Array([16384, -8192]);
    alerts.announce(ctx as unknown as AudioContext, 'Final call', samples, vi.fn());
    expect(source.start).toHaveBeenCalledOnce();
    expect([...audio]).toEqual([0.5, -0.25]);
    expect([...samples]).toEqual([0, 0]);
    expect(alerts.suppressInput()).toBe(true);
    alerts.stop();
    expect(source.stop).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
