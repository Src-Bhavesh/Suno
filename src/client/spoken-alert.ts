// Only the matched interval is eligible for automatic playback. Manual replay
// includes surrounding audio, which may contain unrelated speech.
export function createSpokenAlert() {
  let cancel: (() => void) | undefined;
  let mutedUntil = 0;
  function stop() {
    const cleanup = cancel;
    cancel = undefined;
    cleanup?.();
  }

  function announce(ctx: AudioContext, text: string, samples: Int16Array, finished: (ok: boolean) => void) {
    stop();
    let timer: number | undefined;
    let speech: SpeechSynthesisUtterance | undefined;
    let source: AudioBufferSourceNode | undefined;
    function clearSpeech() {
      if (!speech) return;
      speech.onend = speech.onerror = null;
      speech = undefined;
      try { window.speechSynthesis.cancel(); } catch { /* Output service unavailable. */ }
    }
    function cleanup() {
      window.clearTimeout(timer);
      clearSpeech();
      if (source) {
        source.onended = null;
        try { source.stop(); } catch { /* Already stopped. */ }
        source.disconnect();
      }
      samples.fill(0);
      mutedUntil = performance.now() + 500;
    }
    cancel = cleanup;
    function finish(ok: boolean) {
      if (cancel !== cleanup) return;
      stop();
      finished(ok);
    }
    function original() {
      if (cancel !== cleanup || source) return;
      window.clearTimeout(timer);
      clearSpeech();
      try {
        if (!samples.length || ctx.state !== 'running') { finish(false); return; }
        const buffer = ctx.createBuffer(1, samples.length, 16000);
        const channel = buffer.getChannelData(0);
        for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
        samples.fill(0);
        source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.onended = () => finish(true);
        timer = window.setTimeout(() => finish(false), buffer.duration * 1000 + 2000);
        source.start();
      } catch { finish(false); }
    }

    try {
      const synth = window.speechSynthesis;
      const lang = /\p{Script=Devanagari}/u.test(text) ? 'hi' : 'en';
      const voices = synth?.getVoices().filter(v => v.localService && v.lang.split(/[-_]/)[0] === lang);
      const voice = voices?.find(v => v.lang === lang + '-IN') ?? voices?.[0];
      if (!voice || !window.SpeechSynthesisUtterance || synth.speaking || synth.pending) {
        original();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      speech = utterance;
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.onstart = () => {
        if (speech !== utterance) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => finish(false), 15000);
      };
      utterance.onend = () => {
        if (speech !== utterance) return;
        speech = undefined;
        finish(true);
      };
      utterance.onerror = () => { if (speech === utterance) original(); };
      timer = window.setTimeout(original, 2000);
      synth.speak(utterance);
    } catch { original(); }
  }
  return { announce, stop, suppressInput: () => !!cancel || performance.now() < mutedUntil };
}
