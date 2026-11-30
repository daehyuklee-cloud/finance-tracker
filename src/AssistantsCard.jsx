import { useState, useEffect } from "react";
import { listInvites, createInviteLink, removeInvite, listHistory } from "./access";
import { describeChanges } from "./activity";

const VERB = { added: "added", changed: "changed", deleted: "deleted" };

export default function AssistantsCard({ ownerId, ownerName, T }) {
  const [invites, setInvites] = useState(null);
  const [history, setHistory] = useState([]);
  const [link, setLink] = useState("");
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

  const create = async () => {
    try { setLink(await createInviteLink(ownerId, ownerName)); setMsg(""); load(); }
    catch { setMsg("Couldn't create a link. Check your connection and the database setup."); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setMsg("Link copied."); }
    catch { setMsg("Press and hold the link to copy it."); }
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
      <button onClick={create} style={{ ...small("#3B82F6"), background: "#3B82F6", color: "#fff", fontWeight: 700, padding: "8px 14px" }}>Create invite link</button>
      {link && <div style={{ marginTop: 10 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <input readOnly value={link} onFocus={e => e.target.select()} aria-label="Invite link"
            style={{ flex: 1, minWidth: 0, background: T.input, border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", color: T.text, fontSize: 12 }} />
          <button onClick={copy} style={small("#3B82F6")}>Copy</button>
        </div>
        <div style={{ fontSize: 11, color: T.faint, marginTop: 6 }}>Works once, for 48 hours. Anyone who has it can get in, so send it privately. It won't be shown again.</div>
      </div>}
      {msg && <div style={{ fontSize: 12, color: T.subtext, marginTop: 8, wordBreak: "break-all" }}>{msg}</div>}
      {invites?.map(i => (
        <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 0", borderTop: `1px solid ${T.border}`, marginTop: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text, overflow: "hidden", textOverflow: "ellipsis" }}>{i.member_email || "Unused link"}</div>
            <div style={{ fontSize: 11, color: i.accepted_at ? "#10B981" : "#F59E0B", fontWeight: 700 }}>{i.accepted_at ? "Active" : new Date(i.expires_at) < new Date() ? "Expired" : `Expires ${new Date(i.expires_at).toLocaleString()}`}</div>
          </div>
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
