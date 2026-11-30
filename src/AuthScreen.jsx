import { useState } from "react";
import { supabase } from "./db";
import { signInWithGoogle } from "./auth";
import { ASSISTANTS_ON, MIN_PASSWORD } from "./access";

const page = { minHeight: "100vh", background: "#f8fafc", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "system-ui", padding: 16 };
const box = { textAlign: "center", width: "100%", maxWidth: 320, color: "#0f172a" };
const input = { width: "100%", boxSizing: "border-box", background: "#fff", color: "#0f172a", border: "1px solid #e2e8f0", borderRadius: 10, padding: "11px 12px", fontSize: 16, marginBottom: 10 };
const primary = { width: "100%", background: "#3B82F6", color: "#fff", border: "none", borderRadius: 10, padding: 12, fontSize: 15, fontWeight: 600, cursor: "pointer" };
const linkBtn = { background: "none", border: "none", color: "#3B82F6", fontSize: 13, cursor: "pointer", marginTop: 12 };

export function Notice({ title, text, action, onAction }) {
  return (
    <div style={page}><div style={box}>
      <div style={{ fontSize: 40, marginBottom: 12 }}>💰</div>
      <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>{title}</div>
      <div style={{ fontSize: 14, color: "#64748b", marginBottom: 24 }}>{text}</div>
      {action && <button onClick={onAction} style={primary}>{action}</button>}
    </div></div>
  );
}

export function NewPassword({ onDone }) {
  const [p1, setP1] = useState(""); const [p2, setP2] = useState(""); const [err, setErr] = useState("");
  const submit = async e => {
    e.preventDefault();
    if (p1.length < MIN_PASSWORD) return setErr(`Use at least ${MIN_PASSWORD} characters.`);
    if (p1 !== p2) return setErr("Passwords don't match.");
    const { error } = await supabase.auth.updateUser({ password: p1 });
    if (error) setErr(error.message); else onDone();
  };
  return (
    <div style={page}><form onSubmit={submit} style={box}>
      <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 16 }}>Choose a new password</div>
      <input style={input} type="password" autoComplete="new-password" placeholder={`New password (${MIN_PASSWORD}+ characters)`} value={p1} onChange={e => setP1(e.target.value)} />
      <input style={input} type="password" autoComplete="new-password" placeholder="Confirm password" value={p2} onChange={e => setP2(e.target.value)} />
      <button style={primary} type="submit">Save password</button>
      {err && <div style={{ color: "#ef4444", fontSize: 13, marginTop: 10 }}>{err}</div>}
    </form></div>
  );
}

export default function SignInScreen() {
  const invited = ASSISTANTS_ON ? new URLSearchParams(window.location.search).get("invite") || "" : "";
  const [creating, setCreating] = useState(!!invited);
  const [email, setEmail] = useState(invited);
  const [p1, setP1] = useState(""); const [p2, setP2] = useState("");
  const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);

  const submit = async e => {
    e.preventDefault(); setMsg("");
    if (!email || !p1) return setMsg("Enter your email and password.");
    if (creating && p1.length < MIN_PASSWORD) return setMsg(`Use at least ${MIN_PASSWORD} characters.`);
    if (creating && p1 !== p2) return setMsg("Passwords don't match.");
    setBusy(true);
    if (creating) {
      const { data, error } = await supabase.auth.signUp({ email, password: p1, options: { emailRedirectTo: window.location.origin } });
      if (data?.session) { await supabase.auth.signOut(); setMsg("Email confirmation is turned off on the server. Ask the owner to turn it on."); }
      else setMsg(error ? error.message : "Check your email and click the confirmation link, then sign in.");
      if (!error && !data?.session) setCreating(false);
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password: p1 });
      if (error) setMsg(error.message);
    }
    setBusy(false);
  };
  const forgot = async () => {
    if (!email) return setMsg("Enter your email first.");
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin });
    setMsg(error ? error.message : "If that email has an account, a reset link is on its way.");
  };

  return (
    <div style={page}><div style={box}>
      <div style={{ fontSize: 40, marginBottom: 12 }}>💰</div>
      <div style={{ fontSize: 28, fontWeight: 800, marginBottom: 8 }}>{creating ? "You're invited" : "acountee"}</div>
      <div style={{ fontSize: 14, color: "#64748b", marginBottom: 24 }}>{creating ? "Create a password to accept." : "Managing Your Finances in One Place"}</div>
      {!navigator.onLine && <div style={{ fontSize: 13, color: "#F97316", marginBottom: 24 }}>You're offline, and there's no previous sign-in cached on this device.</div>}
      {!creating && <button onClick={signInWithGoogle} style={{ background: "#fff", color: "#0f172a", border: "1px solid #e2e8f0", borderRadius: 12, padding: "12px 28px", fontSize: 15, fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", gap: 10, margin: "0 auto", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
        <img src="https://www.google.com/favicon.ico" width={18} height={18} alt="G" />
        Sign in with Google
      </button>}
      {ASSISTANTS_ON && <form onSubmit={submit}>
        {!creating && <div style={{ fontSize: 12, color: "#94a3b8", margin: "18px 0 12px" }}>or, if you were invited</div>}
        <input style={input} type="email" autoComplete="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} />
        <input style={input} type="password" autoComplete={creating ? "new-password" : "current-password"} placeholder={creating ? `New password (${MIN_PASSWORD}+ characters)` : "Password"} value={p1} onChange={e => setP1(e.target.value)} />
        {creating && <input style={input} type="password" autoComplete="new-password" placeholder="Confirm password" value={p2} onChange={e => setP2(e.target.value)} />}
        <button style={primary} type="submit" disabled={busy}>{creating ? "Create account" : "Sign in"}</button>
        {msg && <div style={{ fontSize: 13, color: "#475569", marginTop: 10 }}>{msg}</div>}
        {!creating && <button type="button" style={linkBtn} onClick={forgot}>Forgot password?</button>}
        {invited && <button type="button" style={linkBtn} onClick={() => { setCreating(c => !c); setMsg(""); }}>{creating ? "I already have a password" : "Create my password"}</button>}
      </form>}
    </div></div>
  );
}
