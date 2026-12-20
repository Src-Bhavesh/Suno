import { bedrockClassifier, importantDecision, type Classify } from './importance';
import { accessSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { createWatchMatcher } from '../domain/watch';
import { parseListener } from '../domain/watch-profile';
import {
  MAX_CONTROL_BYTES, PCM_FRAME_BYTES, WATCH_PROTOCOL_VERSION,
  type Mode, type WatchControlMessage, type ListenProfile, type WatchServerMessage,
} from '../shared/protocol';
import { AWS_REGION, EVIDENCE_GAP, createAwsProvider, type StartProvider } from './aws';

import { staticApp } from './static';

export type { StartProvider } from './aws';

const ROOT = '/api/suno/';
const COOKIE = 'suno_access';
const MAX_SESSION_MS = 600_000;
const AUTH_TTL_MS = 900_000;
const MAX_AUTH_FAILURES = 30;
const AUTH_WINDOW_MS = 60_000;
const MAX_PAYLOAD = PCM_FRAME_BYTES;
const MAX_OUTPUT_BYTES = 16_384;
const MAX_EPOCHS = 128;
const MAX_FRAME_COUNT = MAX_SESSION_MS / 100;
const FRAME_BURST = 12;
const DAY_MS = 86_400_000;
const MAX_PROVIDER_PER_GRANT = 2; // One live; allow a just-cancelled provider to unwind.
const MODES = ['hi-IN', 'en-IN', 'multi'] as const;

type Timer = ReturnType<typeof setTimeout>;
type Logical = {
  readonly watch: ListenProfile; epoch: string;
  deadline: number; timer: Timer;
};
type Grant = {
  user: number; token: string; expires: number; expiryTimer: Timer;
  usedEpochs: Set<string>; logical?: Logical; connection?: Connection;
};
type Connection = {
  stop: (reason: 'stopped' | 'paused' | 'error', code?: string) => void;
};

type GatewaySettings = {
  previewCodes?: readonly string[];
  origin?: string;
  maxSessions?: number;
  queueFrames?: number;
  noInputMs?: number;
  startupMs?: number;
  sessionMs?: number;
  dailyStarts?: number;
  modes?: readonly Mode[];
  classify?: Classify;
  fallback?: RequestListener;
};

const sha = (value: string) => createHash('sha256').update(value).digest();
const identity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const bound = (given: number | undefined, defaultValue: number, min: number, max: number) =>
  given === undefined ? defaultValue : Number.isInteger(given) && given >= min && given <= max ? given : NaN;

function trustedOrigin(input: string | undefined): URL | undefined {
  if (!input) return undefined;
  const url = new URL(input);
  if (url.origin !== input || !(url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) throw new Error('invalid-preview-origin');
  return url;
}

function respond(res: ServerResponse, status: number): void {
  res.writeHead(status, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end();
}

function tokenFrom(req: IncomingMessage): string | undefined {
  const matches = (req.headers.cookie ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(COOKIE + '='));
  const value = matches.length === 1 ? matches[0].slice(COOKIE.length + 1) : undefined;
  return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

function jsonBody(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  return new Promise(resolve => {
    const contentType = req.headers['content-type']?.toLowerCase().split(';', 1)[0].trim();
    if (contentType !== 'application/json') { respond(res, 415); resolve(undefined); return; }
    let size = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => reject(408), 3000).unref();
    function clean(): void {
      clearTimeout(timer);
      req.off('data', data).off('end', end).off('close', close).off('error', close);
    }
    function reject(code: number): void {
      clean();
      req.pause();
      res.setHeader('Connection', 'close');
      respond(res, code);
      resolve(undefined);
    }
    function data(chunk: Buffer): void {
      size += chunk.length;
      if (size > MAX_CONTROL_BYTES) { reject(413); return; }
      chunks.push(chunk);
    }
    function end(): void {
      clean();
      try {
        resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
      } catch { respond(res, 400); resolve(undefined); }
    }
    function close(): void { clean(); resolve(undefined); }
    if (Number(req.headers['content-length']) > MAX_CONTROL_BYTES) { reject(413); return; }
    req.on('data', data).once('end', end).once('close', close).once('error', close);
  });
}

function onlyField(body: unknown, key: string): unknown {
  return body && typeof body === 'object' && Object.keys(body).length === 1 && Object.hasOwn(body, key)
    ? (body as Record<string, unknown>)[key] : undefined;
}

// JSON.parse validates syntax; this additional check rejects duplicate wire
// keys (including escaped spellings) instead of silently using the last value.
function uniqueKeys(raw: string): boolean {
  const objectKeys: Set<string>[] = [];
  const tokens = /"(?:[^"\\]|\\[\s\S])*"(\s*:)?|[{}]/gu;
  for (const match of raw.matchAll(tokens)) {
    if (match[0] === '{') objectKeys.push(new Set());
    else if (match[0] === '}') objectKeys.pop();
    else if (match[1]) {
      const key = JSON.parse(match[0].slice(0, -match[1].length)) as string;
      const keys = objectKeys.at(-1);
      if (!keys || keys.has(key)) return false;
      keys.add(key);
    }
  }
  return true;
}

type Command = WatchControlMessage | { type: 'start'; epoch: string; watch: ListenProfile };

function control(buf: Buffer): Command | undefined {
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value) || !identity(value.epoch) ||
        value.v !== WATCH_PROTOCOL_VERSION || !uniqueKeys(raw)) return undefined;
    const size = Object.keys(value).length;
    if (size === 3 && (value.type === 'pause' || value.type === 'stop')) return value;
    if (size === 5 && value.type === 'start' && MODES.includes(value.mode)) {
      const watch = parseListener(value.watch, value.mode);
      if (!watch) return undefined;
      if (watch.kind !== 'important') Object.freeze(watch.cueTokens);
      if (watch.kind === 'context-id') Object.freeze(watch.contextTokens);
      return { type: 'start', epoch: value.epoch, watch: Object.freeze(watch) };
    }
  } catch { /* No user input or exception strings are logged. */ }
  return undefined;
}

function sameWatch(a: ListenProfile, b: ListenProfile): boolean {
  const sameWords = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((word, i) => word === y[i]);
  if (a.kind === 'important' || b.kind === 'important') return a.kind === b.kind && a.mode === b.mode;
  if (a.mode !== b.mode || a.kind !== b.kind || !sameWords(a.cueTokens, b.cueTokens)) return false;
  return a.kind === 'phrase' || (b.kind === 'context-id' && sameWords(a.contextTokens, b.contextTokens));
}

class FrameQueue implements AsyncIterable<Uint8Array> {
  private frames: Uint8Array[] = [];
  private receiver?: (frame?: Uint8Array) => void;
  private closed = false;
  constructor(private readonly capacity: number) {}

  push(frame: Uint8Array): boolean {
    if (this.closed || this.frames.length >= this.capacity) return false;
    if (this.receiver) {
      const receiver = this.receiver;
      this.receiver = undefined;
      receiver(frame);
    } else this.frames.push(frame);
    return true;
  }

  close(): void {
    this.closed = true;
    this.frames = [];
    this.receiver?.();
    this.receiver = undefined;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    while (!this.closed) {
      const frame = this.frames.shift() ?? await new Promise<Uint8Array | undefined>(resolve => {
        this.receiver = resolve;
      });
      if (this.closed || !frame) return;
      yield frame;
    }
  }
}

export function createGateway(settings: GatewaySettings = {}, provider?: StartProvider) {
  const origin = trustedOrigin(settings.origin);
  const maxSessions = bound(settings.maxSessions, 4, 1, 8);
  const queueFrames = bound(settings.queueFrames, 10, 1, 20);
  const noInputMs = bound(settings.noInputMs, 2000, 50, 5000);
  const startupMs = bound(settings.startupMs, 8000, 50, 10_000);
  const sessionMs = bound(settings.sessionMs, MAX_SESSION_MS, 50, MAX_SESSION_MS);
  const dailyStarts = bound(settings.dailyStarts, 24, 1, 48);
  if ([maxSessions, queueFrames, noInputMs, startupMs, sessionMs, dailyStarts].some(Number.isNaN)) {
    throw new Error('invalid-preview-limits');
  }
  const codes = settings.previewCodes ?? [];
  const codeFormat = /^[\x21-\x2b\x2d-\x7e]{24,128}$/; // Printable, no whitespace/comma.
  if (codes.length > 8 || codes.some(code => !codeFormat.test(code)) || new Set(codes).size !== codes.length) {
    throw new Error('invalid-preview-codes');
  }
  const hashes = codes.map(sha);
  const modes = new Set(settings.modes ?? MODES);
  if ([...modes].some(mode => !MODES.includes(mode))) throw new Error('invalid-preview-modes');
  const enabled = Boolean(provider && hashes.length && modes.size);
  const grants = new Map<string, Grant>();
  const byUser = new Map<number, Grant>();
  const pendingByUser = new Map<number, number>();
  let pendingProviders = 0;
  const aiCalls: number[] = [];
  const recentStarts: number[] = [];
  let failedAttempts = 0;
  let failedAuthWindow = -Infinity;
  let closing = false;

  function clearLogical(grant: Grant): void {
    if (grant.logical) clearTimeout(grant.logical.timer);
    grant.logical = undefined;
  }
  function revoke(grant: Grant): void {
    grants.delete(grant.token);
    byUser.delete(grant.user);
    clearTimeout(grant.expiryTimer);
    if (grant.logical) grant.connection?.stop('error', 'session-expired');
    else grant.connection?.stop('error');
    clearLogical(grant);
  }
  function getGrant(req: IncomingMessage): Grant | undefined {
    const token = tokenFrom(req);
    const grant = token && grants.get(token);
    if (!grant) return undefined;
    if (grant.expires <= performance.now()) { revoke(grant); return undefined; }
    return grant;
  }
  function expectedOrigin(req: IncomingMessage): string | undefined {
    if (origin) return req.headers.host === origin.host ? origin.origin : undefined;
    const addr = server.address();
    if (addr && typeof addr !== 'string') {
      const loopback = `127.0.0.1:${addr.port}`;
      if (addr.address === '127.0.0.1' && req.headers.host === loopback) return 'http://' + loopback;
    }
    return undefined;
  }
  function sameOrigin(req: IncomingMessage): boolean {
    const expected = expectedOrigin(req);
    return Boolean(expected && req.headers.origin === expected);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/readyz' && req.method === 'GET') {
      respond(res, !closing && enabled ? 204 : 503);
      return;
    }
    if (req.url === '/healthz' && req.method === 'GET') {
      // Liveness only, never checks credentials or echoes operator config.
      respond(res, 204);
      return;
    }
    if (req.url !== ROOT + 'authorize' && req.url !== ROOT + 'stop') {
      if (!req.url?.startsWith(ROOT) && settings.fallback) settings.fallback(req, res);
      else respond(res, 404);
      return;
    }
    if (req.method !== 'POST') { respond(res, 405); return; }
    if (!enabled || closing) { respond(res, 503); return; }
    if (!sameOrigin(req)) { respond(res, 403); return; }
    if (req.url === ROOT + 'authorize') {
      const body = await jsonBody(req, res);
      if (res.headersSent || res.destroyed) return;
      if (closing) { respond(res, 503); return; }
      const code = onlyField(body, 'code');
      let user = -1;
      if (typeof code === 'string' && codeFormat.test(code)) {
        const candidate = sha(code);
        for (const [index, hash] of hashes.entries()) if (timingSafeEqual(candidate, hash)) user = index;
      }
      if (user < 0) {
        // Bound failure responses without letting unauthenticated traffic lock
        // out a correct private code. Ingress and body limits apply to all.
        const now = performance.now();
        if (now - failedAuthWindow >= AUTH_WINDOW_MS) {
          failedAttempts = 0;
          failedAuthWindow = now;
        }
        if (failedAttempts >= MAX_AUTH_FAILURES) respond(res, 429);
        else { failedAttempts++; respond(res, 401); }
        return;
      }
      const prior = byUser.get(user);
      const existing = prior && getGrant(req) === prior ? prior : undefined;
      if (prior && prior.expires <= performance.now()) revoke(prior);
      if (!existing && byUser.has(user)) { respond(res, 409); return; }
      if (!existing && grants.size >= maxSessions) { respond(res, 429); return; }
      let grant = existing;
      if (!grant) {
        const token = randomBytes(32).toString('hex');
        grant = {
          user, token, expires: performance.now() + AUTH_TTL_MS, usedEpochs: new Set(),
          expiryTimer: setTimeout(() => { const live = grants.get(token); if (live) revoke(live); }, AUTH_TTL_MS).unref(),
        };
        grants.set(token, grant);
        byUser.set(user, grant);
      }
      const maxAge = Math.max(1, Math.ceil((grant.expires - performance.now()) / 1000));
      res.setHeader('Set-Cookie', `${COOKIE}=${grant.token}; Path=/api/suno; HttpOnly; SameSite=Strict; Max-Age=${maxAge}` +
        (origin?.protocol === 'https:' ? '; Secure' : ''));
      respond(res, 204);
      return;
    }
    const grant = getGrant(req);
    if (!grant) { respond(res, 401); return; }
    const body = await jsonBody(req, res);
    if (res.headersSent || res.destroyed) return;
    if (closing || getGrant(req) !== grant) { respond(res, 401); return; }
    const epoch = onlyField(body, 'epoch');
    if (!identity(epoch)) { respond(res, 400); return; }
    if (grant.logical?.epoch === epoch) {
      grant.connection?.stop('stopped');
      clearLogical(grant);
    }
    respond(res, 204);
  }

  const server = createServer({
    maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 8000, connectionsCheckingInterval: 1000,
  }, (req, res) => {
    void route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) respond(res, 500);
      else res.destroy();
    });
  });
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 100;
  server.keepAliveTimeout = 1500;

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    function deny(status: string) {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
    if (req.url !== ROOT + 'listen') { deny('404 Not Found'); return; }
    if (!enabled || closing) { deny('503 Service Unavailable'); return; }
    if (!sameOrigin(req)) { deny('403 Forbidden'); return; }
    const grant = getGrant(req);
    if (!grant) { deny('401 Unauthorized'); return; }
    if (grant.connection) { deny('409 Conflict'); return; }
    wss.handleUpgrade(req, socket, head, ws => attach(grant, ws));
  });

  function attach(grant: Grant, ws: WebSocket): void {
    const abort = new AbortController();
    const queue = new FrameQueue(queueFrames);
    let epoch: string | undefined;
    let logical: Logical | undefined;
    let matcher: ReturnType<typeof createWatchMatcher> | undefined;
    let inputTimer: Timer | undefined;
    let started = false;
    let accepted = false;
    let ready = false;
    let fed = 0;
    let received = 0;
    let credit = FRAME_BURST;
    let lastFrame = performance.now();

    function live(): boolean {
      return !closing && !abort.signal.aborted && grant.connection === connection &&
        grant.expires > performance.now() && (!logical || logical.deadline > performance.now());
    }
    function send(message: WatchServerMessage): boolean {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_OUTPUT_BYTES) return false;
      ws.send(JSON.stringify(message), error => { if (error) ws.terminate(); });
      return true;
    }
    function release(pause: boolean): void {
      clearTimeout(startupTimer);
      clearTimeout(inputTimer);
      if (grant.connection === connection) {
        grant.connection = undefined;
        // A socket awaiting or rejected at start owns no logical watch.
        if (!pause && logical && grant.logical === logical && epoch === logical.epoch) clearLogical(grant);
      }
      matcher = undefined;
      queue.close();
      abort.abort();
    }
    function stop(reason: 'stopped' | 'paused' | 'error', code?: string): void {
      if (abort.signal.aborted) return;
      release(reason === 'paused');
      if (code && epoch) send({ type: 'error', v: WATCH_PROTOCOL_VERSION, epoch, code });
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(reason === 'error' ? 1008 : 1000, reason);
        const forceClose = setTimeout(() => ws.terminate(), 250).unref();
        ws.once('close', () => clearTimeout(forceClose));
      }
    }
    const connection = { stop };
    grant.connection = connection;
    const startupTimer = setTimeout(() => stop('error', 'startup-timeout'), startupMs).unref();
    ws.on('error', () => { release(false); ws.terminate(); });
    ws.on('close', () => release(false));

    function setReady(): void {
      if (!ready && accepted && fed && epoch && live()) {
        clearTimeout(startupTimer);
        ready = send({ type: 'ready', v: WATCH_PROTOCOL_VERSION, epoch });
        if (!ready) stop('error', 'output-overflow');
      }
    }
    async function* feed(): AsyncGenerator<Uint8Array> {
      for await (const frame of queue) {
        if (!live()) return;
        fed++;
        setReady();
        yield frame;
      }
    }
    async function run(state: Logical, ownEpoch: string): Promise<void> {
      const userPending = pendingByUser.get(grant.user) ?? 0;
      if (!provider || userPending >= MAX_PROVIDER_PER_GRANT ||
          pendingProviders >= maxSessions * MAX_PROVIDER_PER_GRANT) {
        stop('error', 'provider-busy');
        return;
      }
      const now = performance.now();
      while (recentStarts.length && now - recentStarts[0] >= DAY_MS) recentStarts.shift();
      if (recentStarts.length >= dailyStarts) { stop('error', 'provider-limit'); return; }
      recentStarts.push(now);
      pendingProviders++;
      pendingByUser.set(grant.user, userPending + 1);
      try {
        const results = await provider(state.watch.mode, ownEpoch, feed(), abort.signal);
        if (!live()) return;
        accepted = true;
        setReady();
        let processedThrough = -1;
        for await (const final of results) {
          if (!live()) break;
          // No pending text is carried across provider events or socket epochs.
          if (!ready || !final || final === EVIDENCE_GAP || final.epoch !== ownEpoch || final.endMs > fed * 100) continue;
          let decision;
          if (state.watch.kind === 'important') {
            const classify = settings.classify;
            if (!classify || final.startMs < processedThrough) continue;
            processedThrough = final.endMs;
            const now = performance.now();
            while (aiCalls.length && now - aiCalls[0] >= DAY_MS) aiCalls.shift();
            if (aiCalls.length >= 1200) { stop('error', 'ai-limit'); return; }
            try {
              decision = await importantDecision(final, (text, signal) => {
                aiCalls.push(now);
                return classify(text, signal);
              }, abort.signal);
            } catch {
              if (live()) stop('error', 'ai-unavailable');
              return;
            }
            if (!live()) return;
          } else decision = matcher?.accept(final);
          if (decision && decision.status !== 'silence' &&
              !send({ type: 'result', v: WATCH_PROTOCOL_VERSION, epoch: ownEpoch, decision })) {
            stop('error', 'output-overflow');
            break;
          }
        }
      } catch {
        // Provider details can include sensitive operator configuration.
      } finally {
        pendingProviders--;
        const remaining = (pendingByUser.get(grant.user) ?? 1) - 1;
        if (remaining) pendingByUser.set(grant.user, remaining);
        else pendingByUser.delete(grant.user);
        if (live()) stop('error', 'provider-unavailable');
      }
    }
    function resetInputTimer() {
      clearTimeout(inputTimer);
      inputTimer = setTimeout(() => stop('error', 'input-timeout'), noInputMs).unref();
    }
    function binary(buf: Buffer): void {
      const state = logical;
      if (!state || !epoch || buf.byteLength !== PCM_FRAME_BYTES) { stop('error', 'invalid-frame'); return; }
      const now = performance.now();
      credit = Math.min(FRAME_BURST, credit + (now - lastFrame) / 100);
      lastFrame = now;
      if (credit < 1 || received >= MAX_FRAME_COUNT) { stop('error', 'frame-rate'); return; }
      credit--;
      received++;
      if (!queue.push(buf)) { stop('error', 'input-overflow'); return; }
      resetInputTimer();
      if (!started) {
        started = true;
        void run(state, epoch);
      }
    }
    function message(raw: RawData, isBinary: boolean): void {
      if (!live()) {
        if (!abort.signal.aborted) stop('error', 'session-expired');
        return;
      }
      const buf = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
      if (isBinary) { binary(buf); return; }
      const command = buf.byteLength <= MAX_CONTROL_BYTES && control(buf);
      if (!command) { stop('error', 'invalid-control'); return; }
      // Like HTTP stop, a well-formed control for a different epoch is a
      // no-op. A delayed control must not touch the current provider/watch.
      if (command.type !== 'start' && epoch && command.epoch !== epoch) return;
      if (command.type === 'start' && !epoch) {
        epoch = command.epoch;
        const watch = command.watch;
        const prior = grant.logical;
        if (watch.kind === 'important' && !settings.classify) { stop('error', 'ai-unavailable'); return; }
        if (!modes.has(watch.mode)) { stop('error', 'unsupported-mode'); return; }
        if (grant.usedEpochs.has(epoch) || grant.usedEpochs.size >= MAX_EPOCHS ||
            (prior && !sameWatch(prior.watch, watch))) {
          stop('error', 'invalid-session'); return;
        }
        if (prior && prior.deadline <= performance.now()) { stop('error', 'session-expired'); return; }
        grant.usedEpochs.add(epoch);
        logical = grant.logical = prior ?? {
          watch, epoch,
          deadline: Math.min(performance.now() + sessionMs, grant.expires),
          timer: setTimeout(() => {
            grant.connection?.stop('error', 'session-expired');
            clearLogical(grant);
          }, Math.min(sessionMs, grant.expires - performance.now())).unref(),
        };
        logical.epoch = epoch;
        matcher = logical.watch.kind === 'important' ? undefined : createWatchMatcher(logical.watch, epoch);
        resetInputTimer();
      } else if (epoch && logical && command.epoch === epoch && command.type === 'pause' && ready) {
        stop('paused');
      } else if (epoch && command.epoch === epoch && command.type === 'stop') {
        stop('stopped');
      } else stop('error', 'invalid-control');
    }
    ws.on('message', message);
  }

  return Object.assign(server, {
    shutdown() {
      closing = true;
      for (const grant of grants.values()) revoke(grant);
      wss.close();
      server.close();
    },
  });
}

function main(): void {
  // There is no fixture switch or credential input here. Only explicit preview
  // enablement may construct the real AWS adapter, which itself is lazy.
  if (process.env.SUNO_LIVE_ENABLED && !['0', '1'].includes(process.env.SUNO_LIVE_ENABLED)) {
    throw new Error('invalid-preview-enable-toggle');
  }
  const live = process.env.SUNO_LIVE_ENABLED === '1';
  const region = process.env.SUNO_AWS_REGION;
  const configuredModes = live ? process.env.SUNO_AWS_MODES?.split(',') ?? [] : [];
  if (live && (region !== AWS_REGION || !configuredModes.length ||
      configuredModes.some(mode => !MODES.includes(mode as Mode)))) throw new Error('missing-or-invalid-provider-config');
  const host = process.env.SUNO_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(host)) throw new Error('invalid-bind-address');
  if (live && host === '0.0.0.0' && !process.env.SUNO_ORIGIN?.startsWith('https://')) {
    throw new Error('https-origin-required');
  }
  const port = Number(process.env.SUNO_PORT ?? process.env.PORT ?? 4180);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('invalid-preview-port');
  const previewCodes = live ? process.env.SUNO_PREVIEW_CODES?.split(',') ?? [] : [];
  if (live && !previewCodes.length) throw new Error('missing-access-codes');
  const dist = new URL('../../dist/', import.meta.url);
  for (const file of ['index.html', 'mic-worklet.js']) accessSync(new URL(file, dist));
  const model = process.env.SUNO_BEDROCK_MODEL?.trim();
  const classify = live && model ? bedrockClassifier(AWS_REGION, model) : undefined;
  const gateway = createGateway({
    classify,
    origin: process.env.SUNO_ORIGIN,
    previewCodes,
    modes: configuredModes as Mode[],
    fallback: staticApp(fileURLToPath(dist),
      previewCodes.length ? configuredModes as Mode[] : [], process.env.SUNO_ORIGIN ?? `http://127.0.0.1:${port}`, Boolean(classify)),
  }, live && region ? createAwsProvider(region) : undefined);
  gateway.listen(port, host, () => {
    console.info(JSON.stringify({ event: 'listening', port, live }));
  });
  const shutdown = () => gateway.shutdown();
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
