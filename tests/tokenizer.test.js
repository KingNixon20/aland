const test = require("node:test");
const assert = require("node:assert/strict");
const tokenizer = require("../tokenizer.js");

test("empty text costs no tokens", () => {
  assert.equal(tokenizer.count(""), 0);
  assert.equal(tokenizer.count(null), 0);
  assert.equal(tokenizer.count(undefined), 0);
  assert.equal(tokenizer.costAL(0), 0);
});

test("counts words, punctuation, numbers, and CJK", () => {
  assert.equal(tokenizer.count("hello"), 1);
  assert.equal(tokenizer.count("hello world!"), 3);
  assert.ok(tokenizer.count("a much longer sentence, with punctuation.") >= 10);
  assert.ok(tokenizer.count("123456789") >= 3);
  assert.ok(tokenizer.count("こんにちは世界") >= 5);
  assert.ok(tokenizer.count("hello\nworld") > tokenizer.count("hello world"));
});

test("message counting includes small role overhead", () => {
  const one = tokenizer.countMessages([{ role: "user", content: "hello" }]);
  const none = tokenizer.countMessages([]);
  assert.equal(none, 3);
  assert.equal(one, 3 + 4 + tokenizer.count("hello"));
  assert.equal(tokenizer.countMessages([{ role: "system", content: "hi" }, { role: "user", content: "there" }]), 3 + 4 + tokenizer.count("hi") + 4 + tokenizer.count("there"));
});

test("cost is one AL per 26,000 tokens", () => {
  assert.equal(tokenizer.RATE_TOKENS_PER_AL, 26000);
  assert.equal(tokenizer.costAL(26000), 1);
  assert.equal(tokenizer.costAL(13000), 0.5);
  assert.equal(tokenizer.costAL(39000), 1.5);
  assert.equal(tokenizer.costAL(1000), 0.038);
  assert.equal(tokenizer.costAL(1), 0);
  assert.equal(tokenizer.formatAL(1), "1");
  assert.equal(tokenizer.formatAL(0.5), "0.5");
  assert.equal(tokenizer.formatAL(0.001), "0.001");
  assert.equal(tokenizer.formatAL(1.25), "1.25");
});

test("chargeFor deducts what the wallet can pay and reports the shortfall", () => {
  const full = tokenizer.chargeFor(39000, 10);
  assert.equal(full.total, 39000);
  assert.equal(full.cost, 1.5);
  assert.equal(full.charged, 1.5);
  assert.equal(full.shortfall, 0);
  assert.equal(full.balance, 8.5);
  const empty = tokenizer.chargeFor(26000, 0);
  assert.equal(empty.charged, 0);
  assert.equal(empty.shortfall, 1);
  assert.equal(empty.balance, 0);
  const partial = tokenizer.chargeFor(52000, 0.25);
  assert.equal(partial.charged, 0.25);
  assert.equal(partial.shortfall, 1.75);
  assert.equal(partial.balance, 0);
});
