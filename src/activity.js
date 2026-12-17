// Turns two snapshots of the books into readable "what changed" lines.
const flat = d => {
  const m = new Map();
  (d?.banks || []).forEach(b => (b.envelopes || []).forEach(e => (e.transactions || []).forEach(t =>
    m.set(String(t.id), { t, bank: b.name, envelope: e.name, currency: b.currency }))));
  return m;
};
export function describeChanges(before, after) {
  const a = flat(before), b = flat(after), out = [];
  b.forEach((v, k) => {
    const old = a.get(k);
    if (!old) out.push({ kind: "added", ...v });
    else {
      const fields = ["desc", "amount", "type", "tag", "date", "note", "excludeFromBudget"]
        .filter(f => (old.t[f] ?? "") !== (v.t[f] ?? ""));
      const detail = fields.map(f => `${f}: ${old.t[f] ?? "none"} → ${v.t[f] ?? "none"}`);
      if (old.bank !== v.bank || old.envelope !== v.envelope) detail.push(`moved from ${old.bank} / ${old.envelope} to ${v.bank} / ${v.envelope}`);
      if (detail.length) out.push({ kind: "changed", ...v, detail: detail.join(", ") });
    }
  });
  a.forEach((v, k) => { if (!b.has(k)) out.push({ kind: "deleted", ...v }); });
  const names = (d, key) => new Map((d?.[key] || []).map(x => [String(x.id), x]));
  [["banks", "bank"], ["investments", "investment"]].forEach(([key, label]) => {
    const x = names(before, key), y = names(after, key);
    y.forEach((v, id) => {
      if (!x.has(id)) out.push({ kind: "added", other: `${label} ${v.name}` });
      else if (key === "investments" && JSON.stringify(x.get(id)) !== JSON.stringify(v)) out.push({ kind: "changed", other: `${label} ${v.name}` });
    });
    x.forEach((v, id) => { if (!y.has(id)) out.push({ kind: "deleted", other: `${label} ${v.name}` }); });
  });
  const envs = d => new Map((d?.banks || []).flatMap(b => (b.envelopes || []).map(e => [`${b.id}:${e.id}`, { e, bank: b.name }])));
  const was = envs(before);
  envs(after).forEach(({ e, bank }, k) => {
    const old = was.get(k)?.e;
    if (!old) return;
    const detail = ["budget", "goal", "goalDue"].filter(f => (old[f] ?? null) !== (e[f] ?? null)).map(f => `${f}: ${old[f] ?? "none"} → ${e[f] ?? "none"}`);
    if (detail.length) out.push({ kind: "changed", other: `envelope ${e.name}`, bank, detail: detail.join(", ") });
  });
  const list = (d, k) => new Map((d?.[k] || []).map(x => [String(x.id), x]));
  [["receivables", "who", "money owed by"], ["recurring", "name", "recurring item"]].forEach(([key, field, label]) => {
    const a2 = list(before, key);
    list(after, key).forEach((v, id) => {
      const old = a2.get(id);
      if (!old) out.push({ kind: "added", other: `${label} ${v[field]}` });
      else if (JSON.stringify(old) !== JSON.stringify(v)) out.push({ kind: "changed", other: `${label} ${v[field]}`,
        detail: Object.keys(v).filter(f => JSON.stringify(old[f]) !== JSON.stringify(v[f])).map(f => `${f}: ${old[f] ?? "none"} → ${v[f] ?? "none"}`).join(", ") });
    });
  });
  const divs = d => new Map((d?.investments || []).flatMap(i => (i.items || []).flatMap(it => (it.dividends || []).map(v => [`${it.id}:${v.id}`, { v, name: it.name }]))));
  const hadDiv = divs(before);
  divs(after).forEach(({ v, name }, k) => { if (!hadDiv.has(k)) out.push({ kind: "added", other: `dividend for ${name}`, detail: `${v.currency} ${v.amount} on ${v.date}` }); });
  return out;
}
