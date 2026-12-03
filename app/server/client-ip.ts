// The address a request really came from, for rate limits and for the record of
// where a session signed in. Used by the meeting routes, the account routes and,
// through withClientIp, by Better Auth's own limits.
//
// 1. With CLIENT_IP_HEADER set, that header is believed. Set it only when every
//    request reaches the app through a proxy that writes it (Cloudflare's
//    cf-connecting-ip, for one).
// 2. Otherwise, a connection from a private address is a reverse proxy on the
//    same machine or network, and the visitor is the last entry of
//    X-Forwarded-For, the one that proxy wrote. Earlier entries are whatever the
//    visitor sent and are ignored.
// 3. A connection from a public address is a visitor reaching the app directly:
//    the header is ignored and the connection's own address is used.

import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { VISITOR_IP_HEADER } from "./auth.ts";
import { clientIpHeader } from "./config.ts";

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;
const plain = (address: string | undefined) => address?.trim().replace(/^::ffff:/i, "").slice(0, 64) || null;

function resolve(c: Context): string | null {
  const named = clientIpHeader ? plain(c.req.header(clientIpHeader)) : null;
  if (named) return named;
  let peer: string | null = null;
  try {
    peer = plain(getConnInfo(c).remote.address);
  } catch {
    // Not run by Bun's server, as in a test.
  }
  if (peer && !PRIVATE.test(peer)) return peer;
  return plain(c.req.header("x-forwarded-for")?.split(",").pop()) ?? peer;
}

/** The visitor's address, or "unknown". */
export function clientIp(c: Context): string {
  return resolve(c) ?? "unknown";
}

/** The request's headers with the address above added, for calling Better Auth as a function. */
export function clientHeaders(c: Context): Headers {
  const headers = new Headers(c.req.raw.headers);
  const ip = resolve(c);
  if (ip) headers.set(VISITOR_IP_HEADER, ip);
  else headers.delete(VISITOR_IP_HEADER);
  return headers;
}

/** The request, with the address above in the one header Better Auth is told to read. Whatever the visitor put there is replaced. */
export function withClientIp(c: Context): Request {
  const request = new Request(c.req.raw);
  const ip = resolve(c);
  if (ip) request.headers.set(VISITOR_IP_HEADER, ip);
  else request.headers.delete(VISITOR_IP_HEADER);
  return request;
}
