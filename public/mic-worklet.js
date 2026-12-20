const OUTPUT_HZ = 16000;
const CHUNK_SAMPLES = 1600;

/** @typedef {{ type: 'interrupted' }} InterruptedMessage */

function hasFiniteInputForEveryFrame(channels, count) {
  // Check the whole quantum before processing any frame. A corrupt value
  // near its end must not follow a packet already delivered from that quantum.
  for (let frame = 0; frame < count; frame++) {
    let foundFiniteSample = false;
    for (let channel = 0; channel < channels.length; channel++) {
      if (Number.isFinite(channels[channel][frame])) {
        foundFiniteSample = true;
        break;
      }
    }
    if (!foundFiniteSample) return false;
  }
  return true;
}

// Capture only. The audio output is intentionally left silent: the mic must
// never be looped back to the phone speaker to keep the worklet scheduled.
class SunoMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.originFrame = null;
    this.nextInputFrame = null;
    this.interrupted = false;
    this.reset(0, 0);
  }

  reset(outputIndex, skipTicks) {
    this.outputIndex = outputIndex;
    this.skipTicks = skipTicks;
    this.ticksUntilOutput = sampleRate;
    this.integral = 0;
    this.newChunk();
  }

  newChunk() {
    this.firstSample = this.outputIndex;
    this.used = 0;
    this.power = 0;
    this.chunk = new Int16Array(CHUNK_SAMPLES);
    this.bytes = new DataView(this.chunk.buffer);
  }

  emit(value) {
    const unit = Math.max(-1, Math.min(1, value));
    this.bytes.setInt16(this.used * 2, Math.round(unit * (unit < 0 ? 32768 : 32767)), true);
    this.power += unit * unit;
    this.used++;
    this.outputIndex++;
    if (this.used === CHUNK_SAMPLES) {
      const pcm = this.chunk;
      this.port.postMessage({ firstSample: this.firstSample, pcm, rms: Math.sqrt(this.power / CHUNK_SAMPLES) }, [pcm.buffer]);
      this.newChunk();
    }
  }

  interrupt() {
    if (this.interrupted) return;
    this.interrupted = true;
    this.chunk.fill(0);
    this.power = 0;
    this.integral = 0;
    /** @type {InterruptedMessage} */
    const message = { type: 'interrupted' };
    this.port.postMessage(message);
  }

  process(inputs) {
    const channels = inputs[0];
    const count = channels?.[0]?.length ?? 0;
    if (count === 0 || channels.some(channel => channel.length !== count)
        || !hasFiniteInputForEveryFrame(channels, count)) {
      this.interrupt();
      return true;
    }
    if (this.originFrame === null) this.originFrame = currentFrame;
    if (this.nextInputFrame !== null && currentFrame < this.nextInputFrame) {
      this.interrupt();
      return true;
    }
    if (this.nextInputFrame !== null && currentFrame !== this.nextInputFrame) this.interrupt();
    if (this.interrupted) {
      // Start on the first fully observed output bin after the gap. A partial
      // bin/chunk from before it must never be combined with resumed audio.
      const ticks = (currentFrame - this.originFrame) * OUTPUT_HZ;
      const outputIndex = Math.ceil(ticks / sampleRate);
      this.reset(outputIndex, outputIndex * sampleRate - ticks);
      this.interrupted = false;
    }
    this.nextInputFrame = currentFrame + count;

    // Area average: each source frame spans OUTPUT_HZ integer ticks and each
    // output bin spans sampleRate ticks. Fractional source-frame overlap is
    // weighted, and the phase/integral survive render and packet boundaries.
    for (let frame = 0; frame < count; frame++) {
      let mixed = 0;
      let finiteChannels = 0;
      for (let channel = 0; channel < channels.length; channel++) {
        const value = channels[channel][frame];
        if (Number.isFinite(value)) {
          mixed += value;
          finiteChannels++;
        }
      }
      mixed /= finiteChannels;

      const skipped = Math.min(this.skipTicks, OUTPUT_HZ);
      this.skipTicks -= skipped;
      let ticks = OUTPUT_HZ - skipped;
      while (ticks > 0) {
        const take = Math.min(ticks, this.ticksUntilOutput);
        this.integral += mixed * take;
        this.ticksUntilOutput -= take;
        ticks -= take;
        if (this.ticksUntilOutput === 0) {
          this.emit(this.integral / sampleRate);
          this.integral = 0;
          this.ticksUntilOutput = sampleRate;
        }
      }
    }
    return true;
  }
}

registerProcessor('suno-mic', SunoMicProcessor);
