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
  const s = { doc: fresh(), created: new Set(), stamp: 0, saves: 0, conflictOnce: null };
  s.now = "2026-12-26T10:00:00.000Z";
  s.store = {
    now: () => s.now,
    load: async k => k === KEY ? { data: structuredClone(s.doc), stamp: s.stamp, created: [...s.created] } : null,
    save: async (k, d, stamp) => {
      if (s.conflictOnce) { s.conflictOnce(); s.conflictOnce = null; s.stamp++; }
      if (stamp !== s.stamp) return false;
      const ids = doc => doc.banks.flatMap(b => b.envelopes.flatMap(e => e.transactions.map(t => String(t.id))));
      const before = new Set(ids(s.doc)); ids(d).filter(i => !before.has(i)).forEach(i => s.created.add(i));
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
test("only transactions can be deleted", async () => {
  const s = setup();
  assert.equal((await s.call("DELETE", "/transactions")).status, 405);
  assert.equal((await s.call("DELETE", "/accounts")).status, 405);
  assert.equal((await s.call("DELETE", "/envelopes/11")).status, 405);
});
test("redoes the write on top of a concurrent change", async () => {
  const s = setup();
  s.conflictOnce = () => { food(s).transactions.unshift({ id: 101, type: "expense", amount: 1, desc: "phone", date: "2026-12-01" }); food(s).balance -= 1; s.doc.banks[0].balance -= 1; };
  await s.call("POST", "/transactions", row());
  assert.equal(food(s).transactions.length, 3);
  assert.equal(food(s).balance, 378.9);
});

const total = s => s.doc.banks[0].balance;
test("deletes only what the key created", async () => {
  const s = setup();
  assert.equal((await s.call("DELETE", "/transactions/100")).status, 403);
  const id = (await s.call("POST", "/transactions", row())).body.created[0].id;
  assert.equal((await s.call("DELETE", `/transactions/${id}`)).status, 200);
  assert.deepEqual([food(s).balance, total(s), food(s).transactions.length], [400, 1000, 1]);
});
const xfer = (extra = {}) => ({ from_account_id: 1, from_envelope_id: 11, to_account_id: 2, date: "2026-12-02", from_amount: 100, to_amount: 2.4, fee: 5, external_id: "t1", ...extra });
test("cross-currency transfer links both sides, dedupes, and deletes as a pair", async () => {
  const s = setup();
  const r = await s.call("POST", "/transfers", xfer());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const t = r.body.created[0];
  assert.deepEqual([t.from_amount, t.fee, t.to_amount, t.rate], [100, 5, 2.4, 0.024]);
  assert.deepEqual([food(s).balance, total(s), s.doc.banks[1].balance], [295, 895, 12.4]);
  assert.equal((await s.call("POST", "/transfers", xfer())).body.skipped.length, 1);
  assert.equal((await s.call("GET", "/transfers?from=2026-12-01")).body.transfers.length, 1);
  const seen = (await s.call("GET", "/transactions?account=2")).body.transactions[0];
  assert.equal(seen.linked.id, t.from.id);
  assert.equal((await s.call("GET", "/budgets?month=2026-12&today=2026-12-10")).body.budgets[0].spent, 0);
  assert.equal((await s.call("DELETE", `/transactions/${t.to.id}`)).body.deleted.length, 2);
  assert.deepEqual([food(s).balance, total(s), s.doc.banks[1].balance], [400, 1000, 10]);
});
test("transfer validation", async () => {
  const s = setup();
  for (const x of [{ to_amount: undefined }, { from_amount: 1000 }, { rate: 5 }, { to_account_id: 1, to_envelope_id: 11, to_amount: 100 }, { fee: -1 }, { bogus: 1 }]) {
    const body = JSON.parse(JSON.stringify(xfer(x)));
    assert.equal((await s.call("POST", "/transfers", body)).status, 400, JSON.stringify(x));
  }
  assert.equal(s.saves, 0);
});
test("envelope move keeps the account balance", async () => {
  const s = setup();
  const r = await s.call("POST", "/envelopes/move", { account_id: 1, from_envelope_id: "__unallocated__", to_envelope_id: 11, amount: 100, date: "2026-12-02" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([s.doc.banks[0].envelopes[0].balance, food(s).balance, total(s)], [500, 500, 1000]);
});
test("budgets and goals", async () => {
  const s = setup();
  assert.equal((await s.call("PATCH", "/envelopes/11", { goal: 800 })).status, 200);
  const r = (await s.call("GET", "/budgets?month=2026-11&today=2026-11-30")).body;
  assert.deepEqual([r.budgets[0].spent, r.budgets[0].remaining, r.budgets[0].days_left, r.budgets[0].per_day], [50, 450, 1, 450]);
  assert.equal(r.goals[0].percent, 50);
  assert.equal((await s.call("PATCH", "/envelopes/11", { budget: null })).body.envelope.budget, null);
  assert.equal((await s.call("PATCH", "/envelopes/__unallocated__", { budget: 5 })).status, 400);
  assert.equal((await s.call("GET", "/budgets?month=2026-13")).status, 400);
});
test("tags, strict_tags, and all-or-nothing bulk patch", async () => {
  const s = setup();
  assert.deepEqual((await s.call("GET", "/tags")).body.tags, ["Food"]);
  assert.equal((await s.call("POST", "/transactions", { ...row({ tag: "Nope" }), strict_tags: true })).status, 400);
  assert.equal((await s.call("POST", "/transactions?strict_tags=true", [row({ tag: "Nope" })])).status, 400);
  assert.equal((await s.call("PATCH", "/transactions/100", { tag: "Nope", strict_tags: true })).status, 400);
  const bad = await s.call("PATCH", "/transactions", [{ id: 100, payee: "Changed" }, { id: 999, tag: "Food" }]);
  assert.deepEqual([bad.status, bad.body.index, s.saves], [404, 1, 0]);
  const ok = await s.call("PATCH", "/transactions", { strict_tags: true, transactions: [{ id: 100, payee: "Changed", amount: -60 }] });
  assert.deepEqual([ok.status, ok.body.updated[0].payee, food(s).balance], [200, "Changed", 390]);
});

test("dividends and holding patch", async () => {
  const s = setup();
  const d = { date: "2026-12-01", amount: 3.5, currency: "USD", external_id: "d1" };
  assert.equal((await s.call("POST", "/holdings/55/dividends", d)).status, 201);
  assert.equal((await s.call("POST", "/holdings/55/dividends", d)).body.skipped.length, 1);
  assert.equal((await s.call("PATCH", "/holdings/55", { value: 20 })).status, 200);
  const h = (await s.call("GET", "/accounts")).body.holdings[0];
  assert.deepEqual([h.value, h.dividends.length], [20, 1]);
});
test("receivables", async () => {
  const s = setup();
  const r = await s.call("POST", "/receivables", { who: "Sam", amount: 500, currency: "PHP", due: "2026-12-20" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await s.call("PATCH", `/receivables/${r.body.created[0].id}`, { status: "paid" })).body.receivable.status, "paid");
  assert.equal((await s.call("GET", "/receivables?status=open")).body.receivables.length, 0);
  assert.equal((await s.call("POST", "/receivables", { who: "x", amount: -1, currency: "PHP" })).status, 400);
});
test("recurring items: upcoming, missing, then paid", async () => {
  const s = setup();
  const r = await s.call("POST", "/recurring", { name: "Netflix", account_id: 1, envelope_id: 11, amount: -549, day: 15, since: "2026-12" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const status = async today => (await s.call("GET", `/recurring/status?month=2026-12&today=${today}`)).body.items[0].status;
  assert.equal(await status("2026-12-10"), "upcoming");
  assert.equal(await status("2026-12-16"), "missing");
  await s.call("POST", "/transactions", row({ payee: "NETFLIX.COM", amount: -549, date: "2026-12-14" }));
  assert.equal(await status("2026-12-16"), "paid");
});
test("goal due date and note patch", async () => {
  const s = setup();
  assert.equal((await s.call("PATCH", "/envelopes/11", { goal: 1000, goal_due: "2027-01-31" })).body.envelope.goal_due, "2027-01-31");
  assert.equal((await s.call("PATCH", "/transactions/100", { note: "hi" })).body.transaction.note, "hi");
});

test("accounts and holdings report when they last changed", async () => {
  const s = setup();
  const before = (await s.call("GET", "/accounts")).body;
  assert.equal(before.accounts[0].updated_at, null); // legacy data with no timestamps to estimate from
  assert.ok("updated_at" in before.accounts[0] && "updated_at" in before.holdings[0]);

  await s.call("POST", "/transactions", row());
  let after = (await s.call("GET", "/accounts")).body;
  assert.equal(after.accounts[0].updated_at, "2026-12-26T10:00:00.000Z");
  assert.equal(after.accounts[1].updated_at, null); // the other account didn't change

  s.now = "2026-12-27T08:30:00.000Z";
  await s.call("POST", "/holdings/55/value", { value: 10 }); // same number, re-confirmed
  after = (await s.call("GET", "/accounts")).body;
  assert.equal(after.holdings[0].updated_at, "2026-12-27T08:30:00.000Z");
  assert.equal(after.accounts[0].updated_at, "2026-12-26T10:00:00.000Z");

  s.now = "2026-12-28T00:00:00.000Z";
  await s.call("PATCH", "/transactions/100", { tag: "Food" }); // no balance change
  assert.equal((await s.call("GET", "/accounts")).body.accounts[0].updated_at, "2026-12-26T10:00:00.000Z");
  await s.call("POST", "/transfers", { from_account_id: 1, from_envelope_id: 11, to_account_id: 2, date: "2026-12-28", from_amount: 10, to_amount: 0.3 });
  const both = (await s.call("GET", "/accounts")).body.accounts;
  assert.deepEqual(both.map(a => a.updated_at), ["2026-12-28T00:00:00.000Z", "2026-12-28T00:00:00.000Z"]);
});
test("old books get an estimate from what they recorded", async () => {
  const s = setup();
  s.doc.banks[0].id = 1700000000000;
  s.doc.banks[0].envelopes[1].transactions[0].id = 1760000000000;
  s.doc.investments[0].items[0].history = [{ value: 9, date: "2026-11-01T00:00:00.000Z" }, { value: 10, date: "2026-12-01T00:00:00.000Z" }];
  const r = (await s.call("GET", "/accounts")).body;
  assert.equal(r.accounts[0].updated_at, new Date(1760000000000).toISOString());
  assert.equal(r.holdings[0].updated_at, "2026-12-01T00:00:00.000Z");
});
