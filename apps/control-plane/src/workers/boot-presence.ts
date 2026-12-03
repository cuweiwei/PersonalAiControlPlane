import { timingSafeEqual } from "node:crypto";
import { BOOT_PRESENCE_FRESH_MS, BOOT_TOKEN_PATTERN, WORKER_ID_PATTERN, workerBootToken } from "../../../../packages/contracts/src/worker-boot.ts";
import type { ControlPlaneDatabase } from "../db/database.ts";

type BootWorker = { token_hash: string; credential_expires_at: number | null; last_seen_at: number | null };

function bootWorker(db: ControlPlaneDatabase, workerId: string): BootWorker | undefined {
  return db.one<BootWorker>(`SELECT t.token_hash, w.credential_expires_at, p.last_seen_at
    FROM workers w JOIN worker_tokens t ON t.worker_id = w.id
    LEFT JOIN worker_boot_presence p ON p.worker_id = w.id
    WHERE w.id = ? AND w.removed_at IS NULL AND w.enabled = 1 AND w.status <> 'DISABLED' AND t.revoked_at IS NULL`, workerId);
}

export function recordBootPresence(db: ControlPlaneDatabase, workerId: string, token: string, now = Date.now()): boolean {
  if (!WORKER_ID_PATTERN.test(workerId) || !BOOT_TOKEN_PATTERN.test(token)) return false;
  return db.transaction(() => {
    const worker = bootWorker(db, workerId);
    if (!worker || (worker.credential_expires_at !== null && worker.credential_expires_at <= now)) return false;
    if (!timingSafeEqual(Buffer.from(token), Buffer.from(workerBootToken(worker.token_hash)))) return false;
    db.run(`INSERT INTO worker_boot_presence(worker_id,last_seen_at) VALUES (?,?)
      ON CONFLICT(worker_id) DO UPDATE SET last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`, workerId, now);
    return true;
  });
}

export function projectBootPresence(db: ControlPlaneDatabase, workerId: string, now = Date.now()) {
  const worker = bootWorker(db, workerId);
  if (!worker || worker.last_seen_at === null) return { state: "NOT_SEEN", lastSeenAt: null } as const;
  const lastSeen = worker.last_seen_at;
  const fresh = now - lastSeen < BOOT_PRESENCE_FRESH_MS &&
    (worker.credential_expires_at === null || worker.credential_expires_at > now);
  return { state: fresh ? "ONLINE" as const : "STALE" as const, lastSeenAt: new Date(lastSeen).toISOString() };
}
