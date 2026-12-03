import { backends, livekit } from "./config.ts";
import { mailConfigured } from "./mailer.ts";

export interface ServiceStatus {
  id: string;
  name: string;
  job: string;
  configured: boolean;
  up: boolean;
  version: string | null;
  detail: string;
}

async function check(backend: (typeof backends)[number]): Promise<ServiceStatus> {
  const base = { id: backend.id, name: backend.name, job: backend.job, version: null };
  if (!backend.url) return { ...base, configured: false, up: false, detail: "Not configured" };
  try {
    const res = await fetch(backend.url + backend.probe, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ...base, configured: true, up: false, detail: `HTTP ${res.status}` };
    let version: string | null = null;
    if (backend.id === "tasks") {
      const body = (await res.json().catch(() => null)) as { version?: unknown } | null;
      if (typeof body?.version === "string") version = body.version.slice(0, 40);
    }
    return { ...base, configured: true, up: true, version, detail: "Up" };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ...base, configured: true, up: false, detail: timedOut ? "Timed out" : "Unreachable" };
  }
}

/** LiveKit answers plain HTTP on the address browsers reach it at over WebSocket. */
const meetings = { id: "meet", name: "LiveKit", job: "Meetings", url: livekit ? livekit.url.replace(/^ws/, "http") : null, probe: "/" };

/** Outgoing email is a setting, not a server this app can ask, so it is only reported as set up or not. */
const email: ServiceStatus = {
  id: "email",
  name: "Outgoing email",
  job: "Invitations and password resets",
  configured: mailConfigured,
  up: mailConfigured,
  version: null,
  detail: mailConfigured ? "Set up" : "Not configured",
};

export async function checkServices(): Promise<ServiceStatus[]> {
  return [...(await Promise.all([...backends, meetings].map(check))), email];
}
