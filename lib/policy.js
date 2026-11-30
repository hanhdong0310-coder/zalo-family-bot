// Logic quyết định "có được trả lời tin này không". Không gọi mạng → dễ test.

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Trong nhóm: chỉ trả lời khi được tag đích danh, trả lời (quote) tin của mình, hoặc gọi đúng tên. */
export function isAddressedToMe({ mentions, quoteOwnerId, text }, ownId, triggerNames) {
  const me = String(ownId);
  // type 1 = tag cả nhóm (@All) → KHÔNG tính là gọi riêng mình
  if (Array.isArray(mentions) && mentions.some((m) => String(m.uid) === me && m.type !== 1)) return true;
  if (quoteOwnerId && String(quoteOwnerId) === me) return true;
  const names = String(triggerNames ?? "")
    .split(",")
    .map((n) => normalize(n))
    .filter(Boolean);
  if (!names.length) return false;
  const t = normalize(text);
  // khớp nguyên từ, không khớp chuỗi con ("chi" không khớp "chim")
  return names.some((n) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(n)}($|[^\\p{L}\\p{N}])`, "u").test(t));
}

/**
 * @returns {{ ok: boolean, reason: string }}
 */
export function shouldHandle({ config, thread, msg, ownId }) {
  if (!config.botEnabled) return { ok: false, reason: "Bot đang TẮT (công tắc tổng)" };
  if (msg.isSelf) return { ok: false, reason: "Tin do chính mình gửi" };
  if (typeof msg.text !== "string" || !msg.text.trim()) return { ok: false, reason: "Không phải tin chữ" };
  if (!thread || !thread.allowed) return { ok: false, reason: "Cuộc chat chưa được cho phép" };
  if (!config.llmApiKey) return { ok: false, reason: "Chưa nhập API key cho AI" };
  if (thread.type === 1 && !isAddressedToMe(msg, ownId, config.triggerNames)) {
    return { ok: false, reason: "Tin trong nhóm không gọi tới mình" };
  }
  return { ok: true, reason: "OK" };
}

/** Giới hạn tốc độ: cooldown từng cuộc chat + trần tổng mỗi phút. */
export class RateLimiter {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.lastByThread = new Map();
    this.recent = [];
  }
  check(threadId, { cooldownSec, maxPerMinute }) {
    const t = this.now();
    this.recent = this.recent.filter((x) => t - x < 60_000);
    const last = this.lastByThread.get(String(threadId));
    if (last !== undefined && t - last < cooldownSec * 1000) {
      return { ok: false, reason: `Đang chờ ${cooldownSec}s giữa 2 lần trả lời trong cùng cuộc chat` };
    }
    if (this.recent.length >= maxPerMinute) {
      return { ok: false, reason: `Đã đủ ${maxPerMinute} lần trả lời trong 1 phút` };
    }
    return { ok: true, reason: "OK" };
  }
  record(threadId) {
    const t = this.now();
    this.lastByThread.set(String(threadId), t);
    this.recent.push(t);
  }
}

export function randomDelayMs(min = 1000, max = 3000) {
  return min + Math.floor(Math.random() * (max - min));
}
