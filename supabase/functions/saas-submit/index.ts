// saas-submit: the public submit API for the separate SaaS directory (/content/saas). All logic is in handler.ts
// (shared with the SaaS MCP server, supabase/functions/saas-mcp). Deploy: supabase functions deploy saas-submit --no-verify-jwt
import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { route } from "./handler.ts";

serve((req) => route(req));
