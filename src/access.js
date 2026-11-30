// Assistant access. Everything here is inert unless VITE_ASSISTANTS=on, so the
// feature stays switched off until the database and email setup are done.
// Real protection lives in the database rules (supabase/assistants.sql).
import { supabase } from "./db";

export const ASSISTANTS_ON = import.meta.env.VITE_ASSISTANTS === "on";
export const MIN_PASSWORD = 12;
export const isPasswordUser = u => u?.app_metadata?.provider === "email";
export const inviteLink = email => `${window.location.origin}/?invite=${encodeURIComponent(email)}`;

export async function findInvite(email) {
  const { data, error } = await supabase.from("account_access")
    .select("owner_id, owner_name")
    .eq("invitee_email", (email || "").toLowerCase())
    .order("created_at", { ascending: true }).limit(1); // oldest wins, so a later stranger's invite can't redirect an assistant
  if (error) throw error;
  return data?.[0] || null;
}
export const acceptInvites = () => supabase.rpc("accept_invites");

export async function listInvites(ownerId) {
  const { data, error } = await supabase.from("account_access")
    .select("id, invitee_email, accepted_at").eq("owner_id", ownerId).order("created_at");
  if (error) throw error;
  return data;
}
export async function addInvite(ownerId, ownerName, email) {
  const { error } = await supabase.from("account_access")
    .insert({ owner_id: ownerId, owner_name: ownerName, invitee_email: email.trim().toLowerCase() });
  if (error) throw error;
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
