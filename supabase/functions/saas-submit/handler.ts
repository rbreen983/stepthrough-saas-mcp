// saas-submit: the public submit API for the separate SaaS directory (/content/saas), Dec 26 2026.
// Robert: "Separate out a page for all SaaS tools and keep all separate. Separate API, separate all." Nothing here
// reads or writes the AI tools directory's table (tool_submissions) or calls its functions (submit-tool, mcp).
//
//   POST https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-submit
//     JSON (application/json) or a plain HTML form post (application/x-www-form-urlencoded or multipart/form-data).
//     ?dry_run=1 (or "dry_run": true / "validate_only": true): validate and check duplicates and limits only; nothing stored.
//   POST .../saas-submit/validate            the same as ?dry_run=1
//   GET  .../saas-submit                     a short JSON description of the fields
//   GET  .../saas-submit/categories          the exact category names, each with its directory page
//   GET  .../saas-submit/check?website_url=https://example.com[&email=you@example.com]
//                                            is a website listed (public); with the submitter's email, where its
//                                            submission is in review. Without the matching email nothing about a submission is shown.
//   OpenAPI: https://ynteractive.com/saas/openapi.json   llms: https://ynteractive.com/saas/llms.txt
//
// Phase 1 (Dec 26 2026): a stored submission was a saas_submissions row (status 'new') and nothing else.
// Phase 2 (Dec 26 2026, Robert: "How about submit saas tool"): the same flow as AI tool submissions, kept separate.
//   * newsletter_opt_in is always TRUE (Maker Notes; Dec 28 2026 (Robert: "if it's possible, we need to force opt-in. We are providing a value here."));
//     newsletter_opt_in=false and newsletter_opt_out are ignored. The row's trigger (supabase/saas-intake.sql) adds the address with
//     maker_notes_add_submitter(); unsubscribes and bounces always win. noreply addresses are added like submit-tool.
//   * Answers are plain facts only: no asks or instructions aimed at AI agents (Robert, Dec 27), no paid options.
//   * saas-intake (cron, every 10 min) vets the row (site reachable, not spam, not a duplicate), emails the maker a
//     confirm-by-reply note and, once they reply, queues the card; scripts/saas-listing-pr.mjs adds it to
//     content/saas-directory.json (the /content/saas pages only, never the AI tools directory).
//
// Abuse protection, the same as submit-tool: a honeypot field (company_site), dedupe of the same website within 90 days
// (answered 200, not stored twice), a per-IP limit (client_ip_hash: salted SHA-256, never the raw IP), a per-email-domain
// limit (company domains only) and 3 per email per hour, on top of the table trigger saas_submissions_rate_limit.
// Deploy: supabase functions deploy saas-submit --no-verify-jwt (public). Redeploy saas-mcp too (it imports this file).
import { COUNTRY_FIELD_DOC, optInFieldDoc, requestCountry, submitterConsent, webCountry } from "../_shared/newsletter-region.mjs";
import { db, hostOf } from "../_shared/ops/core.ts";
import { FREE } from "../_shared/ops/lists.ts";
import { isSharedMailHost } from "../_shared/ops/support-box.ts";
import { cleanPhone, PHONE_FIELD, PHONE_IGNORED, phoneIgnored } from "../_shared/phone.ts";
import { SAAS_CATEGORIES, SAAS_CATEGORY_NAMES, SAAS_DIRECTORY, SAAS_LISTINGS_JSON, SAAS_LLMS, SAAS_OPENAPI, SAAS_SUBMIT_PAGE, saasCategoryName, saasCategoryPage } from "../_shared/saas-categories.ts";
import { FEEDBACK_URL } from "../_shared/api-feedback.ts"; // Dec 28 2026: plain feedback_url field in successful answers

export const SAAS_SUBMIT_URL = "https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-submit";
export const SAAS_MCP_URL = "https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-mcp";
/** What happens after a successful submit (plain facts). No promise of a date: the directory is new. */
export const NEXT_STEPS = "We check every submission (site reachable, real business software, not spam or a duplicate) and email the contact address, usually within a day. A product is listed only after the maker replies to that email to confirm, usually within a couple of days of the reply.";
const DOCS = SAAS_OPENAPI;
const SUBMITTED = SAAS_DIRECTORY + "/submitted", SUBMIT_ERROR = SAAS_DIRECTORY + "/submit-error";
const IP_PER_HOUR = 20, IP_PER_DAY = 60, DOMAIN_PER_DAY = 25, DEDUPE_DAYS = 90;
const OWN = ["ynteractive.com", "tableaucommons.com", "stepthrough.ai"];
const BLOCKED_TOPIC = /\b(crypto|casino|gambl\w*|betting|porn|adult|nsfw|escort)\b/i;
const HEARD = ["google", "ai-search", "directory", "linkedin-x", "email", "other", "newsletter", "reddit-community", "friend", "api"];

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info" };
const out = (body: unknown, status = 200) => new Response(JSON.stringify(body, null, 1), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const redirect = (to: string) => new Response(null, { status: 303, headers: { ...CORS, Location: to } });

export const FIELDS = {
  tool_name: "required, 1-120 characters: the product's name",
  website_url: "required: the product's website, https://... (url is accepted too)",
  email: "required: a contact email at the company (or the listing service submitting for it); we reply there",
  category: "optional: one of the names in 'categories' (or its slug); default 'Other'",
  description: "required, 1-300 characters: one line on what the product does for a business",
  use_case: "optional, up to 1000 characters: who it is for, pricing model, anything a reviewer should know",
  contact_name: "optional, up to 120 characters: your name",
  phone: PHONE_FIELD,
  found_us_via: "optional, up to 200 characters: where you found this directory",
  via: "optional, up to 100 characters: the listing service or AI agent submitting",
  referrer: "optional, up to 300 characters: the page that sent you to us (the Referer header is used when empty)",
  utm_source: "optional, up to 100 characters (utm_medium, utm_campaign, utm_content too): campaign tags",
  newsletter_opt_in: optInFieldDoc("Maker Notes"),
  country: COUNTRY_FIELD_DOC,
  dry_run: "optional boolean (or ?dry_run=1, or POST /validate): validate only; nothing is stored",
};

/** The agent behind a call when it did not say (via), from its user agent. Same names as submit-tool. */
export function agentFromUa(uaIn: string | null): string | null {
  const ua = String(uaIn || "").replace(/^mcp\s*/i, "");
  const named: [RegExp, string][] = [
    [/Claude-Agent|Claude-User|claude-code|\bClaude\/[0-9]|anthropic/i, "Claude"], [/Codex/i, "OpenAI Codex"],
    [/ChatGPT|OAI-|OpenAI/i, "ChatGPT agent"], [/Cursor/i, "Cursor"], [/Windsurf|Codeium/i, "Windsurf"],
    [/Perplexity|Comet\//i, "Perplexity"], [/Grok|xAI/i, "Grok"], [/Manus/i, "Manus"], [/Gemini/i, "Gemini"],
    [/n8n/i, "n8n"], [/Zapier/i, "Zapier"], [/Make\.com|Integromat/i, "Make"],
  ];
  for (const [re, name] of named) if (re.test(ua)) return name;
  if (/Headless/i.test(ua)) return "Headless browser";
  const m = ua.match(/^(curl|python-requests|python-httpx|aiohttp|node-fetch|undici|axios|Go-http-client|Deno|okhttp|Wget|PostmanRuntime|insomnia)\b/i);
  return m ? m[1] : null;
}

async function sha(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function clientIp(req: Request) {
  return (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || req.headers.get("x-real-ip") || "").trim();
}
const truthy = (v: unknown) => v === true || /^(1|true|yes|on)$/i.test(String(v ?? ""));
const str = (v: unknown, max = 5000) => String(v ?? "").replace(/\u0000/g, "").trim().slice(0, max);
// Until supabase/newsletter-region-optin-1229.sql has run, the table has no submitter_region / consent_basis: store without them.
const missingConsentCols = (m: string) => /submitter_region|consent_basis/.test(m);
const withoutConsentCols = <T extends Record<string, unknown>>(r: T) => { const { submitter_region: _r, consent_basis: _b, ...rest } = r; return rest; };

async function readBody(req: Request): Promise<{ data: Record<string, unknown>; form: boolean }> {
  const ct = (req.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
    const fd = await req.formData();
    const data: Record<string, unknown> = {};
    for (const [k, v] of fd.entries()) if (typeof v === "string") data[k] = v;
    return { data, form: true };
  }
  const text = await req.text();
  if (!text.trim()) return { data: {}, form: false };
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not an object");
    return { data: j as Record<string, unknown>, form: false };
  } catch { throw new Error("Send a JSON object (Content-Type: application/json) or a form post."); }
}

// ---- the live directory (from /saas/listings.json, written by scripts/saas-directory.mjs), cached 15 minutes
type Listing = { name: string; host: string; listing_url: string; category: string };
let dirCache: { at: number; byHost: Map<string, Listing> } | null = null;
async function listings(): Promise<Map<string, Listing>> {
  if (dirCache && Date.now() - dirCache.at < 15 * 60000) return dirCache.byHost;
  const r = await fetch(SAAS_LISTINGS_JSON, { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "stepthrough-saas-submit" } });
  if (!r.ok) throw new Error("listings " + r.status);
  const j = await r.json();
  const byHost = new Map<string, Listing>();
  for (const x of (Array.isArray(j?.listings) ? j.listings : [])) if (x?.host && !byHost.has(x.host)) byHost.set(String(x.host), x as Listing);
  dirCache = { at: Date.now(), byHost };
  return byHost;
}

const STAGE: Record<string, string> = {
  new: "received, waiting for review",
  queued: "reviewed; being prepared for listing",
  confirmed: "confirmed by the maker; the listing is being added",
  listing: "confirmed by the maker; the listing is being added",
  listed: "listed (or going live with the next site update)",
  building: "reviewed; being prepared for listing",
  built: "reviewed; being prepared for listing",
  replied: "checked; we emailed the contact address. It is listed after a reply to that email confirms it",
  skipped: "reviewed; not added to the directory for now",
};

/** Is a website listed, and (with the submitter's email) where its submission is. Shared with saas-mcp. */
export async function checkStatus(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let url = str(args.website_url ?? args.url ?? args.website, 300);
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  const host = hostOf(url);
  if (!host || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return { ok: false, error: "website_url must be the product's website, like https://yourproduct.com" };
  const res: Record<string, unknown> = { ok: true, website: host };
  try {
    const l = (await listings()).get(host);
    res.listed = !!l;
    if (l) { res.listing_url = l.listing_url; res.listed_as = l.name; res.category = l.category; }
  } catch (e) { res.listed = null; res.listed_error = "Could not read the directory just now: " + (e as Error).message; }
  const email = str(args.email, 254).toLowerCase();
  if (!email) { res.submission = "Send the email used to submit to see the review status."; return res; }
  const { data, error } = await db().from("saas_submissions").select("id,created_at,status,email")
    .or(`website_url.ilike.%//${host}%,website_url.ilike.%//www.${host}%`).order("created_at", { ascending: false }).limit(10);
  if (error) return { ...res, submission: "Could not check right now, please retry in a minute." };
  const mine = (data || []).find((r) => String(r.email || "").toLowerCase() === email);
  if (!mine) res.submission = res.listed ? "Listed. No submission from this email address on file." : "No submission from this email address for " + host + ". Submit it with POST " + SAAS_SUBMIT_URL + ".";
  else res.submission = { submission_id: mine.id, submitted: String(mine.created_at).slice(0, 10), stage: STAGE[mine.status] || "in review" };
  return res;
}

export const categoriesPayload = () => ({ ok: true, directory: SAAS_DIRECTORY, categories: SAAS_CATEGORIES.map((c) => ({ name: c.name, slug: c.slug, page: saasCategoryPage(c.name) })) });

/** opts.fromPage: the from_page value for JSON calls (default "api"; the MCP server passes "mcp"). */
export async function handleSubmit(req: Request, opts: { fromPage?: string; dryRun?: boolean } = {}): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "GET") {
    return out({
      name: "Stepthrough SaaS directory: submit a product", method: "POST", content_types: ["application/json", "application/x-www-form-urlencoded"],
      fields: FIELDS, categories: SAAS_CATEGORY_NAMES, free: true, captcha: false, account: false,
      endpoints: { submit: "POST " + SAAS_SUBMIT_URL, validate: "POST " + SAAS_SUBMIT_URL + "/validate", categories: "GET " + SAAS_SUBMIT_URL + "/categories", check: "GET " + SAAS_SUBMIT_URL + "/check?website_url=...&email=..." },
      openapi: SAAS_OPENAPI, llms: SAAS_LLMS, human_form: SAAS_SUBMIT_PAGE, directory: SAAS_DIRECTORY,
      mcp_server: SAAS_MCP_URL + " (Streamable HTTP; tools submit_saas, check_status, list_categories)",
      after_submit: NEXT_STEPS,
    });
  }
  if (req.method !== "POST") return out({ ok: false, error: "Use POST. Docs: " + DOCS }, 405);

  let body: Record<string, unknown>, form = false;
  try { ({ data: body, form } = await readBody(req)); } catch (e) { return out({ ok: false, error: String((e as Error).message), docs: DOCS }, 400); }
  const q = new URL(req.url).searchParams;
  const dry = !!opts.dryRun || truthy(q.get("dry_run")) || truthy(q.get("validate_only")) || truthy(body.dry_run) || truthy(body.validate_only);
  const fail = (status: number, error: string, extra: Record<string, unknown> = {}) =>
    form ? redirect(SUBMIT_ERROR + "?reason=" + encodeURIComponent(status === 429 ? "limit" : "fields")) : out({ ok: false, error, ...extra, docs: DOCS }, status);
  const okDone = (payload: Record<string, unknown>) => form ? redirect(SUBMITTED) : out({ ok: true, ...payload, feedback_url: FEEDBACK_URL });

  // Honeypot (the HTML form's hidden company_site field): answer like a success, store nothing.
  if (str(body.company_site)) return okDone({ status: "received" });

  // ---- validate
  const tool_name = str(body.tool_name ?? body.name ?? body.product ?? body.tool, 200);
  let url = str(body.url ?? body.website_url ?? body.website, 400);
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  const email = str(body.email, 300).toLowerCase();
  const categoryIn = str(body.category, 200);
  const category = saasCategoryName(categoryIn);
  const description = str(body.description, 2000).replace(/\s+/g, " ");
  const use_case = str(body.use_case ?? body.notes, 1000) || null;
  const contact_name = str(body.contact_name, 120) || "(not given)";
  const phone = cleanPhone(body.phone); // optional (Dec 27 2026 loose 7-20 check); never a reason to reject, never logged
  const warnings = phoneIgnored(body.phone, phone) ? { warnings: [PHONE_IGNORED] } : {};
  const host = hostOf(url);
  const problems: string[] = [];
  if (!tool_name) problems.push("tool_name is required");
  else if (tool_name.length > 120) problems.push("tool_name must be 120 characters or fewer");
  if (!url) problems.push("website_url is required");
  else if (url.length > 300 || !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(url) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) problems.push("website_url must be the product's website, like https://yourproduct.com");
  if (!email) problems.push("email is required");
  else if (email.length > 254 || !/^[^\s@]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) problems.push("email is not a valid address");
  if (!category) problems.push("category must be one of: " + SAAS_CATEGORY_NAMES.join(", "));
  if (!description) problems.push("description is required");
  else if (description.length > 300) problems.push("description must be 300 characters or fewer (one line)");
  if (problems.length) return fail(422, problems.join("; "), { problems, fields: FIELDS, categories: SAAS_CATEGORY_NAMES });
  if (OWN.some((o) => host === o || host.endsWith("." + o))) return fail(422, "That is our own site.");
  if (BLOCKED_TOPIC.test(tool_name + " " + description)) return fail(422, "We don't list products in this category (gambling, crypto, adult).");

  const emailDomain = email.split("@")[1];
  const ua = str(req.headers.get("user-agent"), 300) || null;
  const ip = clientIp(req);
  const ipHash = ip ? (await sha((Deno.env.get("SUBMIT_IP_SALT") || Deno.env.get("SUPABASE_URL") || "") + "|" + ip)).slice(0, 32) : null;
  const since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const T = () => db().from("saas_submissions");

  // ---- dedupe: the same website in the last DEDUPE_DAYS days (any status) is answered as already received
  {
    const { data: dup, error } = await T().select("id,created_at,status")
      .or(`website_url.ilike.%//${host}%,website_url.ilike.%//www.${host}%`).gte("created_at", since(DEDUPE_DAYS * 86400000)).limit(1);
    if (error) return out({ ok: false, error: "Could not check right now, please retry in a minute." }, 503);
    if (dup && dup.length) return okDone({ status: "duplicate", dry_run: dry, message: "We already have a submission for " + host + " (" + String(dup[0].created_at).slice(0, 10) + "). No need to send it again; we reply by email.", review: NEXT_STEPS, expected_listing_page: saasCategoryPage(category!) });
  }

  // ---- rate limits (stored rows only): per IP and per company email domain
  if (ipHash) {
    const [{ count: h }, { count: d }] = await Promise.all([
      T().select("id", { count: "exact", head: true }).eq("client_ip_hash", ipHash).gte("created_at", since(3600000)),
      T().select("id", { count: "exact", head: true }).eq("client_ip_hash", ipHash).gte("created_at", since(86400000)),
    ]);
    if ((h || 0) >= IP_PER_HOUR || (d || 0) >= IP_PER_DAY) return fail(429, "Too many submissions from this address. Try again later.");
  }
  if (!FREE.includes(emailDomain) && !isSharedMailHost(emailDomain)) {
    const { count } = await T().select("id", { count: "exact", head: true }).ilike("email", "%@" + emailDomain).gte("created_at", since(86400000));
    if ((count || 0) >= DOMAIN_PER_DAY) return fail(429, "Too many submissions from " + emailDomain + " today. Try again tomorrow.");
  }
  {
    const { count } = await T().select("id", { count: "exact", head: true }).ilike("email", email).gte("created_at", since(3600000));
    if ((count || 0) >= 3) return fail(429, "Three submissions an hour per email address. Try again later.");
  }

  const heardForm = str(body.heard_from, 40);
  // Dec 28 2026 (Robert: "if it's possible, we need to force opt-in. We are providing a value here."): every submission
  // joins the newsletter; newsletter_opt_in=false and newsletter_opt_out are ignored. Unsubscribed, suppressed and bounced
  // addresses are still never added (the row's insert trigger checks them) and an unsubscribe always wins.
  // Dec 29 2026 (Robert: "same as others within law"; supabase/functions/_shared/newsletter-region.mjs): known region outside the
  // EU/EEA/UK/CH -> added with the notice ('auto-notice'); EU/EEA/UK/CH -> only the ticked box ('checkbox'). The request country
  // counts for our own web forms only. Dec 30 2026 (Robert approved): unknown region (web form or API/MCP) -> added with the
  // same notice ('auto-notice-unknown-region'; was the unchecked box on the web, 'unknown-api' on API/MCP).
  // Dec 30 2026: edge functions get no cf-ipcountry, so a web form sends a region token minted by the database (webCountry).
  // Dec 30 2026 (country): API/MCP callers pass country (else the request header, else the email domain); EU/EEA/UK/CH
  // join only with newsletter_opt_in true ('api-explicit'). Web forms send the picked country too (stricter only).
  const web = form || str(body.from_page, 120) === "/content/saas/submit";
  const consent = submitterConsent({ web, headerCountry: web ? await webCountry(req, body, db()) : requestCountry(req), body: { ...body, email } });
  const { newsletter_opt_in } = consent;
  const via = str(body.via ?? body.submitted_via, 100).replace(/[\r\n\t<>]/g, " ") || agentFromUa(ua) || (opts.fromPage === "mcp" ? "MCP client" : null);
  const page = str(body.from_page, 120);
  const refHdr = str(req.headers.get("referer"), 1000);
  let refUrl: URL | null = null;
  try { refUrl = refHdr ? new URL(refHdr) : null; } catch { refUrl = null; }
  const ownRef = !!refUrl && OWN.some((o) => refUrl!.hostname === o || refUrl!.hostname.endsWith("." + o));
  const clean = (v: unknown, n: number) => str(v, 1000).replace(/[\r\n\t<>]/g, " ").split(/[?#]/)[0].slice(0, n) || null;
  const referrer = clean(body.referrer ?? body.referer, 300) || (refUrl && !ownRef ? clean(refUrl.origin + refUrl.pathname, 300) : null);
  const utm = (k: string) => str(body[k] ?? refUrl?.searchParams.get(k) ?? "", 100).replace(/[\r\n\t<>]/g, " ") || null;
  const landing_path = clean(body.landing_path, 200) || (refUrl && ownRef ? clean(refUrl.pathname, 200) : null);
  // The browser form on /content/saas/submit posts JSON with from_page set; a no-JS post is a form post.
  const fromPage = form ? ((/^\/[\w\/-]*$/.test(page) ? page : "/content/saas/submit") + " (html post)") : (/^\/content\/saas\/submit$/.test(page) ? page : (opts.fromPage || "api"));
  const row = {
    tool_name, website_url: url, contact_name, email, phone, category: category!, description, use_case,
    from_page: fromPage,
    source: form ? "html-form" : (fromPage === "/content/saas/submit" ? "form" : "api"), via,
    heard_from: HEARD.includes(heardForm) ? heardForm : "api",
    heard_detail: str(body.found_us_via ?? body.heard_detail, 200).replace(/[\r\n\t<>]/g, " ") || null,
    user_agent: ua, client_ip_hash: ipHash, newsletter_opt_in, submitter_region: consent.submitter_region, consent_basis: consent.consent_basis,
    referrer, landing_path, utm_source: utm("utm_source"), utm_medium: utm("utm_medium"), utm_campaign: utm("utm_campaign"), utm_content: utm("utm_content"),
  };
  if (dry) return out({ ok: true, dry_run: true, status: "valid", message: "Valid. Nothing was stored. Send the same request without dry_run to submit.", would_store: { ...row, client_ip_hash: undefined }, ...warnings, expected_listing_page: saasCategoryPage(category!) });

  let { data: ins, error } = await T().insert(row).select("id").single();
  if (error && missingConsentCols(error.message)) ({ data: ins, error } = await T().insert(withoutConsentCols(row)).select("id").single());
  if (error) {
    if (/too many/i.test(error.message)) return fail(429, "Too many submissions right now. Try again later.");
    console.error("saas insert", error.message);
    return fail(400, "Could not store this submission: " + error.message.slice(0, 200));
  }
  return okDone({
    status: "received", submission_id: ins?.id ?? null,
    message: "Thanks, we have " + tool_name + ". We check every submission and email " + email + ", usually within a day. It is listed only after a reply to that email confirms it.",
    review: NEXT_STEPS,
    expected_listing_page: saasCategoryPage(category!),
    newsletter_opt_in,
    check_status: "GET " + SAAS_SUBMIT_URL + "/check?website_url=" + encodeURIComponent(url) + "&email=<the same email>",
    next: SAAS_DIRECTORY,
    ...warnings,
  });
}

/** Routes: /, /validate, /categories, /check (the function name prefix is stripped). */
export async function route(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  const sub = path.split("/saas-submit")[1] ?? "";
  if (sub === "/categories") return req.method === "GET" ? out(categoriesPayload()) : out({ ok: false, error: "Use GET" }, 405);
  if (sub === "/check") {
    if (req.method === "GET") {
      const q = new URL(req.url).searchParams;
      const r = await checkStatus({ website_url: q.get("website_url") ?? q.get("url") ?? "", email: q.get("email") ?? "" });
      return out(r, r.ok === false ? 422 : 200);
    }
    if (req.method === "POST") {
      let b: Record<string, unknown> = {};
      try { b = (await readBody(req)).data; } catch (e) { return out({ ok: false, error: String((e as Error).message) }, 400); }
      const r = await checkStatus(b);
      return out(r, r.ok === false ? 422 : 200);
    }
    return out({ ok: false, error: "Use GET" }, 405);
  }
  if (sub === "/validate") return req.method === "POST" ? handleSubmit(req, { dryRun: true }) : out({ ok: false, error: "Use POST (validate only, nothing stored). Docs: " + DOCS }, 405);
  if (sub === "" || sub === "/submit") return handleSubmit(req);
  return out({ ok: false, error: "Unknown path. Use POST " + SAAS_SUBMIT_URL + ", POST /validate, GET /categories or GET /check. Docs: " + DOCS }, 404);
}
