// Support / help-desk inbox test (moved out of guard.ts on Dec 19 2026 so pure modules and Node tests can use it
// without the Supabase client; guard.ts re-exports it, so callers are unchanged).
// Dec 16 2026 (Robert: "Stop emailing support boxes"): support / help-desk inboxes never get link asks, follow-ups,
// listing or outreach mail. Only exception: a one-time plain answer to a human message they started (opts.plainAnswer).
const SUPPORT_LOCAL = /^(support|help|helpdesk|help-desk|care|customer[a-z0-9._-]*|success|tickets?|feedback|no-?reply|do-?not-?reply)([+._-].*)?$/i;
const SUPPORT_DOMAIN = /(^|\.)(intercom-mail\.com|intercom-mail\.io|intercommail\.io|helpscout\.net|gorgias\.(io|help|email)|hs-inbox\.com|hubspot-inbox\.com)$|\.(zendesk\.com|freshdesk\.com|freshservice\.com|kayako\.com|helpscoutdocs\.com|gorgias\.com)$/i;
// Dec 23 2026 (Robert: "We can email support boxes... These are not cold"): a maker who SUBMITTED a tool with a
// support@ / info@ / hello@ style address chose that address. Submitters get every maker email (listing reply,
// lesson delivery, link-back ask, follow-ups). Only noreply boxes and help-desk ticket systems stay blocked for them.
// Contacts we found ourselves (cold / partner outreach) keep the full Dec 16 block.
const NEVER_LOCAL = /^(no-?reply|do-?not-?reply|tickets?)([+._-].*)?$/i;
function split(email: string): { local: string; domain: string } | null {
  const raw = String(email || "").trim().toLowerCase();
  const m = raw.match(/<([^>]+)>/);
  const e = (m ? m[1] : raw).trim();
  const at = e.lastIndexOf("@");
  if (at <= 0) return null;
  return { local: e.slice(0, at), domain: e.slice(at + 1) };
}
/** True for a noreply box or a help-desk ticket system: never emailed, submitter or not. */
export function isNoReplyOrHelpdesk(email: string): boolean {
  const p = split(email);
  return !!p && (NEVER_LOCAL.test(p.local) || SUPPORT_DOMAIN.test(p.domain));
}
/** True when a partners.type (or similar source tag) says the contact came from a tool submission (form, email, API). */
export function isSubmitterType(type: unknown): boolean {
  return /submi(t|ssion)/i.test(String(type || ""));
}
/**
 * True for a support / help-desk inbox (local part or help-desk domain).
 * opts.submitter: the address came from the maker's own tool submission -> only noreply / help-desk systems count.
 */
export function isSupportBox(email: string, opts: { submitter?: boolean } = {}): boolean {
  const p = split(email);
  if (!p) return false;
  if (opts.submitter) return NEVER_LOCAL.test(p.local) || SUPPORT_DOMAIN.test(p.domain);
  return SUPPORT_LOCAL.test(p.local) || SUPPORT_DOMAIN.test(p.domain);
}

// Dec 23 2026 (Robert: "No person is submitting anymore. It's agents."): agent relay inboxes. Many different makers
// share these hosts (each maker gets its own address), so they are normal maker addresses: replies are allowed, and the
// host never counts as one sender for dedupe, rate limits or suppression. Dedupe on the tool's website domain instead.
export const RELAY_DOMAINS = ["agentmail.to", "mail.grokbot.com", "grokbot.com", "relayme.ai", "agent.qq.com"];
// Freemail hosts (same list as lists.ts FREE, kept here so this module stays import-free).
const FREEMAIL = ["gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "protonmail.com", "aol.com", "live.com", "qq.com", "163.com", "126.com", "yandex.com", "yandex.ru", "me.com", "mail.com", "gmx.com", "zoho.com", "hey.com", "pm.me", "msn.com", "ymail.com", "foxmail.com", "naver.com", "tutanota.com", "duck.com", "mail.ru"];
function hostOfEmail(emailOrDomain: string): string {
  const s = String(emailOrDomain || "").trim().toLowerCase();
  const p = s.includes("@") ? split(s) : null;
  return (p ? p.domain : s).replace(/^www\./, "");
}
/** True when the address (or bare host) is an agent relay inbox such as agentmail.to or mail.grokbot.com. */
export function isRelayMail(emailOrDomain: string): boolean {
  const d = hostOfEmail(emailOrDomain);
  return !!d && RELAY_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}
/** True for a relay or freemail host: the email domain says nothing about the tool, so key on the website domain. */
export function isSharedMailHost(emailOrDomain: string): boolean {
  const d = hostOfEmail(emailOrDomain);
  return !!d && (isRelayMail(d) || FREEMAIL.includes(d));
}
