// The rules for changing the books, shared by the app's buttons and the REST
// API so balances (and therefore budgets) are always computed the same way.
export const UNALLOC_ID = "__unallocated__";
export const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100; // round to the cent

const same = (a, b) => String(a) === String(b);
export const signedAmount = t => (t.type === "income" ? t.amount : -t.amount);

// Apply fn to one envelope and move the bank + envelope balances by delta.
function inEnvelope(banks, bankId, envId, delta, fn) {
  return banks.map(b => !same(b.id, bankId) ? b : {
    ...b,
    balance: r2(b.balance + delta),
    envelopes: b.envelopes.map(e => !same(e.id, envId) ? e : { ...e, balance: r2(e.balance + delta), transactions: fn(e.transactions) }),
  });
}

export function addTransaction(banks, bankId, envId, tx) {
  return inEnvelope(banks, bankId, envId, signedAmount(tx), txs => [tx, ...txs]);
}

// Replace a transaction, optionally moving it to another envelope.
export function updateTransaction(banks, from, to, updated) {
  const env = banks.find(b => same(b.id, from.bankId))?.envelopes.find(e => same(e.id, from.envId));
  const old = env?.transactions.find(t => same(t.id, updated.id));
  if (!old) return banks;
  if (same(from.bankId, to.bankId) && same(from.envId, to.envId)) {
    return inEnvelope(banks, from.bankId, from.envId, signedAmount(updated) - signedAmount(old), txs => txs.map(t => same(t.id, updated.id) ? updated : t));
  }
  const removed = inEnvelope(banks, from.bankId, from.envId, -signedAmount(old), txs => txs.filter(t => !same(t.id, updated.id)));
  return addTransaction(removed, to.bankId, to.envId, updated);
}

export function setHoldingValue(investments, invId, itemId, value, at = new Date().toISOString()) {
  return investments.map(x => !same(x.id, invId) ? x : {
    ...x,
    items: x.items.map(it => !same(it.id, itemId) ? it : { ...it, value, history: [...(it.history || []), { value, date: at }] }),
  });
}

const SYMBOLS = { PHP: "₱", SGD: "S$", USD: "$", KRW: "₩", JPY: "¥", EUR: "€", GBP: "£", AUD: "A$", HKD: "HK$", MYR: "RM", IDR: "Rp", THB: "฿" };
const money = (currency, n) => `${SYMBOLS[currency] || currency + " "}${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function removeTransaction(banks, at, txId) {
  const tx = banks.find(b => same(b.id, at.bankId))?.envelopes.find(e => same(e.id, at.envId))?.transactions.find(t => same(t.id, txId));
  if (!tx) return banks;
  return inEnvelope(banks, at.bankId, at.envId, -signedAmount(tx), txs => txs.filter(t => !same(t.id, txId)));
}

// A transfer between two envelopes: an expense on the source (amount + fee)
// and an income on the destination, linked by transferId. Money moved between
// your own envelopes doesn't count against the source budget unless asked.
export function makeTransfer(banks, { from, to, amount, received = amount, fee = 0, date, payee = "", note = "", countInBudget = false, rate, id = Date.now(), extra = {} }) {
  const src = banks.find(b => same(b.id, from.bankId)), dst = banks.find(b => same(b.id, to.bankId));
  const cross = src.currency !== dst.currency, internal = same(src.id, dst.id);
  const total = r2(amount + fee);
  const transferId = `tr_${id}`;
  const link = { tag: "Transfer", note, date, transferId, ...(fee ? { fee } : {}), ...(cross ? { rate: rate ?? received / amount } : {}), ...extra };
  const envName = (b, envId) => b.envelopes.find(e => same(e.id, envId)).name;
  const out = {
    id, type: "expense", amount: total, ...link, ...(countInBudget ? {} : { excludeFromBudget: true }),
    desc: payee || `Transfer to ${internal ? envName(dst, to.envId) : dst.name}${cross ? ` · ${money(dst.currency, received)} received` : ""}${fee ? ` · ${money(src.currency, fee)} fee` : ""}`,
  };
  const into = {
    id: id + 1, type: "income", amount: received, ...link,
    desc: payee || `Transfer from ${internal ? envName(src, from.envId) : src.name}${cross ? ` · ${money(src.currency, amount)} sent` : ""}`,
  };
  return { banks: addTransaction(addTransaction(banks, from.bankId, from.envId, out), to.bankId, to.envId, into), out, into };
}

// ── Budgets: the numbers the Dashboard shows ──
export const monthSpend = (env, month) => (env.transactions || [])
  .filter(t => t.type === "expense" && !t.excludeFromBudget && t.date?.slice(0, 7) === month)
  .reduce((s, t) => s + t.amount, 0);

// Days left including today. Past months have 0; future months are whole.
export function daysLeft(month, today) {
  const [y, m] = month.split("-").map(Number);
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const current = today.slice(0, 7);
  return month < current ? 0 : month > current ? length : length - Number(today.slice(8, 10)) + 1;
}
export function budgetStatus(env, month, today) {
  const spent = r2(monthSpend(env, month)), remaining = r2(env.budget - spent), days = daysLeft(month, today);
  return { limit: env.budget, spent, remaining, days_left: days, per_day: remaining >= 0 && days > 0 ? r2(remaining / days) : null };
}

// ── Recurring items ──
// An item is met in a month by one transaction in its account and envelope,
// going the same direction, whose payee contains the item's name or whose
// amount is within 1%. Each transaction can satisfy only one item.
export function recurringStatus(banks, items, month, today) {
  const used = new Set();
  const [y, m] = month.split("-").map(Number);
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (items || []).filter(r => r.active !== false && (!r.since || month >= r.since)).map(r => {
    const bank = banks.find(b => same(b.id, r.accountId));
    const env = bank?.envelopes.find(e => same(e.id, r.envelopeId));
    const candidates = (env?.transactions || []).filter(t => !used.has(t) && !t.transferId && t.date?.slice(0, 7) === month && (t.type === "income") === (r.amount > 0));
    const name = r.name.toLowerCase();
    const hit = candidates.find(t => (t.desc || "").toLowerCase().includes(name))
      || candidates.find(t => Math.abs(t.amount - Math.abs(r.amount)) <= Math.abs(r.amount) * 0.01);
    if (hit) used.add(hit);
    const due = `${month}-${String(Math.min(r.day, length)).padStart(2, "0")}`;
    return {
      id: r.id, name: r.name, account_id: r.accountId, account: bank?.name ?? null, envelope_id: r.envelopeId, envelope: env?.name ?? null,
      amount: r.amount, currency: bank?.currency ?? null, day: r.day, due,
      status: hit ? (r.amount > 0 ? "received" : "paid") : today > due ? "missing" : "upcoming",
      transaction_id: hit?.id ?? null,
    };
  });
}
export const OPEN_RECEIVABLE = r => r.status === "open" || r.status === "partial";

// ── Freshness ──
// Each account and holding carries updatedAt: when its balance or value last
// changed. The app and the API both pass every change through these, so the
// stamp is set in exactly one way.
const nowIso = () => new Date().toISOString();

export function stampBanks(prev, next, now = nowIso()) {
  const before = new Map((prev || []).map(b => [String(b.id), b]));
  let touched = false;
  const out = next.map(b => {
    const old = before.get(String(b.id));
    if (old && old.balance === b.balance) return b;
    if (old && b.updatedAt && b.updatedAt !== old.updatedAt) return b; // already stamped by whoever changed it
    touched = true;
    return { ...b, updatedAt: now };
  });
  return touched ? out : next;
}

// A value update that repeats the same number still counts: it adds a history
// entry, which is how "I checked, it's still this" is recorded.
export function stampInvestments(prev, next, now = nowIso()) {
  const before = new Map((prev || []).flatMap(i => (i.items || []).map(it => [String(it.id), it])));
  let touched = false;
  const out = next.map(inv => {
    let rowTouched = false;
    const items = (inv.items || []).map(it => {
      const old = before.get(String(it.id));
      if (old && old.value === it.value && (old.history || []).length === (it.history || []).length) return it;
      if (old && it.updatedAt && it.updatedAt !== old.updatedAt) return it;
      rowTouched = true;
      return { ...it, updatedAt: now };
    });
    if (!rowTouched) return inv;
    touched = true;
    return { ...inv, items };
  });
  return touched ? out : next;
}

export function stampDoc(prev, next, now = nowIso()) {
  const banks = next.banks ? stampBanks(prev?.banks, next.banks, now) : next.banks;
  const investments = next.investments ? stampInvestments(prev?.investments, next.investments, now) : next.investments;
  return banks === next.banks && investments === next.investments ? next : { ...next, banks, investments };
}

// Books written before stamps existed have none. Estimate from what they do
// record: transaction ids and account ids are the time they were created, and
// each holding's last history entry is when its value was last set.
const iso = ms => (Number.isFinite(ms) && ms > 1e12 ? new Date(ms).toISOString() : null);
export function bankUpdatedAt(b) {
  if (typeof b.updatedAt === "string") return b.updatedAt;
  const ids = (b.envelopes || []).flatMap(e => (e.transactions || []).map(t => Number(t.id)));
  return iso(Math.max(Number(b.id) || 0, ...ids.filter(Number.isFinite)));
}
export function holdingUpdatedAt(it) {
  if (typeof it.updatedAt === "string") return it.updatedAt;
  const last = (it.history || []).map(h => Date.parse(h.date)).filter(Number.isFinite);
  return iso(last.length ? Math.max(...last) : Number(it.id));
}
