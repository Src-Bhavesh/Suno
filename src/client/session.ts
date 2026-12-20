import { createSpokenAlert } from './spoken-alert';
import { createEvidenceRing, makeWav } from '../audio/pcm';
import { applyWatchEvidence, planWatchEvidence } from '../domain/watch-evidence';
import { parseListener } from '../domain/watch-profile';
import { PCM_FRAME_BYTES, serializeWatchStart, WATCH_PROTOCOL_VERSION, type Mode, type WatchControlMessage,
  type ListenInput, type ListenProfile, type WatchServerMessage } from '../shared/protocol';

type Phase = 'idle' | 'connecting' | 'listening' | 'replayPaused' | 'interrupted' | 'ended';
type Capture = {
  id: string; ctx: AudioContext; abort: AbortController; ring: ReturnType<typeof createEvidenceRing>;
  next: number; firstAt: number; monoFirstAt: number; socket?: WebSocket; stream?: MediaStream; source?: MediaStreamAudioSourceNode;
  node?: AudioWorkletNode; wireStarted: boolean; pause: boolean; disconnect: () => void;
  startTimer?: number; inputTimer?: number;
};
type Card = {
  id: number; kind: 'confirmed' | 'review'; text: string; url: string; time: number;
};
export type InterfaceLanguage = 'en' | 'hi';
export type SessionView = {
  phase: Phase; notice: string; cards: Card[]; levels: number[]; remaining: number;
  profile?: ListenProfile; granted: boolean; pendingReplay: boolean;
  speaking?: boolean; voiceFailed?: boolean;
  playing?: number; announcements: { id: number; language: InterfaceLanguage }[];
};
const LIMIT = 600_000;
const FRAME = PCM_FRAME_BYTES / 2;
const LEVEL_HISTORY = 24;
const CODE = /^[\x21-\x2b\x2d-\x7e]{24,128}$/;
const AUTH_NOTICE: Record<number, string> = { 401: 'bad-code', 409: 'grant-in-use', 429: 'provider-busy', 503: 'disabled' };
const ROUTE = '/api/suno/';
const levels = () => Array<number>(LEVEL_HISTORY).fill(0);
const active = ['connecting', 'listening', 'replayPaused'];
const supportsCapture = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia &&
  !!window.AudioContext && !!window.AudioWorkletNode && typeof globalThis.crypto?.randomUUID === 'function';

function control(socket: WebSocket, message: WatchControlMessage) {
  socket.send(JSON.stringify(message));
}
function request(action: string, body: object, opts?: RequestInit) {
  return fetch(ROUTE + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
    cache: 'no-store', body: JSON.stringify(body), ...opts,
  });
}

export function createSession(publish: (view: SessionView) => void, language: () => InterfaceLanguage) {
  let view: SessionView = {
    phase: 'idle', notice: '', cards: [], levels: levels(), remaining: LIMIT,
    granted: false, pendingReplay: false, announcements: [],
  };
  const alert = createSpokenAlert();
  let background = false;
  let spoken = false;
  let capture: Capture | undefined;
  let pausedEpoch: string | undefined;
  let playback: HTMLAudioElement | undefined;
  let clock: number | undefined;
  let monoEnd = 0;
  let wallEnd = 0;
  let cardId = 0;
  let disposed = false;
  const recentAlerts = new Map<string, number>();
  let lastConfirmedAt: number | undefined;
  let watch: { readonly input: ListenInput; readonly mode: Mode } | undefined;
  const remaining = () => Math.max(0, Math.min(monoEnd - performance.now(), wallEnd - Date.now()));
  const visible = () => document.visibilityState === 'visible';
  const update = (patch: Partial<SessionView>) => {
    view = { ...view, ...patch };
    if (!disposed) publish(view);
  };

  function haltPlayback() {
    if (!playback) return;
    const audio = playback;
    playback = undefined;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  function stopCapture(epoch: Capture) {
    alert.stop();
    epoch.abort.abort();
    window.clearTimeout(epoch.startTimer);
    window.clearTimeout(epoch.inputTimer);
    if (epoch.node) {
      epoch.node.port.onmessage = null;
      epoch.node.port.close();
      epoch.node.disconnect();
    }
    epoch.source?.disconnect();
    for (const track of epoch.stream?.getTracks() ?? []) track.stop();
    if (epoch.ctx.state !== 'closed') void epoch.ctx.close().catch(() => {});
    epoch.ring.clear();
  }
  function end(phase: Phase, notice: string, resetGrant = false) {
    const epoch = capture;
    const serverEpochs = new Set([epoch?.wireStarted ? epoch.id : undefined, pausedEpoch]);
    capture = undefined;
    pausedEpoch = undefined;
    if (epoch) {
      epoch.disconnect();
      stopCapture(epoch);
      if (epoch.socket?.readyState === WebSocket.OPEN && epoch.wireStarted) {
        try { control(epoch.socket, { type: 'stop', v: WATCH_PROTOCOL_VERSION, epoch: epoch.id }); } catch { /* Closing already. */ }
      }
      if (epoch.socket && epoch.socket.readyState < WebSocket.CLOSING) epoch.socket.close();
    }
    for (const serverEpoch of serverEpochs) {
      if (serverEpoch) void request('stop', { epoch: serverEpoch }, { keepalive: true }).catch(() => {});
    }
    window.clearInterval(clock);
    clock = undefined;
    haltPlayback();
    for (const card of view.cards) URL.revokeObjectURL(card.url);
    lastConfirmedAt = undefined;
    recentAlerts.clear();
    watch = undefined;
    update({
      phase, notice, speaking: false, voiceFailed: false, profile: undefined, cards: [], remaining: 0, levels: levels(), playing: undefined,
      announcements: [], pendingReplay: false, ...(resetGrant ? { granted: false } : {}),
    });
  }
  // Background access begins only after the user has started a working session.
  function canContinue() {
    return visible() || (background && view.phase === 'listening' && !view.pendingReplay);
  }
  function safe(epoch: Capture, allowPause = false) {
    if (capture !== epoch || disposed || (!allowPause && epoch.pause)) return false;
    if (!canContinue()) { end('interrupted', 'hidden'); return false; }
    if (!remaining()) { end('ended', 'expired'); return false; }
    return true;
  }
  function receiving(epoch: Capture) {
    if (!safe(epoch)) return false;
    const tracks = epoch.stream?.getAudioTracks() ?? [];
    const fault = !tracks.length || tracks.some(track => track.readyState !== 'live')
      ? 'mic-ended' : tracks.some(track => track.muted) ? 'mic-muted'
        : epoch.ctx.state !== 'running' ? 'capture-gap' : '';
    if (fault) { end('interrupted', fault); return false; }
    return true;
  }

  function insert(card: Omit<Card, 'id'>) {
    const id = ++cardId;
    const cards = [{ ...card, id }, ...view.cards];
    while (cards.length > 5) URL.revokeObjectURL(cards.pop()!.url);
    // Commit keyed additions in chronological source order even if PCM batches.
    const announcements = card.kind === 'confirmed'
      ? [...view.announcements.slice(-15), { id, language: language() }] : view.announcements;
    update({ cards, announcements });
  }
  function accept(epoch: Capture, decision: unknown) {
    const ai = watch?.input.kind === 'important';
    const plan = planWatchEvidence(decision, epoch.next, ai);
    if (!plan) return;
    const pcm = epoch.ring.read(plan.from, plan.to);
    if (!pcm) return;
    let url: string;
    try { url = URL.createObjectURL(makeWav(pcm)); }
    catch { return; }
    finally { pcm.fill(0); }
    const key = plan.text.trim().toLowerCase().replace(/\s+/g, ' ');
    const previous = ai ? recentAlerts.get(key) : lastConfirmedAt;
    const resolved = applyWatchEvidence(previous, decision, epoch.next, epoch.monoFirstAt, { ...plan, url }, ai);
    if (resolved.kind === 'silent') { URL.revokeObjectURL(url); return; }
    if (ai && resolved.lastConfirmedAt !== undefined) {
      for (const [text, time] of recentAlerts) if (time <= resolved.lastConfirmedAt - 30000) recentAlerts.delete(text);
      recentAlerts.set(key, resolved.lastConfirmedAt);
    } else lastConfirmedAt = resolved.lastConfirmedAt;
    insert({ kind: resolved.kind, url, text: resolved.clip.text, time: epoch.firstAt + resolved.clip.cueAt });
    if (spoken && resolved.kind === 'confirmed' && capture === epoch && !epoch.pause) {
      // planWatchEvidence validated the interval before the card was created.
      const [first, last] = (decision as { span: [number, number] }).span;
      const samples = epoch.ring.read(first * FRAME / 100, last * FRAME / 100);
      if (!samples) return;
      update({ speaking: true, voiceFailed: false });
      alert.announce(epoch.ctx, resolved.clip.text, samples, ok => {
        if (capture === epoch && !epoch.pause) update({ speaking: false, voiceFailed: !ok });
      });
    }
  }

  function play(card: Card) {
    if (!visible() || view.phase !== 'replayPaused' || !card.url || !remaining()) return;
    haltPlayback();
    const audio = new Audio(card.url);
    playback = audio;
    const finish = (notice = 'replay') => {
      if (playback !== audio) return;
      haltPlayback();
      update({ playing: undefined, notice });
    };
    audio.addEventListener('ended', () => finish(), { once: true });
    audio.addEventListener('error', () => finish('replay-retry'), { once: true });
    update({ playing: card.id, notice: 'replay' });
    void audio.play().catch(() => finish('replay-retry'));
  }

  function connect(epoch: Capture, wire: string) {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(scheme + '//' + location.host + ROUTE + 'listen');
    epoch.socket = socket;
    const listeners = new AbortController();
    const signal = listeners.signal;
    epoch.disconnect = () => listeners.abort();
    socket.addEventListener('open', () => {
      if (!receiving(epoch)) return;
      try {
        socket.send(wire);
        epoch.wireStarted = true;
        epoch.source!.connect(epoch.node!).connect(epoch.ctx.destination);
        epoch.inputTimer = window.setTimeout(() => end('interrupted', 'input-timeout'), 1900);
      } catch { end('interrupted', 'connection'); }
    }, { signal });
    socket.addEventListener('error', () => {
      if (safe(epoch, true)) end('interrupted', 'connection', !epoch.wireStarted);
    }, { signal });
    socket.addEventListener('close', event => {
      if (!safe(epoch, true)) return;
      if (epoch.pause && event.code === 1000 && event.reason === 'paused') {
        window.clearTimeout(epoch.startTimer);
        pausedEpoch = epoch.id;
        capture = undefined;
        epoch.disconnect();
        update({ phase: 'replayPaused', pendingReplay: false, notice: 'replay' });
        const card = view.cards.find(card => card.id === replayId);
        if (card) play(card);
      } else end('interrupted', 'connection', !epoch.wireStarted);
    }, { signal });
    socket.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (!receiving(epoch) || typeof event.data !== 'string' || event.data.length > 16_384) return;
      let message: WatchServerMessage;
      try { message = JSON.parse(event.data) as WatchServerMessage; } catch { return; }
      if (!message || typeof message !== 'object' || Array.isArray(message) || message.v !== WATCH_PROTOCOL_VERSION ||
          message.epoch !== epoch.id || Object.keys(message).length !== (message.type === 'ready' ? 3 : 4)) return;
      if (message.type === 'ready' && view.phase === 'connecting' && epoch.next >= FRAME) {
        window.clearTimeout(epoch.startTimer);
        pausedEpoch = undefined;
        update({ phase: 'listening', notice: '' });
      } else if (message.type === 'error' && typeof message.code === 'string') {
        end(message.code === 'session-expired' ? 'ended' : 'interrupted', message.code || 'connection');
      } else if (message.type === 'result' && view.phase === 'listening') accept(epoch, message.decision);
    }, { signal });
  }

  function onPcm(epoch: Capture, packet: unknown) {
    if (!receiving(epoch) || !epoch.wireStarted) return;
    const data = packet as { type?: unknown; firstSample?: unknown; pcm?: unknown; rms?: unknown } | null;
    if (!data || data.type === 'interrupted' || data.firstSample !== epoch.next ||
        !(data.pcm instanceof Int16Array) || data.pcm.length !== FRAME ||
        typeof data.rms !== 'number' || !Number.isFinite(data.rms)) {
      end('interrupted', 'capture-gap');
      return;
    }
    const socket = epoch.socket!;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > PCM_FRAME_BYTES * 4) {
      end('interrupted', 'connection');
      return;
    }
    if (!epoch.next) {
      epoch.firstAt = Date.now() - 100;
      epoch.monoFirstAt = performance.now() - 100;
    }
    // Preserve the provider timeline but keep speaker output out of recognition and replay.
    const suppressed = alert.suppressInput();
    if (suppressed) data.pcm.fill(0);
    // The worklet sends an exact transferred little-endian Int16Array.
    try { socket.send(data.pcm); } catch { end('interrupted', 'connection'); return; }
    epoch.ring.append(epoch.next, data.pcm);
    epoch.next += FRAME;
    window.clearTimeout(epoch.inputTimer);
    epoch.inputTimer = window.setTimeout(() => end('interrupted', 'input-timeout'), 1900);
    update({ levels: [...view.levels.slice(1), suppressed ? 0 : Math.max(0, Math.min(1, data.rms))] });
  }

  async function open(id: string, wire: string, rawCode: string) {
    if (!visible()) { end('interrupted', 'hidden'); return; }
    if (!supportsCapture()) { end('interrupted', 'unsupported'); return; }
    let ctx: AudioContext;
    try { ctx = new AudioContext(); } catch { end('interrupted', 'unsupported'); return; }
    const epoch: Capture = {
      id, ctx, abort: new AbortController(), ring: createEvidenceRing(),
      next: 0, firstAt: 0, monoFirstAt: 0, wireStarted: false, pause: false, disconnect: () => {},
    };
    capture = epoch;
    update({ phase: 'connecting', pendingReplay: false, notice: '', levels: levels(), playing: undefined });
    epoch.startTimer = window.setTimeout(() => end('interrupted', 'startup-timeout'), 30_000);
    // Initiate from the explicit Start/Resume gesture for mobile audio activation.
    let running: Promise<boolean>;
    let stage = 'microphone';
    try {
      running = ctx.resume().then(() => true, () => false);
      if (!view.granted) {
        stage = 'authorization';
        const grant = request('authorize', { code: rawCode }, { signal: epoch.abort.signal });
        rawCode = '';
        const response = await grant;
        if (!safe(epoch)) return;
        if (response.status !== 204) {
          end('interrupted', AUTH_NOTICE[response.status] ?? 'connection', true);
          return;
        }
        update({ granted: true });
      }
      stage = 'microphone';
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false, audio: { channelCount: 1, autoGainControl: false, echoCancellation: spoken, noiseSuppression: false },
      });
      if (!safe(epoch)) { for (const track of stream.getTracks()) track.stop(); return; }
      epoch.stream = stream;
      const tracks = stream.getAudioTracks();
      if (!tracks.length || tracks.some(track => track.readyState === 'ended')) { end('interrupted', 'mic-ended'); return; }
      if (tracks.some(track => track.muted)) { end('interrupted', 'mic-muted'); return; }
      for (const track of tracks) {
        track.addEventListener('mute', () => { if (safe(epoch)) end('interrupted', 'mic-muted'); }, { signal: epoch.abort.signal });
        track.addEventListener('ended', () => { if (safe(epoch)) end('interrupted', 'mic-ended'); }, { signal: epoch.abort.signal });
      }
      if (!await running) { if (safe(epoch)) end('interrupted', 'capture-gap'); return; }
      if (!safe(epoch)) return;
      ctx.addEventListener('statechange', () => {
        if (safe(epoch) && ctx.state !== 'running') end('interrupted', 'capture-gap');
      }, { signal: epoch.abort.signal });
      await ctx.audioWorklet.addModule('/mic-worklet.js');
      if (!safe(epoch)) return;
      epoch.source = ctx.createMediaStreamSource(stream);
      epoch.node = new AudioWorkletNode(ctx, 'suno-mic');
      epoch.node.port.onmessage = (e: MessageEvent<unknown>) => onPcm(epoch, e.data);
      connect(epoch, wire);
    } catch (error: unknown) {
      if (!safe(epoch)) return;
      const name = error instanceof DOMException ? error.name : '';
      end('interrupted', stage === 'authorization' ? 'connection'
        : ['NotAllowedError', 'SecurityError'].includes(name) ? 'mic-denied'
        : ['NotFoundError', 'DevicesNotFoundError', 'NotReadableError'].includes(name) ? 'mic-ended' : 'capture-gap');
    }
  }

  let replayId: number | undefined;
  function hide() {
    if (!active.includes(view.phase)) return;
    if (!remaining()) end('ended', 'expired');
    else if (!canContinue()) end('interrupted', 'hidden');
  }
  function leave() { if (active.includes(view.phase)) end('interrupted', 'hidden'); }
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', leave);
  document.addEventListener('freeze', leave);

  return {
    start(input: ListenInput, mode: Mode, code: string, options = { background: false, spoken: false }) {
      if (disposed || active.includes(view.phase) || (!view.granted && !CODE.test(code))) return false;
      const profile = parseListener(input, mode);
      if (!profile) return false;
      if (!supportsCapture()) { end('interrupted', 'unsupported'); return false; }
      const id = crypto.randomUUID();
      const immutable = Object.freeze({ ...input });
      const wire = serializeWatchStart(id, mode, immutable);
      if (!wire) return false; // Check exact UTF-8 payload before authorization or capture.
      background = options.background;
      spoken = options.spoken;
      if (spoken) {
        try { window.speechSynthesis?.getVoices(); } catch { /* Original audio remains available. */ }
      }
      watch = Object.freeze({ input: immutable, mode });
      monoEnd = performance.now() + LIMIT;
      wallEnd = Date.now() + LIMIT;
      lastConfirmedAt = undefined;
      update({ profile, remaining: LIMIT });
      clock = window.setInterval(() => {
        if (!remaining()) end('ended', 'expired');
        else update({ remaining: remaining() });
      }, 250);
      void open(id, wire, code);
      return capture?.id === id;
    },
    replay(id: number) {
      const card = view.cards.find(card => card.id === id);
      if (!card?.url || view.pendingReplay) return;
      if (view.phase === 'replayPaused') { play(card); return; }
      const epoch = capture;
      if (view.phase !== 'listening' || !epoch?.socket || !receiving(epoch)) return;
      replayId = id;
      epoch.pause = true; // Block all audio/result handlers before stopping physical capture.
      stopCapture(epoch);
      update({ speaking: false, pendingReplay: true, notice: 'pausing', levels: levels() });
      epoch.startTimer = window.setTimeout(() => end('interrupted', 'connection'), 2000);
      try { control(epoch.socket, { type: 'pause', v: WATCH_PROTOCOL_VERSION, epoch: epoch.id }); }
      catch { end('interrupted', 'connection'); }
    },
    silenceAlert() { alert.stop(); update({ speaking: false }); },
    pauseAudio() { haltPlayback(); update({ playing: undefined }); },
    resume() {
      if (view.phase !== 'replayPaused' || !watch || !pausedEpoch || !remaining()) return false;
      if (!supportsCapture()) { end('interrupted', 'unsupported'); return false; }
      const id = crypto.randomUUID();
      const wire = serializeWatchStart(id, watch.mode, watch.input);
      if (!wire) { end('interrupted', 'connection'); return false; }
      haltPlayback();
      void open(id, wire, '');
      return capture?.id === id;
    },
    stop() { end('ended', 'stopped'); },
    dispose() {
      disposed = true;
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('freeze', leave);
      end('ended', 'stopped');
    },
  };
}
