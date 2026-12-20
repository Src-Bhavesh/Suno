import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { createWatchMatcher } from '../src/domain/watch';
import { parseWatch } from '../src/domain/watch-profile';
import { serializeWatchStart, type FinalResult, type Mode, type WatchDecision, type WatchStartMessage, type WatchClientMessage }
  from '../src/shared/protocol';

type MicFixture = {
  denied: boolean;
  active: number;
  stopped: number;
  requested: number;
  blocked: boolean;
  releasePermission: () => void;
  changeDevice: (state: 'muted' | 'ended' | 'suspended') => void;
  deliver: (messages: unknown[], index?: number) => void;
  blockPlayback: boolean;
  played: string[];
  revoked: string[];
  blobs: Map<string, Blob>;
  emit: (firstSample?: number, tone?: number) => void;
  gap: () => void;
  background: () => void;
};

type Open = { socket: WebSocketRoute; epoch: string; start?: WatchStartMessage; frames: number; paused: boolean; stopped: boolean };
const candidate = (start = 5, end = 150, utterance = 'Now serving 47'): WatchDecision => ({
  status: 'candidate', reason: 'exact-timed-watch', span: [start, end], utterance,
});
const review = (start = 1, end = 40): WatchDecision => ({
  status: 'review', reason: 'weak-watch-evidence', span: [start, end], utterance: 'Now serving 47',
});
function scriptedFinal(epoch: string, id: string, text: string, startMs: number): FinalResult {
  const tokens = text.split(' ').map((text, index) => ({
    text, startMs: startMs + index * 5, endMs: startMs + index * 5 + 4, confidence: 0.99,
  }));
  return { epoch, id, text, tokens, startMs, endMs: tokens.at(-1)!.endMs };
}
const noRail = /\brail\b|train|station|platform|ट्रेन|प्लेटफ़ॉर्म|स्टेशन/iu;

async function fixture(page: Page, modes: Mode[] = ['hi-IN', 'en-IN'], ai = false) {
  await page.route('**/suno-modes.json', route => route.fulfill({ json: { modes, ai } }));
  await page.route('**/api/suno/authorize', route => route.fulfill({ status: 204 }));
  await page.route('**/api/suno/stop', route => route.fulfill({ status: 204 }));
  const opened: Open[] = [];
  await page.routeWebSocket('**/api/suno/listen', socket => {
    const item: Open = { socket, epoch: '', frames: 0, paused: false, stopped: false };
    opened.push(item);
    socket.onMessage(message => {
      if (typeof message !== 'string') { if (message.length === 3200) item.frames++; return; }
      const command = JSON.parse(message) as WatchClientMessage;
      if (command.type === 'start') { item.epoch = command.epoch; item.start = command; }
      if (command.type === 'pause' && command.v === 2 && command.epoch === item.epoch) item.paused = true;
      if (command.type === 'stop' && command.v === 2 && command.epoch === item.epoch) {
        item.stopped = true;
        void socket.close({ code: 1000, reason: 'stopped' });
      }
    });
  });
  await page.addInitScript(() => {
    let emit: MessagePort['onmessage'] = null;
    let next = 0;
    let release: (() => void) | undefined;
    let track: { readyState: string; muted: boolean } | undefined;
    let ctx: { state: string } | undefined;
    const rememberContext = (context: { state: string }) => { ctx = context; };
    const handlers: EventListener[] = [];
    const listen = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (type === 'message' && this instanceof WebSocket && typeof listener === 'function') handlers.push(listener);
      return listen.call(this, type, listener, options);
    };
    const mic: MicFixture = {
      denied: false, active: 0, stopped: 0, requested: 0, blocked: false, blockPlayback: false,
      played: [], revoked: [], blobs: new Map(),
      releasePermission() { release?.(); },
      changeDevice(state) {
        if (state === 'muted' && track) track.muted = true;
        if (state === 'ended' && track) track.readyState = 'ended';
        if (state === 'suspended' && ctx) ctx.state = 'suspended';
      },
      deliver(messages, index = handlers.length - 1) {
        for (const message of messages) handlers[index](new MessageEvent('message', { data: JSON.stringify(message) }));
      },
      emit(first = next, tone = 0.35) {
        next = first + 1600;
        emit?.call({} as MessagePort, new MessageEvent('message', {
          data: { firstSample: first, pcm: new Int16Array(1600).fill(Math.floor(tone * 32767)), rms: tone },
        }));
      },
      gap() { emit?.call({} as MessagePort, new MessageEvent('message', { data: { type: 'interrupted' } })); },
      background() {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      },
    };
    Object.defineProperty(window, 'sunoFixture', { value: mic });
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob instanceof Blob) mic.blobs.set(url, blob);
      return url;
    };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { mic.revoked.push(url); mic.blobs.delete(url); revoke(url); };
    const play = HTMLAudioElement.prototype.play;
    HTMLAudioElement.prototype.play = function () {
      mic.played.push(this.src);
      if (mic.blockPlayback) return Promise.reject(new DOMException('gesture required', 'NotAllowedError'));
      return play.call(this);
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      mic.requested++;
      if (mic.blocked) await new Promise<void>(resolve => { release = resolve; });
      if (mic.denied) throw new DOMException('test refusal', 'NotAllowedError');
      const device = Object.assign(new EventTarget(), {
        stop() { if (mic.active) { mic.active--; mic.stopped++; } }, muted: false, readyState: 'live',
      });
      track = device;
      mic.active++;
      return { getTracks: () => [device], getAudioTracks: () => [device] };
    } });
    const node = () => ({ connect(target: unknown) { return target; }, disconnect() {} });
    Object.defineProperty(window, 'AudioContext', { value: class extends EventTarget {
      state = 'running';
      destination = {};
      audioWorklet = { addModule: async () => {} };
      constructor() { super(); rememberContext(this); }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
      createMediaStreamSource() { return node(); }
    } });
    Object.defineProperty(window, 'AudioWorkletNode', { value: class {
      connect() {}
      disconnect() {}
      port = { set onmessage(fn: MessagePort['onmessage']) { emit = fn; }, close() {} };
      constructor() { next = 0; }
    } });
  });
  await page.goto('/');
  return opened;
}
const mic = (page: Page, action: (fixture: MicFixture) => void) =>
  page.evaluate(action.toString().replace(/^/, '(').concat(')(window.sunoFixture)'));
async function setUp(page: Page, cue = '47', context = 'now serving') {
  await page.getByRole('radio', { name: 'ID + context' }).check();
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill(cue);
  await page.getByRole('textbox', { name: 'Context words' }).fill(context);
  await page.getByLabel('Private preview code', { exact: true }).fill('browser-fixture-not-a-credential');
}
async function start(page: Page, opened: Open[], index = 0, setup = true) {
  if (!index) {
    if (setup) await setUp(page);
    await page.getByRole('button', { name: 'Start listening' }).click();
  }
  await ready(page, opened, index);
}
async function ready(page: Page, opened: Open[], index: number) {
  await expect.poll(() => opened[index]?.epoch).toBeTruthy();
  await expect(page.getByRole('status').first()).toHaveText('Connecting');
  const retained = await confirmed(page).count();
  await page.evaluate(({ epoch, decision }) => {
    (window as unknown as { sunoFixture: MicFixture }).sunoFixture.deliver([{ type: 'result', v: 2, epoch, decision }]);
  }, { epoch: opened[index].epoch, decision: candidate() });
  await expect(confirmed(page)).toHaveCount(retained);
  await expect.poll(async () => {
    if (!opened[index].frames) await mic(page, f => { f.emit(); f.emit(); });
    return opened[index].frames;
  }).toBeGreaterThanOrEqual(2);
  opened[index].socket.send(JSON.stringify({ type: 'ready', v: 1, epoch: opened[index].epoch }));
  await expect(page.getByRole('status').first()).toHaveText('Connecting');
  opened[index].socket.send(JSON.stringify({ type: 'ready', v: 2, epoch: opened[index].epoch }));
  await expect(page.getByRole('status').first()).toHaveText('Listening');
}
function result(opened: Open, decision: WatchDecision, epoch = opened.epoch) {
  opened.socket.send(JSON.stringify({ type: 'result', v: 2, epoch, decision }));
}
const confirmed = (page: Page) => page.locator('article.confirmed');

test('queue example is only input text; empty/short context and letter-only ID do not begin capture', async ({ page }) => {
  const opened = await fixture(page);
  await expect(page).toHaveTitle('SUNO | Cue listener');
  await expect(page.getByRole('heading', { name: 'What are you listening for?' })).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(2);
  await expect(page.getByRole('radio', { name: 'Phrase', exact: true })).toBeChecked();
  await expect(page.getByRole('main')).not.toContainText(noRail);
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'ID + context' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: 'Context words' })).toHaveValue('now serving');
  await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue('47');
  const go = page.getByRole('button', { name: 'Start listening' });
  for (const [cue, context] of [['47', ''], ['47', 'serving'], ['B', 'now serving'], ['47', '!!!']]) {
    await setUp(page, cue, context);
    await expect(go).toBeDisabled();
    await page.getByRole('textbox', { name: 'Context words' }).press('Enter');
  }
  expect(opened).toHaveLength(0);
  expect(await page.evaluate('window.sunoFixture.requested')).toBe(0);
  await setUp(page, '४७');
  await start(page, opened, 0, false);
  expect(opened[0].start).toEqual({ type: 'start', v: 2, epoch: opened[0].epoch, mode: 'en-IN',
    watch: { kind: 'context-id', cue: '४७', context: 'now serving' } });
  await expect(page.getByRole('main')).not.toContainText(noRail);
  await expect(page.getByRole('heading', { name: '४७' })).toBeVisible();
});

test('same UI starts a second use case with one exact phrase and no venue selector', async ({ page }) => {
  const opened = await fixture(page);
  await page.getByRole('button', { name: 'Airport' }).click();
  await expect(page.getByRole('textbox', { name: 'Phrase', exact: true })).toHaveValue('Group B now boarding');
  await expect(page.getByText('Group B now boarding', { exact: true })).toBeVisible();
  await page.getByLabel('Private preview code').fill('browser-fixture-not-a-credential');
  await start(page, opened, 0, false);
  expect(opened[0].start?.watch).toEqual({ kind: 'phrase', cue: 'Group B now boarding' });
  const item = opened[0];
  const matcher = createWatchMatcher(parseWatch(item.start!.watch, item.start!.mode)!, item.epoch);
  const nearMiss = matcher.accept(scriptedFinal(item.epoch, 'near', 'Group D now boarding', 0));
  expect(nearMiss.status).toBe('silence');
  result(item, nearMiss);
  const match = matcher.accept(scriptedFinal(item.epoch, 'exact', 'Group B now boarding', 50));
  expect(match.status).toBe('candidate');
  result(item, match);
  await expect(confirmed(page)).toHaveCount(1);
  await expect(confirmed(page)).toContainText('Group B now boarding');
  await expect(page.getByText('Group D now boarding', { exact: true })).toHaveCount(0);
  await expect(confirmed(page).getByRole('heading', { name: 'Heard your cue' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(noRail);
  if (process.env.SUNO_SCREENSHOTS) await page.screenshot({ path: process.env.SUNO_SCREENSHOTS + '/desktop-confirmed.png' });
});

test('unsupported secure-context APIs fail closed before permission', async ({ page }) => {
  const opened = await fixture(page);
  await page.evaluate(() => {
    Object.defineProperty(window, 'isSecureContext', { value: false });
    Object.defineProperty(window.crypto, 'randomUUID', { value: undefined });
  });
  await setUp(page);
  const start = page.getByRole('button', { name: 'Start listening' });
  await start.click();
  await expect(page.getByRole('status').first()).toHaveText('Microphone unavailable here');
  await expect(start).toBeFocused();
  expect(opened).toHaveLength(0);
  expect(await page.evaluate('window.sunoFixture.requested')).toBe(0);
});

test('denied permission reports the next step without a socket', async ({ page }) => {
  const opened = await fixture(page);
  await mic(page, f => { f.denied = true; });
  await setUp(page);
  await page.getByRole('button', { name: 'Start listening' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Microphone permission denied');
  expect(opened).toHaveLength(0);
});

test('listens only after ready, reflects PCM and confirms a replay-backed alert once', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  const meter = page.getByRole('meter', { name: 'Microphone level' });
  await expect(meter).toHaveAttribute('aria-valuenow', '35');
  await mic(page, f => f.emit(undefined, 0));
  await expect(meter).toHaveAttribute('aria-valuenow', '0');
  const o = opened[0];
  result(o, candidate(), 'stale-epoch');
  await expect(confirmed(page)).toHaveCount(0);
  result(o, candidate());
  await expect(confirmed(page)).toBeVisible();
  await expect(confirmed(page).locator('blockquote')).toHaveText('Now serving 47');
  await expect(confirmed(page).locator('time')).toHaveAttribute('datetime', /T.*Z$/u);
  result(o, candidate());
  result(o, review());
  await expect(page.getByText('Some of the matching words were unclear.')).toBeVisible();
  await expect(confirmed(page)).toHaveCount(1);
});

test('near matches and missing evidence stay silent; a new mention can confirm after 30 sampled seconds', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  const item = opened[0];
  const profile = parseWatch(item.start!.watch, item.start!.mode)!;
  const matcher = createWatchMatcher(profile, item.epoch);
  for (const [i, text] of ['Now serving 147', 'Now serving 470000', 'Counter 47 is closed', 'Now serving 74'].entries()) {
    const decision = matcher.accept(scriptedFinal(item.epoch, String(i), text, i * 45));
    expect(decision.status).toBe('silence');
    result(item, decision);
  }
  result(item, candidate(210, 280));
  result(item, review(210, 280));
  await expect(page.getByRole('article')).toHaveCount(0);
  await mic(page, f => f.emit());
  await expect.poll(() => item.frames).toBe(3);
  result(item, candidate(210, 280));
  await expect(confirmed(page)).toHaveCount(1);
  result(item, candidate(251, 290));
  await expect(confirmed(page)).toHaveCount(1);
  for (let i = 0; i < 7; i++) {
    await mic(page, f => { for (let j = 0; j < 45; j++) f.emit(); });
    await expect.poll(() => item.frames).toBe(3 + (i + 1) * 45);
  }
  result(item, candidate(210, 280)); // stale duplicate, outside the ring
  result(item, candidate(30_209, 30_300)); // 29,999 ms since the last verified mention
  result(item, candidate(31_000, 31_100));
  await expect(confirmed(page)).toHaveCount(2);
  const timestamps = await confirmed(page).locator('time').evaluateAll(nodes => nodes.map(node => Date.parse(node.getAttribute('datetime')!)));
  expect(timestamps[0] - timestamps[1]).toBe(30_790);
  await expect(page.getByRole('log').locator('li')).toHaveCount(2);
});

test('a Blob failure does not consume a match or emit even a review card', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = blob => {
      URL.createObjectURL = create;
      if (blob instanceof Blob) throw new TypeError('fixture refused this clip');
      return create(blob);
    };
  });
  result(opened[0], candidate());
  await expect(page.getByRole('article')).toHaveCount(0);
  result(opened[0], candidate());
  await expect(confirmed(page)).toHaveCount(1);
  result(opened[0], review());
  await expect(page.getByRole('heading', { name: 'Check the original' })).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: 'Check the original' }).getByRole('button', { name: 'Replay original' })).toBeVisible();
  await expect(page.getByRole('log').locator('li')).toHaveCount(1);
});

test('replay stops capture, waits for matching pause ack, and resumes explicitly without duplicate alert', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  const first = opened[0];
  result(first, candidate());
  await page.getByRole('button', { name: 'Replay original' }).click();
  await expect.poll(() => first.paused).toBeTruthy();
  expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
  expect(await page.evaluate('window.sunoFixture.played')).toEqual([]);
  await expect(page.getByRole('button', { name: 'Resume listening' })).toHaveCount(0);
  result(first, candidate(5, 150, 'Now serving 74'));
  await first.socket.close({ code: 1000, reason: 'paused' });
  await expect(page.getByRole('button', { name: 'Resume listening' })).toBeVisible();
  const [replayUrl] = await page.evaluate('window.sunoFixture.played') as string[];
  expect(replayUrl).toMatch(/^blob:/);
  const header = await page.evaluate(async url => {
    const fixture = (window as unknown as { sunoFixture: MicFixture }).sunoFixture;
    const buffer = await fixture.blobs.get(url)!.arrayBuffer();
    const view = new DataView(buffer);
    return {
      riff: new TextDecoder().decode(buffer.slice(0, 4)),
      rate: view.getUint32(24, true), sample: view.getInt16(44, true), bytes: view.getUint32(40, true),
    };
  }, replayUrl);
  expect(header).toEqual({ riff: 'RIFF', rate: 16_000, sample: 11_468, bytes: 6_400 });
  expect(opened).toHaveLength(1);
  await page.getByRole('button', { name: 'Resume listening' }).click();
  await start(page, opened, 1);
  expect(opened[1].epoch).not.toBe(first.epoch);
  result(opened[1], candidate(5, 150, 'Now serving 74'), first.epoch);
  result(opened[1], candidate());
  result(opened[1], review());
  expect(opened[1].start?.watch).toEqual(first.start?.watch);
  expect(opened[1].start?.mode).toBe(first.start?.mode);
  await expect(page.getByText('Some of the matching words were unclear.')).toBeVisible();
  await expect(confirmed(page)).toHaveCount(1);
  await expect(page.getByText('Now serving 74', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop listening' }).click();
  expect(await page.evaluate('window.sunoFixture.revoked')).toContain(replayUrl);
  await expect(confirmed(page)).toHaveCount(0);
});

for (const reason of ['stop', 'background', 'gap', 'index', 'unexpected close'] as const) {
  test(`${reason} invalidates capture and rejects late results`, async ({ page }) => {
    const opened = await fixture(page);
    await start(page, opened);
    result(opened[0], candidate());
    await expect(confirmed(page)).toBeVisible();
    if (reason === 'stop') await page.getByRole('button', { name: 'Stop listening' }).click();
    else if (reason === 'background') await mic(page, f => f.background());
    else if (reason === 'gap') await mic(page, f => f.gap());
    else if (reason === 'index') await mic(page, f => f.emit(4810));
    else await opened[0].socket.close({ code: 1000, reason: 'paused' });
    await expect.poll(() => page.evaluate('window.sunoFixture.active')).toBe(0);
    await expect(confirmed(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Resume listening' })).toHaveCount(0);
  });
}

test('320px Hindi fits, keyboard navigation works, and no motion is required', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixture(page, ['hi-IN']);
  await expect(page.getByRole('combobox')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'हिन्दी' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.getByRole('heading', { name: 'आप क्या सुनना चाहते हैं?' })).toBeVisible();
  await expect(page.getByRole('combobox').locator('option')).toHaveText(['हिन्दी']);
  await expect(page.getByRole('main')).not.toContainText(noRail);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  if (process.env.SUNO_SCREENSHOTS) await page.screenshot({ path: process.env.SUNO_SCREENSHOTS + '/mobile-hi.png', fullPage: true });
});

test('the wall-clock cap also stops an acknowledged replay pause', async ({ page }) => {
  const opened = await fixture(page);
  await page.clock.install();
  await start(page, opened);
  result(opened[0], candidate());
  await page.getByRole('button', { name: 'Replay original' }).click();
  await expect.poll(() => opened[0].paused).toBe(true);
  await opened[0].socket.close({ code: 1000, reason: 'paused' });
  await expect(page.getByRole('button', { name: 'Resume listening' })).toBeVisible();
  const request = page.waitForRequest(req => req.url().endsWith('/api/suno/stop') && req.method() === 'POST');
  await page.clock.fastForward(600_000);
  expect((await request).postDataJSON()).toEqual({ epoch: opened[0].epoch });
  await expect(page.getByRole('status').first()).toHaveText('Time limit reached');
  await expect(confirmed(page)).toHaveCount(0);
});

test('six replay-backed reviews retain five clips and release the oldest', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  for (let i = 0; i < 6; i++) result(opened[0], review(i * 20 + 1, i * 20 + 19));
  await expect(page.getByRole('article')).toHaveCount(5);
  expect(await page.evaluate('window.sunoFixture.revoked.length')).toBe(1);
  await expect(confirmed(page)).toHaveCount(0);
  await expect(page.getByRole('log').locator('li')).toHaveCount(0);
  if (process.env.SUNO_SCREENSHOTS) await page.screenshot({ path: process.env.SUNO_SCREENSHOTS + '/desktop-listening.png', fullPage: true });
});

test('actual CLI serves only the built shell and disables capture without media or socket access', async ({ page, request }) => {
  await page.addInitScript(() => {
    const calls = { mic: 0, socket: 0 };
    Object.defineProperty(window, 'sunoAccessProbe', { value: calls });
    if (navigator.mediaDevices) {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => {
        calls.mic++;
        return Promise.reject(new Error('unexpected microphone request'));
      } });
    }
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        calls.socket++;
        super(url, protocols);
      }
    };
  });
  await page.goto('/');
  await expect(page).toHaveTitle('SUNO | Cue listener');
  await expect(page.getByRole('heading', { name: 'What are you listening for?' })).toBeVisible();
  await expect(page.getByRole('status').first()).toHaveText('Live listening unavailable');
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Context words' }).press('Enter');
  expect(await page.evaluate('window.sunoAccessProbe')).toEqual({ mic: 0, socket: 0 });
  expect((await request.post('/api/suno/authorize', { data: { code: 'test-fixture-not-a-secret' } })).status()).toBe(503);
  expect(await (await request.get('/suno-modes.json')).json()).toEqual({ modes: [] });
  expect((await request.get('/mic-worklet.js')).headers()['content-type']).toContain('javascript');
  for (const path of ['/package.json', '/assets/%2e%2e%2fpackage.json', '/%2eenv', '/src/server/index.ts', '/api/suno/unknown', '/rail', '/train', '/station']) {
    expect((await request.get(path)).status()).toBe(404);
  }
});

for (const digits of ['123029', '१२३०२९']) {
  test(`six-digit ID ${digits} is not rewritten by typing or pasting`, async ({ page, context }) => {
    const opened = await fixture(page);
    await setUp(page, '');
    const field = page.getByRole('textbox', { name: 'ID', exact: true });
    await field.pressSequentially(digits);
    await expect(field).toHaveValue(digits);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(value => navigator.clipboard.writeText(value), digits);
    await field.fill('');
    await field.press('ControlOrMeta+v');
    await expect(field).toHaveValue(digits);
    await start(page, opened, 0, false);
    expect(opened[0].start?.watch).toMatchObject({ cue: digits });
  });
}

test('oversize UTF-8 start is rejected before authorization and permission without truncation', async ({ page }) => {
  const opened = await fixture(page);
  let grants = 0;
  page.on('request', request => { if (request.url().endsWith('/api/suno/authorize')) grants++; });
  const cue = '　'.repeat(68) + '１'.repeat(12); // Valid ID with fullwidth digits and Unicode padding.
  const context = 'आ'.repeat(39) + ' ' + 'अ'.repeat(40);
  const input = { kind: 'context-id', cue, context } as const;
  const epoch = 'f'.repeat(36);
  expect(parseWatch(input, 'en-IN')).not.toBeNull();
  expect(serializeWatchStart(epoch, 'en-IN', input)).toBeNull();
  await setUp(page, cue, context);
  await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue(cue);
  const field = page.getByRole('textbox', { name: 'Context words' });
  await expect(field).toHaveValue(context);
  await expect(page.getByText(/This cue is too long to send\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeDisabled();
  await field.press('Enter');
  expect(grants).toBe(0);
  expect(opened).toHaveLength(0);
  expect(await page.evaluate('window.sunoFixture.requested')).toBe(0);
});

for (const reason of ['muted', 'ended', 'suspended'] as const) {
  for (const queued of ['result', 'pcm'] as const) {
    test(`rejects queued ${queued} as soon as the device is ${reason}`, async ({ page }) => {
      const opened = await fixture(page);
      await start(page, opened);
      const item = opened[0];
      const before = item.frames;
      await page.evaluate(({ reason, queued, epoch, decision }) => {
        const fixture = (window as unknown as { sunoFixture: MicFixture }).sunoFixture;
        fixture.changeDevice(reason);
        if (queued === 'pcm') fixture.emit();
        else fixture.deliver([{ type: 'result', v: 2, epoch, decision }]);
      }, { reason, queued, epoch: item.epoch, decision: candidate() });
      const expected = reason === 'muted' ? 'Microphone muted'
        : reason === 'ended' ? 'Microphone disconnected' : 'Microphone input interrupted';
      await expect(page.getByRole('status').first()).toHaveText(expected, { timeout: 650 });
      expect(item.frames).toBe(before);
      expect(await page.evaluate('window.sunoFixture.blobs.size')).toBe(0);
      expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
    });
  }
}

test('320px scrolled feed retains the compact listening and time bar', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const opened = await fixture(page);
  await start(page, opened);
  for (let i = 0; i < 5; i++) result(opened[0], review(i * 20 + 1, i * 20 + 19));
  await expect(page.getByRole('article')).toHaveCount(5);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(500);
  const status = await page.locator('p.phase').boundingBox();
  const time = await page.locator('p.time').boundingBox();
  expect(status?.y).toBeGreaterThanOrEqual(0);
  expect(status!.y + status!.height).toBeLessThan(100);
  expect(time?.y).toBeGreaterThanOrEqual(0);
  expect(time!.y + time!.height).toBeLessThan(100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('announces only confirmed, value-free additions and keeps previous notice language on interface switch', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  const item = opened[0];
  await page.evaluate(({ epoch, decision }) => {
    const fixture = (window as unknown as { sunoFixture: MicFixture }).sunoFixture;
    fixture.deliver([
      { type: 'result', epoch, decision },
      { type: 'result', v: 2, epoch: 'old', decision },
      { type: 'result', v: 2, epoch, decision: { ...decision, event: { kind: 'foreign', value: '123' } } },
    ]);
  }, { epoch: item.epoch, decision: candidate() });
  await expect(confirmed(page)).toHaveCount(0);
  result(item, candidate());
  const log = page.getByRole('log').locator('li');
  await expect(log).toHaveText(['Heard your cue. Open the alert cards for details.']);
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  result(item, candidate());
  result(item, review());
  await expect(page.getByText('मिलते-जुलते कुछ शब्द साफ़ नहीं थे।')).toBeVisible();
  await expect(log).toHaveCount(1);
  await expect(log.first()).toHaveAttribute('lang', 'en');
  for (let i = 0; i < 7; i++) {
    await mic(page, f => { for (let j = 0; j < 45; j++) f.emit(); });
    await expect.poll(() => item.frames).toBe(2 + (i + 1) * 45);
  }
  result(item, candidate(31_000, 31_200));
  await expect(log).toHaveText(['Heard your cue. Open the alert cards for details.', 'आपका संकेत सुनाई दिया। जानकारी के लिए अलर्ट कार्ड खोलें।']);
  await expect(log.nth(1)).toHaveAttribute('lang', 'hi');
  await expect(page.getByRole('log')).not.toContainText(/\d|now serving/iu);
});

test('deliberate keyboard Start, Resume and Stop move focus to the current controls', async ({ page }) => {
  const opened = await fixture(page);
  await setUp(page); // Filling the authorization field leaves the keyboard in the form.
  await page.keyboard.press('Enter');
  const stop = page.getByRole('button', { name: 'Stop listening' });
  await expect(stop).toBeFocused();
  await ready(page, opened, 0);
  result(opened[0], candidate());
  const replay = confirmed(page).getByRole('button', { name: 'Replay original' });
  await expect(replay).toBeVisible();
  await expect(stop).toBeFocused(); // Unsolicited results do not move focus.
  await page.keyboard.press('Shift+Tab');
  await expect(replay).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => opened[0].paused).toBe(true);
  await opened[0].socket.close({ code: 1000, reason: 'paused' });
  const resume = page.getByRole('button', { name: 'Resume listening' });
  await expect(resume).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(resume).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(stop).toBeFocused();
  await ready(page, opened, 1);
  await page.keyboard.press('Enter');
  const setup = page.getByRole('heading', { name: 'What are you listening for?' });
  await expect(setup).toBeFocused();
  await expect(page.getByRole('status').first()).toHaveText('Listening stopped');
  await expect(page.getByRole('article')).toHaveCount(0);
});

test('keyboard replay keeps pending focus and announces a playback retry', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  await mic(page, f => { f.blockPlayback = true; });
  result(opened[0], candidate());
  const replay = confirmed(page).getByRole('button', { name: 'Replay original' });
  await replay.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => opened[0].paused).toBe(true);
  await expect(replay).toBeFocused();
  await expect(replay).toHaveAttribute('aria-disabled', 'true');
  await opened[0].socket.close({ code: 1000, reason: 'paused' });
  await expect(page.getByRole('status').first()).toContainText('Tap Replay original to try again.');
  await page.getByRole('button', { name: 'Resume listening' }).focus();
  await page.keyboard.press('Enter');
  await start(page, opened, 1);
  await page.getByRole('button', { name: 'Stop listening' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').first()).toHaveText('Listening stopped');
  expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
});

for (const action of ['stop', 'pagehide'] as const) {
  test(`late microphone permission result after ${action} is stopped before any socket`, async ({ page }) => {
    const opened = await fixture(page);
    await mic(page, f => { f.blocked = true; });
    await setUp(page);
    await page.getByRole('button', { name: 'Start listening' }).click();
    await expect.poll(() => page.evaluate('window.sunoFixture.requested')).toBe(1);
    if (action === 'stop') await page.getByRole('button', { name: 'Stop listening' }).click();
    else await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await mic(page, f => f.releasePermission());
    await expect(page.getByRole('status').first()).toHaveText(action === 'stop' ? 'Listening stopped' : 'Tab left the foreground');
    await expect.poll(() => page.evaluate('window.sunoFixture.stopped')).toBe(1);
    expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
    expect(opened).toHaveLength(0);
  });
}

for (const ready of [false, true]) {
  test(`provider failure ${ready ? 'after' : 'before'} Ready returns operator guidance and clears capture`, async ({ page }) => {
    const opened = await fixture(page);
    if (ready) await start(page, opened);
    else {
      await setUp(page);
      await page.getByRole('button', { name: 'Start listening' }).click();
      await expect.poll(() => opened[0]?.epoch).toBeTruthy();
      await expect(page.getByRole('status').first()).toHaveText('Connecting');
    }
    opened[0].socket.send(JSON.stringify({ type: 'error', v: 2, epoch: opened[0].epoch, code: 'provider-unavailable' }));
    await expect(page.getByRole('status').first()).toHaveText('Transcription unavailable');
    expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
    await expect(page.getByRole('button', { name: 'Resume listening' })).toHaveCount(0);
  });
}

test('Stop while waiting for pause prevents late candidates and an eventual paused ack from replaying', async ({ page }) => {
  const opened = await fixture(page);
  await start(page, opened);
  const item = opened[0];
  result(item, candidate());
  await page.getByRole('button', { name: 'Replay original' }).click();
  await expect.poll(() => item.paused).toBe(true);
  await page.getByRole('button', { name: 'Stop listening' }).click();
  await page.evaluate(message => {
    (window as unknown as { sunoFixture: MicFixture }).sunoFixture.deliver([message], 0);
  }, { type: 'result', v: 2, epoch: item.epoch, decision: candidate(5, 150, 'Now serving 74') });
  await item.socket.close({ code: 1000, reason: 'paused' });
  await expect(page.getByRole('status').first()).toHaveText('Listening stopped');
  await expect(page.getByRole('button', { name: 'Resume listening' })).toHaveCount(0);
  expect(await page.evaluate('window.sunoFixture.played')).toEqual([]);
  expect(await page.evaluate('window.sunoFixture.blobs.size')).toBe(0);
});

test('local practice compares phrases and contextual IDs at mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto('/');
  const check = page.getByRole('button', { name: 'Test cue' });
  await check.click();
  await expect(page.getByText('Cue matched in the sample.')).toBeVisible();
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await check.click();
  await expect(page.getByText('Cue matched in the sample.')).toBeVisible();
  await page.getByLabel('Sample announcement').fill('Now serving 74');
  await check.click();
  await expect(page.getByText(/No exact match/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('live users can practice without authorization, microphone or socket', async ({ page }) => {
  const opened = await fixture(page);
  await page.getByRole('button', { name: 'Airport' }).click();
  await page.getByRole('button', { name: 'Try text practice' }).click();
  await page.getByLabel('Sample announcement').press('Enter');
  await expect(page.getByText('Cue matched in the sample.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to live setup' }).click();
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeDisabled();
  expect(opened).toHaveLength(0);
  expect(await page.evaluate('window.sunoFixture.requested')).toBe(0);
});

test('malformed settings fall back to practice and retry preserves the cue', async ({ page }) => {
  let calls = 0;
  await page.route('**/suno-modes.json', route => route.fulfill({
    json: { modes: ++calls === 1 ? ['unknown'] : ['en-IN'] },
  }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await page.locator('#cue').fill('92');
  await page.getByRole('button', { name: 'Test cue' }).click();
  await expect(page.getByText('Cue matched in the sample.')).toBeVisible();
  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(page.locator('#mode')).toHaveValue('en-IN');
  await expect(page.locator('#cue')).toHaveValue('92');
  await expect(page.locator('#context')).toHaveValue('now serving');
  await page.locator('#code').fill('short');
  await expect(page.locator('#code')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeDisabled();
  await page.locator('#code').fill('browser-fixture-not-a-credential');
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeEnabled();
  expect(calls).toBe(2);
});

test('a stalled settings request leaves local practice usable', async ({ page }) => {
  await page.clock.install();
  await page.route('**/suno-modes.json', () => {});
  await page.goto('/');
  await expect(page.getByText('Checking listening settings…')).toBeVisible();
  await page.clock.fastForward(5100);
  await expect(page.getByRole('button', { name: 'Retry connection' })).toBeVisible();
  await page.getByRole('button', { name: 'Event', exact: true }).click();
  await page.getByRole('button', { name: 'Test cue' }).click();
  await expect(page.getByText('Cue matched in the sample.')).toBeVisible();
});

for (const hindi of [false, true]) {
  test('guided demo uses cue rules and works without voices in ' + (hindi ? 'Hindi' : 'English'), async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addInitScript(() => Object.defineProperty(window, 'speechSynthesis', { value: undefined }));
    const opened = await fixture(page);
    await page.locator('#cue').fill('My saved phrase');
    if (hindi) await page.getByRole('button', { name: 'हिन्दी' }).click();
    const opener = page.getByRole('button', { name: hindi ? 'डेमो आज़माएँ' : 'Try interactive demo' });
    await opener.click();
    const demo = page.getByRole('dialog');
    await demo.locator('.demo-line button').first().click();
    await expect(demo.getByRole('status')).toContainText(hindi ? 'आवाज़ उपलब्ध नहीं' : 'Local audio is unavailable');
    for (const i of [1, 0, 1]) {
      const answers = demo.locator('.answer');
      await answers.nth(1 - i).click();
      await expect(demo.locator('.notice')).toBeVisible();
      await answers.nth(i).click();
      await expect(demo.locator('.preview')).toBeVisible();
      expect(await demo.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await demo.locator('.primary').click();
    }
    await expect(demo).not.toBeVisible();
    await expect(opener).toBeFocused();
    await expect(page.locator('#cue')).toHaveValue('My saved phrase');
    expect(opened).toHaveLength(0);
    expect(await page.evaluate('window.sunoFixture.requested')).toBe(0);
  });
}

test('demo chooses a local voice, cancels speech on Escape and ignores late callbacks', async ({ page }) => {
  await page.addInitScript(() => {
    const local = { localService: true, lang: 'en-IN' };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class {} });
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: false, lang: 'en-IN' }, local],
      speak: (speech: SpeechSynthesisUtterance) => {
        document.body.dataset.voice = speech.voice?.localService ? 'local' : 'remote';
      },
      cancel: () => { document.body.dataset.voice = 'cancelled'; },
    } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try interactive demo' }).click();
  await page.getByRole('button', { name: 'Play Now serving 74' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-voice', 'local');
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-voice', 'cancelled');
});

test('saving is opt-in, persists only the cue, and supports recall and deletion', async ({ page }) => {
  const opened = await fixture(page);
  await setUp(page, '92');
  const read = () => page.evaluate(() => localStorage.getItem('suno.saved-cues.v1'));
  expect(await read()).toBeNull();
  await page.locator('.saved summary').click();
  await page.getByRole('button', { name: 'Save current cue' }).click();
  expect(JSON.parse((await read())!)).toEqual([{kind: 'context-id', cue: '92', context: 'now serving'}]);
  await expect(page.getByRole('button', { name: 'Already saved' })).toBeDisabled();
  await page.reload();
  await page.locator('.saved summary').click();
  await page.getByRole('button', { name: 'now serving · 92', exact: true }).click();
  await expect(page.locator('#cue')).toHaveValue('92');
  await expect(page.locator('#context')).toHaveValue('now serving');
  await expect(page.locator('#code')).toHaveValue('');
  await page.getByRole('button', { name: 'Remove now serving · 92' }).click();
  expect(await read()).toBeNull();
  expect(opened).toHaveLength(0);
});

test('blocked device storage still allows Hindi cue practice on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('blocked', 'SecurityError'); },
  }));
  await page.goto('/');
  await page.getByRole('button', {name:'हिन्दी'}).click();
  await page.getByRole('button', {name:'कतार', exact:true}).click();
  await expect(page.locator('#cue')).toHaveValue('४७');
  await page.locator('.saved summary').click();
  await page.getByRole('button', {name:'यह संकेत सहेजें'}).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', {name:'संकेत जाँचें'}).click();
  await expect(page.getByText('शब्द मेल खाते हैं।')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('AI alerts work in a hidden tab, suppress repeats, speak locally and stop on freeze', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {value: class {
      constructor(public text: string) {}
    }});
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ lang: 'en-IN', localService: true }],
      speak: (u: SpeechSynthesisUtterance) => { document.body.dataset.alert = u.text; },
      cancel: () => { delete document.body.dataset.alert; },
    } });
  });
  const opened = await fixture(page, ['en-IN'], true);
  await page.getByLabel('AI importance alerts').check();
  await page.getByLabel('Keep listening in the background').check();
  await page.getByLabel('Read alerts aloud').check();
  await page.locator('#code').fill('browser-fixture-not-a-credential');
  await start(page, opened, 0, false);
  expect(opened[0].start?.watch).toEqual({kind:'important'});
  await mic(page, f => { f.background(); f.emit(); });
  expect(await page.evaluate('window.sunoFixture.active')).toBe(1);
  const alert = { ...candidate(5, 150, 'Gate changed to seven'), reason: 'ai-important' };
  result(opened[0], candidate());
  result(opened[0], alert);
  await expect(page.locator('body')).toHaveAttribute('data-alert', 'Gate changed to seven');
  await mic(page, f => f.emit());
  await expect(page.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
  result(opened[0], alert);
  result(opened[0], { ...alert, utterance: 'Boarding has started', span: [151, 200] });
  await expect(confirmed(page)).toHaveCount(2);
  await expect(page.locator('body')).toHaveAttribute('data-alert', 'Boarding has started');
  await page.evaluate(() => document.dispatchEvent(new Event('freeze')));
  expect(await page.evaluate('window.sunoFixture.active')).toBe(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-alert');
  await expect(confirmed(page)).toHaveCount(0);
});

test('background opt-in cannot authorize a hidden microphone start', async ({ page }) => {
  const opened = await fixture(page);
  await page.getByLabel('Keep listening in the background').check();
  await setUp(page);
  await mic(page, f => { f.blocked = true; });
  await page.getByRole('button', {name:'Start listening'}).click();
  await expect.poll(() => page.evaluate('window.sunoFixture.requested')).toBe(1);
  await mic(page, f => { f.background(); f.releasePermission(); });
  await expect.poll(() => page.evaluate('window.sunoFixture.stopped')).toBe(1);
  expect(opened).toHaveLength(0);
});

test('speech stays off by default and a review cannot trigger automatic playback', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class {} });
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{lang:'en-IN', localService:true}],
      speak: () => { document.body.dataset.spoken = 'yes'; },
      cancel: () => {},
    } });
  });
  const opened = await fixture(page);
  await expect(page.getByLabel('Read alerts aloud')).not.toBeChecked();
  await expect(page.getByLabel('Keep listening in the background')).not.toBeChecked();
  await expect(page.getByLabel('AI importance alerts')).toHaveCount(0);
  await page.getByLabel('Read alerts aloud').check();
  await start(page, opened);
  result(opened[0], review());
  await expect(page.locator('article.review')).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-spoken');
  result(opened[0], candidate());
  await expect(page.locator('body')).toHaveAttribute('data-spoken','yes');
  await page.getByRole('button', {name:'Silence alert'}).click();
  await expect(page.getByRole('button', {name:'Silence alert'})).toHaveCount(0);
  expect(await page.evaluate('window.sunoFixture.active')).toBe(1);
});
