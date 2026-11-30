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
