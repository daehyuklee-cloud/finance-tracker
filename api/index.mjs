// Vercel function for every /api/* request (see vercel.json). It holds no
// secret: the caller's API key is checked inside the database (supabase/api.sql).
import { createClient } from "@supabase/supabase-js";
import { handle } from "./_core.mjs";

const supabase = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

const store = {
  async load(key) {
    const { data, error } = await supabase.rpc("api_load", { api_key: key });
    if (error) throw error;
    return data ? { data: data.data, stamp: data.stamp, created: data.created || [] } : null;
  },
  async save(key, doc, stamp) {
    const { data, error } = await supabase.rpc("api_save", { api_key: key, new_data: doc, expected_stamp: stamp });
    if (error) throw error;
    return data === true;
  },
};

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const route = url.searchParams.get("route") ?? url.pathname.replace(/^\/api\/?/, "");
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; }
  catch { return res.status(400).json({ error: "body must be valid JSON" }); }
  const out = await handle({
    method: req.method,
    path: route.split("/").filter(Boolean),
    query: Object.fromEntries(url.searchParams),
    body,
    authorization: req.headers.authorization,
  }, store);
  res.setHeader("Cache-Control", "no-store");
  res.status(out.status).json(out.body);
}
