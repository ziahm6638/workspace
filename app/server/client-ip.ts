// The address a request really came from, for counting sign-in attempts.
//
// The app normally sits behind a reverse proxy on the same machine or the same
// private network. Then the connection comes from the proxy, and the visitor is
// the last entry of X-Forwarded-For, the one the proxy wrote. Earlier entries
// are whatever the visitor sent and are ignored. A connection from a public
// address is a visitor reaching the app directly, and the header is ignored.

import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { CLIENT_IP_HEADER } from "./auth.ts";

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;

export function clientIp(c: Context): string | null {
  let peer: string | null = null;
  try {
    peer = getConnInfo(c).remote.address?.replace(/^::ffff:/i, "") ?? null;
  } catch {
    // Not run by Bun's server, as in a test.
  }
  if (peer && !PRIVATE.test(peer)) return peer;
  const forwarded = c.req.header("x-forwarded-for")?.split(",").pop()?.trim().replace(/^::ffff:/i, "");
  return forwarded || peer;
}

/** The request's headers with the address above added, for calling Better Auth as a function. */
export function clientHeaders(c: Context): Headers {
  const headers = new Headers(c.req.raw.headers);
  const ip = clientIp(c);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  else headers.delete(CLIENT_IP_HEADER);
  return headers;
}

/** The request, with the address above in the one header Better Auth is told to read. Whatever the visitor put there is replaced. */
export function withClientIp(c: Context): Request {
  const request = new Request(c.req.raw);
  const ip = clientIp(c);
  if (ip) request.headers.set(CLIENT_IP_HEADER, ip);
  else request.headers.delete(CLIENT_IP_HEADER);
  return request;
}
