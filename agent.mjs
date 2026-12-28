import { isIP } from "node:net";

const imageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const videoTypes = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const mimeByExt = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
const starts = (b, a, offset = 0) => a.every((x, i) => b[offset + i] === x);
const at = (b, n, m) => b.subarray(n, n + m.length).toString("ascii") === m;

export const MAX_FILE = 12 * 1024 * 1024;
export const MAX_BODY = 18 * 1024 * 1024;
export const finished = (r) =>
  Boolean(r) &&
  (r.fal?.phase === "finished" ||
    (["completed", "cancelled", "failed", "incomplete"].includes(r.status) &&
      r.fal?.phase !== "waiting_for_input"));
export function allowedUrl(raw) {
  try {
    const u = new URL(raw);
    const h = u.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      u.port ||
      !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(h) ||
      isIP(h) ||
      [
        "local",
        "localhost",
        "internal",
        "lan",
        "test",
        "example",
        "invalid",
        "home",
      ].includes(h.split(".").at(-1))
    )
      return null;
    return u;
  } catch {
    return null;
  }
}
export function normalizeAsset(a) {
  if (!a || typeof a !== "object") throw new Error("Invalid attachment.");
  if (
    a.kind === "artifact" &&
    typeof a.id === "string" &&
    /^[A-Za-z0-9_-]{1,120}$/.test(a.id)
  )
    return { kind: "artifact", id: a.id };
  if (a.kind === "url" && typeof a.url === "string" && a.url.length <= 1500) {
    const u = allowedUrl(a.url);
    if (!u)
      throw new Error(
        "Use a public HTTPS media URL without credentials or a custom port.",
      );
    const mime =
      mimeByExt[u.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()] ||
      a.mime;
    if (!imageTypes.has(mime) && !videoTypes.has(mime))
      throw new Error(
        "Choose an image or video type for this direct media link.",
      );
    return {
      kind: "url",
      mime,
      url: u.href,
      name: u.pathname.split("/").at(-1).slice(0, 100) || u.hostname,
    };
  }
  if (
    a.kind === "file" &&
    typeof a.base64 === "string" &&
    a.base64.length <= Math.ceil((MAX_FILE * 4) / 3) + 4 &&
    /^[a-z0-9+/]+={0,2}$/i.test(a.base64)
  ) {
    const b = Buffer.from(a.base64, "base64");
    const type = a.mime;
    const checks = {
      "image/png": () => starts(b, [137, 80, 78, 71, 13, 10, 26, 10]),
      "image/jpeg": () => starts(b, [255, 216, 255]),
      "image/webp": () => at(b, 0, "RIFF") && at(b, 8, "WEBP"),
      "image/gif": () => at(b, 0, "GIF87a") || at(b, 0, "GIF89a"),
      "video/mp4": () => at(b, 4, "ftyp"),
      "video/quicktime": () => at(b, 4, "ftyp"),
      "video/webm": () => starts(b, [26, 69, 223, 163]),
    };
    if (b.length > MAX_FILE || !Object.hasOwn(checks, type) || !checks[type]())
      throw new Error(
        "Choose a valid PNG, JPG, WEBP, GIF, MP4, MOV or WEBM under 12 MiB.",
      );
    return {
      kind: "file",
      mime: type,
      base64: a.base64,
      name: String(a.name || "Media file").slice(0, 100),
    };
  }
  throw new Error(
    "Attachment could not be read. Use a supported image/video under 12 MiB.",
  );
}
export function filePart(url, mime) {
  return imageTypes.has(mime)
    ? { type: "input_image", image_url: url }
    : { type: "input_file", file_url: url, mime_type: mime };
}
export const APPROVED_MODELS = new Set([
  "fal-ai/flux/schnell", "fal-ai/flux/dev",
  "google/nano-banana-2.1", "openai/gpt-image-2",
  "google/nano-banana-2.1/edit", "openai/gpt-image-2/edit",
]);

export function approvedGeneration(response, request) {
  const op = response.output?.find((item) =>
    item.type === "fal.operation" && item.id === request.target?.item_id);
  if (!op || !APPROVED_MODELS.has(op.name)) return false;
  const match = request.prompt?.match(/\$([0-9]+(?:\.[0-9]+)?)/);
  return Boolean(match && Number(match[1]) <= 0.10);
}

export async function liveAdapter(key, client) {
  const fal =
    client ??
    (await import("@fal-ai/client")).createFalClient({ credentials: key });
  const api = fal.agent.responses;
  const mutations = { timeoutMs: 30_000 };
  return {
    async create(chat, turn, asset) {
      // The user role contains the creative brief, not app policy or assistant instructions.
      // Model selection, approval limits, and media scope are enforced through the SDK
      // options, provider permissions, and the server-side approval gate.
      const content = [{ type: "input_text", text: turn.prompt }];
      if (asset && asset.mime?.startsWith("video/"))
        throw new Error("Image-only mode does not accept video attachments.");
      if (asset?.kind === "url") content.push(filePart(asset.url, asset.mime));
      if (asset?.kind === "file") {
        const url = await fal.storage.upload(
          new File([Buffer.from(asset.base64, "base64")], asset.name, {
            type: asset.mime,
          }),
          { lifecycle: { expiresIn: "1d" } },
        );
        content.push(filePart(url, asset.mime));
      }
      if (asset?.kind === "artifact")
        content.push({ type: "fal.input_artifact", artifact_id: asset.id });
      return api.create(
        {
          ...(chat.falId ? { conversation: chat.falId } : {}),
          input: [{ role: "user", content }],
          fal: {
            on_ambiguity: "ask",
            generation_settings_overrides: {
              reviewBeforeGenerating: true,
              preferredModels: { "text-to-image": "fal-ai/flux/schnell" },
            },
          },
        },
        { ...mutations, idempotencyKey: turn.id },
      );
    },
    retrieve: (id) => api.retrieve(id, { timeoutMs: 15_000 }),
    answer: (id, input_request_id, answer, answerKey) =>
      api.answer(
        id,
        { input_request_id, answer },
        { ...mutations, idempotencyKey: answerKey },
      ),
    cancel: (id) => api.cancel(id, mutations),
  };
}
export function normalizeAnswer(request, answer) {
  if (
    request.kind === "approval" &&
    answer?.kind === "approval" &&
    request.accepted_answers.includes(answer.decision)
  )
    return { kind: "approval", decision: answer.decision };
  if (
    request.kind !== "clarification" ||
    answer?.kind !== "answers" ||
    answer.answers?.length !== request.questions.length
  )
    throw new Error("Answer every question or choose a supported decision.");
  const result = [];
  for (const q of request.questions) {
    const list = answer.answers.filter((a) => a?.question_id === q.id);
    const a = list[0];
    const opts = a?.selected_option_ids;
    const value = typeof a?.text === "string" ? a.text.trim() : "";
    if (
      list.length !== 1 ||
      !Array.isArray(opts) ||
      opts.length > Math.min(q.multiple ? 20 : 1, q.options.length) ||
      new Set(opts).size !== opts.length ||
      opts.some((id) => !q.options.some((o) => o.id === id)) ||
      value.length > 2000 ||
      (value && !q.allow_text) ||
      (!opts.length && !value)
    )
      throw new Error("Use the displayed options or enter text where allowed.");
    result.push({
      question_id: q.id,
      selected_option_ids: opts,
      ...(value ? { text: value } : {}),
    });
  }
  return { kind: "answers", answers: result };
}
export function demoResponse(turn, stage = "clarify") {
  const { id } = turn;
  const video = /\b(video|motion|animate|reel|clip)\b/i.test(turn.prompt);
  const edit =
    turn.attachment?.kind === "artifact" ||
    /\b(edit|warmer|refine|adjust)\b/i.test(turn.prompt);
  const status =
    stage === "cancelled"
      ? "cancelled"
      : stage === "complete"
        ? "completed"
        : "in_progress";
  const phase = ["cancelled", "complete"].includes(stage)
    ? "finished"
    : stage === "generating"
      ? "running"
      : "waiting_for_input";
  let output_text = "";
  let pending_inputs = [];
  let artifacts = [];
  const pending = (kind, extra) => ({
    id: id + "-" + kind,
    kind,
    status: "pending",
    type: "fal.input_request",
    ...extra,
  });
  if (stage === "clarify") {
    output_text = "This preview shows how the studio asks for missing details.";
    pending_inputs = [
      pending("clarification", {
        prompt: "Where will this creative appear?",
        questions: [
          {
            id: "placement",
            text: "Choose a placement",
            multiple: false,
            allow_text: true,
            options: [
              { id: "store", label: "Online shop" },
              { id: "social", label: "Social post or reel" },
            ],
          },
        ],
      }),
    ];
  } else if (stage === "approve") {
    output_text = video
      ? "Preview plan: start with the product as the main subject, then preview a short motion ad."
      : "Preview plan: keep the product as the main subject and use a simple studio setup.";
    pending_inputs = [
      pending("approval", {
        prompt:
          "Show a bundled sample? This does not send media to fal or spend credits.",
        accepted_answers: ["approve", "reject"],
        target: { item_id: "demo-plan", revision: 1 },
      }),
    ];
  } else if (stage === "generating")
    output_text = "Loading a bundled preview. No model is running.";
  else if (stage === "cancelled")
    output_text = "The preview stopped. No API call was made.";
  else if (stage === "complete") {
    output_text =
      "This is a bundled sample, not media generated from your prompt or attachment.";
    artifacts = [
      {
        id: id + "-asset",
        type: "fal.artifact",
        kind: "media",
        revision: 1,
        media_type: video ? "video" : "image",
        files: [
          {
            role: "output",
            url: video
              ? "/sample-motion.mp4"
              : edit
                ? "/sample-warm.svg"
                : "/sample-studio.svg",
            mime_type: video ? "video/mp4" : "image/svg+xml",
          },
        ],
      },
    ];
  }
  return {
    id,
    status,
    fal: { phase },
    output_text,
    pending_inputs,
    artifacts,
    output:
      stage === "generating"
        ? [
            {
              type: "fal.operation",
              name: "Load bundled preview",
              status: "in_progress",
            },
          ]
        : [],
  };
}
