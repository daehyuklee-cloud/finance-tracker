// Assistant access. Everything here is inert unless VITE_ASSISTANTS=on, so the
// feature stays switched off until the database and email setup are done.
// Real protection lives in the database rules (supabase/assistants.sql).
import { supabase } from "./db";

export const ASSISTANTS_ON = import.meta.env.VITE_ASSISTANTS === "on";
export const MIN_PASSWORD = 12;
export const isPasswordUser = u => u?.app_metadata?.provider === "email";

// The secret travels after "#", so it is never sent to the web server.
const TOKEN_KEY = "invite_token";
(function captureInvite() {
  if (typeof window === "undefined" || !ASSISTANTS_ON) return;
  const m = window.location.hash.match(/^#invite=([a-f0-9]{64})$/);
  if (!m) return;
  localStorage.setItem(TOKEN_KEY, m[1]);
  window.history.replaceState(null, "", window.location.pathname);
})();
export const pendingInvite = () => localStorage.getItem(TOKEN_KEY);

// Uses up a stored link. Returns false if it was invalid; throws if offline.
export async function redeemPendingInvite() {
  const token = pendingInvite();
  if (!token) return true;
  const { data, error } = await supabase.rpc("redeem_invite", { token });
  if (error) throw error;
  localStorage.removeItem(TOKEN_KEY);
  return data === true;
}

export async function findAccess(userId) {
  const { data, error } = await supabase.from("account_access")
    .select("owner_id, owner_name").eq("member_id", userId)
    .order("accepted_at", { ascending: true }).limit(1);
  if (error) throw error;
  return data?.[0] || null;
}

const hex = buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");

export async function listInvites(ownerId) {
  const { data, error } = await supabase.from("account_access")
    .select("id, member_email, accepted_at, expires_at").eq("owner_id", ownerId).order("created_at");
  if (error) throw error;
  return data;
}
export async function createInviteLink(ownerId, ownerName) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const token_hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  const { error } = await supabase.from("account_access").insert({ owner_id: ownerId, owner_name: ownerName, token_hash });
  if (error) throw error;
  return `${window.location.origin}/#invite=${token}`;
}
export async function removeInvite(id) {
  const { error } = await supabase.from("account_access").delete().eq("id", id);
  if (error) throw error;
}
export async function listHistory(ownerId) {
  const { data, error } = await supabase.from("finance_history")
    .select("id, actor_email, changed_at, before_data, after_data")
    .eq("owner_id", ownerId).order("id", { ascending: false }).limit(20);
  if (error) throw error;
  return data;
}
