# Stepthrough SaaS directory: MCP server

A remote MCP server with 9 tools. An AI agent can submit business software (SaaS) to the free
[Stepthrough SaaS directory](https://ynteractive.com/content/saas) (submissions are checked before listing), search it,
check whether a product is listed, and get the exact category names. It also has launch helpers: which free Stepthrough
directories fit a product, a launch readiness check and an AI visibility check. This directory is separate from the
Stepthrough AI tools directory and has its own API and review queue.

- **Endpoint:** `https://ynteractive.com/saas/mcp` (the older `https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-mcp` URL keeps working; the new one also works with mcp-remote and the TypeScript/Python SDKs)
- **Transport:** Streamable HTTP (stateless JSON answers; no SSE stream, so `GET` returns 405)
- **Auth:** none. Free: no key and no account for any tool. Tools that email a full result only do so to an address the
  person gave; some also add it to Maker Notes, our free weekly email (unsubscribe in one click). Each tool's description
  says when, and how to decline.
- **REST API:** `https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-submit`
  ([OpenAPI](https://ynteractive.com/saas/openapi.json), [llms.txt](https://ynteractive.com/saas/llms.txt))
- **Prefer a form?** [ynteractive.com/content/saas/submit](https://ynteractive.com/content/saas/submit)

The directory opened on December 26, 2026. Every submission is stored and checked (site reachable, real business software, not spam or a
duplicate) before anything is listed. We email the contact address, and a product is listed only after the maker replies
to confirm. We never list gambling, crypto or adult products.

## What it offers

The live list is always `tools/list`. Grouped:

**SaaS directory**
`submit_saas`, `check_status`, `search_saas`, `list_categories`

**Launch help**
`match_directories` (which of the 7 free Stepthrough directories fit a product link, and whether it is already listed),
`check_launch_readiness` (what directories turn products away for, with a 0-100 score and the top fixes)

**AI visibility**
`check_ai_visibility` (reads a site's public homepage, robots.txt and llms.txt; an email is required for the full report),
`ai_visibility_stats` (aggregates only, no site is named)

**Feedback**
`request_feature` (ask for a new endpoint, field or dataset)

The sections under [Tools](#tools) document the directory tools. For the others, the input schema and description in
`tools/list` are the reference.

## Try it on Glama

[![rbreen983/stepthrough-saas-mcp MCP server](https://glama.ai/mcp/servers/rbreen983/stepthrough-saas-mcp/badges/score.svg)](https://glama.ai/mcp/servers/rbreen983/stepthrough-saas-mcp)

This server is listed on [Glama](https://glama.ai/mcp/servers/rbreen983/stepthrough-saas-mcp), where you can browse its
tools, check its quality score and test it online with the [MCP Inspector](https://glama.ai/mcp/inspector) before you
connect it.

## Connect

### Claude Code

```bash
claude mcp add --transport http stepthrough-saas https://ynteractive.com/saas/mcp
```

### Claude Desktop / claude.ai

Settings > Connectors > Add custom connector, then paste the endpoint URL. No OAuth or key is needed.

Or, in `claude_desktop_config.json`, through the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "stepthrough-saas": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://ynteractive.com/saas/mcp"]
    }
  }
}
```

### Cursor, VS Code and other clients

Add a remote (HTTP) MCP server with the endpoint URL above. No headers are needed.

## Tools

### `submit_saas`

Submit one product. Call it with `"dry_run": true` first; if the answer is `ok`, call it again without `dry_run`.

| Field | Required | Notes |
| --- | --- | --- |
| `tool_name` | yes | The product's name, up to 120 characters |
| `website_url` | yes | The official site, `https://...` |
| `email` | yes | A contact at the company (or the listing service submitting for it) |
| `description` | yes | One line, up to 300 characters, on what it does for a business |
| `category` | no | One of the names from `list_categories` (default `Other`) |
| `use_case` | no | Who it is for, pricing model, anything a reviewer should know |
| `contact_name`, `phone`, `found_us_via`, `via` | no | Optional contact and attribution details |
| `dry_run` | no | `true` = validate only, nothing stored |

Returns `ok`, `status` (`received`, `duplicate` or `valid`), `submission_id`, `review` and `expected_listing_page`.

### `check_status`

`website_url` (required) and `email` (optional). Says whether the site is listed (with its listing URL) and, with the
email used to submit, where the submission is in review. Without the matching email nothing about a submission is shown.

### `search_saas`

Search the directory by words, category and pricing model. Returns matching products with website, category, pricing, a
one-line description and the listing URL. Free, no email, read-only. Results marked source `seeded` were added by
Stepthrough from public information on the product's own website.

### `list_categories`

The exact category names: CRM & sales, Accounting & invoicing, Scheduling & booking, HR & payroll, Project management,
E-commerce, Marketing & email, Customer support, Developer tools, Analytics & reporting, Forms & surveys, Other.

## Try it with curl

```bash
curl -s https://ynteractive.com/saas/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_categories","arguments":{}}}'
```

## Limits

3 submissions per email per hour, 20 per IP per hour (60 a day), 25 a day per company email domain. The same website is
stored once per 90 days (a repeat answers `duplicate`). A hidden honeypot field drops form spam.

## Source

`supabase/functions/saas-mcp/index.ts` is the MCP server; `supabase/functions/saas-submit/handler.ts` holds the shared
validation, limits and status checks (the REST endpoint runs the same code). `saas-mcp/index.ts` is synced from the live
server and imports more `_shared` modules (search, launch helpers, visibility checks) that are not mirrored here. The `_shared/ops` helpers are trimmed
copies of private modules. Deployed as Supabase Edge Functions:

```bash
supabase functions deploy saas-submit --no-verify-jwt
supabase functions deploy saas-mcp --no-verify-jwt
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` come from the function's environment; no secret is in this repository.

## License

MIT
