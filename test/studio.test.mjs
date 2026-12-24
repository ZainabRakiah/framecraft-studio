import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { start } from "../server.mjs";
import { allowedUrl, normalizeAsset, liveAdapter } from "../agent.mjs";

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "framecraft-"));
  let server;
  let base;
  const launch = async () => {
    server = await start({
      port: 0,
      dataPath: join(dir, "chat.json"),
      ...options,
    });
    base = "http://127.0.0.1:" + server.address().port;
  };
  const stop = async () => new Promise((r) => server.close(r));
  await launch();
  t.after(async () => {
    if (server.listening) await stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    launch,
    stop,
    get: () => base,
    async post(path, data, headers = {}) {
      const r = await fetch(base + path, {
        method: "POST",
        headers: {
          Origin: base,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(data),
      });
      return [r.status, await r.json()];
    },
    async read(path) {
      return (await fetch(base + path)).json();
    },
  };
}
test("offline UI and demo question, approval, original image, history reload and motion reuse", async (t) => {
  let time = 1000;
  const app = await fixture(t, { now: () => time });
  const html = await (await fetch(app.get())).text();
  assert.match(html, /Framecraft Studio/);
  const [status, c] = await app.post("/api/chats", {});
  assert.equal(status, 201);
  const at = "/api/chats/" + c.id;
  const turnId = randomUUID();
  let [, s] = await app.post(at + "/turns", {
    id: turnId,
    prompt: "Create a ceramics hero image",
  });
  assert.equal(s.turns[0].response.phase, "waiting_for_input");
  let p = s.turns[0].response.pending[0];
  [, s] = await app.post(at + "/answer", {
    inputId: p.id,
    answer: {
      kind: "answers",
      answers: [{ question_id: "placement", selected_option_ids: ["store"] }],
    },
  });
  p = s.turns[0].response.pending[0];
  assert.equal(p.kind, "approval");
  [, s] = await app.post(at + "/answer", {
    inputId: p.id,
    answer: { kind: "approval", decision: "approve" },
  });
  assert.equal(s.turns[0].response.phase, "running");
  time += 1200;
  [, s] = await app.post(at + "/sync", {});
  assert.equal(s.turns[0].response.status, "completed");
  const a = s.turns[0].response.artifacts[0];
  assert.equal((await fetch(app.get() + a.files[0].url)).status, 200);
  await app.stop();
  await app.launch();
  assert.equal((await app.read(at)).turns[0].response.artifacts[0].id, a.id);
  [, s] = await app.post(at + "/turns", {
    id: randomUUID(),
    prompt: "Animate as a short vertical video",
    attachment: { kind: "artifact", id: a.id },
  });
  p = s.turns[1].response.pending[0];
  [, s] = await app.post(at + "/answer", {
    inputId: p.id,
    answer: {
      kind: "answers",
      answers: [{ question_id: "placement", selected_option_ids: ["social"] }],
    },
  });
  p = s.turns[1].response.pending[0];
  [, s] = await app.post(at + "/answer", {
    inputId: p.id,
    answer: { kind: "approval", decision: "approve" },
  });
  time += 1200;
  [, s] = await app.post(at + "/sync", {});
  assert.equal(
    s.turns[1].response.artifacts[0].files[0].mime_type,
    "video/mp4",
  );
  assert.equal(
    (await fetch(app.get() + s.turns[1].response.artifacts[0].files[0].url))
      .status,
    200,
  );
});
test("guarded local POST, unsupported media, stale options and cancel", async (t) => {
  const app = await fixture(t);
  assert.equal(
    (await app.post("/api/chats", {}, { Origin: "https://outside.test" }))[0],
    403,
  );
  const [, c] = await app.post("/api/chats", {}),
    at = "/api/chats/" + c.id;
  assert.equal(
    (
      await app.post(at + "/turns", {
        id: randomUUID(),
        prompt: "Edit",
        attachment: { kind: "url", url: "https://127.0.0.1/private.png" },
      })
    )[0],
    400,
  );
  assert.equal(
    (
      await app.post(at + "/turns", {
        id: randomUUID(),
        prompt: "Edit",
        attachment: { kind: "artifact", id: "alien" },
      })
    )[0],
    400,
  );
  const id = randomUUID();
  let [, s] = await app.post(at + "/turns", { id, prompt: "Make a portrait" });
  const duplicate = await app.post(at + "/turns", {
    id,
    prompt: "Make a portrait",
  });
  assert.equal(duplicate[1].turns.length, 1);
  let p = s.turns[0].response.pending[0];
  assert.equal(
    (
      await app.post(at + "/answer", {
        inputId: p.id,
        answer: {
          kind: "answers",
          answers: [
            { question_id: "placement", selected_option_ids: ["wrong"] },
          ],
        },
      })
    )[0],
    400,
  );
  [, s] = await app.post(at + "/cancel", {});
  assert.equal(s.turns[0].response.status, "cancelled");
  for (const u of [
    "https://localhost/x",
    "https://a.b.internal",
    "https://user:p@site.com/a.png",
    "http://site.com/a.png",
    "https://127.1/a.png",
    "https://site.com:123/a.png",
  ])
    assert.equal(allowedUrl(u), null, u);
  assert.throws(() =>
    normalizeAsset({ kind: "file", mime: "image/png", base64: "YmFk" }),
  );
});
test("live path sends documented SDK shapes, requests approvals, reuses conversation, confirms charge", async (t) => {
  const calls = [];
  const provider = (status = "queued", phase = "queued", extra = {}) => ({
    id: "resp-1",
    status,
    fal: { phase, conversation_id: "conv-1" },
    output_text: "",
    artifacts: [],
    pending_inputs: [],
    ...extra,
  });
  const request = {
    id: "p1",
    kind: "approval",
    status: "pending",
    accepted_answers: ["approve", "reject"],
    prompt: "Approve?",
    target: { item_id: "step", revision: 1 },
  };
  const sdk = {
    storage: {
      upload: async (file, options) => {
        calls.push(["upload", file.type, options]);
        return "https://v3.fal.media/file.png";
      },
    },
    agent: {
      responses: {
        create: async (...args) => {
          calls.push(["create", ...args]);
          return provider();
        },
        retrieve: async (...args) => {
          calls.push(["retrieve", ...args]);
          return provider("in_progress", "waiting_for_input", {
            pending_inputs: [request],
          });
        },
        answer: async (...args) => {
          calls.push(["answer", ...args]);
          return provider("completed", "finished", {
            artifacts: [
              {
                id: "result-1",
                files: [
                  {
                    url: "https://v3.fal.media/output.png",
                    mime_type: "image/png",
                  },
                ],
              },
            ],
          });
        },
        cancel: async (...args) => {
          calls.push(["cancel", ...args]);
          return provider("cancelled", "finished");
        },
      },
    },
  };
  const app = await fixture(t, {
    live: true,
    agent: await liveAdapter(null, sdk),
  });
  const [, c] = await app.post("/api/chats", {});
  const at = "/api/chats/" + c.id;
  const id = randomUUID();
  assert.equal((await app.post(at + "/turns", { id, prompt: "Go" }))[0], 400);
  assert.equal(calls.length, 0);
  const media = {
    kind: "file",
    name: "input.png",
    mime: "image/png",
    base64: "iVBORw0KGgo=",
  };
  await app.post(at + "/turns", {
    id,
    prompt: "Go",
    confirmLive: true,
    attachment: media,
  });
  assert.equal(calls[0][0], "upload");
  assert.equal(calls[1][1].input[0].content[1].type, "input_image");
  assert.equal(
    calls[1][1].fal.generation_settings_overrides.reviewBeforeGenerating,
    true,
  );
  assert.equal(calls[1][2].idempotencyKey, id);
  await app.post(at + "/sync", {});
  assert.equal(calls.at(-1)[0], "retrieve");
  await app.post(at + "/answer", {
    inputId: "p1",
    answer: { kind: "approval", decision: "approve" },
  });
  assert.deepEqual(calls.at(-1)[2], {
    input_request_id: "p1",
    answer: { kind: "approval", decision: "approve" },
  });
  await app.post(at + "/turns", {
    id: randomUUID(),
    prompt: "Edit",
    attachment: { kind: "artifact", id: "result-1" },
    confirmLive: true,
  });
  assert.equal(calls.at(-1)[1].conversation, "conv-1");
  assert.deepEqual(calls.at(-1)[1].input[0].content[1], {
    type: "fal.input_artifact",
    artifact_id: "result-1",
  });
  await app.post(at + "/cancel", {});
  assert.equal(calls.at(-1)[0], "cancel");
});
test("live mode without credentials fails closed rather than producing an offline mock", async () => {
  await assert.rejects(
    start({ live: true, falKey: "", port: 0 }),
    /Set an Agent FAL_KEY/,
  );
});
