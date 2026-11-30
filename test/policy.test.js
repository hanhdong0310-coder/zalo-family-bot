import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, isAddressedToMe, shouldHandle, RateLimiter } from "../lib/policy.js";
import { parseDecision } from "../lib/llm.js";

const OWN = "111";
const baseCfg = { botEnabled: true, llmApiKey: "k", triggerNames: "chị Hai, Hanah", cooldownSec: 60, maxPerMinute: 2 };
const group = { id: "g1", type: 1, allowed: 1 };
const dm = { id: "u1", type: 0, allowed: 1 };
const msg = (o = {}) => ({ isSelf: false, text: "chào cả nhà", mentions: undefined, quoteOwnerId: undefined, ...o });

test("normalize bỏ dấu, đ→d, gộp khoảng trắng", () => {
  assert.equal(normalize("  Đi   CHỢ  Đà Lạt "), "di cho da lat");
});

test("mặc định ĐÓNG: cuộc chat chưa cho phép thì không xử lý", () => {
  const r = shouldHandle({ config: baseCfg, thread: { ...dm, allowed: 0 }, msg: msg(), ownId: OWN });
  assert.equal(r.ok, false);
});

test("công tắc tổng TẮT chặn mọi thứ", () => {
  const r = shouldHandle({ config: { ...baseCfg, botEnabled: false }, thread: dm, msg: msg(), ownId: OWN });
  assert.equal(r.ok, false);
});

test("không xử lý tin của chính mình, tin không phải chữ, hoặc thiếu API key", () => {
  assert.equal(shouldHandle({ config: baseCfg, thread: dm, msg: msg({ isSelf: true }), ownId: OWN }).ok, false);
  assert.equal(shouldHandle({ config: baseCfg, thread: dm, msg: msg({ text: null }), ownId: OWN }).ok, false);
  assert.equal(shouldHandle({ config: { ...baseCfg, llmApiKey: "" }, thread: dm, msg: msg(), ownId: OWN }).ok, false);
});

test("chat riêng đã cho phép: xử lý mọi tin chữ", () => {
  assert.equal(shouldHandle({ config: baseCfg, thread: dm, msg: msg(), ownId: OWN }).ok, true);
});

test("nhóm: chỉ xử lý khi được tag, quote tin mình, hoặc gọi đúng tên", () => {
  const ok = (m) => shouldHandle({ config: baseCfg, thread: group, msg: msg(m), ownId: OWN }).ok;
  assert.equal(ok({}), false, "tin chung chung");
  assert.equal(ok({ mentions: [{ uid: OWN, type: 0 }] }), true, "tag đích danh");
  assert.equal(ok({ mentions: [{ uid: "-1", type: 1 }] }), false, "@All không tính");
  assert.equal(ok({ mentions: [{ uid: OWN, type: 1 }] }), false, "mention kiểu tag-all không tính");
  assert.equal(ok({ quoteOwnerId: OWN }), true, "quote tin của mình");
  assert.equal(ok({ text: "Chi hai oi toi nay an gi" }), true, "gọi tên không dấu");
  assert.equal(ok({ text: "hanah ơi" }), true);
});

test("tên gọi khớp nguyên từ, không khớp chuỗi con", () => {
  assert.equal(isAddressedToMe({ text: "con chim hai" }, OWN, "chi hai"), false);
  assert.equal(isAddressedToMe({ text: "chi hai" }, OWN, ""), false, "không cấu hình tên thì không khớp");
});

test("RateLimiter: cooldown từng cuộc chat và trần mỗi phút", () => {
  let now = 0;
  const rl = new RateLimiter(() => now);
  const cfg = { cooldownSec: 60, maxPerMinute: 2 };
  assert.equal(rl.check("a", cfg).ok, true);
  rl.record("a");
  assert.equal(rl.check("a", cfg).ok, false, "cùng cuộc chat trong cooldown");
  assert.equal(rl.check("b", cfg).ok, true);
  rl.record("b");
  assert.equal(rl.check("c", cfg).ok, false, "đủ 2 lần/phút");
  now = 61_000;
  assert.equal(rl.check("a", cfg).ok, true, "hết cooldown");
});

test("parseDecision: chỉ gửi khi JSON hợp lệ và reply=true", () => {
  assert.deepEqual(parseDecision('{"reply": true, "text": "Dạ con về lúc 7h ạ"}'), { reply: true, text: "Dạ con về lúc 7h ạ" });
  assert.equal(parseDecision('Đây: {"reply":true,"text":"ok"} nhé').reply, true, "có chữ thừa quanh JSON");
  assert.equal(parseDecision('{"reply": false, "text": ""}').reply, false);
  assert.equal(parseDecision("SKIP").reply, false);
  assert.equal(parseDecision("Xin lỗi, tôi không thể giúp").reply, false, "câu từ chối không bị gửi đi");
  assert.equal(parseDecision('{"reply": true, "text": ""}').reply, false);
  assert.equal(parseDecision("{hỏng").reply, false);
});
