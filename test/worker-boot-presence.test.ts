import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { BOOT_PRESENCE_FRESH_MS, workerBootToken } from "../packages/contracts/src/worker-boot.ts";
import { ArtifactStorage } from "../apps/control-plane/src/artifacts/artifact-storage.ts";
import { ControlPlaneDatabase } from "../apps/control-plane/src/db/database.ts";
import { EventHub } from "../apps/control-plane/src/events/event-hub.ts";
import { createControlPlaneServer } from "../apps/control-plane/src/server.ts";
import { SettingsService } from "../apps/control-plane/src/settings/settings-service.ts";
import { HealthMonitor } from "../apps/control-plane/src/systems/health-monitor.ts";
import { hashWorkerToken, TaskService } from "../apps/control-plane/src/tasks/task-service.ts";
import { projectBootPresence, recordBootPresence } from "../apps/control-plane/src/workers/boot-presence.ts";
import { WorkerService } from "../apps/control-plane/src/workers/worker-service.ts";
import type { WorkerCoordinator } from "../apps/control-plane/src/workers/worker-channel.ts";

function register(workers: WorkerService, suffix: string, now = Date.now()) {
  const secret = `boot-presence-fixture-${suffix}`;
  const { registrationId } = workers.register({ name: suffix, registrationSecret: secret, platform: "win32", hardware: {} }, now);
  workers.approveRegistration(registrationId, "owner", now);
  const state = workers.pollRegistration(registrationId, secret, now);
  const workerId = String(state.workerId);
  const desktopToken = String(state.token);
  return { workerId, desktopToken, bootToken: workerBootToken(hashWorkerToken(desktopToken)) };
}

test("boot presence verifies the worker and freshness without changing desktop readiness", () => {
  const db = new ControlPlaneDatabase(":memory:");
  try {
    const now = 1_700_000_000_000;
    const workers = new WorkerService(db);
    const worker = register(workers, "ready", now);
    const other = register(workers, "unrelated", now);
    assert.equal(projectBootPresence(db, worker.workerId, now).state, "NOT_SEEN");
    assert.equal(recordBootPresence(db, worker.workerId, worker.desktopToken, now), false);
    assert.equal(recordBootPresence(db, other.workerId, worker.bootToken, now), false);
    assert.equal(recordBootPresence(db, worker.workerId, worker.bootToken, now), true);
    assert.equal(workers.authenticate(worker.bootToken), undefined);
    const connection = workers.getWorker(worker.workerId)?.connection as { state: string } | undefined;
    assert.equal(connection?.state, "NO_HEARTBEAT");
    assert.equal(projectBootPresence(db, worker.workerId, now + 1_000).state, "ONLINE");
    assert.equal(projectBootPresence(db, worker.workerId, now + BOOT_PRESENCE_FRESH_MS).state, "STALE");
    workers.setEnabled(worker.workerId, false, "owner", now + 1_500);
    assert.equal(recordBootPresence(db, worker.workerId, worker.bootToken, now + 2_000), false);
    workers.setEnabled(worker.workerId, true, "owner", now + 2_500);
    db.run("UPDATE workers SET credential_expires_at = ? WHERE id = ?", now + 3_000, worker.workerId);
    assert.equal(recordBootPresence(db, worker.workerId, worker.bootToken, now + 3_000), false);
    assert.equal(projectBootPresence(db, worker.workerId, now + 3_000).state, "STALE");
    workers.remove(worker.workerId, "owner", now + 4_000);
    assert.equal(recordBootPresence(db, worker.workerId, worker.bootToken, now + 4_000), false);
  } finally { db.close(); }
});

test("the boot CLI and isolated reporter connect to the PA HTTP endpoint", { timeout: 12_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pai-worker-boot-"));
  const db = new ControlPlaneDatabase(":memory:");
  const events = new EventHub();
  const workers = new WorkerService(db, events);
  const server = createControlPlaneServer({ db, events, workers, tasks: new TaskService(db, events), artifacts: new ArtifactStorage(directory), settings: new SettingsService(db), health: new HealthMonitor(db, events), coordinator: {} as WorkerCoordinator });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const { workerId, desktopToken, bootToken } = register(workers, "cli-test");
    const output = join(directory, "boot config.json");
    const workerEntry = fileURLToPath(new URL("../apps/worker/src/cli.ts", import.meta.url));
    const cli = () => spawn(process.execPath, ["--experimental-strip-types", workerEntry, "boot-config", "--output", output, "--data-dir", directory, "--origin", origin], { env: { ...process.env, PAI_WORKER_CREDENTIAL_BACKEND: "file" }, stdio: ["ignore", "pipe", "ignore"] });
    assert.equal((await once(cli(), "exit"))[0], 1);
    await writeFile(join(directory, "worker-token.json"), JSON.stringify({ workerId, token: desktopToken, origin }), { mode: 0o600 });
    const config = cli();
    const outputChunks: Buffer[] = [];
    config.stdout.on("data", (chunk) => outputChunks.push(chunk));
    assert.equal((await once(config, "close"))[0], 0);
    assert.equal(Buffer.concat(outputChunks).toString(), "");
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), { workerId, token: bootToken, origin });
    if (process.platform !== "win32") assert.equal((await stat(output)).mode & 0o777, 0o600);
    const endpoint = `${origin}/api/v2/worker/boot-presence`;
    const post = (token: string, body: string) => fetch(endpoint, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
    assert.equal((await post(desktopToken, JSON.stringify({ worker_id: workerId }))).status, 401);
    assert.equal((await post(bootToken, "x".repeat(1_025))).status, 400);
    assert.equal((await post(bootToken, "{}")).status, 401);
    const reporterPath = fileURLToPath(new URL("../packaging/shared/worker-boot-presence.mjs", import.meta.url));
    const reporter = spawn(process.execPath, [reporterPath, output], { stdio: ["ignore", "pipe", "pipe"] });
    try {
      const log = await once(reporter.stdout, "data", { signal: AbortSignal.timeout(8_000) });
      assert.equal(String(log[0]).trim(), "worker.boot-presence connected");
      const detail = await fetch(`${origin}/api/v2/workers/${workerId}`).then((response) => response.json());
      assert.equal(detail.bootPresence.state, "ONLINE");
      assert.equal(detail.connection.state, "NO_HEARTBEAT");
    } finally {
      if (reporter.exitCode === null && reporter.signalCode === null) {
        const stopped = once(reporter, "exit");
        reporter.kill("SIGTERM");
        await stopped;
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
