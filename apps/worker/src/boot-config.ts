import { createHash, randomBytes } from "node:crypto";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { WORKER_ID_PATTERN, workerBootToken } from "../../../packages/contracts/src/worker-boot.ts";
import { createWorkerTokenStore } from "./transport.ts";

function bootOrigin(value: string): string {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("BOOT_CONFIG_ORIGIN_INVALID");
  return url.origin;
}

export function writeBootConfig(dataDir: string, origin: string, output: string): void {
  if (!isAbsolute(output)) throw new Error("BOOT_CONFIG_OUTPUT_REQUIRED");
  // The destination directory must be private to the caller. Write a new file
  // before replacing the requested path so existing links are never followed.
  const directory = resolve(dataDir);
  const tokenPath = join(directory, "worker-token.json");
  if ([tokenPath, join(directory, "registration.json"), join(directory, "worker.db"), join(directory, "removed.json")].includes(resolve(output))) throw new Error("BOOT_CONFIG_OUTPUT_RESERVED");
  const targetOrigin = bootOrigin(origin);
  const credential = createWorkerTokenStore(tokenPath).read();
  if (existsSync(join(directory, "removed.json")) || !credential?.token || !WORKER_ID_PATTERN.test(credential.workerId)) throw new Error("BOOT_CONFIG_WORKER_NOT_ENROLLED");
  if (bootOrigin(credential.origin) !== targetOrigin) throw new Error("BOOT_CONFIG_ORIGIN_MISMATCH");
  const tokenHash = createHash("sha256").update(credential.token, "utf8").digest("hex");
  const temporary = `${output}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ workerId: credential.workerId, token: workerBootToken(tokenHash), origin: targetOrigin })}\n`, { flag: "wx", mode: 0o600 });
  try { renameSync(temporary, output); }
  finally { rmSync(temporary, { force: true }); }
}
