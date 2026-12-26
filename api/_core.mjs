// REST API logic. Storage is injected so it can be tested without a database.
// The only delete is for transactions the calling key created itself.
import { UNALLOC_ID, r2, signedAmount, addTransaction, updateTransaction, setHoldingValue, removeTransaction, makeTransfer, budgetStatus, recurringStatus, stampDoc, bankUpdatedAt, holdingUpdatedAt } from "../src/ledger.mjs";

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
  note: tx.note || "", external_id: tx.externalId ?? null, transfer_id: tx.transferId ?? null,
});
// Adds the other side(s) of a linked transfer to a transaction view.
const linked = (banks, row) => {
  const out = view(row);
  if (!row.tx.transferId) return out;
  const other = [...walk(banks)].find(r => r.tx.transferId === row.tx.transferId && !same(r.tx.id, row.tx.id));
  return { ...out, linked: other ? view(other) : null };
};
const unknownTag = (doc, tag) => tag && tag !== "Transfer" && !(doc.tags || []).includes(tag);
function strictFlag(query, body) {
  const v = body?.strict_tags ?? query.strict_tags;
  if (v === undefined || v === false || v === "false") return false;
  if (v === true || v === "true") return true;
  throw bad("strict_tags must be true or false");
}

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

const dividendView = d => ({ id: d.id, date: d.date, amount: d.amount, currency: d.currency, note: d.note || "", external_id: d.externalId ?? null });
function getAccounts(doc) {
  return {
    accounts: (doc.banks || []).map(b => ({
      id: b.id, name: b.name, currency: b.currency, balance: r2(b.envelopes.reduce((s, e) => s + e.balance, 0)), updated_at: bankUpdatedAt(b),
      envelopes: b.envelopes.map(e => ({ id: e.id, name: e.name, balance: r2(e.balance), budget: e.budget ?? null, goal: e.goal ?? null, goal_due: e.goalDue ?? null })),
    })),
    holdings: (doc.investments || []).flatMap(i => (i.items || []).map(it => ({
      id: it.id, name: it.name, investment: i.name, bucket: i.bucket, currency: it.currency, value: it.value, cost: Number.isFinite(Number(it.cost)) ? Number(it.cost) : 0, updated_at: holdingUpdatedAt(it),
      dividends: (it.dividends || []).map(dividendView),
    }))),
  };
}
function getTransactions(doc, query) {
  const { from, to, account } = query;
  for (const [k, v] of [["from", from], ["to", to]]) if (v && !isDate(v)) throw bad(`${k} must be YYYY-MM-DD`);
  if (account && !(doc.banks || []).some(b => same(b.id, account))) throw bad(`unknown account: ${account}`);
  const rows = [...walk(doc.banks || [])]
    .filter(r => (!from || r.tx.date >= from) && (!to || r.tx.date <= to) && (!account || same(r.bank.id, account)))
    .map(r => linked(doc.banks, r)).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  return { transactions: rows };
}

// All-or-nothing: every row is validated before anything is saved.
function addTransactions(doc, query, body) {
  const strict = strictFlag(query, body);
  const single = body && !Array.isArray(body) && !body.transactions;
  const list = Array.isArray(body) ? body : Array.isArray(body?.transactions) ? body.transactions : single ? [body] : [];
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
      if (strict && unknownTag(doc, tx.tag)) throw bad(`unknown tag: ${tx.tag}`);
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

function applyPatch(doc, id, fields, strict) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw bad("send a JSON object");
  const allowed = ["tag", "envelope_id", "account_id", "payee", "amount", "type", "date", "note"];
  const unknown = Object.keys(fields).filter(k => !allowed.includes(k));
  if (unknown.length) throw bad(`cannot change: ${unknown.join(", ")}`);
  if (!Object.keys(fields).length) throw bad("nothing to change");
  const { bank, env, tx } = findOne(doc, id);
  const updated = { ...tx };
  if (fields.payee !== undefined) { updated.desc = text(fields.payee, "payee"); if (!updated.desc) throw bad("payee cannot be empty"); }
  if (fields.note !== undefined) updated.note = text(fields.note, "note", 1000);
  if (fields.tag !== undefined) {
    updated.tag = text(fields.tag, "tag", 60);
    if (strict && unknownTag(doc, updated.tag)) throw bad(`unknown tag: ${updated.tag}`);
  }
  if (fields.date !== undefined) { if (!isDate(fields.date)) throw bad("date must be YYYY-MM-DD"); updated.date = fields.date; }
  if (fields.amount !== undefined) Object.assign(updated, parseAmount(fields));
  else if (fields.type !== undefined) throw bad("send amount together with type");
  if (tx.transferId && updated.type !== tx.type) throw bad("cannot flip the direction of one side of a transfer");
  let target = { bank, env };
  if (fields.account_id !== undefined || fields.envelope_id !== undefined) {
    target = findTarget(doc.banks, fields.account_id ?? bank.id, fields.envelope_id);
    if (target.bank.currency !== bank.currency) throw bad("cannot move a transaction to an account in another currency");
  }
  const banks = updateTransaction(doc.banks, { bankId: bank.id, envId: env.id }, { bankId: target.bank.id, envId: target.env.id }, updated);
  return withTags({ ...doc, banks }, [updated.tag]);
}
function findOne(doc, id) {
  const matches = [...walk(doc.banks || [])].filter(r => same(r.tx.id, id));
  if (!matches.length) throw new ApiError(404, "transaction not found");
  if (matches.length > 1) throw new ApiError(409, "more than one transaction has this id; edit it in the app");
  return matches[0];
}
const viewById = (doc, id) => linked(doc.banks, findOne(doc, id));

function patchTransaction(doc, id, query, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("send a JSON object");
  const { strict_tags, ...fields } = body;
  const next = applyPatch(doc, id, fields, strictFlag(query, body));
  return { doc: next, body: { transaction: viewById(next, id) } };
}

// All or nothing: the first bad row rejects the whole batch.
function patchMany(doc, query, body) {
  const strict = strictFlag(query, body);
  const list = Array.isArray(body) ? body : body?.transactions;
  if (!Array.isArray(list) || !list.length || list.length > MAX_BATCH) throw bad(`send between 1 and ${MAX_BATCH} transactions`);
  let next = doc;
  const ids = new Set();
  list.forEach((row, index) => {
    try {
      if (!row || typeof row !== "object" || row.id === undefined) throw bad("each change needs an id");
      const { id, ...fields } = row;
      if (ids.has(String(id))) throw bad(`id appears twice: ${id}`);
      ids.add(String(id));
      // tags are checked against the list as it was before this batch
      if (strict && fields.tag !== undefined && unknownTag(doc, fields.tag)) throw bad(`unknown tag: ${fields.tag}`);
      next = applyPatch(next, id, fields, false);
    } catch (e) {
      if (e instanceof ApiError) throw new ApiError(e.status, e.message, { index });
      throw e;
    }
  });
  return { doc: next, body: { updated: [...ids].map(id => viewById(next, id)) } };
}

// Only what this key created. A linked transfer goes as a pair.
function deleteTransaction(doc, id, created) {
  const first = findOne(doc, id);
  const rows = first.tx.transferId ? [...walk(doc.banks)].filter(r => r.tx.transferId === first.tx.transferId) : [first];
  if (!rows.every(r => created.has(String(r.tx.id)))) throw new ApiError(403, "only transactions created by this API key can be deleted");
  let banks = doc.banks;
  for (const r of rows) banks = removeTransaction(banks, { bankId: r.bank.id, envId: r.env.id }, r.tx.id);
  return { doc: { ...doc, banks }, body: { deleted: rows.map(view) } };
}

const transferView = (out, into) => ({
  transfer_id: out.tx.transferId, date: out.tx.date,
  from_amount: r2(out.tx.amount - (out.tx.fee || 0)), fee: out.tx.fee || 0,
  to_amount: into ? into.tx.amount : null, rate: out.tx.rate ?? (into && into.bank.currency !== out.bank.currency ? into.tx.amount / (out.tx.amount - (out.tx.fee || 0)) : 1),
  external_id: out.tx.transferExternalId ?? null, from: view(out), to: into ? view(into) : null,
});
function transferRows(banks) {
  const groups = new Map();
  for (const r of walk(banks)) if (r.tx.transferId) groups.set(r.tx.transferId, [...(groups.get(r.tx.transferId) || []), r]);
  return [...groups.values()].map(rs => ({ out: rs.find(r => r.tx.type === "expense"), into: rs.find(r => r.tx.type === "income") })).filter(g => g.out);
}
function getTransfers(doc, { from, to }) {
  for (const [k, v] of [["from", from], ["to", to]]) if (v && !isDate(v)) throw bad(`${k} must be YYYY-MM-DD`);
  return {
    transfers: transferRows(doc.banks || []).filter(g => (!from || g.out.tx.date >= from) && (!to || g.out.tx.date <= to))
      .map(g => transferView(g.out, g.into)).sort((a, b) => b.date.localeCompare(a.date) || b.from.id - a.from.id),
  };
}

const positive = (v, name) => { if (typeof v !== "number" || !Number.isFinite(v) || r2(v) <= 0 || v > 1e12) throw bad(`${name} must be a number above 0`); return r2(v); };
const freeId = banks => { const ids = new Set([...walk(banks)].map(r => String(r.tx.id))); let id = Date.now(); while (ids.has(String(id)) || ids.has(String(id + 1))) id++; return id; };

function createTransfer(doc, { source, target, amount, received, fee, date, payee, note, countInBudget, rate, externalId }) {
  if (same(source.bank.id, target.bank.id) && same(source.env.id, target.env.id)) throw bad("source and destination must differ");
  if (!isDate(date)) throw bad("date must be YYYY-MM-DD");
  const total = r2(amount + fee);
  if (source.env.balance < total - 0.005) throw bad(`insufficient balance: need ${total}, envelope has ${r2(source.env.balance)}`);
  const made = makeTransfer(doc.banks, {
    from: { bankId: source.bank.id, envId: source.env.id }, to: { bankId: target.bank.id, envId: target.env.id },
    amount, received, fee, date, payee, note, countInBudget, rate, id: freeId(doc.banks),
    extra: externalId ? { transferExternalId: externalId } : {},
  });
  const next = { ...doc, banks: made.banks };
  return { doc: next, body: transferView({ ...source, tx: made.out }, { ...target, tx: made.into }) };
}
const optionalText = (v, name, max) => v == null ? "" : text(v, name, max);
const duplicate = (doc, externalId) => externalId ? transferRows(doc.banks || []).find(g => g.out.tx.transferExternalId === externalId) : null;
function onlyFields(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("send a JSON object");
  const unknown = Object.keys(body).filter(k => !allowed.includes(k));
  if (unknown.length) throw bad(`unknown field: ${unknown.join(", ")}`);
}

function postTransfer(doc, body) {
  onlyFields(body, ["from_account_id", "from_envelope_id", "to_account_id", "to_envelope_id", "date", "from_amount", "to_amount", "rate", "fee", "payee", "note", "external_id", "count_in_budget"]);
  const externalId = body.external_id == null ? null : text(body.external_id, "external_id");
  const dupe = duplicate(doc, externalId);
  if (dupe) return { body: { created: [], skipped: [{ external_id: externalId, transfer_id: dupe.out.tx.transferId, reason: "duplicate" }] } };
  const source = findTarget(doc.banks || [], body.from_account_id, body.from_envelope_id);
  const target = findTarget(doc.banks || [], body.to_account_id, body.to_envelope_id);
  const amount = positive(body.from_amount, "from_amount");
  const cross = source.bank.currency !== target.bank.currency;
  if (cross && body.to_amount === undefined) throw bad("to_amount is required when currencies differ");
  const received = body.to_amount === undefined ? amount : positive(body.to_amount, "to_amount");
  if (!cross && received !== amount) throw bad("to_amount must equal from_amount in the same currency; use fee for charges");
  const fee = body.fee === undefined || body.fee === 0 ? 0 : positive(body.fee, "fee");
  let rate;
  if (body.rate !== undefined) {
    rate = body.rate;
    if (typeof rate !== "number" || !(rate > 0) || Math.abs(amount * rate - received) > Math.max(0.01, received * 0.01)) throw bad("rate must match to_amount / from_amount (within 1%)");
  }
  if (body.count_in_budget !== undefined && typeof body.count_in_budget !== "boolean") throw bad("count_in_budget must be true or false");
  const made = createTransfer(doc, {
    source, target, amount, received, fee, rate, date: body.date, externalId, countInBudget: body.count_in_budget === true,
    payee: optionalText(body.payee, "payee", 200), note: optionalText(body.note, "note", 1000),
  });
  return { doc: made.doc, body: { created: [made.body], skipped: [] } };
}

function moveBetweenEnvelopes(doc, body) {
  onlyFields(body, ["account_id", "from_envelope_id", "to_envelope_id", "amount", "date", "note", "external_id"]);
  const externalId = body.external_id == null ? null : text(body.external_id, "external_id");
  const dupe = duplicate(doc, externalId);
  if (dupe) return { body: { created: [], skipped: [{ external_id: externalId, transfer_id: dupe.out.tx.transferId, reason: "duplicate" }] } };
  for (const k of ["from_envelope_id", "to_envelope_id"]) if (body[k] === undefined || body[k] === "") throw bad(`${k} is required`);
  const amount = positive(body.amount, "amount");
  const made = createTransfer(doc, {
    source: findTarget(doc.banks || [], body.account_id, body.from_envelope_id), target: findTarget(doc.banks || [], body.account_id, body.to_envelope_id),
    amount, received: amount, fee: 0, date: body.date, externalId, countInBudget: false, payee: "", note: optionalText(body.note, "note", 1000),
  });
  return { doc: made.doc, body: { created: [made.body], skipped: [] } };
}

function patchEnvelope(doc, id, body) {
  onlyFields(body, ["account_id", "budget", "goal", "goal_due"]);
  if (body.budget === undefined && body.goal === undefined && body.goal_due === undefined) throw bad("send budget, goal and/or goal_due");
  if (same(id, UNALLOC_ID)) throw bad("Unallocated cannot have a budget or goal");
  const matches = (doc.banks || []).filter(b => body.account_id === undefined || same(b.id, body.account_id))
    .flatMap(bank => bank.envelopes.filter(e => same(e.id, id)).map(env => ({ bank, env })));
  if (!matches.length) throw new ApiError(404, "envelope not found");
  if (matches.length > 1) throw new ApiError(409, "more than one envelope has this id; send account_id");
  const { bank, env } = matches[0];
  const changes = {};
  for (const k of ["budget", "goal"]) if (body[k] !== undefined) changes[k] = body[k] === null || body[k] === 0 ? null : positive(body[k], k);
  if (body.goal_due !== undefined) {
    if (body.goal_due !== null && !isDate(body.goal_due)) throw bad("goal_due must be YYYY-MM-DD or null");
    changes.goalDue = body.goal_due;
  }
  const updated = { ...env, ...changes };
  const banks = doc.banks.map(b => b !== bank ? b : { ...b, envelopes: b.envelopes.map(e => e !== env ? e : updated) });
  return { doc: { ...doc, banks }, body: { envelope: { id: env.id, account_id: bank.id, name: env.name, budget: updated.budget ?? null, goal: updated.goal ?? null, goal_due: updated.goalDue ?? null } } };
}

const todayUtc8 = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

// "Today" defaults to UTC+8 (Manila / Singapore), since the server runs on UTC.
function getBudgets(doc, query) {
  const today = query.today || todayUtc8();
  if (!isDate(today)) throw bad("today must be YYYY-MM-DD");
  const month = query.month || today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad("month must be YYYY-MM");
  const budgets = [], goals = [];
  for (const bank of doc.banks || []) for (const env of bank.envelopes) {
    if (env.id === UNALLOC_ID) continue;
    const who = { account_id: bank.id, account: bank.name, envelope_id: env.id, envelope: env.name, currency: bank.currency };
    if (env.budget > 0) budgets.push({ ...who, ...budgetStatus(env, month, today) });
    if (env.goal > 0) goals.push({ ...who, due: env.goalDue ?? null, target: env.goal, current: r2(env.balance), percent: Math.max(0, Math.min(100, Math.round((env.balance / env.goal) * 100))) });
  }
  return { month, today, budgets, goals };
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

const newId = list => { const ids = new Set(list.map(x => String(x.id))); let id = Date.now(); while (ids.has(String(id))) id++; return id; };
const currencyCode = v => { if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) throw bad("currency must be a 3-letter code like PHP"); return v; };
const dateOrNull = (v, name) => { if (v !== null && !isDate(v)) throw bad(`${name} must be YYYY-MM-DD or null`); return v; };
const byId = (list, id, what) => { const hit = list.filter(x => same(x.id, id)); if (!hit.length) throw new ApiError(404, `${what} not found`); return hit[0]; };
const externalOf = body => body.external_id == null ? null : text(body.external_id, "external_id");

function postDividend(doc, id, body) {
  onlyFields(body, ["date", "amount", "currency", "note", "external_id"]);
  const matches = (doc.investments || []).flatMap(inv => (inv.items || []).filter(it => same(it.id, id)).map(it => ({ inv, it })));
  if (!matches.length) throw new ApiError(404, "holding not found");
  if (matches.length > 1) throw new ApiError(409, "more than one holding has this id; edit it in the app");
  const { inv, it } = matches[0];
  const list = it.dividends || [];
  const externalId = externalOf(body);
  const dupe = externalId && list.find(d => d.externalId === externalId);
  if (dupe) return { body: { created: [], skipped: [{ external_id: externalId, id: dupe.id, reason: "duplicate" }] } };
  if (!isDate(body.date)) throw bad("date must be YYYY-MM-DD");
  const dividend = { id: newId(list), date: body.date, amount: positive(body.amount, "amount"), currency: currencyCode(body.currency),
    note: optionalText(body.note, "note", 1000), ...(externalId ? { externalId } : {}) };
  const investments = doc.investments.map(x => x !== inv ? x : { ...x, items: x.items.map(i => i !== it ? i : { ...i, dividends: [...list, dividend] }) });
  return { doc: { ...doc, investments }, body: { created: [dividendView(dividend)], skipped: [] } };
}

function patchHolding(doc, id, body) {
  onlyFields(body, ["value", "currency"]);
  return postHoldingValue(doc, id, body);
}

const receivableView = r => ({ id: r.id, who: r.who, amount: r.amount, currency: r.currency, due: r.due ?? null, status: r.status, note: r.note || "", external_id: r.externalId ?? null });
const STATUSES = ["open", "partial", "paid", "cancelled"];
function receivableFields(body) {
  const out = {};
  if (body.who !== undefined) { out.who = text(body.who, "who"); if (!out.who) throw bad("who cannot be empty"); }
  if (body.amount !== undefined) out.amount = positive(body.amount, "amount");
  if (body.currency !== undefined) out.currency = currencyCode(body.currency);
  if (body.due !== undefined) out.due = dateOrNull(body.due, "due");
  if (body.status !== undefined) { if (!STATUSES.includes(body.status)) throw bad(`status must be one of ${STATUSES.join(", ")}`); out.status = body.status; }
  if (body.note !== undefined) out.note = text(body.note, "note", 1000);
  return out;
}
function getReceivables(doc, { status }) {
  if (status && !STATUSES.includes(status)) throw bad(`status must be one of ${STATUSES.join(", ")}`);
  return { receivables: (doc.receivables || []).filter(r => !status || r.status === status).map(receivableView) };
}
function postReceivable(doc, body) {
  onlyFields(body, ["who", "amount", "currency", "due", "status", "note", "external_id"]);
  const list = doc.receivables || [];
  const externalId = externalOf(body);
  const dupe = externalId && list.find(r => r.externalId === externalId);
  if (dupe) return { body: { created: [], skipped: [{ external_id: externalId, id: dupe.id, reason: "duplicate" }] } };
  for (const k of ["who", "amount", "currency"]) if (body[k] === undefined) throw bad(`${k} is required`);
  const item = { id: newId(list), status: "open", due: null, note: "", ...receivableFields(body), ...(externalId ? { externalId } : {}) };
  return { doc: { ...doc, receivables: [...list, item] }, body: { created: [receivableView(item)], skipped: [] } };
}
function patchReceivable(doc, id, body) {
  onlyFields(body, ["who", "amount", "currency", "due", "status", "note"]);
  if (!Object.keys(body).length) throw bad("nothing to change");
  const item = byId(doc.receivables || [], id, "receivable");
  const updated = { ...item, ...receivableFields(body) };
  return { doc: { ...doc, receivables: doc.receivables.map(r => r === item ? updated : r) }, body: { receivable: receivableView(updated) } };
}

const recurringView = r => ({ id: r.id, name: r.name, account_id: r.accountId, envelope_id: r.envelopeId, amount: r.amount, day: r.day, active: r.active !== false, since: r.since });
function recurringFields(doc, body, current) {
  const out = {};
  if (body.name !== undefined) { out.name = text(body.name, "name"); if (!out.name) throw bad("name cannot be empty"); }
  if (body.amount !== undefined) {
    if (typeof body.amount !== "number" || !Number.isFinite(body.amount) || !r2(body.amount)) throw bad("amount must be a non-zero number (negative = paid out)");
    out.amount = r2(body.amount);
  }
  if (body.day !== undefined) { if (!Number.isInteger(body.day) || body.day < 1 || body.day > 31) throw bad("day must be a whole number from 1 to 31"); out.day = body.day; }
  if (body.account_id !== undefined || body.envelope_id !== undefined) {
    const { bank, env } = findTarget(doc.banks || [], body.account_id ?? current?.accountId, body.envelope_id);
    out.accountId = bank.id; out.envelopeId = env.id;
  }
  if (body.active !== undefined) { if (typeof body.active !== "boolean") throw bad("active must be true or false"); out.active = body.active; }
  return out;
}
function postRecurring(doc, body) {
  onlyFields(body, ["name", "account_id", "envelope_id", "amount", "day", "since"]);
  for (const k of ["name", "account_id", "amount", "day"]) if (body[k] === undefined) throw bad(`${k} is required`);
  const list = doc.recurring || [];
  const since = body.since ?? todayUtc8().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(since)) throw bad("since must be YYYY-MM");
  const fields = recurringFields(doc, body);
  if (list.some(r => r.active !== false && r.name.toLowerCase() === fields.name.toLowerCase() && same(r.accountId, fields.accountId))) throw new ApiError(409, "an active recurring item with this name already exists for this account");
  const item = { id: newId(list), active: true, since, ...fields };
  return { doc: { ...doc, recurring: [...list, item] }, body: { created: [recurringView(item)] } };
}
function patchRecurring(doc, id, body) {
  onlyFields(body, ["name", "account_id", "envelope_id", "amount", "day", "active"]);
  if (!Object.keys(body).length) throw bad("nothing to change");
  const item = byId(doc.recurring || [], id, "recurring item");
  const updated = { ...item, ...recurringFields(doc, body, item) };
  return { doc: { ...doc, recurring: doc.recurring.map(r => r === item ? updated : r) }, body: { recurring: recurringView(updated) } };
}
function getRecurringStatus(doc, query) {
  const today = query.today || todayUtc8();
  if (!isDate(today)) throw bad("today must be YYYY-MM-DD");
  const month = query.month || today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad("month must be YYYY-MM");
  return { month, today, items: recurringStatus(doc.banks || [], doc.recurring, month, today) };
}

function route(method, path) {
  const [a, b, c, extra] = path;
  if (extra !== undefined) return null;
  const read = fn => ({ GET: (doc, q) => ({ body: fn(doc, q) }) });
  if (a === "accounts" && !b) return read(getAccounts);
  if (a === "tags" && !b) return read(doc => ({ tags: doc.tags || [] }));
  if (a === "budgets" && !b) return read(getBudgets);
  if (a === "transactions" && !b) return {
    ...read(getTransactions),
    POST: (doc, q, body) => addTransactions(doc, q, body),
    PATCH: (doc, q, body) => patchMany(doc, q, body),
  };
  if (a === "transactions" && b && !c) return {
    PATCH: (doc, q, body) => patchTransaction(doc, b, q, body),
    DELETE: (doc, q, body, created) => deleteTransaction(doc, b, created),
  };
  if (a === "transfers" && !b) return { ...read(getTransfers), POST: (doc, q, body) => postTransfer(doc, body) };
  if (a === "envelopes" && b === "move" && !c) return { POST: (doc, q, body) => moveBetweenEnvelopes(doc, body) };
  if (a === "envelopes" && b && !c) return { PATCH: (doc, q, body) => patchEnvelope(doc, b, body) };
  if (a === "holdings" && b && c === "value") return { POST: (doc, q, body) => postHoldingValue(doc, b, body) };
  if (a === "holdings" && b && c === "dividends") return { POST: (doc, q, body) => postDividend(doc, b, body) };
  if (a === "holdings" && b && !c) return { PATCH: (doc, q, body) => patchHolding(doc, b, body) };
  if (a === "receivables" && !b) return { ...read(getReceivables), POST: (doc, q, body) => postReceivable(doc, body) };
  if (a === "receivables" && b && !c) return { PATCH: (doc, q, body) => patchReceivable(doc, b, body) };
  if (a === "recurring" && !b) return { ...read(doc => ({ recurring: (doc.recurring || []).map(recurringView) })), POST: (doc, q, body) => postRecurring(doc, body) };
  if (a === "recurring" && b === "status" && !c) return read(getRecurringStatus);
  if (a === "recurring" && b && !c) return { PATCH: (doc, q, body) => patchRecurring(doc, b, body) };
  return null;
}

// store.load(key) -> { data, stamp, created: [tx ids made by this key] } | null (bad key)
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
      const result = run(current.data, query || {}, body, new Set((current.created || []).map(String)));
      if (result.doc && !(await store.save(key, stampDoc(current.data, result.doc, store.now?.()), current.stamp))) continue; // changed underneath us: redo on fresh data
      return { status: method === "POST" && result.body.created?.length ? 201 : 200, body: result.body };
    }
    throw new ApiError(409, "your books changed while saving; try again");
  } catch (e) {
    if (e instanceof ApiError) return { status: e.status, body: { error: e.message, ...e.extra } };
    console.error("api error:", e?.message);
    return { status: 500, body: { error: "something went wrong" } };
  }
}
