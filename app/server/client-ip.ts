import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { clientIpHeader, production } from "./config.ts";

/**
 * The address a request came from, for rate limits.
 *
 * With CLIENT_IP_HEADER set, that header is believed: set it only when every
 * request reaches the app through a proxy that writes it (Cloudflare's
 * cf-connecting-ip, for one). Otherwise, and when the header is missing, in
 * production it is the last hop in X-Forwarded-For, which a visitor cannot set,
 * and failing that the address of the connection itself.
 */
export function clientIp(c: Context): string {
  const named = clientIpHeader ? c.req.header(clientIpHeader)?.trim() : undefined;
  if (named) return named.slice(0, 64);
  const forwarded = production ? c.req.header("x-forwarded-for")?.split(",").pop()?.trim() : undefined;
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}
