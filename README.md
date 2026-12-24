# Framecraft Studio

**A chat workspace for taking one product photo from a brief to a hero image, then to a motion ad in the same conversation.** A seller can add a reference, ask for a result in plain language, respond to clarifying questions, review a proposed generation, keep the result, and use it again in a follow-up.

## Run it for free

Requires **Node.js 22.22 or later**. Extract the ZIP, open a terminal inside the folder with `package.json`, and run:

```text
npm start
```

Open **http://127.0.0.1:3333**. Demo mode uses built-in Node modules and bundled files; it needs **no install, account, API key, credits, or network access**. Stop it with Ctrl+C. The first run creates a private local history file under `.studio-data/`.

1. Click **Product hero**, then **Send**. Choose *Online shop* and send the answer.
2. Click **Approve**. The studio displays the bundled mug illustration. You can save it via **Download sample**.
3. Click **Use in next edit** and send "Animate this as a short vertical video". Choose a destination and approve. A bundled MP4 plays inline.
4. Reload. The conversation and both result records should still be available. Start another conversation to see separate history.
5. To show the alternate exit path, start another turn and click **Decline** or **Cancel turn**.

**Offline is a UI demonstration, not an AI generation claim.** It exercises the same kinds of state transitions as the live adapter, but shows deterministic sample assets included in the project. Files and links are not sent anywhere in offline mode. The mug illustrations and short animated pan are project-created fixtures, not customer work or fal outputs.

## Live fal Agent mode

This is a **private localhost prototype**, not a public service. Live use requires an authorized fal account, an **Agent-permission API key**, and approved generation credits. Do not spend anything if your budget is zero. No real fal call was made in this project run.

1. From the project folder, run `npm ci`.
2. Copy `.env.example` to a new file named `.env`. Set `STUDIO_MODE=live` and add your Agent key as `FAL_KEY=...`. Never paste the key into the browser or put it in a shared archive, video, or repo.
3. Run `npm start` again. The header should say **Live · fal Agent** and the compose box should ask for consent.
4. For a first live check when authorized, use a harmless test asset, choose one still image, and review the agent’s approval before confirming any billable work. The code requests fal's `reviewBeforeGenerating` option. It does not implement a monetary hard cap.
5. In live mode, use a PNG/JPG/WEBP/GIF, MP4/MOV/WEBM, or a direct public HTTPS media URL. Uploads are capped at 12 MiB. The live SDK uploads a local file to fal storage with a one-day lifecycle request; a reference URL is passed to the provider and never fetched by this app server. Do not send confidential or third-party media you do not have permission to share. Output URLs may expire; download important results while available. A particular model can reject formats it does not support.

### How it is wired

* `agent.mjs` uses the pinned **`@fal-ai/client@1.11.0-alpha.4` fal Agent SDK**. `responses.create` starts a turn and returns the response ID; `responses.retrieve` is polled for full snapshots; `responses.answer` resumes the same turn with the user's choice; `responses.cancel` requests cancellation. No model endpoint is hardcoded. Live generation asks for review and clarification through documented SDK options.
* In a follow-up, the saved fal conversation ID preserves context. When an artifact is selected, it is sent as a `fal.input_artifact` part instead of uploading another copy. A new storyboard has its own history and starts a new fal conversation.
* `server.mjs` binds to loopback, checks request origin, validates media input and only accepts owned-in-conversation artifact IDs, records changes atomically, and keeps the facilitator key on the server. Client turn IDs and persisted answer keys limit duplicate mutations. A dropped browser poll is not cancellation, and the app does not automatically rerun a paid operation after an uncertain submission.
* `public/` is a small browser client with the chat, request controls, recent conversations, statuses and inline image/video previews. Text is rendered as text, not injected as HTML. It labels the local fixtures separately from actual provider output.

### Verification and limitations

Run `npm test` for three integration tests. They cover localhost navigation and assets, clarification, approval, image and video stages, persisted history, reference validation, cancellation, and exact live SDK request shapes with a mock. No fal credentials or charges required. The tests do **not** verify actual model execution, cost or latency, or every image/video editing model. Provider output files remain provider URLs rather than a permanent asset backup.

Not ready for public hosting: this is intentionally a single-user localhost app with a local JSON store. A public version would need per-user auth and authorization, durable private storage, abuse controls and rate limits, audit logs, provider-side spend limits, and operational monitoring. Large files and simultaneous users are out of scope. Do not set public hosting settings or add a tunnel.

Official references: [SDK](https://fal.ai/docs/documentation/agent/sdk) · [Questions and approvals](https://fal.ai/docs/documentation/agent/sdk/inputs) · [Media and costs](https://fal.ai/docs/documentation/agent/sdk/media).
