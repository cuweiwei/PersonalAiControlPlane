import { createHash } from "node:crypto";

export const BOOT_PRESENCE_FRESH_MS = 120_000;
export const BOOT_TOKEN_PATTERN = /^paib_[A-Za-z0-9_-]{43}$/;
export const WORKER_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function workerBootToken(workerTokenHash: string): string {
  const digest = createHash("sha256").update("pai.worker.boot-presence.v1:").update(workerTokenHash).digest("base64url");
  return `paib_${digest}`;
}
