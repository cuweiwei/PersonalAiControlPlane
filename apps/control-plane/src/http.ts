import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";

const JSON_LIMIT = 5 * 1024 * 1024;

export function writeJson(response: ServerResponse, status: number, body: unknown): void { const data = Buffer.from(JSON.stringify(body)); response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": data.length }); response.end(data); }
export function json(value: unknown, fallback: any = {}): any { try { return value === null || value === undefined ? fallback : JSON.parse(String(value)); } catch { return fallback; } }

export async function body(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) { const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += buffer.length; if (size > limit) throw new Error("REQUEST_TOO_LARGE"); chunks.push(buffer); }
  return Buffer.concat(chunks);
}
export async function bodyJson(request: IncomingMessage): Promise<Record<string, unknown>> { const raw = await body(request, JSON_LIMIT); if (!raw.length) return {}; const parsed = JSON.parse(raw.toString("utf8")); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_JSON_BODY"); return parsed as Record<string, unknown>; }
export function normalizedAddress(value: string): string {
  const normalized = value.replace(/^::ffff:/, "");
  return isIP(normalized) === 0 ? normalized : normalized.toLowerCase();
}
