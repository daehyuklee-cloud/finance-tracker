import { useState, useEffect } from "react";
import { listInvites, addInvite, removeInvite, listHistory, inviteLink } from "./access";
import { describeChanges } from "./activity";

const VERB = { added: "added", changed: "changed", deleted: "deleted" };

export default function AssistantsCard({ ownerId, ownerName, ownerEmail, T }) {
  const [invites, setInvites] = useState(null);
  const [history, setHistory] = useState([]);
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [confirmId, setConfirmId] = useState(null);

  const load = async () => {
    try {
      setInvites(await listInvites(ownerId));
      setHistory(await listHistory(ownerId));
    } catch {
      setMsg("Couldn't load assistants. Check your connection, and that the database setup has been run.");
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [ownerId]);

  const invite = async () => {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setMsg("Enter a valid email address."); return; }
    if (e === (ownerEmail || "").toLowerCase()) { setMsg("That's your own email."); return; }
    try { await addInvite(ownerId, ownerName, e); setEmail(""); setMsg("Invited. Send them the invite link below."); load(); }
    catch (err) { setMsg(err.code === "23505" ? "Already invited." : "Couldn't invite. Try again."); }
  };
  const copy = async e => {
    try { await navigator.clipboard.writeText(inviteLink(e)); setMsg("Invite link copied."); }
    catch { setMsg(inviteLink(e)); }
  };
  const remove = async id => {
    if (confirmId !== id) { setConfirmId(id); return; }
    try { await removeInvite(id); setConfirmId(null); setMsg("Access removed."); load(); }
    catch { setMsg("Couldn't remove access. Try again."); }
  };

  const small = color => ({ background: "transparent", border: `1px solid ${color}`, color, borderRadius: 8, padding: "5px 10px", fontSize: 12, cursor: "pointer", flexShrink: 0 });
  const card = { background: T.card, borderRadius: 12, padding: 16, marginBottom: 16, border: `1px solid ${T.border}` };
  const lines = history.flatMap(h => describeChanges(h.before_data, h.after_data).map((c, i) => ({ ...c, key: `${h.id}-${i}`, who: h.actor_email, at: h.changed_at }))).slice(0, 40);

  return (
    <div style={card}>
      <div style={{ fontSize: 14, fontWeight: 700, color: T.text, marginBottom: 4 }}>🤝 Assistants</div>
      <div style={{ fontSize: 12, color: T.subtext, marginBottom: 12 }}>Invited people can view and edit your books. They can't delete your account or invite others.</div>
      <div style={{ display: "flex", gap: 8 }}>
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={e => e.key === "Enter" && invite()} placeholder="Assistant's email"
          style={{ flex: 1, minWidth: 0, background: T.input, border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", color: T.text, fontSize: 14 }} />
        <button onClick={invite} style={{ ...small("#3B82F6"), background: "#3B82F6", color: "#fff", fontWeight: 700 }}>Invite</button>
      </div>
      {msg && <div style={{ fontSize: 12, color: T.subtext, marginTop: 8, wordBreak: "break-all" }}>{msg}</div>}
      {invites?.map(i => (
        <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 0", borderTop: `1px solid ${T.border}`, marginTop: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text, overflow: "hidden", textOverflow: "ellipsis" }}>{i.invitee_email}</div>
            <div style={{ fontSize: 11, color: i.accepted_at ? "#10B981" : "#F59E0B", fontWeight: 700 }}>{i.accepted_at ? "Active" : "Invite pending"}</div>
          </div>
          {!i.accepted_at && <button onClick={() => copy(i.invitee_email)} style={small("#3B82F6")}>Copy link</button>}
          <button onClick={() => remove(i.id)} style={small("#ef4444")}>{confirmId === i.id ? "Tap again to remove" : "Remove"}</button>
        </div>
      ))}
      {lines.length > 0 && <div style={{ marginTop: 14 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: T.text, marginBottom: 4 }}>Activity</div>
        <div style={{ maxHeight: 260, overflowY: "auto" }}>
          {lines.map(c => (
            <div key={c.key} style={{ padding: "8px 0", borderTop: `1px solid ${T.border}`, fontSize: 12.5, color: T.text }}>
              {c.who} {VERB[c.kind]} <b>{c.other || c.t.desc}</b>{c.t ? ` ${c.t.type === "income" ? "+" : "−"}${c.currency} ${Number(c.t.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : ""}
              <div style={{ fontSize: 11, color: T.faint, marginTop: 2 }}>{[c.bank, c.detail, new Date(c.at).toLocaleString()].filter(Boolean).join(" · ")}</div>
            </div>
          ))}
        </div>
      </div>}
    </div>
  );
}
