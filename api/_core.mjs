// REST API logic. Storage is injected so it can be tested without a database.
// There are deliberately no delete operations.
import { UNALLOC_ID, r2, signedAmount, addTransaction, updateTransaction, setHoldingValue } from "../src/ledger.mjs";

const MAX_BATCH = 200;
class ApiError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const bad = (msg, extra) => new ApiError(400, msg, extra);
const same = (a, b) => String(a) === String(b);
const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const text = (v, name, max = 200) => { if (typeof v !== "string" || v.length > max) throw bad(`${name} must be text up to ${max} characters`); return v.trim(); };

function* walk(banks) {
  for (const bank of banks) for (const env of bank.envelopes || []) for (const tx of env.transactions || []) yield { bank, env, tx };
}
const view = ({ bank, env, tx }) => ({
  id: tx.id, account_id: bank.id, envelope_id: env.id, date: tx.date, payee: tx.desc,
  amount: signedAmount(tx), type: tx.type, currency: bank.currency, tag: tx.tag || "",
  note: tx.note || "", external_id: tx.externalId ?? null,
});

// amount is signed (negative = expense), or positive together with "type".
function parseAmount(body) {
  const n = body.amount;
  if (typeof n !== "number" || !Number.isFinite(n) || r2(Math.abs(n)) === 0 || Math.abs(n) > 1e12) throw bad("amount must be a non-zero number");
  if (body.type !== undefined) {
    if (!["income", "expense"].includes(body.type)) throw bad('type must be "income" or "expense"');
    if (n < 0 && body.type === "income") throw bad("a negative amount cannot be income");
    return { type: body.type, amount: r2(Math.abs(n)) };
  }
  return { type: n < 0 ? "expense" : "income", amount: r2(Math.abs(n)) };
}
function findTarget(banks, accountId, envelopeId) {
  const bank = banks.find(b => same(b.id, accountId));
  if (!bank) throw bad(`unknown account_id: ${accountId}`);
  const wanted = envelopeId === undefined || envelopeId === null || envelopeId === "" ? UNALLOC_ID : envelopeId;
  const env = bank.envelopes.find(e => same(e.id, wanted));
  if (!env) throw bad(`unknown envelope_id for this account: ${wanted}`);
  return { bank, env };
}
const withTags = (doc, tags) => {
  const fresh = [...new Set(tags.filter(t => t && t !== "Transfer"))].filter(t => !(doc.tags || []).includes(t));
  return fresh.length && Array.isArray(doc.tags) ? { ...doc, tags: [...doc.tags, ...fresh] } : doc;
};

function getAccounts(doc) {
  return {
    accounts: (doc.banks || []).map(b => ({
      id: b.id, name: b.name, currency: b.currency, balance: r2(b.envelopes.reduce((s, e) => s + e.balance, 0)),
      envelopes: b.envelopes.map(e => ({ id: e.id, name: e.name, balance: r2(e.balance), budget: e.budget ?? null, goal: e.goal ?? null })),
    })),
    holdings: (doc.investments || []).flatMap(i => (i.items || []).map(it => ({
      id: it.id, name: it.name, investment: i.name, bucket: i.bucket, currency: it.currency, value: it.value,
    }))),
  };
}
function getTransactions(doc, query) {
  const { from, to, account } = query;
  for (const [k, v] of [["from", from], ["to", to]]) if (v && !isDate(v)) throw bad(`${k} must be YYYY-MM-DD`);
  if (account && !(doc.banks || []).some(b => same(b.id, account))) throw bad(`unknown account: ${account}`);
  const rows = [...walk(doc.banks || [])]
    .filter(r => (!from || r.tx.date >= from) && (!to || r.tx.date <= to) && (!account || same(r.bank.id, account)))
    .map(view).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  return { transactions: rows };
}

// All-or-nothing: every row is validated before anything is saved.
function addTransactions(doc, body) {
  const list = Array.isArray(body) ? body : Array.isArray(body?.transactions) ? body.transactions : [body];
  if (!list.length || list.length > MAX_BATCH) throw bad(`send between 1 and ${MAX_BATCH} transactions`);
  let banks = doc.banks || [];
  const byExternal = new Map(), ids = new Set();
  for (const { tx } of walk(banks)) { ids.add(String(tx.id)); if (tx.externalId != null) byExternal.set(tx.externalId, tx.id); }
  let nextId = Date.now();
  const created = [], skipped = [], tags = [];
  list.forEach((row, index) => {
    try {
      if (!row || typeof row !== "object") throw bad("each transaction must be an object");
      const externalId = row.external_id == null ? null : text(row.external_id, "external_id");
      if (externalId && byExternal.has(externalId)) { skipped.push({ index, external_id: externalId, id: byExternal.get(externalId), reason: "duplicate" }); return; }
      const { bank, env } = findTarget(banks, row.account_id, row.envelope_id);
      if (row.currency !== bank.currency) throw bad(`currency must be ${bank.currency} for this account (no conversion is done)`);
      if (!isDate(row.date)) throw bad("date must be YYYY-MM-DD");
      const payee = text(row.payee, "payee");
      if (!payee) throw bad("payee is required");
      while (ids.has(String(nextId))) nextId++;
      const tx = {
        id: nextId, ...parseAmount(row), desc: payee, tag: row.tag == null ? "" : text(row.tag, "tag", 60),
        note: row.note == null ? "" : text(row.note, "note", 1000), date: row.date, ...(externalId ? { externalId } : {}),
      };
      ids.add(String(tx.id)); if (externalId) byExternal.set(externalId, tx.id);
      banks = addTransaction(banks, bank.id, env.id, tx);
      tags.push(tx.tag);
      created.push(view({ bank, env, tx }));
    } catch (e) {
      if (e instanceof ApiError) throw bad(e.message, { index });
      throw e;
    }
  });
  return { doc: created.length ? withTags({ ...doc, banks }, tags) : null, body: { created, skipped } };
}

function patchTransaction(doc, id, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("send a JSON object");
  const allowed = ["tag", "envelope_id", "account_id", "payee", "amount", "type", "date"];
  const unknown = Object.keys(body).filter(k => !allowed.includes(k));
  if (unknown.length) throw bad(`cannot change: ${unknown.join(", ")}`);
  if (!Object.keys(body).length) throw bad("nothing to change");
  const matches = [...walk(doc.banks || [])].filter(r => same(r.tx.id, id));
  if (!matches.length) throw new ApiError(404, "transaction not found");
  if (matches.length > 1) throw new ApiError(409, "more than one transaction has this id; edit it in the app");
  const { bank, env, tx } = matches[0];
  const updated = { ...tx };
  if (body.payee !== undefined) { updated.desc = text(body.payee, "payee"); if (!updated.desc) throw bad("payee cannot be empty"); }
  if (body.tag !== undefined) updated.tag = text(body.tag, "tag", 60);
  if (body.date !== undefined) { if (!isDate(body.date)) throw bad("date must be YYYY-MM-DD"); updated.date = body.date; }
  if (body.amount !== undefined) Object.assign(updated, parseAmount(body));
  else if (body.type !== undefined) throw bad("send amount together with type");
  let target = { bank, env };
  if (body.account_id !== undefined || body.envelope_id !== undefined) {
    target = findTarget(doc.banks, body.account_id ?? bank.id, body.envelope_id);
    if (target.bank.currency !== bank.currency) throw bad("cannot move a transaction to an account in another currency");
  }
  const banks = updateTransaction(doc.banks, { bankId: bank.id, envId: env.id }, { bankId: target.bank.id, envId: target.env.id }, updated);
  return { doc: withTags({ ...doc, banks }, [updated.tag]), body: { transaction: view({ ...target, tx: updated }) } };
}

function postHoldingValue(doc, id, body) {
  const value = body?.value;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e15) throw bad("value must be a number of 0 or more");
  const matches = (doc.investments || []).flatMap(inv => (inv.items || []).filter(it => same(it.id, id)).map(it => ({ inv, it })));
  if (!matches.length) throw new ApiError(404, "holding not found");
  if (matches.length > 1) throw new ApiError(409, "more than one holding has this id; edit it in the app");
  const { inv, it } = matches[0];
  if (body.currency !== undefined && body.currency !== it.currency) throw bad(`currency must be ${it.currency} for this holding`);
  return {
    doc: { ...doc, investments: setHoldingValue(doc.investments, inv.id, it.id, value) },
    body: { holding: { id: it.id, name: it.name, currency: it.currency, value } },
  };
}

function route(method, path) {
  const [a, b, c, extra] = path;
  if (extra !== undefined) return null;
  if (a === "accounts" && !b) return { GET: doc => ({ body: getAccounts(doc) }) };
  if (a === "transactions" && !b) return { GET: (doc, q) => ({ body: getTransactions(doc, q) }), POST: (doc, q, body) => addTransactions(doc, body) };
  if (a === "transactions" && b && !c) return { PATCH: (doc, q, body) => patchTransaction(doc, b, body) };
  if (a === "holdings" && b && c === "value") return { POST: (doc, q, body) => postHoldingValue(doc, b, body) };
  return null;
}

// store.load(key) -> { data, stamp } | null (bad key)
// store.save(key, data, stamp) -> true | false (someone else saved first)
export async function handle({ method, path, query, body, authorization }, store) {
  try {
    const key = /^Bearer\s+(ack_[a-f0-9]{64})$/i.exec(authorization || "")?.[1];
    if (!key) throw new ApiError(401, "missing or malformed API key");
    const handlers = route(method, path);
    if (!handlers) throw new ApiError(404, "no such endpoint");
    const run = handlers[method];
    if (!run) throw new ApiError(405, `method not allowed; use ${Object.keys(handlers).join(" or ")}`);
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await store.load(key);
      if (!current) throw new ApiError(401, "invalid or revoked API key");
      const result = run(current.data, query || {}, body);
      if (result.doc && !(await store.save(key, result.doc, current.stamp))) continue; // changed underneath us: redo on fresh data
      return { status: method === "POST" && result.body.created?.length ? 201 : 200, body: result.body };
    }
    throw new ApiError(409, "your books changed while saving; try again");
  } catch (e) {
    if (e instanceof ApiError) return { status: e.status, body: { error: e.message, ...e.extra } };
    console.error("api error:", e?.message);
    return { status: 500, body: { error: "something went wrong" } };
  }
}
