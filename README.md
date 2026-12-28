# Framecraft Studio

A chat-based product photography workspace: describe a creative brief, attach a reference, answer clarifying questions, review a generation, and refine the image in the same conversation. The current evaluation is **image-only**, using the employer-provided fal Agent access.

## Run locally

Requires Node.js 22.22+.

```sh
npm ci
npm start
```

Open http://127.0.0.1:3333. The default offline preview uses bundled illustrations to demonstrate the interface without contacting fal. These are illustrative fixtures, not generated output.

For live use, copy `.env.example` to `.env` (ignored by Git), set `STUDIO_MODE=live`, and enter the authorized key as `FAL_KEY`. Never include this value in source, client code, or recordings. Use the expiry and quota settings appropriate for the key. Start the server, choose **Product hero**, confirm the prompt, inspect the plan and the generation approval, and proceed only if authorized. A selected result can be reused as an edit with warmer lighting or a different background. Uploads accept images up to 12 MiB; use only media you have permission to share.

## Design
- Small browser client, Node HTTP server and the pinned fal Agent SDK. Live turns use `responses.create`, `retrieve`, `answer` and `cancel`. The conversation ID preserves context; artifact references avoid re-uploading completed outputs.
- Live image creation defaults to Flux Schnell through documented SDK settings. The creative brief is passed unchanged as user input, and editing requests are approved only for supported image endpoints. App policy does not appear in user prompts. The server checks the targeted generation operation name against the six permitted endpoints and requires a known estimated cost of at most $0.10 before approval. The evaluation also limits the number of approved runs with a persisted quota. This is an application-level restriction, not a provider-side billing guarantee.
- Every live mutation is explicit; generated media is never silently simulated. Stable request/approval IDs prevent duplicate mutations. Local histories and user attachments are not pushed to GitHub. Browser-side text is rendered safely; upload signatures, sizes, HTTPS links and conversation artifact membership are validated.
- Hosted reviewer mode requires HTTPS, a strong login, origin checks, a PostgreSQL database for persistent history/approval quota, and a live-key expiry. The key is server-only. Only `/health` is unauthenticated. This is a single private reviewer workspace, not a multi-tenant commercial service.

## Optional free reviewer hosting

`render.yaml` declares one free Node web service and a free PostgreSQL instance (30-day expiry). Before deploying, verify the account's plan and zero-cost spend limit. Render may sleep after inactivity; the database preserves history when the service restarts. Set the supplied evaluation key using the hosting provider's secret input and share the password only privately with the intended reviewer. Do not deploy without verifying the app URL, authentication, database, and key expiry. No secrets are committed. Render's generated service URL is used as the allowed HTTPS origin.

## Verification

`npm test` exercises offline clarification and approval, persisted history, media reference validation, HTTP origin checks, cancellation, live SDK shapes with a mock, blocked non-image prompts, generation endpoint/cost checks, exact unmodified creative briefs, and hosted login protections. Mocks are local tests, not claims that provider image generation succeeded. Actual model execution must be verified separately. A provider content screening rejection is surfaced as a failure; no automatic retry or fallback generation is attempted. Provider media URLs can expire; download authorized results while available. After the key expiry, prior conversations remain readable but live generation is blocked until a replacement key is provided.

References: [fal Agent SDK](https://fal.ai/docs/documentation/agent/sdk) · [Render free plan](https://render.com/docs/free)
