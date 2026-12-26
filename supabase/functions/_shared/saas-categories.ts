// The SaaS directory categories an agent may send (Dec 26 2026). Separate from ai-tool-categories.ts: the SaaS
// directory (/content/saas) is its own section with its own table, API and MCP server.
// Mirrors content/saas-directory.json (scripts/saas-directory.mjs fails the build if the two differ).
// slug = the category page /content/saas/<slug>; Other is listed on the directory home.
export const SITE = "https://ynteractive.com";
export const SAAS_DIRECTORY = SITE + "/content/saas";
export const SAAS_SUBMIT_PAGE = SAAS_DIRECTORY + "/submit";
export const SAAS_OPENAPI = SITE + "/saas/openapi.json";
export const SAAS_LLMS = SITE + "/saas/llms.txt";
export const SAAS_LISTINGS_JSON = SITE + "/saas/listings.json";
export const SAAS_CATEGORIES: { name: string; slug: string | null }[] = [
  { name: "CRM & sales", slug: "crm" },
  { name: "Accounting & invoicing", slug: "accounting-invoicing" },
  { name: "Scheduling & booking", slug: "scheduling-booking" },
  { name: "HR & payroll", slug: "hr-payroll" },
  { name: "Project management", slug: "project-management" },
  { name: "E-commerce", slug: "ecommerce" },
  { name: "Marketing & email", slug: "marketing-email" },
  { name: "Customer support", slug: "customer-support" },
  { name: "Developer tools", slug: "dev-tools" },
  { name: "Analytics & reporting", slug: "analytics" },
  { name: "Forms & surveys", slug: "forms-surveys" },
  { name: "Other", slug: null },
];
export const SAAS_CATEGORY_NAMES = SAAS_CATEGORIES.map((c) => c.name);
/** The page a product in this category is listed on (the directory home for Other or an unknown category). */
export function saasCategoryPage(name: string): string {
  const c = SAAS_CATEGORIES.find((x) => x.name.toLowerCase() === String(name || "").trim().toLowerCase());
  return c?.slug ? SAAS_DIRECTORY + "/" + c.slug : SAAS_DIRECTORY;
}
/** The exact category name for a loosely spelled one (case-insensitive name or slug), else null. */
export function saasCategoryName(input: string): string | null {
  const s = String(input || "").trim().toLowerCase();
  if (!s) return "Other";
  const c = SAAS_CATEGORIES.find((x) => x.name.toLowerCase() === s || x.slug === s);
  return c ? c.name : null;
}
