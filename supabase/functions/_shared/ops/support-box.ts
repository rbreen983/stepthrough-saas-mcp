// Shared mail hosts (trimmed from the private ops/support-box.ts module). Agent relay inboxes are shared by many
// makers' agents, like freemail, so the email domain says nothing about the tool: limits key on the website instead.
import { FREE } from "./lists.ts";

export const RELAY_DOMAINS = ["agentmail.to", "mail.grokbot.com", "grokbot.com", "relayme.ai", "agent.qq.com"];
function hostOfEmail(emailOrDomain: string): string {
  const s = String(emailOrDomain || "").trim().toLowerCase();
  return (s.includes("@") ? s.split("@").pop() || "" : s).replace(/^www\./, "");
}
/** True when the address (or bare host) is an agent relay inbox such as agentmail.to. */
export function isRelayMail(emailOrDomain: string): boolean {
  const d = hostOfEmail(emailOrDomain);
  return !!d && RELAY_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}
/** True for a relay or freemail host. */
export function isSharedMailHost(emailOrDomain: string): boolean {
  const d = hostOfEmail(emailOrDomain);
  return !!d && (isRelayMail(d) || FREE.includes(d));
}
