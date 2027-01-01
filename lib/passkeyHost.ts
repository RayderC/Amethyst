// Which addresses passkeys work at, and the domain each one is tied to.
import net from "net";

/** Browsers only allow passkeys on https pages with a name, not an IP address (and on localhost, for development). */
export function passkeyHost(origin: string): string | null {
  const u = new URL(origin), host = u.hostname;
  return host === "localhost" || (u.protocol === "https:" && !net.isIP(host.replace(/^\[|\]$/g, "")) && host.includes(".")) ? host : null;
}
export const worksAt = (rpId: string, host: string | null) => !!host && (host === rpId || host.endsWith(`.${rpId}`));
/**
 * The name a new passkey is tied to. The main domain, so it keeps working if Amethyst moves between it and its
 * subdomains. Browsers refuse that for shared endings like duckdns.org; then the page asks again with `exact`.
 */
export const passkeyDomain = (host: string, exact: boolean) => (exact ? host : host.split(".").slice(-2).join("."));
