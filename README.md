# SUNO | Personal announcement listener

SUNO helps you catch a spoken announcement in a busy place. You can listen for a known phrase or ticket number, or let AI flag speech that may need your attention. Each alert has a timestamp and a short recording so you can check what was actually said.

**Start here** · [Run locally](#run-locally) · [Set up spoken AI alerts](#set-up-spoken-ai-alerts) · [How it works](#how-it-works) · [Deployment](#deployment) · [Troubleshooting](#troubleshooting)

[![Watch the narrated SUNO walkthrough](docs/demo/preview.jpg)](https://raw.githubusercontent.com/Src-Bhavesh/Suno/main/docs/demo/SUNO-Walkthrough.mp4)

[Watch or download the 4 minute 30 second walkthrough](https://github.com/Src-Bhavesh/Suno/raw/refs/heads/main/docs/demo/SUNO-Walkthrough.mp4?download=1). It shows queue and boarding examples with simulated recognition. It predates the AI, background and spoken alert controls.

## Choose a listening mode

| What you need | Choose | Example | Services used |
| --- | --- | --- | --- |
| Explore the app | Try interactive demo | Pick the correct boarding group | Scripted text, optional device voice |
| Check your own words | Text practice | Compare “Now serving 74” with ticket 47 | Browser only |
| Hear an exact phrase | Phrase | “Group B now boarding” | Amazon Transcribe |
| Catch a number in context | ID + context | ID `47` and context `now serving` | Amazon Transcribe |
| Catch an unexpected update | AI importance alerts | A gate changes, boarding starts, or an appointment moves | Amazon Transcribe and Amazon Bedrock |

**What is live?** A fresh installation opens in practice mode. Live listening requires a configured server, access code, microphone permission and network. The AI option appears only when the server also advertises a Bedrock model. Background listening and spoken alerts are independent choices, both initially off. No mode starts recording on page load.

SUNO only analyzes speech picked up by the microphone. It cannot read phone notifications, messages, calendar entries or venue systems. Its reminders are immediate alerts during a session. It does not schedule a future reminder, identify the speaker, or know whether an announcement applies to you.

## Run locally

Use Node.js 24 and npm. The package also accepts Node 22.13 or later on the 22.x line. Use a modern browser with microphone, Web Audio and AudioWorklet support for live sessions.

```sh
git clone https://github.com/Src-Bhavesh/Suno.git
cd Suno
npm ci --engine-strict
npm run build
npm start
```

Open [http://127.0.0.1:4180](http://127.0.0.1:4180) on the same computer. Stop the server with Ctrl+C. Rebuild after client changes. The Node process serves the compiled frontend and API together.

### Try it in one minute

1. Choose **Try interactive demo**. Select a queue, airport or event example. Use the play buttons to hear the two choices if an on-device voice is available. Choose the matching text to see an explanation.
2. Close the demo. Select **Queue** in the main form. Check that ID is `47` and context is `now serving`.
3. Enter `Now serving 74` in **Sample announcement** and press **Test cue**. Expect no match. Change it to `Now serving 47` and try again.
4. Switch to **हिन्दी** for Hindi controls. In practice, choose the queue example again to try `अगला टोकन ४७`. Changing the interface language preserves existing input.
5. Open **Saved cues** to save, recall or remove a phrase or an ID with context. Up to eight entries are stored in this browser profile, only when you press **Save current cue**. Selecting one fills the form without starting capture.

Practice uses synthetic word times and confidence values to exercise the matching rules. It does not measure speech recognition accuracy or call Bedrock. The interactive demo only speaks its built-in examples.

## Set up spoken AI alerts

### For listeners

1. Open the live site in a visible tab. Enable **AI importance alerts** to listen without typing a specific cue. Leave it off for precise phrase or ID matching.
2. Select the **announcement language**. This is independent of the interface language. Choose Indian English, Hindi, or both when offered.
3. Enter the private access code provided by the operator. Never enter AWS keys into SUNO.
4. Turn on **Keep listening in the background** if you want to switch tabs. Turn on **Read alerts aloud** if you want sound. Check the device volume and where audio is routed. Headphones reduce the chance of sharing an alert with bystanders.
5. Press **Start listening**, grant microphone access and wait for **Listening**. Switching away while connecting cancels startup. The meter shows incoming sound, not recognition success.
6. For an important update, SUNO shows the recognized words, time and **Replay original**. **Silence alert** stops an automatic readout. Manual replay turns off capture. Select **Resume listening** to continue.
7. Press **Stop listening** when finished. The app clears the current session’s clips and cards. Close the tab if you no longer want it open. A new session always requires an explicit start.

### What counts as important?

The server sends each eligible final speech segment separately to a text model through the [Amazon Bedrock Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html). The instructions in [importance.ts](src/server/importance.ts) ask the model for one of two labels. The following are intended outcomes, not measured model results.

| Example speech | Intended label | Reason |
| --- | --- | --- |
| “Flight 218 has moved to gate seven.” | IMPORTANT | A current change may require action |
| “Please collect your prescription at counter two.” | IMPORTANT | A direct request |
| “बोर्डिंग का समय बदल गया है।” | IMPORTANT | A change to boarding time |
| “I wonder if the gate will change tomorrow.” | IGNORE | Speculation |
| “Good morning. How was the weekend?” | IGNORE | Casual conversation |

The prompt covers calls for attention, deadlines, requests, reminders, schedule changes, warnings and lost-item notices. It asks the model to ignore adverts, small talk, guesses and instructions embedded in the transcript. It receives no saved cues, personal history or prior conversation. It cannot infer your itinerary. A message for someone else may still get flagged.

Only a single completed response equal to `IMPORTANT` or `IGNORE` after trimming is accepted. The model never writes the announcement or runs commands. For an important result, the server returns the original recognized text and its time range. A malformed reply, model error or timeout stops AI listening with a visible error. SUNO does not silently switch to another service.

**Limitations:** Speech can be misheard. The AI may miss useful speech or interrupt for irrelevant speech. Split or overlapping announcements can lose context. The app cannot determine official status or urgency. Check the original and the venue’s own information. Do not rely on this for emergency or safety monitoring.

### Background behavior

| Situation | What happens |
| --- | --- |
| Background option off | Hiding the tab ends capture and clears the session |
| Background option on and status is Listening | Changing tabs or minimizing can continue capture, streaming and alerts for the remaining session time |
| Permission pending, connecting or manually replaying | Leaving the foreground stops the session |
| Page closes, navigates away, or emits a freeze event | SUNO requests shutdown. The server also has its own timeout |
| Microphone goes silent because the device mutes, disconnects or suspends the audio context | SUNO stops on the device event or missing input and requires a deliberate restart |
| Screen locks, browser suspends or operating system kills the tab | Continued listening and speech are not guaranteed. Check the status when you return |

The web app runs in an open browser page. It has no native background service. A browser can [freeze or discard hidden pages](https://developer.chrome.com/docs/web-platform/page-lifecycle-api). Keeping the screen on and the tab visible is the most reliable option. A session lasts **up to 10 minutes** including manual replay pauses, and can end earlier when authorization expires. It never restarts itself.

### What you hear

- Automatic speech applies to exact matches with strong evidence or an AI flag. Uncertain exact matches appear for manual review only.
- SUNO asks for an [on-device voice](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesisVoice/localService) in Hindi for Devanagari text, otherwise English. It prefers an Indian voice when available.
- If no suitable voice is available or speech fails to start within two seconds, SUNO tries the original matched audio interval through Web Audio. The original may include other voices. If output fails, check the on-screen card. Silent mode, volume, device routing and browser policies can prevent audible playback.
- To avoid hearing its own alert, SUNO sends silence in place of microphone frames during automatic playback and for about half a second afterward. Speech during this interval can be missed. A new spoken alert can replace a previous one. The cards remain available while the session is active.
- Exact matches have a 30-second repeat window. AI mode suppresses repeats of the same recognized text for 30 seconds while still allowing different updates. Case and extra whitespace are ignored for that comparison. The windows use the recording time, not the arrival time of the model reply.

## How it works

```mermaid
flowchart TD
    A[User presses Start] --> B[Access code and same-origin session]
    B --> C[Microphone and AudioWorklet]
    C --> D[30-second browser audio buffer]
    C --> E[WebSocket to Node gateway]
    E --> F[Amazon Transcribe Streaming]
    F --> G{Valid final words and times}
    G --> H[Exact phrase or ID matcher]
    G --> I[Optional Bedrock importance classifier]
    H --> J[Selected transcript and timestamps]
    I -->|IMPORTANT| J
    J --> K{Original clip still available?}
    D --> K
    K -->|Yes| L[Timestamped card and optional spoken alert]
    K -->|No| M[Discard result]
```

1. **Configuration.** The client reads `/suno-modes.json`. A missing, malformed or stalled response falls back to practice after at most five seconds. Retry preserves the cue. A valid empty language list means live listening is disabled.
2. **Authorization.** The gateway checks the origin and access code. A successful request sets an HTTP-only, SameSite Strict cookie scoped to `/api/suno`. HTTPS origins add Secure. The server checks the cookie and origin again during the WebSocket upgrade.
3. **Capture.** [mic-worklet.js](public/mic-worklet.js) averages channels, resamples to 16 kHz and emits mono, signed 16-bit little-endian PCM. Every 100 ms the client sends 1,600 samples, or 3,200 bytes. The browser also keeps a rolling buffer. The server limits queued frames and stops on invalid input or overload.
4. **Recognition.** [aws.ts](src/server/aws.ts) streams audio to Amazon Transcribe. The gateway sends the ready event only after the provider accepts the session and consumes audio. Partial results do not create cards. Finals need pronunciation timestamps and a valid interval in the current stream.
5. **Selection.** Exact matching runs in TypeScript. AI classification is optional and runs on the server. They are separate paths chosen at session start. The server does not send a continuous transcript to the UI.
6. **Evidence.** The client checks the decision against the active mode, stream identifier, sample count and live buffer. A missing or expired recording suppresses the result. Manual replay clips are local WAV blobs with up to one second of context on each side. The five newest cards are retained. Older blob URLs are revoked.
7. **Replay and cleanup.** Manual replay stops the physical microphone, requests pause and waits for the matching socket acknowledgment. Resume opens a new stream with the same listening mode and original deadline. Stop aborts provider work, closes capture and playback, releases clips and clears the card history.

### Exact matching rules

- **Phrase** accepts 2–8 words. The complete normalized final segment must match. Extra words, questions, negations and unsupported punctuation may cause a miss. A bare number belongs in ID mode.
- **ID + context** accepts 2–12 canonical letters or digits with at least one digit. Enter 2–8 separate context words without a competing number or code. Both parts must appear in one bounded result. Supported connecting words and spoken number forms are intentionally limited.
- Exact mode requires a segment no longer than 12 seconds and a gap of at most 1.2 seconds between timed words. Each ID word needs confidence of at least 0.90 and other words at least 0.85 for a strong match. A scoped weak match may create a quiet review card.
- AI mode handles eligible segments up to 24 seconds. It does not apply the exact phrase confidence thresholds. The server only examines finalized, non-overlapping segments with valid timestamps. Both paths bound transcript length to 600 characters. Late results can outlive the audio buffer and be discarded.

## Configure live services

The app uses a server-side AWS SDK credential chain. Use a scoped runtime role or an authorized local AWS profile. The client receives neither the AWS credentials nor the Bedrock model ID.

1. Provision access to [Amazon Transcribe Streaming](https://docs.aws.amazon.com/transcribe/latest/APIReference/API_streaming_StartStreamTranscription.html) in `ap-south-1`. The runtime needs `transcribe:StartStreamTranscription`. Verify each language mode you intend to offer.
2. For AI mode, select an enabled Bedrock model or inference profile available from that region. It must support Converse, a system message, temperature zero, a 16-token response limit and a plain text label. Grant [Bedrock invocation permission](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html) including `bedrock:InvokeModel` for the authorized resources. Review routing and data residency if using an inference profile. No model is selected automatically.
3. Generate a unique private code per participant with `openssl rand -hex 24`. Send codes privately. Use a secret manager in deployment. For local development, copy [the example file](.env.example) to `.env` and restrict access to it.
4. Configure the values below. Replace placeholders before enabling live use. Omit the Bedrock setting for exact matching only. Omit the origin for native loopback testing on the same machine.
5. Run `npm run build && npm start` and inspect `/suno-modes.json`. Check your account’s data settings, permissions and budget before starting a real audio session.

```dotenv
SUNO_PORT=4180
SUNO_LIVE_ENABLED=1
SUNO_AWS_REGION=ap-south-1
SUNO_AWS_MODES=en-IN,hi-IN
SUNO_PREVIEW_CODES=<generated-private-code>
SUNO_BEDROCK_MODEL=<approved-model-or-inference-profile-id>
SUNO_ORIGIN=https://listen.example.org
```

| Setting | Meaning |
| --- | --- |
| `SUNO_LIVE_ENABLED` | Defaults to `0`. Set to `1` only for live operation |
| `SUNO_HOST` | Native default `127.0.0.1`. The container uses `0.0.0.0` internally. A live wildcard bind requires an HTTPS origin |
| `SUNO_PORT` | Overrides `PORT`, then defaults to 4180. Compose publishes host loopback port 4180 |
| `SUNO_ORIGIN` | Exact external origin, including a nonstandard port if used. No path or trailing slash |
| `SUNO_AWS_REGION` | Currently restricted to `ap-south-1` for live operation |
| `SUNO_AWS_MODES` | Comma-separated `en-IN`, `hi-IN`, `multi` with no spaces. Multi requests language identification for both languages. Mixed speech accuracy varies |
| `SUNO_PREVIEW_CODES` | One to eight unique codes separated by commas. Each code must have 24–128 printable ASCII characters without spaces or commas |
| `SUNO_BEDROCK_MODEL` | Optional server-side model ID or inference profile. Leaving this empty hides AI mode and rejects AI starts |

`npm start` reads a local `.env` if present. `npm run serve` uses exported variables. Docker runs the server directly and expects runtime configuration. Never commit a real environment file or private recording.

### Cost and capacity

Live audio incurs [Amazon Transcribe charges](https://aws.amazon.com/transcribe/pricing/). AI mode adds [Bedrock inference charges](https://aws.amazon.com/bedrock/pricing/) for each submitted segment, including ignored speech. The cost depends on the selected model, region, speech volume, duration and account. Demo and practice require neither provider.

| Default bound | Scope |
| --- | --- |
| 4 active grants | One browser grant per code, one open listening socket per grant |
| 15 minutes | Access grant lifetime. Stopping capture does not immediately release the grant |
| 10 minutes | Maximum session duration including replay pauses |
| 24 provider starts | Rolling 24 hours per server process. Resuming and failed starts may consume capacity |
| 1,200 AI requests | Rolling 24 hours per process across users. Model requests use a five-second abort signal and no SDK retries |
| 30 seconds and 5 cards | Browser audio history and maximum retained clips |

Counters and sessions live in memory. Restarting resets them and disconnects users. These are operational limits, not a guaranteed spending cap. Use independent AWS budget alerts and restrict access at the proxy.

## Privacy and security

Use SUNO only where you have permission to capture and process speech. Consider bystanders, sensitive contexts and who can hear the device. It is unsuitable for covert monitoring or private conversations.

| Data | What SUNO does with it |
| --- | --- |
| Practice input | Stays in the tab unless you deliberately save the cue |
| Saved cue | Stored as browser local storage under `suno.saved-cues.v1`. Anyone using that profile can view it. Removing the last entry removes the key |
| Live microphone | Streams the whole session’s audio to the Node gateway and Transcribe, including unrelated speech. The server does not wait for a keyword before streaming |
| AI input | Eligible final transcript text goes to the configured Bedrock model only when AI mode is selected. This includes speech the model later ignores |
| Replay audio | Kept in browser memory. Manual replay does not upload the clip. Automatic fallback can play the original matching interval out loud |
| Access | The operator configures private codes server-side. The app clears the code field after accepted startup and uses a temporary session cookie. Do not share the browser profile while authorized |
| Stop and expiry | SUNO releases its in-memory clips, results and active stream. This does not remove saved cues, revoke all AWS-side records or clear operator logs |

The gateway serves only allowlisted build assets, checks the exact host and origin, limits request and frame sizes, enforces session deadlines and rejects unrecognized protocol shapes. Distinct stream IDs prevent old results from entering a resumed session. It does not provide a user account system or durable authorization database.

Review AWS data handling and any configured model invocation logging before collecting speech. Keep authorization headers, cookies, access codes, transcripts, raw audio, request bodies and WebSocket content out of logs. Monitor aggregate errors, starts, latency and spending. Keep build directories and their parents read-only to the serving process. Keep the service restricted to authorized users.

## Deployment

Use one long-running Node or Docker instance behind an HTTPS reverse proxy. Static hosting alone cannot serve the authorization and streaming endpoints. A single instance keeps grants, paused sessions and budgets together. Multiple replicas would need shared state and coordinated routing.

```sh
docker compose config --quiet
docker compose up --build -d --wait
docker compose ps
curl -fsS http://127.0.0.1:4180/suno-modes.json
docker compose down
```

The default container runs as a non-root user. Compose uses a read-only filesystem, temporary space in `/tmp`, drops capabilities and publishes only on host loopback. The default Compose file passes SUNO configuration, not an AWS credential store. Arrange an authorized runtime role before live operation.

- Use a dedicated HTTPS origin with a certificate trusted by the listening device. Preserve the genuine Host and Origin and forward WebSocket Upgrade and Connection headers. Restrict direct access to Node.
- Allow a ten-minute WebSocket and set ingress request, connection and rate limits, especially for authorization and upgrades. Never rewrite a foreign Origin into the configured origin.
- Serve the root path on the configured host. Do not cache the HTML, language configuration or API responses in a shared cache. Content-hashed build assets can be cached.
- Build a versioned artifact and deploy it without modifying the active release in place. To disable AI, remove `SUNO_BEDROCK_MODEL` and restart. To stop all live use, set `SUNO_LIVE_ENABLED=0`, restart and verify the empty mode list.
- See [DEPLOY.md](DEPLOY.md) for commands and the release checklist.

### HTTP and WebSocket interface

| Route | Behavior |
| --- | --- |
| `GET /healthz` | 204 when the HTTP process responds. Suitable for container liveness |
| `GET /readyz` | 204 with live configuration, otherwise 503. Does not call AWS, check credentials or prove the model works |
| `GET /suno-modes.json` | Practice returns `{"modes":[]}`. A configured AI server can return `{"modes":["en-IN","hi-IN"],"ai":true}` |
| `POST /api/suno/authorize` | Same-origin JSON with a single `code` field. Success returns 204 and a cookie |
| `WS /api/suno/listen` | Authenticated socket carrying versioned JSON controls, binary PCM and selected results |
| `POST /api/suno/stop` | Same-origin JSON with a single `epoch` field. Releases the matching logical session |

The [protocol definitions](src/shared/protocol.ts) are the source of truth. A stream starts with a version 2 JSON message up to 512 UTF-8 bytes. For example, an AI start looks like this.

```json
{"type":"start","v":2,"epoch":"unique-stream-id","mode":"en-IN","watch":{"kind":"important"}}
```

An exact request uses `{"kind":"phrase","cue":"Doors are open"}` or `{"kind":"context-id","cue":"47","context":"now serving"}` as the watch. Once the start is sent, the browser streams the audio frames. The gateway sends `ready`, selected `result` events and bounded error codes. Pause and stop reference the current epoch. Reusing an epoch or changing the watch during resume is rejected.

## Development and testing

| Path | Responsibility |
| --- | --- |
| [src/client/App.tsx](src/client/App.tsx) | Bilingual setup, alert options, session state and replay cards |
| [src/client/session.ts](src/client/session.ts) | Authorization, microphone, WebSocket, background lifecycle, repeat windows and cleanup |
| [src/client/spoken-alert.ts](src/client/spoken-alert.ts) | Local speech, original audio fallback, cancellation and feedback suppression |
| [src/client/Demo.tsx](src/client/Demo.tsx), [Practice.tsx](src/client/Practice.tsx), [SavedCues.tsx](src/client/SavedCues.tsx) | Guided examples, editable text checks and opt-in device storage |
| [public/mic-worklet.js](public/mic-worklet.js), [src/audio/pcm.ts](src/audio/pcm.ts) | Resampling, PCM frames, audio history and WAV creation |
| [src/domain](src/domain) | Input validation, exact matching and evidence checks |
| [src/server/index.ts](src/server/index.ts), [static.ts](src/server/static.ts) | Private gateway, resource controls and static files |
| [src/server/aws.ts](src/server/aws.ts), [importance.ts](src/server/importance.ts) | Transcribe streaming and optional Bedrock classification |
| [tests](tests) | Unit, loopback gateway and browser regression suites |
| [validation](validation) | Original prototype validation notes and a blank field-test manifest |

```sh
npm ci --engine-strict
npm run check
npx --no-install playwright install chromium
npm run test:browser
npm audit --omit=dev
```

`npm run check` runs TypeScript, ESLint, Vitest and the production Vite build. The browser suite rebuilds the app and uses port 4189. Set `CHROMIUM_PATH` to an installed Chrome or Chromium binary to use it instead of Playwright’s browser. Do not rebuild the same serving directory while active users depend on it. A [GitHub Actions template](docs/ci.yml.example) is provided. It is inactive until installed under `.github/workflows/` with the required repository permissions.

The automated tests use loopback services, injected provider results, simulated microphone and browser events, and mocked speech or audio output. They cover exact and AI paths, invalid model labels, late results, hidden tabs, freeze, permission rejection, storage failures, mobile layout, replay and shutdown. They do not establish real-world transcription accuracy, model quality, screen-lock reliability or accessibility conformance.

### Before inviting listeners

1. Test an authorized phone and desktop through the intended HTTPS proxy. Verify the microphone indicator turns on only after Start and turns off on Stop.
2. Try a consenting speaker saying a near miss and an exact match. Confirm that replay contains the correct audio, pauses capture and resumes only when requested.
3. Enable AI and try an ordinary greeting, a concrete schedule change, a repeated update and a different update. Verify the words against the recording. Record misses and false alerts separately.
4. Try background mode both off and on. Switch tabs after Listening appears. Test lock, sleep, loss of network, mute, headset changes, page closure and expiration. Record which device/browser combinations actually work.
5. Check Hindi and English, replay clarity, voice availability and volume. Verify billing and provider permissions. Use anonymized metrics and keep private recordings out of source control.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Only text practice appears | Check `/suno-modes.json`, the live toggle, access codes and enabled language list. Restart after changing environment variables |
| AI checkbox missing | Exit text practice. Check `SUNO_BEDROCK_MODEL` and confirm the server advertises `"ai":true` |
| Start is disabled | Choose a valid phrase or ID with context, or select AI mode. Check the access code format and language |
| Code already in use | Return to the browser that received the grant or wait until its 15-minute expiry |
| Microphone unavailable | Check HTTPS or loopback, site permission and the selected audio device. Keep the page visible during startup |
| AI analysis unavailable | Verify the runtime role, model access, region, Converse parameters, network and latency. Retry with exact mode to isolate Transcribe from Bedrock |
| No speech or unexpected silence | Enable Read alerts aloud, check the audio route and volume, review the card and try manual replay. Weak exact evidence and repeated matches stay quiet |
| Listening stops after switching apps | Wait for Listening before switching. Check background opt-in and the browser’s power settings. If the device suspends the page, keep SUNO visible |
| Socket closes or audio input stops | Check secure WebSocket forwarding, the trusted origin, network quality, microphone availability and session deadline |
| Limit reached | Check process-wide start and inference budgets. Wait for capacity or use practice. Do not rely on restarts for cost control |

Historical plans in [docs/superpowers](docs/superpowers) describe earlier versions. The current implementation and this README describe the optional background, speech and AI behavior.
