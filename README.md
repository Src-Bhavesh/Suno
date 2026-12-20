# SUNO | Cue listener

SUNO listens for a queue number or phrase in a busy place and lets you replay the announcement when it finds a match.

## [▶ Watch the SUNO demo (4 min 30 sec)](https://raw.githubusercontent.com/Src-Bhavesh/Suno/main/docs/demo/SUNO-Walkthrough.mp4)

[![Watch the SUNO walkthrough showing how to set up a queue alert](docs/demo/preview.jpg)](https://raw.githubusercontent.com/Src-Bhavesh/Suno/main/docs/demo/SUNO-Walkthrough.mp4)

Follow ticket 47 at a clinic and Group B at an airport. The narrated walkthrough uses simulated microphone input and recognition results to demonstrate alerts and replay. It also covers the Hindi interface and how Amazon Transcribe fits into a live session.

[Download the MP4 (7 MB)](https://github.com/Src-Bhavesh/Suno/raw/refs/heads/main/docs/demo/SUNO-Walkthrough.mp4?download=1)

## Getting started

**[Start here · Local setup and deployment](DEPLOY.md)**

Run `npm ci && npm run build && npm start` with Node 24, then open http://127.0.0.1:4180. Text practice works without credentials. Use **Test cue** to check sample announcements in your tab. Live microphone listening requires an operator-configured AWS role, access codes and an enabled language. The design notes and original validation record describe the earlier prototype.

SUNO is a private app for hearing a specific cue in a noisy place. Pick **Phrase** (for example, “Group B now boarding”) or **ID + context** (“47” with “now serving”). The queue, airport and event examples fill the same fields; they don't change how listening works or connect to a venue. If the app finds matching timed words and can attach a replay of the original captured audio, it shows “Heard your cue.” This is a timestamped mention, not official status or an instruction. Check the venue's own information before acting; silence doesn't tell you what happened.

**Verified locally:** the disabled CLI, deterministic loopback gateway and Chromium fixtures. **Not run:** live AWS recognition, a handset over private HTTPS/WSS, authentic venue audio, and real assistive technology. No public deployment, language accuracy, accessibility conformance, competition eligibility or submission is claimed. See [validation results](validation/results.md) and the [approved design](docs/superpowers/specs/2026-12-20-suno-noisy-places-design.md).

## Try the app

- **Try interactive demo** walks through a queue, airport and event in English or Hindi. Pick the announcement that matches the cue. Playback uses an available on-device voice. You can complete the exercise with text alone.
- **Text practice** lets you edit both the cue and sample announcement. For example, set ticket 47 with “now serving” and compare “Now serving 74” with “Now serving 47”. The matching rules use simulated timing. Neither practice feature needs microphone access or AWS.
- **Saved cues** lets you save up to eight phrases or IDs with their context. Saving is optional. Anyone using the same browser profile can view them. Use the × beside an entry to delete it. Stopping a session clears replay clips but keeps explicitly saved cues. This list never stores access codes, microphone audio or recognition results.
- **Live setup** loads the languages enabled by the server. If the request fails or takes longer than five seconds, you can keep practicing or retry without losing your cue.

## What can match

- Use the exact expected words, not an instruction to the app. A Phrase has 2–8 words. A contextual ID has 2–12 canonical letters/digits and at least one digit, with a separate 2–8-word context without ID-like terms. Don't put a bare numeric or letter-only code in Phrase: enter its full spoken wording. The setup rejects unsupported input rather than truncating it.
- An eligible phrase or the ID and its context must occur together in **one** bounded, same-epoch final recognition result, with matching word timestamps. An ID and context must also have a valid local ordering, with no competing ID and only limited supported connecting words. No fuzzy matching or combining across separate finals: a real announcement split by recognition can be missed. Weak but scoped evidence may appear quietly as “Check the original” if a valid clip exists; it does not announce a confirmation.
- The microphone's mono stream and recognition text do **not** identify the announcement source or separate speakers. Overlap, noise and recognition errors can lead to misses or wrong matches. SUNO does not infer public-address attribution, a corrected/current venue state, or what you should do.
- A confirmed cue starts a **30-second** repeat window based on the cue's timestamp, including across a deliberate replay pause and resume within the same session. A result without retained original replay doesn't use that window. A later eligible mention may get a new card; it does not update an earlier card.

## Run the actual local app with live listening disabled

Use Bash or zsh on macOS or Linux with Node **22.13+ on the 22.x line, or Node 24+**, and npm. From the project root in a clean checkout:

```sh
node --version
npm ci --engine-strict
npm run build
SUNO_PORT=4180 SUNO_LIVE_ENABLED=0 npm run serve
```

Open [http://127.0.0.1:4180/](http://127.0.0.1:4180/) on the **same computer**. It should show **Live listening unavailable**; the actual entry does not request microphone access, open a listening socket, or construct a speech provider. With no live enable variable it also defaults to off. Use a clean shell without inherited SUNO configuration. Stop the server with Ctrl+C.

In another terminal:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4180/healthz  # 204: HTTP liveness only
curl -fsS http://127.0.0.1:4180/suno-modes.json                         # {"modes":[]}
curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:4180/api/suno/authorize  # 503
```

## Run deterministic checks

```sh
npm test                 # Unit and loopback gateway tests; no AWS calls
npm run typecheck
npm run lint
npm run build
npx --no-install playwright install chromium      # add --with-deps on supported Linux runners
CHROMIUM_PATH="$(node --input-type=module -e 'import { chromium } from "@playwright/test"; process.stdout.write(chromium.executablePath())')" npm run test:browser
```

The browser suite builds the client, starts the actual disabled CLI at **127.0.0.1:4189** and, where required, substitutes the mic and streaming messages **inside the test page only**. Unit gateway tests inject an in-process provider, and AWS adapter tests only inspect request construction or parse fixture data. Browser cue cases use test-only PCM and timed text; the unmodified disabled page separately proves it requests no mic, opens no WebSocket and denies authorization. None needs AWS credentials, recordings, or speech calls. Dependency/browser installation may require network access; that is separate from executing the tests. Do not run a separate build or gateway on that port during the browser suite. If you already have a working Chromium, skip the installer and use `CHROMIUM_PATH=/path/to/chromium npm run test:browser`. Without that variable Playwright uses its bundled browser. To enable GitHub Actions, move the [CI template](docs/ci.yml.example) to `.github/workflows/ci.yml` and push with workflow permission. The workflow uses a fresh checkout, clean install and pinned Playwright package from the lockfile.

## Private live validation (operator only, after separate approval)

Do not enable listening, open ingress or stream audio under code approval alone. Before using AWS, obtain authorization covering the private runtime, account/role, network, costs and specified materials; confirm entitlement and permitted test participants. A SUNO preview code grants app access, **not** AWS permission or permission to collect speech.

1. **Approve the account, role and spend.** The server uses the AWS SDK's default Node credential chain. Arrange a trusted, least-privilege server workload role for `transcribe:StartStreamTranscription` in the implemented region, **`ap-south-1` (Mumbai)**. Confirm the runtime uses that role, not unrelated ambient credentials, and can reach the official region endpoint over TLS. Keep credentials out of the env file, repository, browser and chat. Check [streaming endpoints and limits](https://docs.aws.amazon.com/general/latest/gr/transcribe.html), [language availability](https://docs.aws.amazon.com/transcribe/latest/dg/supported-languages.html), [language identification constraints](https://docs.aws.amazon.com/transcribe/latest/dg/lang-id-stream.html) and [current pricing](https://aws.amazon.com/transcribe/pricing/), including billing increments/minimums. Verify quota, confirm the approved cost ceiling including network costs if applicable, set usage monitoring and budget alerts in the authorized account as approved, and record a hard cutoff procedure before any request. Do not assume free-tier availability or that budget alerts enforce a stop.
2. **Clear the input and provider terms.** Verify the applicable Amazon Transcribe [service-improvement opt-out](https://docs.aws.amazon.com/transcribe/latest/dg/opt-out.html) is in effect for the intended account and use before live validation. Confirm recording rights and permission for AWS processing and loudspeaker playback; clear any demo distribution separately. Use only permitted material in a controlled private room with no incidental bystanders. Publicly posted audio does not automatically authorize reuse or processing. No open-crowd capture or public venue trial. A device mic prompt is not consent from other people; do not use this for private conversations or safety-critical notices. Stop if rights, opt-out applicability or approval cannot be verified. SUNO clears its own audio/cards but cannot erase or control AWS service-side handling.
3. **Prepare trusted read-only files and private ingress.** Build in a trusted staging checkout. Promote and verify a versioned artifact in its final directory; keep `dist`, its contents, **and all parent directories** trusted and non-writable to the serving identity and any untrusted process or user. Serve from real paths, not symlinked release directories. Do not mutate or rebuild the live tree in place; the serving path checks are not a substitute for ownership and isolation. For native deployments leave Node bound to **127.0.0.1**. Compose publishes only on host loopback. Use a trusted local TLS-terminating reverse proxy reachable only by authorized handsets (e.g., restricted private network or VPN) at a dedicated origin such as `https://suno-preview.example.test`, with a certificate the phone trusts. No public tunnel or direct Node exposure. Enforce the one host and preserve the genuine `Host` and `Origin` upstream, forward WebSocket Upgrade/Connection on `/api/suno/listen`, allow the Secure cookie, and do not rewrite a foreign Origin to the allowed value. Derive any rate-limit identity only from trusted ingress, never arbitrary forwarded headers. Apply private network controls and rate, concurrency, size and timeout limits at the proxy, especially to `POST /api/suno/authorize` and WSS handshakes. Disable request-body/socket, sensitive header, URL-query and content logging; don't cache HTML/config/API or expose private assets through shared caches. App responses to bad codes are not network-level throttling.
4. **Configure preview entitlements.** Use an operator-only config file outside the distributed artifact; [`.env.example`](.env.example) is a reference. Give each authorized participant a different high-entropy code (24–128 printable ASCII characters, no spaces or commas; no more than eight codes total). Give codes only through the approved private channel. Put the TLS origin in `SUNO_ORIGIN` exactly, without path or trailing slash. List only the modes being verified in the controlled trial or already validated for private use. `hi-IN` and `en-IN` are fixed AWS modes; `multi` requests both with multilingual identification and **does not establish Hinglish or code-switch accuracy**. The Hindi/English interface selector changes labels, not recognition.

   In the approved runtime, the operator's mode-specific configuration has this shape. The placeholders are not usable configuration; keep the switch off until approved.

   ```dotenv
   SUNO_PORT=4180
   SUNO_LIVE_ENABLED=0
   SUNO_ORIGIN=https://suno-preview.example.test
   SUNO_AWS_REGION=ap-south-1
   SUNO_AWS_MODES=en-IN
   SUNO_PREVIEW_CODES=<operator-generated-code>
   ```

   Start the prebuilt app with `node --env-file=/private/path/to/suno.env --import tsx src/server/index.ts` from the trusted release directory. The env file is not auto-loaded; avoid inherited `SUNO_*` values overriding it. With the switch still off, verify HTTPS from the phone, restricted access, liveness and disabled mode metadata. Only once prerequisites and limits are verified, change the switch to `1` and restart for the approved trial. Open the HTTPS URL as a standalone tab, enter only the operator-issued preview code (never AWS credentials), choose the configured language and your cue, then deliberately Start. **Listening** means provider acceptance and audio flow, not successful recognition. Run the [physical-path and corpus checklist](validation/results.md); a successful `/healthz`, browser fixtures or an IAM policy check cannot substitute.

## Limits, support and rollback

- **Capture:** Keep the tab visible; one cue, one foreground session. It runs for up to ten minutes of wall time, including replay pause. A 30-second ring and up to five cards stay in browser memory. Replay pauses capture; deliberate Resume starts a new stream and counts as another provider start. Stop, backgrounding or expiry clears application-owned audio and clips. There are no replay uploads; live microphone PCM **is** streamed to AWS, not just the matching phrase. No background capture, raw transcript feed, persistent application audio/transcripts or automatic resume.
- **Capacity:** One grant/connection per participant code, four simultaneous grants by default, 15-minute grant lifetime and a rolling 24 provider starts per 24 hours in one process. Restart resets the in-memory counter; never use a restart to bypass cooldown. For `provider-limit`, leave live off until the operator-approved cooldown/usage window permits another run. Use a stricter operational test budget if needed; monitor approved usage and stop before the ceiling. These safeguards are not an account-wide budget or guarantee of charges.
- **Operations:** Record aggregate counts only: attempts, starts/failures by fixed error label, disconnects, elapsed time, opaque case IDs and aggregate false alerts/replay/latency. No persistent app telemetry is provided. Do not log PCM, transcript words, cue values, proxy bodies, cookies, codes, raw provider exceptions or participant identifiers. Keep rights records and allowed evidence in separately authorized restricted storage, not Git or CI artifacts. Additional metrics or footage collection needs separate authorization.
- **Recovery:** For denied/revoked mic access check browser permission and foreground state, then Start again deliberately. For provider/network issues, verify TLS/Host/Origin/Upgrade and the approved role/mode/quota privately; don't infer upstream readiness from liveness or send a probe without authorization. For repeated errors, an incorrect confirmed alert, suspected disclosure or a limit breach, close ingress and stop the process (SIGTERM/Ctrl+C) to end open streams; restart only with `SUNO_LIVE_ENABLED=0`. Rotate affected preview codes when authorized. Roll back to a known-good immutable version with listening disabled, repeat local checks, then seek operator authorization and repeat private checks before re-enabling live.
- **Accessibility:** The design targets WCAG 2.2 AA. Keyboard/focus, narrow layout, reduced motion and live-region DOM behavior were exercised in desktop Chromium fixtures. These are not a screen-reader, handset or WCAG audit; see the [manual checks](validation/results.md).

Source can be handed off privately as an agreed checkout or archive of tracked files, without credentials, recordings, private manifests or preinstalled dependencies. A measured demo and any competition eligibility or submission are separate checks. A public repo, footage, publication or submission requires separate authorization.
