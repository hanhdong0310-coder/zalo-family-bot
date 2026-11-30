// Luồng xử lý một tin nhắn đến. Mọi phụ thuộc bên ngoài được truyền vào → test được không cần Zalo thật.
import * as db from "./db.js";
import { getConfig } from "./config.js";
import { shouldHandle, RateLimiter, randomDelayMs } from "./policy.js";
import { buildMessages, callLLM, parseDecision } from "./llm.js";
import { addLog } from "./log.js";

export function normalizeMessage(message) {
  const d = message.data || {};
  const text = typeof d.content === "string" ? d.content : null;
  let ts = Number(d.ts) || Date.now();
  if (ts < 1e12) ts *= 1000; // Zalo đôi khi trả giây
  return {
    id: String(d.msgId || d.cliMsgId || `${message.threadId}-${ts}`),
    threadId: String(message.threadId),
    threadType: message.type === 1 ? 1 : 0,
    isSelf: Boolean(message.isSelf),
    senderId: d.uidFrom ? String(d.uidFrom) : null,
    senderName: d.dName || null,
    text,
    content: text ?? "[ảnh / sticker / file]",
    ts,
    mentions: d.mentions,
    quoteOwnerId: d.quote?.ownerId,
  };
}

/**
 * @param {object} deps
 * @param {() => string} deps.ownId
 * @param {(threadId: string, type: number, text: string, opts: {byBot: boolean}) => Promise<void>} deps.sendText
 * @param {(threadId: string, type: number) => Promise<string|null>} deps.resolveTitle
 * @param {(event: string, payload: any) => void} deps.emit
 */
export function createPipeline({ ownId, sendText, resolveTitle, emit, fetchImpl = fetch, delay = randomDelayMs, limiter = new RateLimiter() }) {
  const inFlight = new Set();

  function store(msg) {
    const isNew = db.insertMessage(msg) > 0;
    db.upsertThread({ id: msg.threadId, type: msg.threadType, title: null, lastMessageAt: msg.ts });
    return isNew;
  }

  async function ensureTitle(msg) {
    const t = db.getThread(msg.threadId);
    if (t?.title) return;
    const title = await resolveTitle(msg.threadId, msg.threadType).catch(() => null);
    if (title) db.upsertThread({ id: msg.threadId, type: msg.threadType, title });
  }

  async function handle(rawMessage) {
    const msg = normalizeMessage(rawMessage);
    if (!store(msg)) return { action: "duplicate" };
    await ensureTitle(msg);
    const thread = db.getThread(msg.threadId);
    emit("thread", thread);
    if (msg.isSelf) return { action: "self" };

    const config = getConfig();
    const where = thread.title || msg.threadId;
    const what = config.logContent ? `: "${msg.content.slice(0, 120)}"` : ` (${msg.content.length} ký tự)`;
    addLog("info", "message_in", `Tin từ ${msg.senderName || "?"} trong "${where}"${what}`);

    const decision = shouldHandle({ config, thread, msg, ownId: ownId() });
    if (!decision.ok) {
      addLog("info", "skip", `Không xử lý: ${decision.reason}`);
      return { action: "skip", reason: decision.reason };
    }
    if (inFlight.has(msg.threadId)) {
      addLog("warn", "skip", `Không xử lý: đang trả lời một tin khác trong "${where}"`);
      return { action: "skip", reason: "busy" };
    }
    const rate = limiter.check(msg.threadId, config);
    if (!rate.ok) {
      addLog("warn", "rate_limit", `Không xử lý: ${rate.reason}`);
      return { action: "skip", reason: rate.reason };
    }
    limiter.record(msg.threadId);
    inFlight.add(msg.threadId);
    try {
      const history = db.recentMessages(msg.threadId, config.contextSize + 1).filter((m) => m.id !== msg.id);
      addLog("info", "ai_start", `Gọi AI (${config.llmModel}) với ${history.length} tin ngữ cảnh`);
      let raw;
      try {
        raw = await callLLM(config, buildMessages(config, history, msg), fetchImpl);
      } catch (err) {
        addLog("error", "ai_error", err.name === "TimeoutError" ? "AI không phản hồi sau 15 giây" : err.message);
        return { action: "error" };
      }
      const out = parseDecision(raw);
      if (!out.reply) {
        addLog("info", "ai_skip", out.error ? `AI trả về sai định dạng (${out.error}) → không gửi` : "AI quyết định không cần trả lời");
        return { action: "ai_skip" };
      }
      const text = `${config.botPrefix || ""}${out.text}`;
      const fresh = db.getThread(msg.threadId);
      if (fresh.auto_send && getConfig().botEnabled) {
        await new Promise((r) => setTimeout(r, delay()));
        await sendText(msg.threadId, msg.threadType, text, { byBot: true });
        addLog("ok", "send_ok", `Bot đã TỰ GỬI trả lời trong "${where}"`);
        return { action: "sent", text };
      }
      const draft = db.createDraft({
        threadId: msg.threadId,
        threadType: msg.threadType,
        replyTo: msg.id,
        replyToText: `${msg.senderName || "?"}: ${msg.content.slice(0, 300)}`,
        text,
      });
      emit("draft", { ...draft, thread_title: fresh.title });
      addLog("ok", "draft", `Đã soạn nháp trả lời cho "${where}", chờ chị duyệt`);
      return { action: "draft", text, draftId: draft.id };
    } finally {
      inFlight.delete(msg.threadId);
    }
  }

  /** Tin cũ (lịch sử) chỉ lưu để làm ngữ cảnh, không bao giờ trả lời. */
  function storeHistory(rawMessages) {
    let n = 0;
    for (const m of rawMessages) n += store(normalizeMessage(m)) ? 1 : 0;
    return n;
  }

  return { handle, storeHistory };
}
