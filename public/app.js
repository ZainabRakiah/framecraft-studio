const $ = (id) => document.getElementById(id);
const E = (tag, text, attrs = {}) => {
  let n = document.createElement(tag);
  if (text) n.textContent = text;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const B = (label, on, style = "") => {
  let b = E("button", label, { type: "button", class: style });
  b.onclick = on;
  return b;
};
let chats = [],
  mode = "demo",
  active = null,
  attachment = null,
  busy = false,
  polling = false;
const get = () => chats.find((c) => c.id === active),
  current = () => get()?.turns.at(-1)?.response;
const ended = (r) =>
  r &&
  (r.phase === "finished" ||
    (["completed", "failed", "cancelled", "incomplete"].includes(r.status) &&
      r.phase !== "waiting_for_input"));
async function api(path, data) {
  let r = await fetch(
    path,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  let j = await r.json();
  if (!r.ok) throw Error(j.error);
  return j;
}
const err = (m) => {
  $("error").hidden = !m;
  $("error").textContent = m || "";
};
function update(c) {
  let i = chats.findIndex((x) => x.id === c.id);
  i < 0 ? chats.unshift(c) : chats.splice(i, 1, c);
}
function selected(id) {
  active = id;
  localStorage.setItem("active-" + mode, id || "");
  attachment = null;
  err();
  $("prompt").value = "";
  render(true);
}
function enabled() {
  $("send").disabled = Boolean(busy || (current() && !ended(current())));
}
function paintReference() {
  let r = $("reference");
  r.hidden = !attachment;
  r.replaceChildren();
  if (attachment)
    r.append(
      E("span", attachment.name || attachment.url || "Previous generation"),
      B("Remove", () => {
        attachment = null;
        paintReference();
      }),
    );
}
function welcome() {
  let h = E("section", null, { class: "hero" });
  h.append(E("div", "FROM BRIEF TO FRAME", { class: "label" }));
  let title = E("h1", "Build a ");
  title.append(E("em", "product shot."));
  h.append(
    title,
    E(
      "p",
      "Describe an image or an edit. Add a reference, then refine the result in the same conversation.",
    ),
  );
  let row = E("div", null, { class: "row" });
  for (let [label, brief] of [
    [
      "Product hero",
      "Make a studio-quality hero image of a handmade ceramic mug.",
    ],
    ...(mode === "demo" ? [[
      "Motion preview", "Create a short vertical motion ad for a handmade ceramic mug.",
    ]] : [[
      "Editorial shot", "Create a square editorial image of a glass perfume bottle on a textured stone plinth.",
    ]]),
    ["Image edit", "Edit the attached photo with warmer studio lighting."],
  ])
    row.append(
      B(label, () => {
        $("prompt").value = brief;
        $("prompt").focus();
      }),
    );
  h.append(row);
  return h;
}
function pendingCard(p) {
  let f = E("form", null, { class: "card" });
  f.onsubmit = (e) => e.preventDefault();
  f.append(
    E(
      "strong",
      p.kind === "approval" ? "Approval needed" : "Quick clarification",
    ),
    E("p", p.prompt),
  );
  if (p.kind === "approval") {
    let row = E("div", null, { class: "row" });
    for (let decision of p.accepted_answers)
      row.append(
        B(
          decision === "approve" ? "Approve" : "Decline",
          () =>
            action("answer", {
              inputId: p.id,
              answer: { kind: "approval", decision },
            }),
          decision === "approve" ? "primary" : "",
        ),
      );
    f.append(row);
  } else {
    for (let q of p.questions) {
      let set = E("fieldset");
      set.append(E("legend", q.text));
      for (let o of q.options) {
        let label = E("label");
        label.append(
          E("input", null, {
            type: q.multiple ? "checkbox" : "radio",
            name: q.id,
            value: o.id,
          }),
          " " + o.label + (o.description ? " · " + o.description : ""),
        );
        set.append(label);
      }
      if (q.allow_text)
        set.append(
          E("textarea", null, {
            name: q.id + "_text",
            "aria-label": q.text + " (own answer)",
            placeholder: "Or write your answer",
            maxlength: "2000",
          }),
        );
      f.append(set);
    }
    f.append(E("button", "Send answer", { class: "primary" }));
    f.onsubmit = (e) => {
      e.preventDefault();
      let d = new FormData(f);
      action("answer", {
        inputId: p.id,
        answer: {
          kind: "answers",
          answers: p.questions.map((q) => ({
            question_id: q.id,
            selected_option_ids: d.getAll(q.id),
            text: d.get(q.id + "_text") || "",
          })),
        },
      });
    };
  }
  return f;
}
function turn(t, latest) {
  const out = E("article", null, { class: "turn" });
  let u = E("div", t.prompt, { class: "user" });
  if (t.attachment) u.append(E("small", "Reference: " + t.attachment.name));
  out.append(u);
  let a = E("section", null, { class: "answer" });
  a.append(
    E(
      "div",
      mode === "live"
        ? "FRAMECRAFT · FAL AGENT"
        : "FRAMECRAFT · ILLUSTRATIVE PREVIEW",
      { class: "label" },
    ),
  );
  out.append(a);
  let r = t.response;
  if (!r) {
    a.append(E("p", t.notice || "No response confirmed."));
    return out;
  }
  const labels = {
    queued: "Queued",
    in_progress: "Working",
    completed: "Complete",
    failed: "Failed",
    cancelled: "Cancelled",
    incomplete: "Incomplete",
  };
  a.append(
    E(
      "p",
      r.phase === "waiting_for_input"
        ? "Waiting for you"
        : r.phase === "cancelling"
          ? "Cancelling"
          : labels[r.status] || r.status,
    ),
  );
  if (r.text) a.append(E("p", r.text));
  if (t.notice || r.error) a.append(E("p", t.notice || r.error));
  for (let plan of r.plan || [])
    if (plan.steps.length) {
      let card = E("section", null, { class: "card" }),
        list = E("ol");
      list.append(...plan.steps.map((s) => E("li", s)));
      card.append(E("strong", plan.title || "Plan"), list);
      a.append(card);
    }
  for (let op of r.operations || [])
    a.append(
      E(
        "p",
        op.label + " · " + op.status + (op.progress ? " · " + op.progress : ""),
      ),
    );
  for (let item of r.artifacts || [])
    for (let f of item.files) {
      let media = E("figure"),
        caption = E("figcaption", null, { class: "row" });
      const type = f.mime_type.split("/")[0];
      if (f.url_expires_at && Date.parse(f.url_expires_at) < Date.now())
        media.append(
          E(
            "p",
            "This file URL expired. The result record remains in history.",
          ),
        );
      else
        media.append(
          type === "image"
            ? E("img", null, {
                src: f.url,
                alt:
                  mode === "demo"
                    ? "Bundled mug illustration"
                    : "Generated image",
                loading: "lazy",
              })
            : E(type, null, {
                src: f.url,
                controls: "",
                preload: "metadata",
                playsinline: "",
                "aria-label":
                  mode === "demo" ? "Bundled motion sample" : "Generated media",
              }),
        );
      let link = E(
        "a",
        mode === "demo" ? "Download sample" : "Open original to save",
        { href: f.url, target: "_blank", rel: "noopener noreferrer" },
      );
      if (mode === "demo") link.download = "";
      caption.append(
        link,
        B("Use in next edit", () => {
          attachment = {
            kind: "artifact",
            id: item.id,
            name: "Previous generation",
          };
          paintReference();
          $("prompt").focus();
        }),
      );
      media.append(caption);
      a.append(media);
    }
  if (!ended(r) && latest) {
    for (let p of r.pending || []) a.append(pendingCard(p));
    a.append(B("Cancel turn", () => action("cancel", {})));
  }
  return out;
}
function render(scroll = false) {
  let c = get(),
    h = $("history"),
    pane = $("chat"),
    old = pane.scrollTop;
  $("title").textContent = c?.title || "New storyboard";
  $("mode").textContent =
    mode === "live" ? "Live · fal Agent" : "Offline preview · no charges";
  $("live").hidden = mode !== "live";
  $("file").accept = mode === "live" ? "image/png,image/jpeg,image/webp,image/gif" : "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm";
  $("kind").querySelector('option[value="video/mp4"]').hidden = mode === "live";
  $("prompt").placeholder = mode === "live" ? "Describe a new image or edit…" : "Describe an image, edit or preview…";
  $("note").textContent =
    mode === "demo"
      ? "Sample media only. No model runs, uploads, or charges."
      : "Image-only evaluation. Each supported generation requires review.";
  h.replaceChildren(
    ...[...chats]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((c) => {
        let b = B(c.title, () => {
          if (!busy) selected(c.id);
        });
        if (c.id === active) b.setAttribute("aria-current", "true");
        return b;
      }),
  );
  pane.replaceChildren(
    ...(c?.turns?.length
      ? c.turns.map((t, i) => turn(t, i === c.turns.length - 1))
      : [welcome()]),
  );
  pane.scrollTop = scroll ? pane.scrollHeight : old;
  paintReference();
  enabled();
}
async function action(op, data) {
  if (!active || busy) return;
  busy = true;
  err();
  enabled();
  try {
    update(await api("/api/chats/" + active + "/" + op, data));
    render(true);
  } catch (e) {
    err(e.message);
  } finally {
    busy = false;
    enabled();
  }
}
$("new").onclick = () => {
  if (!busy) selected(null);
};
$("attach").onclick = () => $("file").click();
$("file").onchange = () => {
  let f = $("file").files[0];
  $("file").value = "";
  if (!f) return;
  if (f.size > 12 * 1024 * 1024) return err("Choose a file under 12 MiB.");
  let r = new FileReader();
  r.onload = () => {
    attachment = {
      kind: "file",
      name: f.name,
      mime: f.type,
      base64: String(r.result).split(",")[1],
    };
    paintReference();
  };
  r.onerror = () => err("Could not read this file.");
  r.readAsDataURL(f);
};
$("link").onclick = () => $("url-dialog").showModal();
$("url-close").onclick = () => $("url-dialog").close();
$("url-form").onsubmit = (e) => {
  e.preventDefault();
  let url = $("url").value.trim();
  if (!url.startsWith("https://")) return err("Use a public HTTPS media URL.");
  attachment = { kind: "url", url, mime: $("kind").value, name: url };
  $("url-dialog").close();
  paintReference();
};
$("compose").onsubmit = async (e) => {
  e.preventDefault();
  if (busy || (current() && !ended(current()))) return;
  let prompt = $("prompt").value.trim();
  if (!prompt) return;
  let consent = $("consent").checked;
  if (mode === "live" && !consent)
    return err("Confirm before sending this turn to fal.");
  busy = true;
  enabled();
  err();
  try {
    if (!active) {
      let c = await api("/api/chats", {});
      update(c);
      active = c.id;
      localStorage.setItem("active-" + mode, active);
    }
    update(
      await api("/api/chats/" + active + "/turns", {
        id: crypto.randomUUID(),
        prompt,
        attachment,
        confirmLive: consent,
      }),
    );
    attachment = null;
    $("prompt").value = "";
    $("consent").checked = false;
    render(true);
  } catch (e) {
    err(e.message);
  } finally {
    busy = false;
    enabled();
  }
};
try {
  let s = await api("/api/state");
  chats = s.chats;
  mode = s.mode;
  active = localStorage.getItem("active-" + mode);
  if (!get()) active = null;
  render();
} catch (e) {
  err(e.message);
}
setInterval(async () => {
  let r = current(),
    id = active;
  if (
    !id ||
    !r ||
    ended(r) ||
    r.phase === "waiting_for_input" ||
    busy ||
    polling
  )
    return;
  polling = true;
  try {
    let c = await api("/api/chats/" + id + "/sync", {});
    if (!busy) {
      update(c);
      if (
        active === id &&
        JSON.stringify(r) !== JSON.stringify(c.turns.at(-1).response)
      )
        render(ended(current()));
    }
  } catch (e) {
    if (!busy && !e.message.includes("syncing")) err(e.message);
  } finally {
    polling = false;
  }
}, 1800);
