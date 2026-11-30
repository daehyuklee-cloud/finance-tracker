import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../api/_core.mjs";

const KEY = "ack_" + "a".repeat(64);
const fresh = () => ({
  tags: ["Food"], theme: "light", notes: [],
  banks: [
    { id: 1, name: "BPI", currency: "PHP", balance: 1000, envelopes: [
      { id: "__unallocated__", name: "Unallocated", balance: 600, transactions: [] },
      { id: 11, name: "Food", balance: 400, budget: 500, transactions: [{ id: 100, type: "expense", amount: 50, desc: "Old", tag: "Food", date: "2026-11-30" }] }] },
    { id: 2, name: "DBS", currency: "SGD", balance: 10, envelopes: [{ id: "__unallocated__", name: "Unallocated", balance: 10, transactions: [] }] },
  ],
  investments: [{ id: 5, name: "Broker", bucket: "Stocks", items: [{ id: 55, name: "X", currency: "USD", value: 10, history: [] }] }],
});
function setup() {
  const s = { doc: fresh(), stamp: 0, saves: 0, conflictOnce: null };
  s.store = {
    load: async k => k === KEY ? { data: structuredClone(s.doc), stamp: s.stamp } : null,
    save: async (k, d, stamp) => {
      if (s.conflictOnce) { s.conflictOnce(); s.conflictOnce = null; s.stamp++; }
      if (stamp !== s.stamp) return false;
      s.doc = d; s.stamp++; s.saves++; return true;
    },
  };
  s.call = (method, url, body, auth = `Bearer ${KEY}`) => {
    const u = new URL(url, "http://x");
    return handle({ method, path: u.pathname.split("/").filter(Boolean), query: Object.fromEntries(u.searchParams), body, authorization: auth }, s.store);
  };
  return s;
}
const row = (extra = {}) => ({ account_id: 1, envelope_id: 11, date: "2026-12-01", payee: "Grab", amount: -20.1, currency: "PHP", ...extra });
const food = s => s.doc.banks[0].envelopes[1];

test("rejects missing, malformed and unknown keys", async () => {
  const s = setup();
  for (const auth of [undefined, "Bearer nope", "Bearer ack_" + "b".repeat(64)]) assert.equal((await s.call("GET", "/accounts", undefined, auth ?? "")).status, 401);
});
test("lists accounts and holdings", async () => {
  const r = await setup().call("GET", "/accounts");
  assert.equal(r.body.accounts[0].balance, 1000);
  assert.equal(r.body.holdings[0].id, 55);
});
test("filters transactions", async () => {
  const s = setup();
  assert.equal((await s.call("GET", "/transactions?from=2026-12-01")).body.transactions.length, 0);
  assert.equal((await s.call("GET", "/transactions?to=2026-11-30&account=1")).body.transactions[0].amount, -50);
  assert.equal((await s.call("GET", "/transactions?from=bad")).status, 400);
});
test("adds a batch, updates balances, skips duplicate external_id", async () => {
  const s = setup();
  const r = await s.call("POST", "/transactions", [row({ external_id: "e1" }), row({ external_id: "e1" }), row({ amount: 100, tag: "New" })]);
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.created.length, r.body.skipped.length], [2, 1]);
  assert.equal(food(s).balance, 479.9);
  assert.equal(s.doc.banks[0].balance, 1079.9);
  assert.equal(new Set(food(s).transactions.map(t => t.id)).size, 3);
  assert.ok(s.doc.tags.includes("New"));
  const again = await s.call("POST", "/transactions", row({ external_id: "e1" }));
  assert.equal(again.status, 200);
  assert.equal(s.saves, 1);
});
test("one bad row saves nothing", async () => {
  const s = setup();
  for (const bad of [{ currency: "USD" }, { date: "2026-02-30" }, { account_id: 9 }, { amount: 0 }, { amount: "5" }, { payee: "" }]) {
    const r = await s.call("POST", "/transactions", [row(), row(bad)]);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.index, 1);
  }
  assert.equal(s.saves, 0);
});
test("patch edits amount and moves envelope with balances intact", async () => {
  const s = setup();
  const r = await s.call("PATCH", "/transactions/100", { amount: -80, envelope_id: "__unallocated__", tag: "Food", payee: "New" });
  assert.equal(r.status, 200);
  assert.equal(food(s).balance, 450);
  assert.equal(s.doc.banks[0].envelopes[0].balance, 520);
  assert.equal(s.doc.banks[0].balance, 970);
  assert.equal(food(s).transactions.length, 0);
  assert.equal((await s.call("PATCH", "/transactions/100", { account_id: 2 })).status, 400);
  assert.equal((await s.call("PATCH", "/transactions/100", { id: 1 })).status, 400);
  assert.equal((await s.call("PATCH", "/transactions/999", { tag: "x" })).status, 404);
});
test("updates a holding value with history", async () => {
  const s = setup();
  assert.equal((await s.call("POST", "/holdings/55/value", { value: 12.5 })).status, 200);
  const it = s.doc.investments[0].items[0];
  assert.deepEqual([it.value, it.history.length], [12.5, 1]);
  assert.equal((await s.call("POST", "/holdings/55/value", { value: -1 })).status, 400);
});
test("no delete endpoints", async () => {
  const s = setup();
  assert.equal((await s.call("DELETE", "/transactions/100")).status, 405);
  assert.equal((await s.call("DELETE", "/accounts")).status, 405);
});
test("redoes the write on top of a concurrent change", async () => {
  const s = setup();
  s.conflictOnce = () => { food(s).transactions.unshift({ id: 101, type: "expense", amount: 1, desc: "phone", date: "2026-12-01" }); food(s).balance -= 1; s.doc.banks[0].balance -= 1; };
  await s.call("POST", "/transactions", row());
  assert.equal(food(s).transactions.length, 3);
  assert.equal(food(s).balance, 378.9);
});
