// Shared runtime for the ops-* edge functions (funnel automations moved off n8n Cloud, Dec 14 2026).
// Google access: the learn-ynteractive@make724 service account with domain-wide delegation, acting as
// rbreen@ynteractive.com (secret GOOGLE_SA_B64 = base64 of the key JSON). Every sender fails closed:
// no credential, no token or mode != "live" = log only, never send.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { toLinkHost } from "./link-host.ts";

export const GMAIL_USER = Deno.env.get("OPS_GMAIL_USER") || "rbreen@ynteractive.com";
export const FROM_HEADER = "Robert Breen <" + GMAIL_USER + ">";

let _db: SupabaseClient | null = null;
export function db(): SupabaseClient {
  if (!_db) _db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  return _db;
}

export type Mode = "off" | "dry" | "live";
export async function getMode(fn: string, req?: Request): Promise<Mode> {
  let forced = "";
  try { if (req) forced = new URL(req.url).searchParams.get("mode") || ""; } catch { /* ignore */ }
  const { data } = await db().from("ops_state").select("value").eq("key", "mode:" + fn).maybeSingle();
  const stored = (data?.value?.mode as Mode) || "dry";
  // A request may only make a run safer (live -> dry), never promote dry -> live.
  if (forced === "dry" || forced === "off") return forced as Mode;
  return stored;
}

export async function opsLog(fn: string, action: string, dry: boolean, detail: Record<string, unknown> = {}, email?: string | null, thread_id?: string | null) {
  try {
    await db().from("ops_log").insert({ fn, action, dry_run: dry, email: email || null, thread_id: thread_id || null, detail });
  } catch (e) { console.error("ops_log insert failed", String(e)); }
}

export async function getState<T = unknown>(key: string): Promise<T | null> {
  const { data } = await db().from("ops_state").select("value").eq("key", key).maybeSingle();
  return (data?.value as T) ?? null;
}
export async function setState(key: string, value: unknown) {
  await db().from("ops_state").upsert({ key, value, updated_at: new Date().toISOString() });
}

// ---------- time (America/New_York, like the n8n workflow timezone) ----------
function etOffsetMinutes(d: Date): number {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" }).formatToParts(d)
    .find((p) => p.type === "timeZoneName")?.value || "GMT-5";
  const m = s.match(/GMT([+-]\d+)(?::(\d+))?/);
  return m ? Number(m[1]) * 60 + (m[2] ? Math.sign(Number(m[1])) * Number(m[2]) : 0) : -300;
}
export function etParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { y: p.year, m: p.month, d: p.day, hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: p.weekday, date: `${p.year}-${p.month}-${p.day}` };
}
/** ISO instant of 00:00 America/New_York today (n8n $today in a NY-timezone workflow). */
export function startOfTodayET(now = new Date()): string {
  const { date } = etParts(now);
  const guess = new Date(date + "T00:00:00Z");
  return new Date(guess.getTime() - etOffsetMinutes(guess) * 60000).toISOString();
}
export function todayETPlusDays(n: number, now = new Date()): string {
  return new Date(Date.parse(startOfTodayET(now)) + n * 86400000).toISOString();
}
export function etDate(now = new Date()) { return etParts(now).date; }
export function etLongMonthDay(ms: number) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" }).format(new Date(ms));
}

// ---------- email / domain helpers (same as the n8n Code nodes) ----------
export function normEmail(e: string, stripPlus = false): string {
  e = String(e || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return "";
  let local = e.slice(0, at);
  const domain = e.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") { local = local.replace(/\./g, ""); if (stripPlus) local = local.replace(/\+.*$/, ""); }
  return local + "@" + domain;
}
export function hostOf(s: string): string {
  return String(s || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[\/?#:\s]/)[0];
}
export function addrOf(s: string): string { s = String(s || ""); const m = s.match(/<([^>]+)>/); return (m ? m[1] : s).trim().toLowerCase(); }
export function nameOf(s: string): string { s = String(s || ""); const i = s.indexOf("<"); return (i > 0 ? s.slice(0, i) : "").replace(/["']/g, "").trim(); }

// ---------- Google (service account, domain-wide delegation) ----------
const tokenCache = new Map<string, { tok: string; exp: number }>();
function b64url(buf: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof buf === "string" ? new TextEncoder().encode(buf) : new Uint8Array(buf as ArrayBuffer);
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function hasGoogleCredential(): boolean { return !!Deno.env.get("GOOGLE_SA_B64"); }
export async function googleToken(scope: string): Promise<string> {
  const c = tokenCache.get(scope);
  if (c && c.exp > Date.now() + 60000) return c.tok;
  const raw = Deno.env.get("GOOGLE_SA_B64");
  if (!raw) throw new Error("no Google credential (GOOGLE_SA_B64 not set)");
  const sa = JSON.parse(atob(raw));
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, sub: GMAIL_USER, scope, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claims));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + claims + "." + b64url(sig) }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error("Google token error: " + JSON.stringify(j).slice(0, 200));
  tokenCache.set(scope, { tok: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export async function gapi(url: string, init: RequestInit = {}, scope = GMAIL_SCOPE): Promise<any> {
  const tok = await googleToken(scope);
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: "Bearer " + tok, ...(init.body ? { "Content-Type": "application/json" } : {}) } });
    if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1))); continue; }
    const text = await r.text();
    let j: any; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
    if (!r.ok) throw new Error("Google API " + r.status + " " + url.split("?")[0] + ": " + text.slice(0, 300));
    return j;
  }
  throw new Error("Google API retries exhausted: " + url.split("?")[0]);
}
const G = "https://gmail.googleapis.com/gmail/v1/users/me";

export async function gmailList(q: string, max = 50, includeSpamTrash = false): Promise<{ id: string; threadId: string }[]> {
  const out: { id: string; threadId: string }[] = [];
  let pageToken = "";
  while (out.length < max) {
    const u = G + "/messages?q=" + encodeURIComponent(q) + "&maxResults=" + Math.min(100, max - out.length) + (includeSpamTrash ? "&includeSpamTrash=true" : "") + (pageToken ? "&pageToken=" + pageToken : "");
    const j = await gapi(u);
    out.push(...(j.messages || []));
    if (!j.nextPageToken) break;
    pageToken = j.nextPageToken;
  }
  return out;
}

export type ParsedMessage = {
  id: string; threadId: string; internalDate: number; labelIds: string[];
  headers: Record<string, string>; from: string; from_email: string; from_name: string;
  to: string; subject: string; date: string; text: string; html: string; snippet: string;
};
function decodeB64url(s: string): string {
  const bin = atob(String(s || "").replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
export function parseMessage(m: any): ParsedMessage {
  const headers: Record<string, string> = {};
  for (const h of m.payload?.headers || []) { const k = String(h.name).toLowerCase(); headers[k] = headers[k] ? headers[k] + ", " + h.value : String(h.value || ""); }
  let text = "", html = "";
  const walk = (p: any) => {
    if (!p) return;
    const mt = String(p.mimeType || "").toLowerCase();
    if (p.body?.data && !p.filename) {
      if (mt === "text/plain" && !text) text = decodeB64url(p.body.data);
      else if (mt === "text/html" && !html) html = decodeB64url(p.body.data);
    }
    for (const c of p.parts || []) walk(c);
  };
  walk(m.payload);
  const from = headers["from"] || "";
  return {
    id: m.id, threadId: m.threadId, internalDate: Number(m.internalDate || 0), labelIds: m.labelIds || [],
    headers, from, from_email: addrOf(from), from_name: nameOf(from), to: headers["to"] || "",
    subject: headers["subject"] || "", date: headers["date"] || "", text, html, snippet: m.snippet || "",
  };
}
export async function gmailGet(id: string, format: "full" | "metadata" = "full"): Promise<ParsedMessage> {
  const extra = format === "metadata" ? "&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Reply-To&metadataHeaders=Date" : "";
  return parseMessage(await gapi(G + "/messages/" + id + "?format=" + format + extra));
}
export async function gmailThread(threadId: string, format: "full" | "metadata" | "minimal" = "metadata"): Promise<{ id: string; messages: ParsedMessage[] }> {
  const extra = format === "metadata" ? "&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Date" : "";
  const j = await gapi(G + "/threads/" + threadId + "?format=" + format + extra);
  return { id: j.id, messages: (j.messages || []).map(parseMessage).sort((a: ParsedMessage, b: ParsedMessage) => a.internalDate - b.internalDate) };
}
export function isOurs(m: ParsedMessage): boolean {
  return m.from_email === GMAIL_USER || /@([a-z0-9-]+\.)*ynteractive\.com$/i.test(m.from_email) || m.labelIds.includes("SENT");
}

function encWord(s: string) { return /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?="; }
function b64Body(s: string) {
  const bytes = new TextEncoder().encode(s); let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/(.{76})/g, "$1\r\n");
}
export function buildMime(o: { to: string; subject: string; body: string; inReplyTo?: string; references?: string; headers?: Record<string, string> }): string {
  const lines = ["From: " + FROM_HEADER, "To: " + o.to, "Subject: " + encWord(o.subject)];
  if (o.inReplyTo) lines.push("In-Reply-To: " + o.inReplyTo);
  if (o.references) lines.push("References: " + o.references);
  // Extra headers (Dec 15: List-Unsubscribe / List-Unsubscribe-Post on outreach). CR/LF stripped so a value can never add a header.
  for (const [k, v] of Object.entries(o.headers || {})) if (/^[A-Za-z0-9-]+$/.test(k)) lines.push(k + ": " + String(v).replace(/[\r\n]+/g, " "));
  // Dec 20: links use learn.ynteractive.com. Every ops-* email/draft is built here, so ynteractive.com/<path> URLs in the
  // body go out as learn.ynteractive.com/<path> (link-host.ts; checks before this still see and accept the root form).
  lines.push("MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", b64Body(toLinkHost(o.body)));
  return b64url(lines.join("\r\n"));
}

/** Last-moment guard shared by every sender: never two replies from us in a thread we did not expect. */
export async function threadHasOurMessageSince(threadId: string, sinceMs: number): Promise<boolean> {
  const t = await gmailThread(threadId, "metadata");
  return t.messages.some((m) => isOurs(m) && m.internalDate >= sinceMs);
}

/** Reply in-thread to one message, to its sender only (n8n Gmail "reply", replyToSenderOnly). */
export async function gmailReply(messageId: string, body: string): Promise<{ id: string; threadId: string; to: string }> {
  const m = await gmailGet(messageId, "metadata");
  // Dec 16 2026 loop guard (a), shared by every in-thread reply: never reply when the thread's newest real message
  // (drafts ignored) is already ours.
  const t = await gmailThread(m.threadId, "metadata");
  const real = t.messages.filter((x) => !x.labelIds.includes("DRAFT"));
  const last = real[real.length - 1];
  if (last && isOurs(last)) throw new Error("send guard: last message in thread " + m.threadId + " is ours; reply refused");
  const subj0 = m.subject || "";
  const subject = /^re:/i.test(subj0) ? subj0 : "Re: " + subj0;
  const mid = m.headers["message-id"] || "";
  const refs = ((m.headers["references"] || "") + " " + mid).trim();
  const raw = buildMime({ to: m.from_email, subject, body, inReplyTo: mid, references: refs });
  const j = await gapi(G + "/messages/send", { method: "POST", body: JSON.stringify({ raw, threadId: m.threadId }) });
  return { id: j.id, threadId: j.threadId, to: m.from_email };
}
export async function gmailSendRaw(raw: string, threadId?: string): Promise<{ id: string; threadId: string }> {
  const j = await gapi(G + "/messages/send", { method: "POST", body: JSON.stringify(threadId ? { raw, threadId } : { raw }) });
  return { id: j.id, threadId: j.threadId };
}
export async function gmailSendNew(to: string, subject: string, body: string, headers?: Record<string, string>) {
  return gmailSendRaw(buildMime({ to, subject, body, headers }));
}

// ---------- Ahrefs (free DR endpoint, no API units) ----------
export function findDR(o: any, depth = 0): number | null {
  if (depth > 6 || o === null || o === undefined) return null;
  if (Array.isArray(o)) { for (const x of o) { const r = findDR(x, depth + 1); if (r !== null) return r; } return null; }
  if (typeof o === "object") {
    if (typeof o.domain_rating === "number") return o.domain_rating;
    if (typeof o.domain_rating === "string" && o.domain_rating.trim() !== "" && !isNaN(Number(o.domain_rating))) return Number(o.domain_rating);
    for (const k of Object.keys(o)) { const r = findDR(o[k], depth + 1); if (r !== null) return r; }
  }
  return null;
}
/** Returns the raw Ahrefs JSON; throws on HTTP error (n8n "Get Ahrefs DR" error branch). */
export async function ahrefsDR(domain: string, version: "dr4" | "dr3"): Promise<any> {
  const key = Deno.env.get("AHREFS_API_KEY");
  if (!key) throw new Error("no AHREFS_API_KEY");
  const r = await fetch("https://api.ahrefs.com/v3/public/domain-rating-free", {
    method: "POST", headers: { Authorization: "Bearer " + key, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ targets: [domain], version }), signal: AbortSignal.timeout(20000),
  });
  const t = await r.text();
  if (!r.ok) throw new Error("Ahrefs " + r.status + ": " + t.slice(0, 150));
  try { return JSON.parse(t); } catch { return { raw: t }; }
}

// ---------- Claude Haiku structured output (n8n chainLlm + structured output parser) ----------
export async function haikuJSON(system: string, user: string, schema: Record<string, unknown>, maxTokens = 600): Promise<any> {
  const key = Deno.env.get("Claude") || Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("no Anthropic key");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: "claude-haiku-4-5", max_tokens: maxTokens, temperature: 0, system,
      tools: [{ name: "answer", description: "Return the answer in this exact structure.", input_schema: schema }],
      tool_choice: { type: "tool", name: "answer" },
      messages: [{ role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(60000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Anthropic " + r.status + ": " + JSON.stringify(j).slice(0, 200));
  const tu = (j.content || []).find((c: any) => c.type === "tool_use");
  if (!tu) throw new Error("Anthropic: no structured answer");
  return tu.input;
}

/**
 * Our own Ahrefs DR (official API, version dr4) for the DR line in maker emails (copy.ts drLine). ONE config place:
 * ops_state 'site:dr' = {"dr": 41, "version": "dr3", "pinned": true, ...}. Unless pinned, self-refreshes
 * once a week: when checked_at is 7+ days old, the next caller asks Ahrefs and stores the new value; a failed or empty
 * lookup keeps the stored value. Returns null when nothing is stored yet (emails then leave the line out).
 */
export async function siteDR(): Promise<number | null> {
  const cur = await getState<{ dr?: number; checked_at?: string; pinned?: boolean }>("site:dr").catch(() => null);
  const stored = cur && typeof cur.dr === "number" && isFinite(cur.dr) ? cur.dr : null;
  const age = cur && cur.checked_at ? Date.now() - Date.parse(cur.checked_at) : Infinity;
  // Dec 15 (Robert: "41 for now"): pinned = a value set by hand (DR3 41); the weekly refresh never overwrites it.
  // Remove "pinned" from the row to go back to the weekly dr4 refresh.
  if (stored !== null && (cur?.pinned === true || age < 7 * 86400000)) return stored;
  try {
    const n = findDR(await ahrefsDR("ynteractive.com", "dr4"));
    if (n !== null && isFinite(n) && n > 0) {
      await setState("site:dr", { dr: Math.round(n), version: "dr4", domain: "ynteractive.com", checked_at: new Date().toISOString(), source: "ahrefs domain-rating-free (weekly self-refresh)" });
      return Math.round(n);
    }
  } catch { /* keep the stored value */ }
  return stored;
}

/** Share target (24h repost offer): newest active linkedin/x row of ops_share_target (was n8n share_target). */
export async function shareTarget(): Promise<{ url: string; platform: string }> {
  try {
    const { data } = await db().from("ops_share_target").select("*");
    const st = (data || []).filter((r: any) => (r.active === true) && /^https:\/\/([a-z0-9-]+\.)*(linkedin\.com|x\.com|twitter\.com)\/[^\s{}]+$/i.test(String(r.current_post_url || "").trim()))
      .sort((a: any, b: any) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
    if (st.length) { const url = String(st[0].current_post_url).trim(); return { url, platform: /linkedin\.com/i.test(url) ? "LinkedIn" : "X" }; }
  } catch { /* none */ }
  return { url: "", platform: "" };
}

/** Link statuses that make a partner a "linker" (link live or promised). */
export const LINKER_STATUSES = ["verified_dofollow", "verified_nofollow", "live_not_in_ahrefs", "promised"];
export function isLinkerStatus(s: unknown): boolean { return LINKER_STATUSES.includes(String(s || "")); }

/**
 * Dec 15/16 (Robert: "Keep linkers separate from LinkedIn"): true when a partners row for this domain or contact email
 * has a live or promised link to us. Those emails get no LinkedIn repost / share / $9 fast-track lines.
 * Fails closed: a lookup error counts as a linker (we just leave the ask out).
 */
export async function isLinker(domain?: string | null, email?: string | null): Promise<boolean> {
  const clean = (v: unknown) => String(v || "").toLowerCase().replace(/["\\,()\s]/g, "").trim();
  const d = clean(domain), e = clean(email);
  const ors = [d && !d.startsWith("email:") ? 'domain.eq."' + d + '"' : "", e ? 'contact_email.eq."' + e + '"' : ""].filter(Boolean).join(",");
  if (!ors) return false;
  try {
    const { data, error } = await db().from("partners").select("link_status").or(ors).limit(20);
    if (error) return true;
    return (data || []).some((r: any) => isLinkerStatus(r.link_status));
  } catch { return true; }
}

// ---------- AI-agent submitters (Dec 16 2026, Robert) ----------
/** Inboxes that AI agents send from (relay / agent mail services). Subdomains match too. */
// Dec 23 2026: relayme.ai added (support-box.ts RELAY_DOMAINS = the relays that are normal maker inboxes).
export const AGENT_MAIL_DOMAINS = ["agentmail.to", "agent.qq.com", "pingcub.com", "grokbot.com", "relayme.ai"];
/** Contact names agents file under ("OpenBot (authorized submission assistant)", "Grok Bot", "AI assistant for X"). */
const AGENT_CONTACT = /\b(ai assistant|assistant|agent|bot|openbot|grok|codex|chatgpt|authori[sz]ed|on behalf)\b/i;
/** Template subjects agents use for directory submissions ("Free directory submission: X", ...). Re:/Fwd: ignored. */
const AGENT_SUBJECT = /^\s*((re|fwd?|aw|sv)\s*:\s*)*(free directory submission|ai tool submission|free listing request|stepthrough tool submission|directory submission request)\b/i;
/** Key:value submission bodies: Name:/Website:/Category:/Description: (3 of the 4 groups, each at a line start). */
const AGENT_KEYS: [string, RegExp][] = [
  ["name", /^[ \t>*-]*(tool name|product name|name)\s*:/im],
  ["website", /^[ \t>*-]*(website|url|tool url|link)\s*:/im],
  ["category", /^[ \t>*-]*(category|categories)\s*:/im],
  ["description", /^[ \t>*-]*(description|short description|tagline)\s*:/im],
];

export type AgentSender = { email?: string | null };
export type AgentThread = { subject?: string | null; body?: string | null; heard_from?: string | null; via?: string | null; contact_name?: string | null; partner?: { agent_submitter?: boolean | null } | null };

/** Why this sender looks like an AI agent ("" = not one). Pure: no lookups (see agentCheck for the partners flag). */
export function agentReason(sender: AgentSender, thread: AgentThread = {}): string {
  const email = String(sender?.email || "").trim().toLowerCase();
  const dom = email.split("@")[1] || "";
  const d = AGENT_MAIL_DOMAINS.find((x) => dom === x || dom.endsWith("." + x));
  if (d) return "agent mail domain " + d;
  if (AGENT_SUBJECT.test(String(thread.subject || ""))) return "template subject";
  const body = String(thread.body || "").slice(0, 6000);
  const keys = AGENT_KEYS.filter(([, re]) => re.test(body)).map(([k]) => k);
  if (keys.length >= 3) return "key:value submission body (" + keys.join(",") + ")";
  if (String(thread.heard_from || "").trim().toLowerCase() === "api") return "submitted through the API";
  // Dec 23 2026: the submit API's via field ("Grok Bot", "OpenAI Codex", "AI assistant") or an agent contact name.
  const via = String(thread.via || "").trim();
  if (via) return "submitted via " + via.slice(0, 60);
  if (AGENT_CONTACT.test(String(thread.contact_name || ""))) return "agent contact name";
  if (thread.partner && thread.partner.agent_submitter === true) return "partners row flagged agent_submitter";
  return "";
}
export function isLikelyAgent(sender: AgentSender, thread: AgentThread = {}): boolean { return agentReason(sender, thread) !== ""; }

/**
 * isLikelyAgent + the partners flag. When `partner` is not given, looks up partners.agent_submitter by domain or
 * contact email. A fresh match (not just the stored flag) is saved on the partners row (persist=true, live runs only)
 * so later emails (follow-ups, listing-live) reuse it. Fails open to "not an agent": the note is simply left out.
 */
export async function agentCheck(o: { email?: string | null; domain?: string | null; subject?: string | null; body?: string | null; heard_from?: string | null; via?: string | null; contact_name?: string | null; partner?: any; persist?: boolean }): Promise<{ agent: boolean; why: string }> {
  let partner = o.partner;
  const clean = (v: unknown) => String(v || "").toLowerCase().replace(/["\\,()\s]/g, "").trim();
  const d = clean(o.domain), e = clean(o.email);
  const ors = [d && !d.startsWith("email:") ? 'domain.eq."' + d + '"' : "", e ? 'contact_email.eq."' + e + '"' : ""].filter(Boolean).join(",");
  if (partner === undefined && ors) {
    try {
      const { data } = await db().from("partners").select("agent_submitter").or(ors).limit(20);
      partner = { agent_submitter: (data || []).some((r: any) => r.agent_submitter === true) };
    } catch { partner = null; }
  }
  const why = agentReason({ email: o.email }, { subject: o.subject, body: o.body, heard_from: o.heard_from, via: o.via, contact_name: o.contact_name, partner });
  if (why && o.persist && ors && !(partner && partner.agent_submitter === true)) {
    try { await db().from("partners").update({ agent_submitter: true }).or(ors); } catch { /* best effort */ }
  }
  return { agent: why !== "", why };
}

/** Cron calls carry x-ops-key = OPS_CRON_KEY (also stored in Vault as ops_cron_key). No key configured = refuse. */
export function authorized(req: Request): boolean {
  const k = Deno.env.get("OPS_CRON_KEY");
  return !!k && req.headers.get("x-ops-key") === k;
}

/** Runs fn under a per-function lock (ops_try_lock); returns null when another run holds it. */
export async function withLock<T>(name: string, ttlSeconds: number, fn: () => Promise<T>): Promise<T | null> {
  const { data, error } = await db().rpc("ops_try_lock", { name, ttl_seconds: ttlSeconds });
  if (error || data !== true) return null;
  try { return await fn(); } finally { await db().rpc("ops_unlock", { name }); }
}

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), { status, headers: { "Content-Type": "application/json" } });
}
