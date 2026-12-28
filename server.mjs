import { createServer } from "node:http";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  existsSync,
  chmodSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  allowedUrl,
  approvedGeneration,
  normalizeAsset,
  normalizeAnswer,
  MAX_BODY,
  liveAdapter,
  demoResponse,
  finished,
} from "./agent.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(ROOT, "public");
const TYPES = {
  "/": "text/html; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
  "/sample-studio.svg": "image/svg+xml",
  "/sample-warm.svg": "image/svg+xml",
  "/sample-motion.mp4": "video/mp4",
};
const idRe = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const fail = (message, status = 400) =>
  Object.assign(new Error(message), { status });
const publicError = (e) =>
  ({
    401: "The fal key was rejected. Check that it is a valid server-side Agent key.",
    402: "fal reported a billing problem. Check the account balance before trying again.",
    403: "fal refused this action. Check Agent permissions and whether this account can use the feature.",
    429: "fal throttled this request. Wait a moment and refresh the existing response.",
  })[e?.status ?? e?.statusCode] ||
  "fal did not confirm this action. Check the existing response before sending a new request.";

function localData(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { chats: [] };
  return {
    db,
    save() {
      writeFileSync(path + ".tmp", JSON.stringify(db, null, 2), {
        mode: 0o600,
      });
      chmodSync(path + ".tmp", 0o600);
      renameSync(path + ".tmp", path);
    },
  };
}
async function hostedData(url) {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS studio_history (id integer PRIMARY KEY, payload jsonb NOT NULL)");
    await pool.query("INSERT INTO studio_history VALUES (1, $1) ON CONFLICT DO NOTHING", [JSON.stringify({chats:[], approvals:[]})]);
    const { rows } = await pool.query("SELECT payload FROM studio_history WHERE id=1");
    const db = rows[0].payload;
    let tail = Promise.resolve();
    return {
      db,
      save() {
        const payload = JSON.stringify(db);
        const task = tail.catch(() => {}).then(() =>
          pool.query("UPDATE studio_history SET payload=$1 WHERE id=1", [payload]));
        tail = task;
        return task;
      },
      close: () => pool.end(),
    };
  } catch (e) {
    await pool.end();
    throw new Error("Could not initialize hosted history.");
  }
}
function viewTurn(t) {
  const r = t.response;
  const fileSafe = (f) =>
    typeof f.url === "string" &&
    (f.url.startsWith("/sample-") || allowedUrl(f.url)) &&
    typeof f.mime_type === "string" &&
    /^(image|video|audio)\//.test(f.mime_type);
  return {
    id: t.id,
    prompt: t.prompt,
    attachment: t.attachment,
    createdAt: t.createdAt,
    notice: t.notice,
    response: r && {
      status: r.status,
      phase: r.fal?.phase,
      text: r.output_text || "",
      pending: (r.pending_inputs ?? []).filter((x) => x.status === "pending"),
      operations: (r.output ?? [])
        .filter((x) => x.type === "fal.operation")
        .map((x) => ({
          label: x.name,
          status: x.status,
          progress: x.progress?.message,
        })),
      plan: (r.output ?? [])
        .flatMap((x) => (x.type === "message" ? (x.content ?? []) : []))
        .filter((x) => x?.type === "fal.block" && x.kind === "plan")
        .map((x) => ({
          title: x.data?.title,
          steps: x.data?.steps?.map((s) => s.label) ?? [],
        })),
      artifacts: (r.final_artifacts?.length
        ? r.final_artifacts
        : (r.artifacts ?? [])
      )
        .map((a) => ({
          id: a.id,
          mediaType: a.media_type,
          files: (a.files ?? []).filter(fileSafe),
        }))
        .filter((a) => a.files.length),
      cost: r.usage?.cost ?? null,
      error: r.error
        ? "The agent reported a failure. Review your prompt and account before retrying."
        : null,
    },
  };
}
const chatView = (c) => ({
  id: c.id,
  title: c.title,
  updatedAt: c.updatedAt,
  mode: c.mode,
  turns: c.turns.map(viewTurn),
});
async function body(req) {
  if (!String(req.headers["content-type"] || "").startsWith("application/json"))
    throw fail("JSON required.", 415);
  if (Number(req.headers["content-length"]) > MAX_BODY)
    throw fail("File is too large.", 413);
  const arr = [];
  let len = 0;
  for await (const c of req) {
    len += c.length;
    if (len > MAX_BODY) throw fail("File is too large.", 413);
    arr.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(arr).toString("utf8"));
  } catch {
    throw fail("Invalid JSON.");
  }
}
export async function start({
  port = Number(process.env.PORT || 3333),
  dataPath = process.env.DATA_PATH ||
    resolve(ROOT, ".studio-data/history.json"),
  live = process.env.STUDIO_MODE === "live",
  agent,
  falKey = process.env.FAL_KEY,
  now = Date.now,
  origin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL,
  reviewUser = process.env.REVIEW_USER,
  reviewPassword = process.env.REVIEW_PASSWORD,
  maxApprovals = Number(process.env.MAX_APPROVALS || 4),
  keyExpires = process.env.KEY_EXPIRES,
  databaseUrl = process.env.DATABASE_URL,
  dataStore,
} = {}) {
  const publicOrigin = origin ? new URL(origin) : null;
  if (publicOrigin && (publicOrigin.protocol !== "https:" ||
      publicOrigin.origin !== origin || !reviewUser ||
      !reviewPassword || reviewPassword.length < 16)) {
    throw new Error("Hosted mode requires HTTPS origin and strong review credentials.");
  }
  if (publicOrigin && ((!databaseUrl && !dataStore) || (live && !keyExpires)))
    throw new Error("Hosted review requires persistent storage and an expiry for live access.");
  if (!Number.isInteger(maxApprovals) || maxApprovals < 1 || maxApprovals > 20)
    throw new Error("MAX_APPROVALS must be between 1 and 20.");
  const auth = publicOrigin ? Buffer.from("Basic " +
    Buffer.from(reviewUser + ":" + reviewPassword).toString("base64")) : null;
  const accessAllowed = (header) => {
    const value = Buffer.from(header || "");
    return !auth || (value.length === auth.length && timingSafeEqual(value, auth));
  };
  if (live && !agent && !falKey)
    throw new Error(
      "Set an Agent FAL_KEY on the server, or leave STUDIO_MODE set to demo.",
    );
  const mode = live ? "live" : "demo",
    adapter = live ? (agent ?? (await liveAdapter(falKey))) : null;
  const { db, save, close } = dataStore ?? (publicOrigin
    ? await hostedData(databaseUrl)
    : localData(dataPath));
  db.approvals ??= [];
  const ensureLive = () => {
    if (keyExpires && (!Number.isFinite(Date.parse(keyExpires)) ||
        now() >= Date.parse(keyExpires)))
      throw fail("The evaluation key expired; no provider action was sent.", 403);
  };
  const ongoing = new Set();
  async function locked(chat, fn) {
    if (ongoing.has(chat.id))
      throw fail("This conversation is syncing. Try again in a moment.", 409);
    ongoing.add(chat.id);
    try {
      return await fn();
    } finally {
      ongoing.delete(chat.id);
    }
  }
  function latest(c) {
    return c.turns.at(-1);
  }
  async function snapshot(c, t, r) {
    // The SDK derives these views via getters. Persist them explicitly so
    // reloaded history is complete, even after a process restart.
    t.response = {
      ...r,
      output_text: r.output_text ?? "",
      pending_inputs: r.pending_inputs ?? [],
      artifacts: r.artifacts ?? [],
      final_artifacts: r.final_artifacts ?? [],
    };
    c.falId = r.fal?.conversation_id || c.falId;
    t.notice = null;
    c.updatedAt = now();
    await save();
  }
  const server = createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' https: blob:; media-src 'self' https: blob:; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, {ok:true});
      const host = req.headers.host;
      if (publicOrigin) {
        if (host !== publicOrigin.host)
          throw fail("Unexpected host.", 403);
        if (!accessAllowed(req.headers.authorization)) {
          res.setHeader("WWW-Authenticate", 'Basic realm="Framecraft review", charset="UTF-8"');
          return send(401, { error: "Reviewer login required." });
        }
        res.setHeader("Strict-Transport-Security", "max-age=31536000");
      } else if (!/^127\.0\.0\.1(?::\d+)?$|^localhost(?::\d+)?$/.test(host ?? "")) {
        throw fail("This private studio only accepts a local host.", 403);
      }
      if (req.method === "POST" && req.headers.origin !== (origin || `http://${host}`))
        throw fail("Request origin not allowed.", 403);
      const path = new URL(req.url, "http://localhost").pathname;
      if (req.method === "GET" && Object.hasOwn(TYPES, path)) {
        res.writeHead(200, {
          "Content-Type": TYPES[path],
          "Cache-Control": publicOrigin ? "private, no-store" : "no-cache",
        });
        return res.end(
          readFileSync(
            resolve(PUBLIC, path === "/" ? "index.html" : path.slice(1)),
          ),
        );
      }
      if (path === "/api/state" && req.method === "GET")
        return send(200, {
          mode,
          remainingApprovals: live ? Math.max(0, maxApprovals - db.approvals.length) : null,
          chats: db.chats.filter((c) => c.mode === mode).map(chatView),
        });
      if (path === "/api/chats" && req.method === "POST") {
        const data = await body(req);
        const c = {
          id: randomUUID(),
          title:
            String(data?.title || "New storyboard")
              .trim()
              .slice(0, 100) || "New storyboard",
          mode,
          updatedAt: now(),
          turns: [],
        };
        db.chats.unshift(c);
        await save();
        return send(201, chatView(c));
      }
      const match = path.match(
        /^\/api\/chats\/([^/]+)(?:\/(turns|sync|answer|cancel))?$/,
      );
      if (!match) throw fail("Not found.", 404);
      const c = db.chats.find((x) => x.id === match[1] && x.mode === mode);
      if (!c) throw fail("Conversation not found.", 404);
      if (!match[2] && req.method === "GET") return send(200, chatView(c));
      if (req.method !== "POST") throw fail("Method not allowed.", 405);
      const data = await body(req);
      const action = match[2];
      await locked(c, async () => {
        let t = latest(c);
        if (action === "turns") {
          if (typeof data?.id !== "string" || !idRe.test(data.id))
            throw fail("Invalid request ID.");
          if (c.turns.some((x) => x.id === data.id)) return;
          if (t?.response && !finished(t.response))
            throw fail("Finish or cancel the current turn first.", 409);
          const prompt =
            typeof data.prompt === "string" ? data.prompt : "";
          if (!prompt.trim() || prompt.length > 3000)
            throw fail("Describe your idea in 1–3,000 characters.");
          if (live && data.confirmLive !== true)
            throw fail("Confirm the live request before sending it to fal.");
          if (live) {
            ensureLive();
            if (db.approvals.length >= maxApprovals) throw fail("Evaluation image limit reached.", 429);
            if (/\b(video|motion|animate|animation|audio|music|soundtrack|reel|mp4)\b/i.test(prompt))
              throw fail("This evaluation supports still images only.");
          }
          let asset;
          try {
            asset = data.attachment ? normalizeAsset(data.attachment) : null;
          } catch (e) {
            throw fail(e.message);
          }
          if (
            asset?.kind === "artifact" &&
            !c.turns.some((t) =>
              (t.response?.artifacts ?? []).some((a) => a.id === asset.id),
            )
          )
            throw fail("Choose a generated asset from this conversation.");
          if (live && asset?.mime?.startsWith("video/"))
            throw fail("Only image references are supported in live mode.");
          const attachment = asset
            ? {
                kind: asset.kind,
                name: asset.name ?? "Previous generation",
                mime: asset.mime ?? null,
              }
            : null;
          t = {
            id: data.id,
            prompt,
            attachment,
            createdAt: now(),
            response: null,
          };
          c.turns.push(t);
          if (c.turns.length === 1 && c.title === "New storyboard")
            c.title = prompt.slice(0, 55);
          await save();
          if (!live) return snapshot(c, t, demoResponse(t));
          try {
            await snapshot(c, t, await adapter.create(c, t, asset));
          } catch (e) {
            t.notice = publicError(e);
            await save();
          }
          return;
        }
        if (!t?.response) throw fail("There is no active response.", 409);
        if (action === "sync") {
          if (finished(t.response)) return;
          if (!live) {
            if (t.demoReady && now() >= t.demoReady)
              await snapshot(c, t, demoResponse(t, "complete"));
            return;
          }
          try {
            await snapshot(c, t, await adapter.retrieve(t.response.id));
          } catch (e) {
            t.notice = publicError(e);
            await save();
          }
          return;
        }
        if (finished(t.response))
          throw fail("That turn has already ended.", 409);
        if (action === "cancel") {
          if (!live) return snapshot(c, t, demoResponse(t, "cancelled"));
          try {
            await snapshot(c, t, await adapter.cancel(t.response.id));
          } catch (e) {
            t.notice = publicError(e);
            await save();
          }
          return;
        }
        if (action === "answer") {
          const p = (t.response.pending_inputs ?? []).find(
            (x) => x.id === data.inputId && x.status === "pending",
          );
          if (!p)
            throw fail(
              "That question is no longer pending. Refresh the response.",
              409,
            );
          let answer;
          try {
            answer = normalizeAnswer(p, data.answer);
          } catch (e) {
            throw fail(e.message);
          }
          if (!live) {
            if (answer.kind === "answers")
              return snapshot(c, t, demoResponse(t, "approve"));
            if (answer.decision === "reject")
              return snapshot(c, t, demoResponse(t, "cancelled"));
            t.demoReady = now() + 1000;
            return snapshot(c, t, demoResponse(t, "generating"));
          }
          // Stable key for each pending request/answer pair. Never submit automatically.
          ensureLive();
          if (answer.kind === "approval" && answer.decision === "approve") {
            if (!approvedGeneration(t.response, p))
              throw fail("Generation blocked: model or estimated cost is not on the evaluation allowlist.", 403);
            const token = t.id + ":" + p.id;
            if (!db.approvals.includes(token)) {
              if (db.approvals.length >= maxApprovals)
                throw fail("Evaluation image limit reached.", 429);
              db.approvals.push(token);
              await save();
            }
          }
          const serialized = JSON.stringify(answer);
          t.savedAnswers ??= {};
          if (t.savedAnswers[p.id] && t.savedAnswers[p.id].body !== serialized)
            throw fail(
              "A different answer was already sent. Refresh before continuing.",
              409,
            );
          const record = (t.savedAnswers[p.id] ??= {
            key: randomUUID(),
            body: serialized,
          });
          await save();
          try {
            await snapshot(
              c,
              t,
              await adapter.answer(t.response.id, p.id, answer, record.key),
            );
          } catch (e) {
            t.notice = publicError(e);
            await save();
          }
          return;
        }
        throw fail("Not found.", 404);
      });
      return send(200, chatView(c));
    } catch (e) {
      // Never return the provider request, credentials, response stack or raw upload.
      return send(e.status ?? 500, {
        error: e.status
          ? e.message
          : "Could not complete this action. Please try again.",
      });
    }
  });
  await new Promise((ok, reject) => {
    server.once("error", reject);
    server.listen(port, publicOrigin ? "0.0.0.0" : "127.0.0.1", ok);
  });
  if (close) server.once("close", () => { void close(); });
  return server;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  start()
    .then((s) =>
      console.log(
        `Framecraft Studio running at http://127.0.0.1:${s.address().port}`,
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
