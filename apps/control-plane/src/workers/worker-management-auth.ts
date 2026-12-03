import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { normalizedAddress } from "../http.ts";

const loopback = new Set(["127.0.0.1", "::1"]);

function httpsOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function proxyOrigin(request: IncomingMessage): string | undefined {
  const host = request.headers["x-forwarded-host"]?.toString().trim();
  const protocol = request.headers["x-forwarded-proto"]?.toString().trim().toLowerCase();
  if (protocol !== "https" || !host || /[,/\\\s?#@]/.test(host)) return undefined;
  return httpsOrigin(`https://${host}`);
}

function allowsLocalDevelopment(request: IncomingMessage, remote: string): boolean {
  if (process.env.NODE_ENV === "production" || !loopback.has(remote)) return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:")
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      && url.host === request.headers.host && url.origin === origin;
  } catch {
    return false;
  }
}

export function adminAuthorization(request: IncomingMessage): string | undefined {
  const owner = process.env.PAI_ADMIN_LOGIN?.trim() ?? "";
  const peer = process.env.PAI_ADMIN_TRUSTED_PEER?.trim() ?? "";
  const remote = normalizedAddress(request.socket.remoteAddress ?? "");
  if (!owner && !peer && allowsLocalDevelopment(request, remote)) return "local-development";
  if (!owner || !isIP(peer) || normalizedAddress(peer) !== remote) return undefined;
  if (request.headers["tailscale-user-login"]?.toString().trim() !== owner) return undefined;

  const entry = httpsOrigin(process.env.PAI_CONTROL_PLANE_ENTRY_URL?.trim() ?? "");
  if (!entry || proxyOrigin(request) !== entry) return undefined;
  const origin = request.headers.origin;
  return origin === undefined || origin === entry ? owner : undefined;
}

export function requireAdmin(request: IncomingMessage): string {
  const actor = adminAuthorization(request);
  const site = request.headers["sec-fetch-site"]?.toString().toLowerCase();
  const readOnly = request.method === "GET" || request.method === "HEAD";
  if (!actor || (!readOnly && (site === "cross-site" || site === "same-site"))) throw new Error("ADMIN_MANAGEMENT_FORBIDDEN");
  return actor;
}
