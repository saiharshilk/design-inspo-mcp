import { lookup as dnsLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { BlockedUrlError } from "../errors.js";

export type Resolver = (hostname: string) => Promise<string[]>;

export const systemResolver: Resolver = async (hostname) => {
  const res = await dnsLookup(hostname, { all: true, verbatim: true });
  return res.map((r) => r.address);
};

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home.arpa", ".corp"];

/** True only for globally routable unicast addresses. */
export function isPublicIp(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  let ip = ipaddr.parse(address);
  if (ip.kind() === "ipv6") {
    const v6 = ip as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) ip = v6.toIPv4Address();
  }
  // ipaddr.js labels every special-purpose block (private, loopback, linkLocal,
  // carrierGradeNat, uniqueLocal, rfc6052 NAT64, 6to4, teredo, ...). Only plain
  // "unicast" is globally routable, so anything else is refused.
  return ip.range() === "unicast";
}

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** Synchronous checks that need no DNS. Returns the parsed URL. */
export function checkUrlShape(input: string): URL {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new BlockedUrlError(input, "not a valid absolute URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new BlockedUrlError(input, `protocol ${u.protocol} is not allowed`);
  }
  if (u.username || u.password) throw new BlockedUrlError(input, "URLs with credentials are not allowed");
  const host = stripBrackets(u.hostname.toLowerCase()).replace(/\.$/, "");
  if (!host) throw new BlockedUrlError(input, "missing host");
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new BlockedUrlError(input, "local hostnames are not allowed");
  }
  if (ipaddr.isValid(host)) {
    if (!isPublicIp(host)) throw new BlockedUrlError(input, `address ${host} is not public`);
  } else if (!host.includes(".")) {
    throw new BlockedUrlError(input, "single-label hostnames are not allowed");
  }
  return u;
}

/**
 * Full check: URL shape plus DNS resolution. Every resolved address must be public,
 * so a hostname that points at 127.0.0.1 or 169.254.169.254 is refused.
 */
export async function assertPublicUrl(input: string, resolve: Resolver = systemResolver): Promise<URL> {
  const u = checkUrlShape(input);
  const host = stripBrackets(u.hostname.toLowerCase()).replace(/\.$/, "");
  if (ipaddr.isValid(host)) return u;
  let addrs: string[];
  try {
    addrs = await resolve(host);
  } catch {
    throw new BlockedUrlError(input, `could not resolve ${host}`);
  }
  if (addrs.length === 0) throw new BlockedUrlError(input, `no addresses for ${host}`);
  const bad = addrs.find((a) => !isPublicIp(a));
  if (bad) throw new BlockedUrlError(input, `${host} resolves to non-public address ${bad}`);
  return u;
}
