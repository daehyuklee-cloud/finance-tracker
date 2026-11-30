import { useState, useEffect } from "react";
import { supabase } from "./db";

const hex = buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");

export default function ApiKeysCard({ ownerId, T }) {
  const [keys, setKeys] = useState([]);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState("");
  const [msg, setMsg] = useState("");
  const [confirmId, setConfirmId] = useState(null);

  const load = async () => {
    const { data, error } = await supabase.from("api_keys").select("id, name, created_at, last_used_at").eq("owner_id", ownerId).order("created_at");
    if (error) setMsg("Couldn't load API keys. Check your connection, and that supabase/api.sql has been run.");
    else setKeys(data);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [ownerId]);

  const create = async () => {
    const key = "ack_" + hex(crypto.getRandomValues(new Uint8Array(32)));
    const key_hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
    const { error } = await supabase.from("api_keys").insert({ owner_id: ownerId, name: name.trim() || "Finance assistant", key_hash });
    if (error) return setMsg("Couldn't create a key. Check the database setup.");
    setFresh(key); setName(""); setMsg(""); load();
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(fresh); setMsg("Key copied."); }
    catch { setMsg("Press and hold the key to copy it."); }
  };
  const revoke = async id => {
    if (confirmId !== id) return setConfirmId(id);
    const { error } = await supabase.from("api_keys").delete().eq("id", id);
    if (error) return setMsg("Couldn't revoke the key. Try again.");
    setConfirmId(null); setFresh(""); setMsg("Key revoked."); load();
  };

  const small = color => ({ background: "transparent", border: `1px solid ${color}`, color, borderRadius: 8, padding: "5px 10px", fontSize: 12, cursor: "pointer", flexShrink: 0 });
  const input = { flex: 1, minWidth: 0, background: T.input, border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", color: T.text, fontSize: 14 };

  return (
    <div style={{ background: T.card, borderRadius: 12, padding: 16, marginBottom: 16, border: `1px solid ${T.border}` }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: T.text, marginBottom: 4 }}>🔑 API keys</div>
      <div style={{ fontSize: 12, color: T.subtext, marginBottom: 12 }}>Lets a program read your books and add or edit transactions and holding values. It can't delete anything.</div>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Key name" style={input} />
        <button onClick={create} style={{ ...small("#3B82F6"), background: "#3B82F6", color: "#fff", fontWeight: 700 }}>Create key</button>
      </div>
      {fresh && <div style={{ marginTop: 10 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <input readOnly value={fresh} onFocus={e => e.target.select()} aria-label="New API key" style={{ ...input, fontSize: 12 }} />
          <button onClick={copy} style={small("#3B82F6")}>Copy</button>
        </div>
        <div style={{ fontSize: 11, color: T.faint, marginTop: 6 }}>Copy it now. It won't be shown again. Treat it like a password.</div>
      </div>}
      {msg && <div style={{ fontSize: 12, color: T.subtext, marginTop: 8 }}>{msg}</div>}
      {keys.map(k => (
        <div key={k.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 0", borderTop: `1px solid ${T.border}`, marginTop: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text }}>{k.name}</div>
            <div style={{ fontSize: 11, color: T.faint }}>{k.last_used_at ? `Last used ${new Date(k.last_used_at).toLocaleString()}` : "Never used"}</div>
          </div>
          <button onClick={() => revoke(k.id)} style={small("#ef4444")}>{confirmId === k.id ? "Tap again to revoke" : "Revoke"}</button>
        </div>
      ))}
    </div>
  );
}
