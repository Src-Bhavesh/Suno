const SAMPLE_RATE = 16000;
const MAX_EVIDENCE_SAMPLES = SAMPLE_RATE * 30;

function isSampleIndex(index: number) {
  return Number.isSafeInteger(index) && index >= 0;
}

/** Fixed-capacity, append-only history for one capture epoch. Reads are [start, end). */
export function createEvidenceRing(capacitySamples = MAX_EVIDENCE_SAMPLES) {
  if (!Number.isInteger(capacitySamples) || capacitySamples < 1 || capacitySamples > MAX_EVIDENCE_SAMPLES) {
    throw new RangeError('Evidence capacity must be between 1 and 480000 samples');
  }
  const pcm = new Int16Array(capacitySamples);
  const present = new Uint8Array(capacitySamples);
  let end = 0;

  function clear() {
    pcm.fill(0);
    present.fill(0);
    end = 0;
  }

  function invalidate(first: number, count: number) {
    const offset = first % capacitySamples;
    const acrossEnd = Math.min(count, capacitySamples - offset);
    pcm.fill(0, offset, offset + acrossEnd);
    present.fill(0, offset, offset + acrossEnd);
    pcm.fill(0, 0, count - acrossEnd);
    present.fill(0, 0, count - acrossEnd);
  }

  function append(firstSample: number, samples: Int16Array) {
    const nextEnd = firstSample + samples.length;
    // An old/overlapping message must not overwrite evidence or repair a gap.
    if (!isSampleIndex(firstSample) || !isSampleIndex(nextEnd) || firstSample < end || !samples.length) return;
    const gap = Math.min(firstSample - end, capacitySamples);
    if (gap) invalidate(end, gap);

    const length = Math.min(samples.length, capacitySamples);
    const start = samples.length - length;
    const offset = (nextEnd - length) % capacitySamples;
    const acrossEnd = Math.min(length, capacitySamples - offset);
    pcm.set(samples.subarray(start, start + acrossEnd), offset);
    pcm.set(samples.subarray(start + acrossEnd), 0);
    present.fill(1, offset, offset + acrossEnd);
    present.fill(1, 0, length - acrossEnd);
    end = nextEnd;
  }

  function read(startSample: number, endSample: number): Int16Array | null {
    if (!isSampleIndex(startSample) || !isSampleIndex(endSample) || startSample >= endSample
        || startSample < end - capacitySamples || endSample > end) return null;
    const length = endSample - startSample;
    const offset = startSample % capacitySamples;
    const acrossEnd = Math.min(length, capacitySamples - offset);
    for (let i = offset; i < offset + acrossEnd; i++) if (!present[i]) return null;
    for (let i = 0; i < length - acrossEnd; i++) if (!present[i]) return null;

    const result = new Int16Array(length);
    result.set(pcm.subarray(offset, offset + acrossEnd));
    result.set(pcm.subarray(0, length - acrossEnd), acrossEnd);
    return result;
  }

  return { append, read, clear };
}

/** In-memory RIFF/WAVE, 16 kHz mono signed PCM16, independent of host endianness. */
export function makeWav(pcm: Int16Array): Blob {
  const dataBytes = pcm.length * 2;
  if (dataBytes > 0xffffffff - 36) throw new RangeError('PCM is too long for RIFF/WAVE');
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const text = (offset: number, label: string) => {
    for (let i = 0; i < label.length; i++) bytes[offset + i] = label.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, 1, true);  // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);  // block align
  view.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([buffer], { type: 'audio/wav' });
}
