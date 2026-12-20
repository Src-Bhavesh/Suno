/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import workletSource from '../public/mic-worklet.js?raw';
import { createEvidenceRing, makeWav } from '../src/audio/pcm';

type Chunk = { firstSample: number; pcm: Int16Array; rms: number };
type WorkletMessage = Chunk | { type: 'interrupted' };
type Processor = { process: (inputs: Float32Array[][]) => boolean };

// Exercise the shipped processor's render callback and transfer semantics, not
// a microphone, Web Audio scheduler, or phone integration.
function renderHarness(rate: number) {
  const chunks: Chunk[] = [];
  const messages: WorkletMessage[] = [];
  const transferSizes: number[] = [];
  let ProcessorClass: (new () => Processor) | undefined;
  class WorkletBase {
    port = {
      postMessage(message: WorkletMessage, transfer?: ArrayBuffer[]) {
        if ('type' in message) {
          expect(transfer).toBeUndefined();
          messages.push(structuredClone(message));
          return;
        }
        expect(transfer).toEqual([message.pcm.buffer]);
        const copy = structuredClone(message, { transfer });
        transferSizes.push(message.pcm.byteLength);
        chunks.push(copy);
        messages.push(copy);
      },
    };
  }
  const setFrame = new Function(
    'sampleRate', 'AudioWorkletProcessor', 'registerProcessor', 'currentFrame',
    `${workletSource}\nreturn (frame) => { currentFrame = frame; };`,
  )(rate, WorkletBase, (name: string, constructor: new () => Processor) => {
    expect(name).toBe('suno-mic');
    ProcessorClass = constructor;
  }, 0) as (frame: number) => void;
  if (!ProcessorClass) throw new Error('Worklet did not register a processor');
  const processor = new ProcessorClass();
  return {
    chunks, messages, transferSizes,
    process(frame: number, inputs: Float32Array[][]) {
      setFrame(frame);
      expect(processor.process(inputs)).toBe(true);
    },
    render(signal: Float32Array, blockSize: number, startFrame = 0) {
      for (let i = 0; i < signal.length; i += blockSize) {
        this.process(startFrame + i, [[signal.subarray(i, i + blockSize)]]);
      }
    },
  };
}

const flatten = (chunks: Chunk[]) => chunks.flatMap(({ pcm }) => [...pcm]);
const constant = (length: number, value: number) => new Float32Array(length).fill(value);

// Independent analytical bin averages for a linear ramp represented by held
// source samples. Test across non-integer ratios, 128-frame quanta, uneven
// custom partitions, and the ten chunk boundaries on the one-second grid.
function expectedRampBin(outIndex: number, sourceRate: number) {
  const from = outIndex * sourceRate / 16000;
  const to = (outIndex + 1) * sourceRate / 16000;
  let integral = 0;
  for (let index = Math.floor(from); index < to; index++) {
    const fraction = Math.min(to, index + 1) - Math.max(from, index);
    const held = Math.fround(index / sourceRate - 0.5);
    integral += fraction * held;
  }
  return integral / (to - from);
}

describe('shipped microphone processor render callback', () => {
  it.each([44100, 48000])('renders exactly a second at %i Hz without phase resets', (rate) => {
    const mono = Float32Array.from({ length: rate }, (_, i) => i / rate - 0.5);
    const standard = renderHarness(rate);
    const uneven = renderHarness(rate);
    standard.render(mono, 128, 2048);
    uneven.render(mono, 71);
    expect(standard.chunks.map(({ firstSample }) => firstSample)).toEqual(
      Array.from({ length: 10 }, (_, i) => 1600 * i),
    );
    expect(standard.chunks.every(({ pcm }) => pcm.length === 1600)).toBe(true);
    expect(standard.transferSizes).toEqual(Array(10).fill(0));
    const actual = flatten(standard.chunks);
    expect(actual.length).toBe(16000);
    expect(actual).toEqual(flatten(uneven.chunks));
    const maxError = actual.reduce((max, value, index) => {
      const expected = expectedRampBin(index, rate);
      return Math.max(max, Math.abs(value - expected * (expected < 0 ? 32768 : 32767)));
    }, 0);
    expect(maxError).toBeLessThanOrEqual(0.50001);
  });

  it('downmixes, clips signed samples, posts little-endian PCM, and measures live level', () => {
    const harness = renderHarness(16000);
    const left = constant(1600, 2);
    const right = constant(1600, 1);
    left[0] = -2;
    right[0] = -1;
    left[1] = -1;
    right[1] = 1;
    left[2] = 0.5;
    right[2] = 0.5;
    left[3] = NaN;
    right[3] = 0;
    harness.process(0, [[left, right]]);
    const [chunk] = harness.chunks;
    expect(chunk.firstSample).toBe(0);
    expect([...chunk.pcm.subarray(0, 5)]).toEqual([-32768, 0, 16384, 0, 32767]);
    expect([...new Uint8Array(chunk.pcm.buffer).subarray(0, 10)]).toEqual(
      [0, 128, 0, 0, 0, 64, 0, 0, 255, 127],
    );
    expect(chunk.rms).toBeCloseTo(Math.sqrt((1597 + 0.25) / 1600), 12);
    harness.process(1600, [[constant(1600, 0)]]);
    expect(harness.chunks[1].rms).toBe(0);
    expect(harness.chunks[1].pcm.every(sample => sample === 0)).toBe(true);
  });

  it('discards partial old audio after empty input and keeps the absolute sample timeline', () => {
    const harness = renderHarness(44100);
    harness.process(1000, [[]]);
    harness.process(1128, []);
    harness.render(constant(5000, 0.5), 128, 1256);
    harness.process(6256, [[]]);
    harness.render(constant(4413, -0.25), 128, 6384);
    expect(harness.chunks).toHaveLength(2);
    const [earlier, afterGap] = harness.chunks;
    expect(earlier.firstSample).toBe(0);
    expect(earlier.pcm.every(sample => sample === 16384)).toBe(true);
    expect(afterGap.firstSample).toBe(Math.ceil((6384 - 1256) * 16000 / 44100));
    expect(afterGap.pcm.every(sample => sample === -8192)).toBe(true);
  });

  it('reports one interruption immediately and never emits PCM from an invalid quantum', () => {
    const harness = renderHarness(16000);
    harness.render(constant(1500, 0.5), 128);
    const corrupted = constant(128, 0.5);
    corrupted[127] = NaN;
    harness.process(1500, [[corrupted, corrupted]]);
    // The corrupt sample is after the point where a naive processor emits a
    // packet, so the whole quantum must be rejected before any packet is sent.
    expect(harness.messages).toEqual([{ type: 'interrupted' }]);
    harness.process(1628, [[constant(128, Infinity)]]);
    harness.process(1756, [[]]);
    expect(harness.messages).toEqual([{ type: 'interrupted' }]);

    harness.render(constant(1600, 0), 128, 1884);
    expect(harness.chunks).toHaveLength(1);
    expect(harness.chunks[0].firstSample).toBe(1884);
    expect(harness.chunks[0].rms).toBe(0);
    expect(harness.chunks[0].pcm.every(sample => sample === 0)).toBe(true);
    expect(harness.messages).toEqual([{ type: 'interrupted' }, harness.chunks[0]]);

    harness.process(3484, []);
    expect(harness.messages).toEqual([
      { type: 'interrupted' }, harness.chunks[0], { type: 'interrupted' },
    ]);
  });

  it('downmixes only finite channels rather than attenuating or dropping valid samples', () => {
    const harness = renderHarness(16000);
    harness.process(0, [[constant(1600, NaN), constant(1600, 0.5)]]);
    expect(harness.messages).toEqual(harness.chunks);
    expect(harness.chunks).toHaveLength(1);
    expect(harness.chunks[0].pcm.every(sample => sample === 16384)).toBe(true);
    expect(harness.chunks[0].rms).toBe(0.5);
  });

  it('uses captured sample indices to deny a replay across a discontinuity', () => {
    const harness = renderHarness(48000);
    const ring = createEvidenceRing(4000);
    harness.render(constant(9600, 0.25), 128);
    harness.process(9600, [[]]);
    harness.render(constant(4801, -0.25), 128, 9728);
    for (const { firstSample, pcm } of harness.chunks) ring.append(firstSample, pcm);
    expect(ring.read(1599, 1601)).toEqual(Int16Array.of(8192, 8192));
    expect(ring.read(3199, 3244)).toBeNull();
    expect(ring.read(3243, 3245)).toEqual(Int16Array.of(-8192, -8192));
  });

  it('also detects a skipped render quantum without an explicit empty callback', () => {
    const harness = renderHarness(48000);
    harness.process(0, [[constant(4799, 0.5)]]);
    harness.process(4810, [[constant(4802, -0.5)]]);
    expect(harness.chunks).toHaveLength(1);
    expect(harness.chunks[0].firstSample).toBe(1604);
    expect(harness.messages).toEqual([{ type: 'interrupted' }, harness.chunks[0]]);
    expect(harness.chunks[0].pcm.every(sample => sample === -16384)).toBe(true);
  });
});

describe('original audio ring', () => {
  it('retains at most the most recent 480,000 absolute samples and reads across wrap', () => {
    const ring = createEvidenceRing();
    const audio = Int16Array.from({ length: 480000 }, (_, i) => i % 32768);
    ring.append(100, audio);
    ring.append(480100, Int16Array.of(-1, -2, -3, -4));
    expect(ring.read(103, 105)).toBeNull();
    expect(ring.read(104, 105)).toEqual(Int16Array.of(4));
    expect(ring.read(480098, 480104)).toEqual(Int16Array.of(audio[479998], audio[479999], -1, -2, -3, -4));
    expect(ring.read(480103, 480105)).toBeNull();
    expect(ring.read(104, 480104)).toHaveLength(480000);
    expect(ring.read(103, 480104)).toBeNull();
  });

  it('rejects incomplete, gapped, invalid and stale ranges rather than padding or borrowing', () => {
    const ring = createEvidenceRing(8);
    ring.append(0, Int16Array.of(1, 2, 3, 4));
    ring.append(5, Int16Array.of(6, 7));
    expect(ring.read(2, 6)).toBeNull();
    expect(ring.read(4, 5)).toBeNull();
    expect(ring.read(1, 4)).toEqual(Int16Array.of(2, 3, 4));
    expect(ring.read(5, 7)).toEqual(Int16Array.of(6, 7));
    expect(ring.read(6, 8)).toBeNull();
    expect(ring.read(-1, 1)).toBeNull();
    expect(ring.read(1.5, 2)).toBeNull();
    expect(ring.read(2, 2)).toBeNull();
    expect(ring.read(3, 2)).toBeNull();
    expect(ring.read(NaN, 3)).toBeNull();
    // Old/overlapping writes must neither overwrite valid evidence nor fill gaps.
    ring.append(3, Int16Array.of(99, 99, 99, 99, 99));
    ring.append(4, Int16Array.of(98));
    expect(ring.read(3, 4)).toEqual(Int16Array.of(4));
    expect(ring.read(4, 5)).toBeNull();
    expect(ring.read(7, 8)).toBeNull();
    // Advance across a physical slot which once held sample 2. Sample 10 was lost.
    ring.append(11, Int16Array.of(12));
    expect(ring.read(10, 12)).toBeNull();
    expect(ring.read(5, 7)).toEqual(Int16Array.of(6, 7));
  });

  it('copies only the requested tone and never exposes retained storage', () => {
    const ring = createEvidenceRing(1600);
    const tone = Int16Array.from({ length: 1600 }, (_, i) => Math.round(8000 * Math.sin(i * Math.PI / 8)));
    const expected = tone.slice(19, 30);
    ring.append(8000, tone.subarray(0, 25));
    ring.append(8025, tone.subarray(25));
    tone.fill(123);
    const firstRead = ring.read(8019, 8030);
    expect(firstRead).toEqual(expected);
    firstRead?.fill(456);
    expect(ring.read(8019, 8030)).toEqual(expected);
  });

  it('clear invalidates all old audio and permits a new stream starting at zero', () => {
    const ring = createEvidenceRing(8);
    ring.append(0, Int16Array.of(1, 2, 3));
    ring.clear();
    expect(ring.read(0, 3)).toBeNull();
    ring.append(0, Int16Array.of(5));
    expect(ring.read(0, 1)).toEqual(Int16Array.of(5));
    expect(ring.read(0, 3)).toBeNull();
    expect(ring.read(1, 3)).toBeNull();
  });

  it('bounds oversized writes, large gaps and invalid coordinates', () => {
    for (const invalid of [0, -1, 1.5, Infinity, 480001]) {
      expect(() => createEvidenceRing(invalid)).toThrow(RangeError);
    }
    const ring = createEvidenceRing(4);
    ring.append(10, Int16Array.of(1, 2, 3, 4, 5, 6));
    expect(ring.read(11, 16)).toBeNull();
    expect(ring.read(12, 16)).toEqual(Int16Array.of(3, 4, 5, 6));
    ring.append(600000, Int16Array.of(9));
    ring.append(Number.MAX_SAFE_INTEGER, Int16Array.of(12));
    ring.append(Infinity, Int16Array.of(11));
    ring.append(600001, Int16Array.of());
    ring.append(600001, Int16Array.of(10));
    expect(ring.read(12, 16)).toBeNull();
    expect(ring.read(599999, 600001)).toBeNull();
    expect(ring.read(600000, 600002)).toEqual(Int16Array.of(9, 10));
  });
});

describe('original audio WAV', () => {
  it('writes a mono signed PCM WAV at 16 kHz with little-endian header and payload', async () => {
    const blob = makeWav(Int16Array.of(-32768, 32767, -1, 0x1234));
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(52);
    const buffer = await blob.arrayBuffer();
    const header = new DataView(buffer);
    const ascii = new TextDecoder();
    expect(ascii.decode(buffer.slice(0, 4))).toBe('RIFF');
    expect(header.getUint32(4, true)).toBe(44);
    expect(ascii.decode(buffer.slice(8, 16))).toBe('WAVEfmt ');
    expect(header.getUint32(16, true)).toBe(16);
    expect(header.getUint16(20, true)).toBe(1);
    expect(header.getUint16(22, true)).toBe(1);
    expect(header.getUint32(24, true)).toBe(16000);
    expect(header.getUint32(28, true)).toBe(32000);
    expect(header.getUint16(32, true)).toBe(2);
    expect(header.getUint16(34, true)).toBe(16);
    expect(ascii.decode(buffer.slice(36, 40))).toBe('data');
    expect(header.getUint32(40, true)).toBe(8);
    expect([...new Uint8Array(buffer).slice(44)]).toEqual([0, 128, 255, 127, 255, 255, 52, 18]);
  });
});
