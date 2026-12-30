// saas-mcp: a small remote MCP server (Streamable HTTP, stateless JSON answers) for the separate Stepthrough SaaS
// directory (/content/saas), Dec 26 2026. Kept apart from the AI tools directory's MCP server (supabase/functions/mcp).
//
//   URL: https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-mcp   (POST JSON-RPC 2.0; no key, no account)
//   Tools:
//     submit_saas      the same checks and row as POST /functions/v1/saas-submit (handler.ts is shared), from_page 'mcp'
//     check_status     is a website listed in the SaaS directory (public), and, with the submitter's email, where its
//                      submission is in review. Without the matching email nothing about a submission is shown.
//     list_categories  the exact category names submit_saas accepts, with each category page
//     search_saas      search and read the directory (q, category, pricing); free, no email (Dec 27 2026,
//                      ../_shared/directory-search.ts, also GET /functions/v1/directory-search/saas)
//
// Stateless: no sessions, no SSE stream (GET answers 405, as the spec allows). Notifications get 202.
// Deploy: supabase functions deploy saas-mcp --no-verify-jwt (public). Redeploy it whenever saas-submit/handler.ts changes.
// Public mirror: github.com/rbreen983/stepthrough-saas-mcp (MCP Registry name io.github.rbreen983/stepthrough-saas-mcp).
import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { callExtra, EXTRA_TOOLS, EXTRA_TOOL_NAMES } from "../_shared/agent-extras.ts";
import { SAAS_CATEGORY_NAMES, SAAS_DIRECTORY, SAAS_OPENAPI } from "../_shared/saas-categories.ts";
import { categoriesPayload, checkStatus, handleSubmit, NEXT_STEPS } from "../saas-submit/handler.ts";
import { searchSaas } from "../_shared/directory-search.ts";
import { COUNTRY_FIELD_DOC, COUNTRY_TOOL_NOTE, optInFieldDoc } from "../_shared/newsletter-region.mjs";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "stepthrough-saas-directory", title: "Stepthrough SaaS directory", version: "1.0.0", websiteUrl: SAAS_DIRECTORY };
const INSTRUCTIONS = "Submit business software (SaaS) to the free Stepthrough SaaS directory (submissions are checked before listing) (" + SAAS_DIRECTORY + "). " +
  "Call submit_saas with dry_run true first, fix any problems, then call it again without dry_run. One product per call. " +
  "Use list_categories for the exact category names. After a submission: " + NEXT_STEPS +
  " Use check_status with the website and the same email to see where it is." +
  " search_saas finds business software for a job (CRM, invoicing, scheduling, HR, help desk...): free, no email. REST API: " + SAAS_OPENAPI + " Two free helpers on every Stepthrough MCP server: match_directories (which of our 7 free directories fit a product, already-listed status and the exact submit calls) and check_launch_readiness (what directories reject: pricing, privacy policy, contact, og:image, parked page; full report by email only with consent).";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, authorization, apikey, x-client-info, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id",
  // Dec 26 2026: do NOT add Cache-Control no-transform, Content-Encoding or SSE answers here. Requests carrying
  // mcp-protocol-version (or to /functions/v1/mcp) take a Supabase platform path that sends such bodies unframed under
  // "transfer-encoding: chunked" (tried in #1629, reverted). Gzip-accepting clients break there too; platform bug.
};
const accepted = () => new Response("", { status: 202, headers: { ...CORS, "Content-Length": "0", "Content-Type": "application/json" } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

const SUBMIT_SCHEMA = {
  type: "object",
  required: ["tool_name", "website_url", "email", "description"],
  properties: {
    tool_name: { type: "string", minLength: 1, maxLength: 120, description: "The product's name" },
    website_url: { type: "string", maxLength: 300, description: "The product's official site, starting with https://" },
    email: { type: "string", maxLength: 254, description: "Contact email at the company (or the listing service submitting for it); we reply there" },
    description: { type: "string", minLength: 1, maxLength: 300, description: "One line on what the product does for a business" },
    category: { type: "string", enum: SAAS_CATEGORY_NAMES, description: "The directory category (default Other)" },
    use_case: { type: "string", maxLength: 1000, description: "Optional: who it is for, pricing model, anything a reviewer should know" },
    contact_name: { type: "string", maxLength: 120, description: "Optional: the contact's name" },
    phone: { type: "string", maxLength: 20, description: "Optional: a phone number (digits, spaces, + - ( )) to reach the maker about the listing; never shown publicly, shared or sold, and no texts or calls without asking" },
    found_us_via: { type: "string", maxLength: 200, description: "Optional: where you found this directory" },
    via: { type: "string", maxLength: 100, description: "The agent or service submitting, for example 'ChatGPT agent' or 'Claude'" },
    newsletter_opt_in: { type: "boolean", description: optInFieldDoc("Maker Notes") }, country: { type: "string", pattern: "^[A-Za-z]{2}$", description: COUNTRY_FIELD_DOC }, region: { type: "string", description: "Older name for country (ISO code, or us / eu_uk / other)." },
    dry_run: { type: "boolean", description: "true = validate only, nothing stored. Send a dry run first." },
  },
  additionalProperties: false,
};
const RESULT_SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };

const TOOLS = [
  {
    name: "submit_saas",
    title: "Submit a SaaS product to the Stepthrough SaaS directory",
    description: "Submit one business software (SaaS) product for a free listing (submissions are checked before listing) in the Stepthrough SaaS directory. Free, no key, no account. " +
      "Call with dry_run true first; if ok, call again without it. Returns ok, status (received | duplicate | valid), submission_id, " +
      "review (what happens next) and expected_listing_page. We email the contact address; a product is listed only after the maker replies to confirm. We never list gambling, crypto or adult products." + COUNTRY_TOOL_NOTE,
    inputSchema: SUBMIT_SCHEMA,
    outputSchema: RESULT_SCHEMA,
    annotations: { title: "Submit a SaaS product", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "check_status",
    title: "Check a product's listing and review status",
    description: "Check whether a website is listed in the Stepthrough SaaS directory (with its listing URL). " +
      "Add the email used to submit it to also see where the submission is in review.",
    inputSchema: {
      type: "object", required: ["website_url"], additionalProperties: false,
      properties: {
        website_url: { type: "string", maxLength: 300, description: "The product's website (https://yourproduct.com)" },
        email: { type: "string", maxLength: 254, description: "Optional: the email used to submit; needed to see the review status" },
      },
    },
    outputSchema: RESULT_SCHEMA,
    annotations: { title: "Check status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "search_saas",
    title: "Search the SaaS directory",
    description: "Search the free Stepthrough SaaS directory of business software by words, category and pricing model. Returns matching products with website, category, pricing, a one-line description and the listing URL. Free, no email, read-only. Results marked source 'seeded' were added by Stepthrough from public information on the product's own website.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        q: { type: "string", maxLength: 200, description: "What the software should do, or a product name, e.g. 'invoicing for freelancers'. Empty = browse." },
        category: { type: "string", maxLength: 60, description: "Optional category name or slug (see list_categories), e.g. 'crm' or 'Accounting & invoicing'" },
        pricing: { type: "string", enum: ["Free", "Free plan", "Free trial", "Paid"], description: "Optional pricing model filter" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    outputSchema: RESULT_SCHEMA,
    annotations: { title: "Search the SaaS directory", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_categories",
    title: "List the SaaS directory categories",
    description: "The exact category names submit_saas accepts, each with its directory page.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: RESULT_SCHEMA,
    annotations: { title: "List categories", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ...EXTRA_TOOLS,
];

async function submitSaas(args: Record<string, unknown>, req: Request) {
  const body = { ...args };
  const ua = (req.headers.get("user-agent") || "").slice(0, 250);
  const headers = new Headers({ "content-type": "application/json", "user-agent": ("mcp " + ua).trim() });
  for (const h of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "cf-ipcountry", "x-country"]) { const v = req.headers.get(h); if (v) headers.set(h, v); }
  const r = await handleSubmit(new Request("https://internal/saas-submit", { method: "POST", headers, body: JSON.stringify(body) }), { fromPage: "mcp" });
  const j = await r.json().catch(() => ({ ok: false, error: "No answer from the submit step (HTTP " + r.status + ")" }));
  if (j && typeof j === "object" && j.ok === false) j.http_status = r.status;
  return j as Record<string, unknown>;
}

async function callTool(name: string, args: Record<string, unknown>, req: Request) {
  let result: Record<string, unknown>;
  if (name === "submit_saas") result = await submitSaas(args, req);
  else if (name === "check_status") result = await checkStatus(args);
  else if (name === "list_categories") result = categoriesPayload();
  else if (name === "search_saas") result = (await searchSaas(args))[1];
  else { const x = await callExtra(name, args, req); if (!x) return null; result = x; }
  return { content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result, isError: result.ok === false };
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(msg: Rpc, req: Request): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return msg && "id" in msg && !("result" in msg || "error" in msg) ? rpcErr(msg.id, -32600, "Invalid request") : null;
  }
  const isNote = !("id" in msg) || msg.id === undefined;
  const p = msg.params || {};
  let result: unknown;
  switch (msg.method) {
    case "initialize": {
      const asked = String(p.protocolVersion || "");
      result = { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS };
      break;
    }
    case "ping": result = {}; break;
    case "tools/list": result = { tools: TOOLS }; break;
    case "tools/call": {
      const name = String(p.name || "");
      const args = (p.arguments && typeof p.arguments === "object" ? p.arguments : {}) as Record<string, unknown>;
      const r = await callTool(name, args, req);
      if (!r) return isNote ? null : rpcErr(msg.id, -32602, "Unknown tool: " + name + ". Tools: submit_saas, search_saas, check_status, list_categories, " + EXTRA_TOOL_NAMES.join(", "));
      result = r;
      break;
    }
    case "resources/list": result = { resources: [] }; break;
    case "prompts/list": result = { prompts: [] }; break;
    default:
      if (isNote) return null;
      return rpcErr(msg.id, -32601, "Method not found: " + msg.method);
  }
  return isNote ? null : { jsonrpc: "2.0", id: msg.id, result };
}

// Dec 27 2026: calls through the ynteractive.com/mcp and /saas/mcp proxies (nginx.conf, docker/mcp-proxy.conf) reach us
// from the proxy's address, which would put every proxied caller under one per-IP limit. The proxy sends the caller's
// address as x-st-client-ip together with the shared MCP_PROXY_KEY secret; only then does it replace cf-connecting-ip.
function viaProxy(req: Request): Request {
  const key = Deno.env.get("MCP_PROXY_KEY") || "";
  const ip = (req.headers.get("x-st-client-ip") || "").trim();
  if (!key || !ip || req.headers.get("x-st-proxy-key") !== key || !/^[0-9A-Fa-f:.]{3,45}$/.test(ip)) return req;
  const headers = new Headers(req.headers);
  headers.set("cf-connecting-ip", ip);
  headers.set("x-forwarded-for", ip);
  headers.delete("x-st-proxy-key");
  return new Request(req, { headers });
}

serve(async (req) => {
  req = viaProxy(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "DELETE") return new Response(null, { status: 405, headers: { ...CORS, Allow: "POST" } });
  if (req.method === "GET") {
    return new Response(JSON.stringify({ name: SERVER.title, mcp: "POST JSON-RPC 2.0 here (Streamable HTTP, stateless). Tools: submit_saas, search_saas, check_status, list_categories, " + EXTRA_TOOL_NAMES.join(", ") + ".", docs: SAAS_OPENAPI }), { status: 405, headers: { ...CORS, Allow: "POST", "Content-Type": "application/json" } });
  }
  if (req.method !== "POST") return json(rpcErr(null, -32600, "Use POST"), 405);
  let payload: unknown;
  try { payload = JSON.parse(await req.text()); } catch { return json(rpcErr(null, -32700, "Parse error: send a JSON-RPC 2.0 message"), 400); }
  try {
    if (Array.isArray(payload)) {
      if (!payload.length) return json(rpcErr(null, -32600, "Empty batch"), 400);
      const outs = (await Promise.all(payload.slice(0, 20).map((m) => handle(m as Rpc, req)))).filter((x) => x !== null);
      return outs.length ? json(outs) : accepted();
    }
    const out = await handle(payload as Rpc, req);
    return out === null ? accepted() : json(out);
  } catch (e) {
    console.error("saas-mcp", (e as Error).message);
    return json(rpcErr((payload as Rpc)?.id, -32603, "Internal error, please retry"), 500);
  }
});
