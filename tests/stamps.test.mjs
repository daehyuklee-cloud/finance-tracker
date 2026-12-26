import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stampBanks, stampInvestments } from "../src/ledger.mjs";

const { merge3 } = await import("data:text/javascript," + encodeURIComponent(readFileSync(new URL("../src/merge.js", import.meta.url), "utf8")));
const bank = (balance, updatedAt) => ({ id: 1, name: "B", balance, envelopes: [{ id: 2, balance, transactions: [] }], ...(updatedAt ? { updatedAt } : {}) });

test("only accounts whose balance changed are stamped; nothing changed returns the same array", () => {
  const prev = [bank(10, "t0"), { ...bank(5), id: 9 }];
  const next = [bank(10, "t0"), { ...bank(7), id: 9 }];
  const out = stampBanks(prev, next, "t1");
  assert.equal(out[0].updatedAt, "t0");
  assert.equal(out[1].updatedAt, "t1");
  assert.equal(stampBanks(prev, prev, "t2"), prev);
});
test("a new account is stamped, and an already-stamped change is respected", () => {
  assert.equal(stampBanks([], [bank(1)], "t1")[0].updatedAt, "t1");
  assert.equal(stampBanks([bank(1, "t0")], [bank(2, "t5")], "t9")[0].updatedAt, "t5");
});
test("a holding is stamped when its value or history changes", () => {
  const inv = (value, n) => [{ id: 1, items: [{ id: 2, value, history: Array(n).fill({}) }] }];
  assert.equal(stampInvestments(inv(5, 1), inv(6, 2), "t1")[0].items[0].updatedAt, "t1");
  assert.equal(stampInvestments(inv(5, 1), inv(5, 2), "t1")[0].items[0].updatedAt, "t1");
  const same = inv(5, 1);
  assert.equal(stampInvestments(same, same, "t1"), same);
});
test("merging two devices keeps the newer stamp", () => {
  const base = { banks: [bank(10, "2026-01-01")] };
  const out = merge3(base, { banks: [bank(11, "2026-03-01")] }, { banks: [bank(12, "2026-02-01")] });
  assert.equal(out.banks[0].updatedAt, "2026-03-01");
});
