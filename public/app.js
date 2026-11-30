// Mọi nội dung từ Zalo đều hiển thị bằng textContent (không dùng innerHTML) để chống chèn mã.
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const c of children) n.append(c);
  return n;
};
const api = async (url, opts = {}) => {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  if (res.status === 401) location.href = "/login";
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
  return data;
};
const post = (url, body) => api(url, { method: "POST", body: JSON.stringify(body || {}) });
const fmtTime = (ts) => new Date(ts).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });

const S = { threads: new Map(), drafts: new Map(), config: {} };

// ---------- Zalo ----------
function renderZalo(z) {
  const status = $("#zalo-status");
  status.textContent = z.loggedIn ? (z.listening ? `Zalo: ${z.displayName || "đã đăng nhập"}` : "Zalo: mất kết nối") : "Zalo: chưa đăng nhập";
  status.className = `pill ${z.loggedIn && z.listening ? "ok" : "bad"}`;
  $("#zalo-login").hidden = z.loggedIn;
  $("#qr-msg").textContent = z.qr?.message || "";
  const img = $("#qr-img");
  img.hidden = !z.qr?.image;
  if (z.qr?.image) img.src = z.qr.image;
  $("#btn-qr").disabled = z.loggingIn;
}
$("#btn-qr").onclick = () => post("/api/zalo/login").then(renderZalo).catch((e) => alert(e.message));

// ---------- công tắc tổng ----------
function renderConfig(cfg) {
  S.config = cfg;
  const b = $("#bot-toggle");
  b.textContent = cfg.botEnabled ? "Bot đang BẬT · bấm để TẮT" : "Bot đang TẮT · bấm để BẬT";
  b.className = `big ${cfg.botEnabled ? "on" : "off"}`;
  const f = $("#settings");
  for (const [k, v] of Object.entries(cfg)) {
    const input = f.elements[k];
    if (!input || k === "llmApiKey") continue;
    if (input.type === "checkbox") input.checked = Boolean(v);
    else if (document.activeElement !== input) input.value = v;
  }
  f.elements.llmApiKey.placeholder = cfg.llmApiKeySet ? `Đã lưu (${cfg.llmApiKeyHint}). Để trống = giữ nguyên` : "Dán API key vào đây";
}
$("#bot-toggle").onclick = () => post("/api/bot", { enabled: !S.config.botEnabled }).then(renderConfig).catch((e) => alert(e.message));

// ---------- cuộc chat ----------
function renderThreads() {
  const q = $("#thread-search").value.trim().toLowerCase();
  const ul = $("#threads");
  ul.replaceChildren();
  const rows = [...S.threads.values()]
    .filter((t) => !q || (t.title || t.id).toLowerCase().includes(q))
    .sort((a, b) => (b.allowed - a.allowed) || ((b.last_message_at || 0) - (a.last_message_at || 0)));
  if (!rows.length) ul.append(el("li", { className: "hint", textContent: "Chưa có cuộc chat nào. Hãy đăng nhập Zalo và chờ có tin nhắn mới." }));
  for (const t of rows) {
    const allowed = el("input", { type: "checkbox", checked: Boolean(t.allowed) });
    const auto = el("input", { type: "checkbox", checked: Boolean(t.auto_send), disabled: !t.allowed });
    allowed.onchange = () => patchThread(t.id, { allowed: allowed.checked, autoSend: allowed.checked ? undefined : false });
    auto.onchange = () => {
      if (auto.checked && !confirm(`Cho bot TỰ GỬI trong "${t.title || t.id}" mà không cần chị duyệt?\nChỉ nên bật khi chị đã thấy bot soạn nháp đúng nhiều lần.`)) {
        auto.checked = false;
        return;
      }
      patchThread(t.id, { autoSend: auto.checked });
    };
    ul.append(
      el(
        "li",
        { className: t.allowed ? "allowed" : "" },
        el("span", { className: "pill" }, t.type === 1 ? "Nhóm" : "Riêng"),
        el("span", { className: "grow", textContent: t.title || t.id }),
        el("label", { className: "check" }, allowed, " Cho phép"),
        el("label", { className: "check" }, auto, " Tự gửi")
      )
    );
  }
}
const patchThread = (id, body) =>
  api(`/api/threads/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) })
    .then((t) => (S.threads.set(t.id, t), renderThreads()))
    .catch((e) => alert(e.message));
$("#thread-search").oninput = renderThreads;

// ---------- nháp ----------
function renderDrafts() {
  const box = $("#drafts");
  box.replaceChildren();
  const list = [...S.drafts.values()].sort((a, b) => b.created_at - a.created_at);
  $("#draft-count").textContent = list.length;
  if (!list.length) box.append(el("p", { className: "hint", textContent: "Không có nháp nào." }));
  for (const d of list) {
    const ta = el("textarea", { rows: 3, value: d.text });
    const send = el("button", { textContent: "Gửi" });
    const drop = el("button", { className: "ghost", textContent: "Bỏ" });
    send.onclick = async () => {
      send.disabled = true;
      try {
        await post(`/api/drafts/${d.id}/send`, { text: ta.value });
        S.drafts.delete(d.id);
        renderDrafts();
      } catch (e) {
        alert(e.message);
        send.disabled = false;
      }
    };
    drop.onclick = () => post(`/api/drafts/${d.id}/discard`).then(() => (S.drafts.delete(d.id), renderDrafts()));
    box.append(
      el(
        "div",
        { className: "draft" },
        el("div", { className: "hint", textContent: `${d.thread_title || d.thread_id} · ${fmtTime(d.created_at)}` }),
        el("blockquote", { textContent: d.reply_to_text || "" }),
        ta,
        el("div", { className: "row" }, send, drop)
      )
    );
  }
}

// ---------- cài đặt ----------
$("#settings").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {};
  for (const input of f.elements) {
    if (!input.name) continue;
    body[input.name] = input.type === "checkbox" ? input.checked : input.value;
  }
  try {
    renderConfig(await post("/api/settings", body));
    f.elements.llmApiKey.value = "";
    $("#settings-msg").textContent = "Đã lưu ✓";
  } catch (err) {
    $("#settings-msg").textContent = err.message;
  }
};
$("#test-llm").onclick = async () => {
  $("#settings-msg").textContent = "Đang thử…";
  try {
    const r = await post("/api/settings/test-llm");
    $("#settings-msg").textContent = `Kết nối được. AI trả: ${r.sample}`;
  } catch (e) {
    $("#settings-msg").textContent = e.message;
  }
};

// ---------- tài khoản ----------
$("#pw").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await post("/api/auth/change-password", Object.fromEntries(f));
    e.target.reset();
    $("#pw-msg").textContent = "Đã đổi mật khẩu ✓ (các thiết bị khác đã bị đăng xuất)";
  } catch (err) {
    $("#pw-msg").textContent = err.message;
  }
};
$("#logout").onclick = () => post("/api/auth/logout").then(() => (location.href = "/login"));

// ---------- nhật ký ----------
function addLogRow(row, prepend = true) {
  const li = el(
    "li",
    { className: `lv-${row.level}` },
    el("span", { className: "hint", textContent: fmtTime(row.ts) }),
    el("span", { className: "pill", textContent: row.event }),
    el("span", { className: "grow", textContent: row.summary })
  );
  const ul = $("#logs");
  prepend ? ul.prepend(li) : ul.append(li);
  while (ul.children.length > 300) ul.lastChild.remove();
}

// ---------- khởi động ----------
(async () => {
  const s = await api("/api/state");
  $("#who").textContent = s.user;
  renderZalo(s.zalo);
  renderConfig(s.config);
  s.threads.forEach((t) => S.threads.set(t.id, t));
  s.drafts.forEach((d) => S.drafts.set(d.id, d));
  renderThreads();
  renderDrafts();
  s.logs.forEach((r) => addLogRow(r, false));

  const socket = io();
  socket.on("connect_error", (e) => e.message === "unauthorized" && (location.href = "/login"));
  socket.on("state", renderZalo);
  socket.on("config", renderConfig);
  socket.on("thread", (t) => (S.threads.set(t.id, t), renderThreads()));
  socket.on("draft", (d) => (S.drafts.set(d.id, d), renderDrafts()));
  socket.on("draft_done", ({ id }) => (S.drafts.delete(id), renderDrafts()));
  socket.on("log", (r) => addLogRow(r));
})();
