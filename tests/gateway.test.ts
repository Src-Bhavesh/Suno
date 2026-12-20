import { once } from 'node:events';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createGateway, type StartProvider } from '../src/server/index';
import { awsRequest, EVIDENCE_GAP, finalFromAws, type ProviderResult } from '../src/server/aws';
import { MAX_CONTROL_BYTES, PCM_FRAME_BYTES, serializeWatchStart, type FinalResult, type WatchInput } from '../src/shared/protocol';

const code = 'test-code-at-least-24-characters';
const frame = Buffer.alloc(PCM_FRAME_BYTES);
const idWatch: WatchInput = { kind: 'context-id', cue: '47', context: 'now serving' };
const phraseWatch: WatchInput = { kind: 'phrase', cue: 'session begins' };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function listen(provider: StartProvider, settings: Parameters<typeof createGateway>[0] = {}) {
  const gateway = createGateway({ previewCodes: [code], ...settings }, provider);
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const address = gateway.address();
  if (!address || typeof address === 'string') throw Error('expected TCP listener');
  const origin = 'http://127.0.0.1:' + address.port;
  const clients: WebSocket[] = [];
  cleanup.push(async () => {
    for (const client of clients) client.terminate();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
  });
  function post(path: string, data: unknown, cookie?: string, requestOrigin = origin) {
    return fetch(origin + '/api/suno/' + path, {
      method: 'POST',
      headers: {
        origin: requestOrigin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(data),
    });
  }
  async function authorize() {
    const res = await post('authorize', { code });
    expect(res.status).toBe(204);
    const raw = res.headers.get('set-cookie')!;
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Strict/);
    expect(raw).not.toMatch(/Secure/);
    return raw.split(';')[0];
  }
  async function connect(cookie?: string, requestOrigin = origin) {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/suno/listen', {
      origin: requestOrigin, headers: cookie ? { cookie } : {},
    });
    clients.push(socket);
    const messages: Record<string, unknown>[] = [];
    socket.on('error', () => {});
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    const status = await new Promise<number>(resolve => {
      socket.once('open', () => resolve(101));
      socket.once('unexpected-response', (_req, res) => {
        res.resume();
        socket.terminate();
        resolve(res.statusCode ?? 0);
      });
    });
    return { socket, status, messages };
  }
  return { authorize, connect, post, origin };
}

function start(socket: WebSocket, epoch = 'epoch-1', watch = idWatch, mode = 'en-IN') {
  socket.send(JSON.stringify({ type: 'start', v: 2, epoch, mode, watch }));
}

function control(socket: WebSocket, type: 'pause' | 'stop', epoch = 'epoch-1') {
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ type, v: 2, epoch }));
  return closed;
}

function fixture() {
  type Stream = { epoch: string; signal: AbortSignal; pulled: number; push(result: ProviderResult): void; end(): void };
  const streams: Stream[] = [];
  const provider: StartProvider = async (_mode, epoch, frames, signal) => {
    const results: ProviderResult[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    const stream: Stream = {
      epoch, signal, pulled: 0,
      push(result) { results.push(result); wake?.(); },
      end() { done = true; wake?.(); },
    };
    streams.push(stream);
    void (async () => { for await (const _frame of frames) stream.pulled++; })();
    // Intentionally ignore abort until the test delivers a late result or ends.
    return (async function* () {
      while (!done) {
        if (results.length) yield results.shift()!;
        else await new Promise<void>(resolve => { wake = resolve; });
      }
    })();
  };
  cleanup.push(async () => { for (const stream of streams) stream.end(); });
  return { provider, streams };
}

function result(epoch: string, id: string, text: string, startMs = 0): FinalResult {
  const tokens = text.split(' ').map((word, i) => ({
    text: word, confidence: 0.99, startMs: startMs + i * 10, endMs: startMs + (i + 1) * 10,
  }));
  return { epoch, id, text, tokens, startMs, endMs: tokens.at(-1)!.endMs };
}

describe('private gateway', () => {
  test('rejects absent authorization and wrong origin without starting provider', async () => {
    const provider = vi.fn<StartProvider>();
    const gateway = await listen(provider);
    expect((await gateway.connect()).status).toBe(401);
    expect((await gateway.post('authorize', { code }, undefined, 'https://foreign.example')).status).toBe(403);
    expect((await gateway.post('authorize', { code: 'incorrect' })).status).toBe(401);
    const cookie = await gateway.authorize();
    expect((await gateway.connect(cookie, 'https://foreign.example')).status).toBe(403);
    expect((await gateway.connect(cookie)).status).toBe(101);
    expect(provider).not.toHaveBeenCalled();
  });

  test('no provisioned preview fails closed', async () => {
    const provider = vi.fn<StartProvider>();
    const gateway = await listen(provider, { previewCodes: [] });
    expect((await gateway.post('authorize', { code })).status).toBe(503);
    expect((await gateway.connect()).status).toBe(503);
    expect(provider).not.toHaveBeenCalled();
  });

  test('failed-login throttling cannot block an existing or new valid preview grant', async () => {
    const otherCode = 'other-test-code-at-least-24-characters';
    const gateway = await listen(vi.fn<StartProvider>(), { previewCodes: [code, otherCode] });
    const cookie = await gateway.authorize();
    for (let i = 0; i < 30; i++) {
      expect((await gateway.post('authorize', { code: 'wrong-but-well-formed-preview-code' })).status).toBe(401);
    }
    expect((await gateway.post('authorize', { code: 'incorrect' })).status).toBe(429);
    const existing = await gateway.post('authorize', { code }, cookie);
    expect(existing.status).toBe(204);
    expect(existing.headers.get('set-cookie')?.split(';')[0]).toBe(cookie);
    expect((await gateway.post('authorize', { code: otherCode })).status).toBe(204);
    expect((await gateway.post('authorize', { code: 'incorrect' })).status).toBe(429);
  });

  test('requires the exact trusted HTTPS origin and sets Secure behind the loopback proxy', async () => {
    const origin = 'https://private.example';
    const gateway = await listen(vi.fn<StartProvider>(), { origin });
    expect((await gateway.post('authorize', { code }, undefined, origin)).status).toBe(403);
    const response = await new Promise<{ status?: number; cookie?: string }>((resolve, reject) => {
      const body = JSON.stringify({ code });
      const req = request(gateway.origin + '/api/suno/authorize', {
        method: 'POST', headers: {
          origin, host: 'private.example', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        },
      }, res => { res.resume(); resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] }); });
      req.on('error', reject);
      req.end(body);
    });
    expect(response.status).toBe(204);
    expect(response.cookie).toMatch(/; Secure$/);
  });

  test('rejects oversized authorization bodies', async () => {
    const gateway = await listen(vi.fn<StartProvider>());
    expect((await gateway.post('authorize', { code: 'x'.repeat(1024) })).status).toBe(413);
  });

  test('reserves one connection per grant and enforces a global authorization bound', async () => {
    const otherCode = 'other-test-code-at-least-24-characters';
    const gateway = await listen(vi.fn<StartProvider>(), { previewCodes: [code, otherCode], maxSessions: 1 });
    const cookie = await gateway.authorize();
    expect((await gateway.post('authorize', { code })).status).toBe(409);
    expect((await gateway.post('authorize', { code: otherCode })).status).toBe(429);
    expect((await gateway.connect(cookie)).status).toBe(101);
    expect((await gateway.connect(cookie)).status).toBe(409);
  });

  test('waits for both acceptance and first provider-pulled frame', async () => {
    let accept!: () => void;
    const accepted = new Promise<void>(resolve => { accept = resolve; });
    const gateway = await listen(async (_mode, _epoch, frames) => {
      await frames[Symbol.asyncIterator]().next();
      await accepted;
      return (async function* () { await new Promise(() => {}); })();
    });
    const client = await gateway.connect(await gateway.authorize());
    start(client.socket);
    client.socket.send(frame);
    expect(client.messages).toEqual([]);
    accept();
    await vi.waitFor(() => expect(client.messages).toEqual([{ type: 'ready', v: 2, epoch: 'epoch-1' }]));
  });

  test.each(['malformed', 'saturated'] as const)('closes %s input instead of losing samples', async issue => {
    const gateway = await listen(async () => new Promise(() => {}), { queueFrames: 2 });
    const client = await gateway.connect(await gateway.authorize());
    start(client.socket);
    const closed = once(client.socket, 'close');
    if (issue === 'malformed') client.socket.send(Buffer.alloc(11));
    else for (let i = 0; i < 3; i++) client.socket.send(frame);
    await closed;
    expect(client.messages.at(-1)).toEqual({
      type: 'error', v: 2, epoch: 'epoch-1', code: issue === 'malformed' ? 'invalid-frame' : 'input-overflow',
    });
  });

  test('missing provider credentials produce a content-free unavailable error', async () => {
    const gateway = await listen(async () => { throw Object.assign(new Error('secret'), { name: 'CredentialsProviderError' }); });
    const client = await gateway.connect(await gateway.authorize());
    const closed = once(client.socket, 'close');
    start(client.socket);
    client.socket.send(frame);
    await closed;
    expect(client.messages).toEqual([{ type: 'error', v: 2, epoch: 'epoch-1', code: 'provider-unavailable' }]);
  });

  test('ends upstream after the no-input watchdog', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider, { noInputMs: 80 });
    const client = await gateway.connect(await gateway.authorize());
    const closed = once(client.socket, 'close');
    start(client.socket);
    client.socket.send(frame);
    await closed;
    expect(client.messages.at(-1)?.type).toBe('error');
    expect(client.messages.at(-1)).toMatchObject({ code: 'input-timeout' });
    expect(streams[0].signal.aborted).toBe(true);
  });

  test('keeps the original wall deadline across pause and stops the resumed stream', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider, { sessionMs: 1000 });
    const cookie = await gateway.authorize();
    const first = await gateway.connect(cookie);
    start(first.socket);
    first.socket.send(frame);
    await vi.waitFor(() => expect(first.messages[0]?.type).toBe('ready'));
    await control(first.socket, 'pause');
    streams[0].end();
    await delay(600);
    const resumed = await gateway.connect(cookie);
    const beganResume = performance.now();
    const closed = once(resumed.socket, 'close');
    start(resumed.socket, 'epoch-2');
    resumed.socket.send(frame);
    await vi.waitFor(() => expect(resumed.messages[0]?.type).toBe('ready'));
    await closed;
    expect(performance.now() - beganResume).toBeLessThan(650);
    expect(resumed.messages.at(-1)).toMatchObject({ type: 'error', code: 'session-expired', epoch: 'epoch-2' });
    expect(streams[1].signal.aborted).toBe(true);
  });

  test('rejects legacy, mixed, inexact and oversized starts before provider startup', async () => {
    const provider = vi.fn<StartProvider>();
    const gateway = await listen(provider);
    const cookie = await gateway.authorize();
    const base = { type: 'start', v: 2, epoch: 'invalid-epoch', mode: 'en-IN', watch: idWatch };
    const options = [
      JSON.stringify({ type: 'start', epoch: 'invalid-epoch', mode: 'en-IN', train: '12302' }),
      JSON.stringify({ type: 'start', v: 1, epoch: 'invalid-epoch', mode: 'en-IN', train: '12302' }),
      JSON.stringify({ type: 'start', v: 2, epoch: 'invalid-epoch', mode: 'en-IN', train: '12302' }),
      JSON.stringify({ ...base, v: 1 }),
      JSON.stringify({ ...base, v: '2' }),
      JSON.stringify({ ...base, v: undefined }),
      JSON.stringify({ ...base, train: '12302' }),
      JSON.stringify({ ...base, extra: true }),
      JSON.stringify({ ...base, watch: { ...idWatch, train: '12302' } }),
      JSON.stringify({ ...base, watch: { ...phraseWatch, context: 'now serving' } }),
      JSON.stringify({ ...base, watch: { kind: 'context-id', cue: '47' } }),
      JSON.stringify({ ...base, watch: { ...idWatch, context: '47 now serving' } }),
      JSON.stringify({ ...base, watch: { ...idWatch, cue: '47' + '7'.repeat(12) } }),
      JSON.stringify({ ...base, mode: 'en-US' }),
      JSON.stringify(base).replace('"v":2', '"v":1,"\\u0076":2'),
      JSON.stringify(base).replace('"cue":"47"', '"cue":"74","cue":"47"'),
      JSON.stringify(base).padEnd(513, ' '),
      JSON.stringify({ ...base, watch: { kind: 'phrase', cue: 'अगला नंबर' } }).padEnd(505, ' '),
    ];
    expect(Buffer.byteLength(options.at(-1)!)).toBeGreaterThan(512);
    for (const raw of options) {
      const client = await gateway.connect(cookie);
      const closed = once(client.socket, 'close');
      client.socket.send(raw);
      client.socket.send(frame);
      expect(await closed).toEqual([1008, Buffer.from('error')]);
      expect(client.messages).toEqual([]); // No schema-proven epoch to echo.
    }
    expect(provider).not.toHaveBeenCalled();
  });

  test('accepts a schema-valid start at the exact UTF-8 limit', async () => {
    const { provider } = fixture();
    const gateway = await listen(provider);
    const client = await gateway.connect(await gateway.authorize());
    const watch: WatchInput = { kind: 'phrase', cue: 'अगला नंबर' };
    const wire = serializeWatchStart('epoch-1', 'hi-IN', watch)!;
    const padded = wire + ' '.repeat(MAX_CONTROL_BYTES - Buffer.byteLength(wire));
    expect(Buffer.byteLength(padded)).toBe(512);
    client.socket.send(padded);
    client.socket.send(frame);
    await vi.waitFor(() => expect(client.messages).toEqual([{ type: 'ready', v: 2, epoch: 'epoch-1' }]));
  });

  test('preflight measures the full serialized start, not characters or the watch alone', () => {
    const watch: WatchInput = { kind: 'context-id', cue: 'अ'.repeat(80), context: 'न'.repeat(80) };
    const startMessage = { type: 'start', v: 2, epoch: 'epoch-1', mode: 'hi-IN', watch };
    expect(JSON.stringify(startMessage).length).toBeLessThan(MAX_CONTROL_BYTES);
    expect(Buffer.byteLength(JSON.stringify(startMessage))).toBeGreaterThan(MAX_CONTROL_BYTES);
    expect(serializeWatchStart('epoch-1', 'hi-IN', watch)).toBeNull();
    const matchOnly: WatchInput = { kind: 'phrase', cue: 'अ'.repeat(80) + ' न'.repeat(37) };
    expect(Buffer.byteLength(JSON.stringify(matchOnly))).toBeLessThan(MAX_CONTROL_BYTES);
    const emptyEpoch = JSON.stringify({ ...startMessage, epoch: '', watch: matchOnly });
    const limitEpoch = 'x'.repeat(MAX_CONTROL_BYTES - Buffer.byteLength(emptyEpoch));
    expect(Buffer.byteLength(serializeWatchStart(limitEpoch, 'hi-IN', matchOnly)!)).toBe(MAX_CONTROL_BYTES);
    expect(serializeWatchStart(limitEpoch + 'x', 'hi-IN', matchOnly)).toBeNull();
    const valid: WatchInput = { kind: 'phrase', cue: 'अगला नंबर' };
    expect(serializeWatchStart('epoch-1', 'hi-IN', valid)).toBe(JSON.stringify({ ...startMessage, watch: valid }));
  });

  test('rejects a valid watch with an unconfigured mode before provider startup', async () => {
    const provider = vi.fn<StartProvider>();
    const gateway = await listen(provider, { modes: ['en-IN'] });
    const client = await gateway.connect(await gateway.authorize());
    const closed = once(client.socket, 'close');
    start(client.socket, 'epoch-1', idWatch, 'multi');
    client.socket.send(frame);
    await closed;
    expect(client.messages).toEqual([{ type: 'error', v: 2, epoch: 'epoch-1', code: 'unsupported-mode' }]);
    expect(provider).not.toHaveBeenCalled();
  });

  test('Phrase watch emits only exact timed evidence, with weak evidence for review', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const client = await gateway.connect(await gateway.authorize());
    start(client.socket, 'epoch-1', phraseWatch);
    client.socket.send(frame);
    await vi.waitFor(() => expect(client.messages).toEqual([{ type: 'ready', v: 2, epoch: 'epoch-1' }]));
    streams[0].push(result('epoch-1', 'confusable', 'session beginning'));
    streams[0].push(result('epoch-1', 'mention', 'they said session begins', 20));
    const weak = result('epoch-1', 'weak', 'session begins', 60);
    weak.tokens[1].confidence = null;
    streams[0].push(weak);
    streams[0].push(result('epoch-1', 'valid', 'Session begins', 80));
    await vi.waitFor(() => expect(client.messages).toEqual([
      { type: 'ready', v: 2, epoch: 'epoch-1' },
      { type: 'result', v: 2, epoch: 'epoch-1', decision: {
        status: 'review', reason: 'weak-watch-evidence', utterance: 'session begins', span: [60, 80],
      } },
      { type: 'result', v: 2, epoch: 'epoch-1', decision: {
        status: 'candidate', reason: 'exact-timed-watch', utterance: 'Session begins', span: [80, 100],
      } },
    ]));
  });

  test('ID watch ignores near misses, invalid/future finals, old epochs and split evidence', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const cookie = await gateway.authorize();
    const old = await gateway.connect(cookie);
    start(old.socket);
    old.socket.send(frame);
    await vi.waitFor(() => expect(old.messages[0]?.type).toBe('ready'));
    streams[0].push(result('epoch-1', 'context', 'now serving'));
    expect(await control(old.socket, 'pause')).toEqual([1000, Buffer.from('paused')]);
    expect(streams[0].signal.aborted).toBe(true);
    const current = await gateway.connect(cookie);
    start(current.socket, 'epoch-2');
    current.socket.send(frame);
    await vi.waitFor(() => expect(current.messages[0]?.type).toBe('ready'));
    const target = 'now serving 47';
    streams[0].push(result('epoch-1', 'late', target));
    streams[1].push(result('epoch-1', 'stale-in-new', target));
    streams[1].push(result('epoch-2', 'bare', '47'));
    streams[1].push(result('epoch-2', 'future', target, 110));
    streams[1].push(result('epoch-2', 'prefix', 'now serving 147', 10));
    streams[1].push(result('epoch-2', 'context', 'now serving', 40));
    streams[1].push(result('epoch-2', 'split', '47', 60));
    streams[1].push(EVIDENCE_GAP);
    const invalid = result('epoch-2', 'invalid', target, 70);
    invalid.tokens = [];
    streams[1].push(invalid);
    streams[1].push(result('epoch-2', 'valid', target, 70));
    await vi.waitFor(() => expect(current.messages).toEqual([
      { type: 'ready', v: 2, epoch: 'epoch-2' },
      { type: 'result', v: 2, epoch: 'epoch-2', decision: {
        status: 'candidate', reason: 'exact-timed-watch', utterance: target, span: [70, 100],
      } },
    ]));
    expect((await gateway.post('stop', { epoch: 'epoch-1' }, cookie)).status).toBe(204);
    expect(streams[1].signal.aborted).toBe(false);
    expect(await control(current.socket, 'stop', 'epoch-2')).toEqual([1000, Buffer.from('stopped')]);
    streams[1].push(result('epoch-2', 'after-stop', target, 100));
    expect(streams[1].signal.aborted).toBe(true);
    expect(current.messages).toHaveLength(2);
  });

  test.each(['pause', 'stop'] as const)('ignores stale WS %s without affecting the resumed watch', async type => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const cookie = await gateway.authorize();
    const old = await gateway.connect(cookie);
    start(old.socket);
    old.socket.send(frame);
    await vi.waitFor(() => expect(old.messages[0]?.type).toBe('ready'));
    await control(old.socket, 'pause');

    const current = await gateway.connect(cookie);
    start(current.socket, 'epoch-2');
    const stale = JSON.stringify({ type, v: 2, epoch: 'epoch-1' });
    current.socket.send(stale);
    current.socket.send(frame);
    await vi.waitFor(() => expect(current.messages).toEqual([{ type: 'ready', v: 2, epoch: 'epoch-2' }]));
    current.socket.send(stale);
    // FIFO WS ingress: the next pulled frame proves the stale control was handled.
    current.socket.send(frame);
    await vi.waitFor(() => expect(streams[1].pulled).toBe(2));
    streams[1].push(result('epoch-2', 'valid', 'now serving 47'));
    await vi.waitFor(() => expect(current.messages).toEqual([
      { type: 'ready', v: 2, epoch: 'epoch-2' },
      { type: 'result', v: 2, epoch: 'epoch-2', decision: {
        status: 'candidate', reason: 'exact-timed-watch', utterance: 'now serving 47', span: [0, 30],
      } },
    ]));
    expect(streams).toHaveLength(2);
    expect(streams[1].signal.aborted).toBe(false);
    expect(await control(current.socket, 'stop', 'epoch-2')).toEqual([1000, Buffer.from('stopped')]);
  });

  test('only a fresh epoch with the original canonical watch can resume across repeated rejections', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const cookie = await gateway.authorize();
    const old = await gateway.connect(cookie);
    start(old.socket);
    old.socket.send(frame);
    await vi.waitFor(() => expect(old.messages[0]?.type).toBe('ready'));
    await control(old.socket, 'pause');
    const changes: [string, WatchInput, string][] = [
      ['epoch-2', { ...idWatch, context: 'now boarding' }, 'en-IN'],
      ['epoch-3', { ...idWatch, context: 'now boarding' }, 'en-IN'],
      ['epoch-4', { ...idWatch, cue: '74' }, 'en-IN'],
      ['epoch-5', phraseWatch, 'en-IN'],
      ['epoch-6', idWatch, 'hi-IN'],
      ['epoch-1', idWatch, 'en-IN'],
    ];
    for (const [epoch, watch, mode] of changes) {
      const rejected = await gateway.connect(cookie);
      const closed = once(rejected.socket, 'close');
      start(rejected.socket, epoch, watch, mode);
      rejected.socket.send(frame);
      await closed;
      expect(rejected.messages).toEqual([{ type: 'error', v: 2, code: 'invalid-session', epoch }]);
      expect(streams).toHaveLength(1);
    }
    const current = await gateway.connect(cookie);
    start(current.socket, 'epoch-valid', { ...idWatch, cue: '४७', context: 'NOW SERVING' });
    current.socket.send(frame);
    await vi.waitFor(() => expect(current.messages).toEqual([{ type: 'ready', v: 2, epoch: 'epoch-valid' }]));
    expect(streams).toHaveLength(2);
  });

  test('does not treat a legacy pause command as a v2 replay pause', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const client = await gateway.connect(await gateway.authorize());
    start(client.socket);
    client.socket.send(frame);
    await vi.waitFor(() => expect(client.messages[0]?.type).toBe('ready'));
    const closed = once(client.socket, 'close');
    client.socket.send(JSON.stringify({ type: 'pause', epoch: 'epoch-1' }));
    expect(await closed).toEqual([1008, Buffer.from('error')]);
    expect(streams[0].signal.aborted).toBe(true);
    expect(client.messages.at(-1)).toEqual({ type: 'error', v: 2, epoch: 'epoch-1', code: 'invalid-control' });
  });

  test('refuses new AWS starts when the preview budget is exhausted', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider, { dailyStarts: 1 });
    const cookie = await gateway.authorize();
    const first = await gateway.connect(cookie);
    start(first.socket);
    first.socket.send(frame);
    await vi.waitFor(() => expect(first.messages[0]?.type).toBe('ready'));
    await control(first.socket, 'stop');
    streams[0].end();
    const second = await gateway.connect(cookie);
    const closed = once(second.socket, 'close');
    start(second.socket, 'epoch-2');
    second.socket.send(frame);
    await closed;
    expect(second.messages).toEqual([{ type: 'error', v: 2, epoch: 'epoch-2', code: 'provider-limit' }]);
    expect(streams).toHaveLength(1);
  });

  test('same-origin stop clears an already paused logical session; unplanned disconnect also clears', async () => {
    const { provider, streams } = fixture();
    const gateway = await listen(provider);
    const cookie = await gateway.authorize();
    const one = await gateway.connect(cookie);
    start(one.socket);
    one.socket.send(frame);
    await vi.waitFor(() => expect(one.messages[0]?.type).toBe('ready'));
    await control(one.socket, 'pause');
    streams[0].end();
    expect((await gateway.post('stop', { epoch: 'epoch-1' }, cookie, 'https://foreign.example')).status).toBe(403);
    expect((await gateway.post('stop', { epoch: 'epoch-1' }, cookie)).status).toBe(204);
    const two = await gateway.connect(cookie);
    start(two.socket, 'epoch-2', phraseWatch);
    two.socket.send(frame);
    await vi.waitFor(() => expect(two.messages[0]?.type).toBe('ready'));
    two.socket.terminate();
    await vi.waitFor(() => expect(streams[1].signal.aborted).toBe(true));
    const three = await gateway.connect(cookie);
    start(three.socket, 'epoch-3', { ...phraseWatch, cue: 'doors open' });
    three.socket.send(frame);
    await vi.waitFor(() => expect(three.messages[0]?.type).toBe('ready'));
  });
});

describe('AWS message boundary (no AWS calls)', () => {
  const word = { Type: 'pronunciation' as const, Content: 'serving', StartTime: 0, EndTime: 0.25 };
  const awsFinal = { ResultId: 'r', IsPartial: false, Alternatives: [{ Transcript: 'serving.', Items: [
    word, { Type: 'punctuation' as const, Content: '.' },
  ] }] };
  test('multi uses the supported request fields without a fixed language', () => {
    const frames = (async function* () {})();
    const request = awsRequest('multi', frames, new AbortController().signal);
    expect(request).toMatchObject({
      IdentifyMultipleLanguages: true, LanguageOptions: 'hi-IN,en-IN', MediaEncoding: 'pcm', MediaSampleRateHertz: 16000,
    });
    expect(request).not.toHaveProperty('LanguageCode');
    expect(request).not.toHaveProperty('IdentifyLanguage');
    expect(awsRequest('en-IN', frames, new AbortController().signal)).toMatchObject({ LanguageCode: 'en-IN' });
  });

  test('only explicit finals with timed evidence; missing confidence stays null', () => {
    expect(finalFromAws({ ...awsFinal, IsPartial: true }, 'test')).toBeNull();
    expect(finalFromAws({ ...awsFinal, IsPartial: undefined }, 'test')).toBeNull();
    expect(finalFromAws({ ...awsFinal, Alternatives: [{ Transcript: 'serving.', Items: [{ ...word, EndTime: undefined }] }] }, 'test')).toBeNull();
    expect(finalFromAws(awsFinal, 'test')).toEqual({
      id: 'r', epoch: 'test', text: 'serving.', startMs: 0, endMs: 250,
      tokens: [{ text: 'serving', startMs: 0, endMs: 250, confidence: null }],
    });
  });
});

test('HTTP health and live readiness are independent of provider calls', async () => {
  const provider = vi.fn<StartProvider>();
  for (const enabled of [false, true]) {
    const { origin } = await listen(provider, { previewCodes: enabled ? [code] : [] });
    expect((await fetch(origin + '/healthz')).status).toBe(204);
    expect((await fetch(origin + '/readyz')).status).toBe(enabled ? 204 : 503);
  }
  expect(provider).not.toHaveBeenCalled();
});

function startImportant(socket: WebSocket) {
  socket.send(JSON.stringify({ type: 'start', epoch: 'ai-1', v: 2, mode: 'en-IN', watch: { kind: 'important' } }));
}

test('AI mode requires a configured classifier before opening transcription', async () => {
  const { provider, streams } = fixture();
  const gateway = await listen(provider);
  const c = await gateway.connect(await gateway.authorize());
  startImportant(c.socket);
  await vi.waitFor(() => expect(c.messages).toContainEqual(expect.objectContaining({ code: 'ai-unavailable' })));
  expect(streams).toHaveLength(0);
});

test('AI checks final speech once and forwards only important original text and timing', async () => {
  const { provider, streams } = fixture();
  const classify = vi.fn(async (text: string) => text.includes('delayed'));
  const gateway = await listen(provider, { classify });
  const c = await gateway.connect(await gateway.authorize());
  startImportant(c.socket);
  c.socket.send(frame);
  await vi.waitFor(() => expect(c.messages[0]?.type).toBe('ready'));
  const stream = streams[0];
  stream.push(result('other', 'stale', 'Flight delayed'));
  stream.push(result(stream.epoch, 'one', 'Good morning'));
  stream.push(result(stream.epoch, 'two', 'Flight delayed', 30));
  stream.push(result(stream.epoch, 'two', 'Flight delayed', 30));
  await vi.waitFor(() => expect(c.messages).toHaveLength(2));
  expect(classify).toHaveBeenCalledTimes(2);
  expect(c.messages[1].decision).toEqual({ status: 'candidate', reason: 'ai-important', utterance: 'Flight delayed', span: [30, 50] });
  expect(JSON.stringify(c.messages)).not.toContain('Good morning');
  await control(c.socket, 'stop', stream.epoch);
});

test('stopping an AI session aborts outstanding classification', async () => {
  const { provider, streams } = fixture();
  let pending: AbortSignal | undefined;
  const gateway = await listen(provider, { classify: (_, signal) => new Promise(resolve => {
    pending = signal;
    signal.addEventListener('abort', () => resolve(true));
  }) });
  const c = await gateway.connect(await gateway.authorize());
  startImportant(c.socket);
  c.socket.send(frame);
  await vi.waitFor(() => expect(c.messages[0]?.type).toBe('ready'));
  streams[0].push(result('ai-1', 'one', 'Final call'));
  await vi.waitFor(() => expect(pending).toBeDefined());
  await control(c.socket, 'stop', 'ai-1');
  expect(pending?.aborted).toBe(true);
  expect(c.messages).toHaveLength(1);
});

test('failed inference stops the session without leaking provider errors or speech', async () => {
  const { provider, streams } = fixture();
  const gateway = await listen(provider, { classify: async () => { throw new Error('private-inference-error'); } });
  const c = await gateway.connect(await gateway.authorize());
  startImportant(c.socket);
  c.socket.send(frame);
  await vi.waitFor(() => expect(c.messages[0]?.type).toBe('ready'));
  streams[0].push(result('ai-1', 'one', 'private text'));
  await vi.waitFor(() => expect(c.messages[1]?.code).toBe('ai-unavailable'));
  expect(JSON.stringify(c.messages)).not.toContain('private');
  expect(streams[0].signal.aborted).toBe(true);
});
