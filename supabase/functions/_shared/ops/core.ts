// The two helpers the MCP server and submit handler use from the private ops/core.ts module (trimmed for this repo).
// db() reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the function's environment (set by Supabase at deploy time;
// never committed).
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

let _db: SupabaseClient | null = null;
export function db(): SupabaseClient {
  if (!_db) _db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  return _db;
}

/** "https://www.Example.com/path" -> "example.com" */
export function hostOf(s: string): string {
  return String(s || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[\/?#:\s]/)[0];
}
