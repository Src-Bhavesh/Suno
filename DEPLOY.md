# Deploy SUNO

SUNO serves the web UI and the live WebSocket gateway in one process. Use a single long-running Node or Docker instance. A static hosting service alone cannot run the gateway. Sessions, temporary access grants and start counters are held in memory. A restart disconnects listeners and resets those counters. Keep external spending controls in place.

## Run locally

With Node 24 and npm, run these commands from the extracted SUNO folder.

```sh
npm ci
npm run check
npm start
```

Open http://127.0.0.1:4180 and press **Test cue**. Select **Queue**, change the sample number from 47 to 74, and test again. Practice uses synthetic word times and confidence for the text matcher. It makes no recognition request and cannot measure real speech accuracy. To run the browser checks, use a second terminal.

```sh
npx playwright install chromium
npm run test:browser
```

## Container option

With Docker and Compose v2, run the following from the project root. Use either this service or the Node process on port 4180.

```sh
docker compose up --build -d --wait
docker compose ps
curl -fsS http://127.0.0.1:4180/suno-modes.json
docker compose down
```

The image uses a non-root account. Compose publishes only to host loopback and uses a read-only filesystem with temporary space in /tmp. The container binds internally to 0.0.0.0. The native process defaults to 127.0.0.1. Outside Compose, SUNO_PORT overrides PORT, then defaults to 4180. The image expects environment variables at runtime. Keep secrets outside the Docker build context and source control.

## Enable live listening

1. Use a dedicated private HTTPS hostname and a TLS proxy pointing at 127.0.0.1:4180. For a managed container, use its private service address instead. Preserve Host and Origin and support WebSocket upgrades on /api/suno/listen. Allow sessions of at least ten minutes. Restrict ingress and apply rate limits as described in README.md.
2. Attach an AWS workload role permitting transcribe:StartStreamTranscription in ap-south-1. Verify role delivery inside the service. The local Compose file does not forward host credentials. Confirm data handling and billing before streaming audio.
3. Set SUNO_ORIGIN to the exact external origin, such as https://listen.example.org without a trailing slash. Set SUNO_AWS_REGION=ap-south-1 and SUNO_AWS_MODES=en-IN. Enable hi-IN or multi only after testing each mode.
4. Generate one code per user with `openssl rand -hex 24`. Inject SUNO_PREVIEW_CODES as a comma-separated secret, up to eight codes. Set SUNO_LIVE_ENABLED=1. For a native installation, npm start reads a local .env if present. Use restricted permissions. Restart the process or recreate the container with the new values.
5. Verify /healthz returns 204 and /readyz returns 204. Readiness indicates live configuration only. It does not test AWS credentials or speech recognition. With live disabled /readyz returns 503 by design. Use /healthz for container liveness. Inspect /suno-modes.json for the enabled languages.
6. Conduct a live acceptance test with consented audio. Check microphone permission, a matching and unrelated announcement, original replay, resume, stop and switching tabs. Test the target phone and network before inviting users.

For an immediate rollback disable live access, restart with SUNO_LIVE_ENABLED=0, and verify /suno-modes.json returns an empty list. Restore the prior image and configuration if needed. Monitor aggregate errors and spend. Keep audio, transcripts, credentials and cookies out of logs.

## Optional AI and background acceptance checks

Set `SUNO_BEDROCK_MODEL` on the server only after authorizing a compatible Bedrock Converse model or inference profile in the configured region. Give the workload the scoped invocation permissions described in the [README](README.md#configure-live-services). Leaving it empty disables AI. The readiness probe checks configuration only.

With consented audio, verify an important announcement, ordinary speech and repeated alerts. Enable background and voice options explicitly. Check switching tabs after Listening appears, closing the page, device lock and speech output. A browser can suspend capture. See [background behavior](README.md#background-behavior) and [cost limits](README.md#cost-and-capacity).
