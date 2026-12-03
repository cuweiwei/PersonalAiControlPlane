import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlPlaneDatabase } from "../apps/control-plane/src/db/database.ts";
import { EventHub } from "../apps/control-plane/src/events/event-hub.ts";
import { WorkerService } from "../apps/control-plane/src/workers/worker-service.ts";
import { WorkerEnrollment, type Pending } from "../apps/worker/src/enrollment.ts";
import type { WorkerCredentialStore } from "../apps/worker/src/transport.ts";
import { bootPresenceLabel } from "../apps/control-web/src/workers/worker-pages.ts";

class MemoryStore<T extends Record<string, unknown>> implements WorkerCredentialStore<T> {
  value?: T;
  read(): T | undefined { return this.value; }
  write(value: T): void { this.value = value; }
  clear(): void { this.value = undefined; }
}

test("owner installer artifacts pin one source revision and scope one invite to one platform", () => {
  const old = process.env.PAI_WORKER_INSTALL_SOURCE_REF;
  process.env.PAI_WORKER_INSTALL_SOURCE_REF = "a".repeat(40);
  const db = new ControlPlaneDatabase(":memory:");
  try {
    const workers = new WorkerService(db, new EventHub());
    const mac = workers.createWorkerInstaller("darwin", "owner", "https://control.example.test", 1_000);
    const win = workers.createWorkerInstaller("win32", "owner", "https://control.example.test", 1_000);
    assert.equal(mac.filename, "install-worker-macos.zip");
    assert.equal(win.filename, "install-worker.cmd");
    const macArchive = Buffer.from(mac.content as Uint8Array);
    assert.equal(macArchive.readUInt32LE(0), 0x04034b50);
    const macNameLength = macArchive.readUInt16LE(26); const macDataLength = macArchive.readUInt32LE(18);
    const macSource = macArchive.subarray(30 + macNameLength, 30 + macNameLength + macDataLength).toString("utf8");
    const centralOffset = macArchive.readUInt32LE(macArchive.length - 6);
    assert.equal(macArchive.toString("utf8", centralOffset + 46, centralOffset + 46 + macArchive.readUInt16LE(centralOffset + 28)), "install-worker.command");
    assert.equal(macArchive.readUInt32LE(centralOffset + 38) >>> 16, 0o100755);
    assert.match(macSource, new RegExp(`/a{40}/packaging/macos/install-worker\\.sh`));
    assert.match(macSource, /PAI_WORKER_INSTALL_INVITE_FILE/);
    const windowsCommand = String(win.content);
    const encodedScript = /-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(windowsCommand)?.[1];
    assert.ok(encodedScript);
    const windowsScript = Buffer.from(encodedScript, "base64").toString("utf16le");
    assert.match(windowsScript, new RegExp(`/a{40}/packaging'`));
    assert.match(windowsScript, /\+\s*'\/windows\/install-worker\.ps1'/);
    assert.match(windowsScript, /NewGuid/);
    assert.match(windowsScript, /-Repository/);
    assert.match(windowsScript, /-RefreshSource 'true'/);
    assert.doesNotMatch(windowsScript, /-DataDirectory/);
    assert.equal((db.one<{ count: number }>("SELECT COUNT(*) AS count FROM worker_install_invites"))?.count, 2);
    assert.throws(() => workers.createWorkerInstaller("linux", "owner", "https://control.example.test", 1_000), /INVALID_WORKER_INSTALL_PLATFORM/);
  } finally {
    db.close();
    if (old === undefined) delete process.env.PAI_WORKER_INSTALL_SOURCE_REF; else process.env.PAI_WORKER_INSTALL_SOURCE_REF = old;
  }
});

test("one-click registration is invite-bound, auto-paired, and recoverable after service restart", () => {
  const old = process.env.PAI_WORKER_INSTALL_SOURCE_REF;
  process.env.PAI_WORKER_INSTALL_SOURCE_REF = "b".repeat(40);
  const db = new ControlPlaneDatabase(":memory:");
  try {
    const workers = new WorkerService(db, new EventHub());
    const artifact = workers.createWorkerInstaller("darwin", "owner", "https://control.example.test", 2_000);
    const archive = Buffer.from(artifact.content as Uint8Array); const nameLength = archive.readUInt16LE(26); const dataLength = archive.readUInt32LE(18);
    const installer = archive.subarray(30 + nameLength, 30 + nameLength + dataLength).toString("utf8");
    const invite = /invite="(paii_[A-Za-z0-9_-]+)"/.exec(installer)?.[1];
    assert.ok(invite);
    const secret = "same-registration-secret-for-retry";
    const created = workers.register({ name: "MacBook", platform: "darwin", registrationSecret: secret, hardware: {}, installInvite: invite }, 3_000);
    assert.equal(created.status, "approved");
    assert.equal(workers.listRegistrations(3_001).find((item) => item.id === created.registrationId)?.status, "APPROVED");
    assert.throws(() => workers.register({ name: "Wrong OS", platform: "win32", registrationSecret: secret, hardware: {}, installInvite: invite }, 3_001), /WORKER_INSTALL_INVITE_PLATFORM_MISMATCH/);

    const restarted = new WorkerService(db, new EventHub());
    const first = restarted.pollRegistration(created.registrationId, secret, 3_002) as { workerId: string; token: string };
    const retry = restarted.pollRegistration(created.registrationId, secret, 3_003) as { workerId: string; token: string };
    assert.equal(retry.workerId, first.workerId);
    assert.equal(retry.token, first.token);
    assert.equal(restarted.authenticate(first.token)?.id, first.workerId);
    assert.equal(restarted.register({ name: "Retry", platform: "darwin", registrationSecret: secret, hardware: {}, installInvite: invite }, 3_004).registrationId, created.registrationId);
    assert.throws(() => restarted.register({ name: "Replay", platform: "darwin", registrationSecret: "another-registration-secret", hardware: {}, installInvite: invite }, 3_005), /WORKER_INSTALL_INVITE_ALREADY_USED/);
    restarted.setEnabled(first.workerId, false, "owner", 3_006);
    assert.throws(() => restarted.pollRegistration(created.registrationId, secret, 3_007), /WORKER_CREDENTIAL_INVALID/);
    const manualSecret = "existing-manual-registration-secret";
    const manual = restarted.register({ name: "Existing Mac", platform: "darwin", registrationSecret: manualSecret, hardware: {} }, 4_000);
    const secondInstaller = restarted.createWorkerInstaller("darwin", "owner", "https://control.example.test", 4_001);
    const secondArchive = Buffer.from(secondInstaller.content as Uint8Array); const secondNameLength = secondArchive.readUInt16LE(26); const secondDataLength = secondArchive.readUInt32LE(18);
    const secondSource = secondArchive.subarray(30 + secondNameLength, 30 + secondNameLength + secondDataLength).toString("utf8");
    const secondInvite = /invite="(paii_[A-Za-z0-9_-]+)"/.exec(secondSource)?.[1];
    assert.ok(secondInvite);
    const upgraded = restarted.register({ name: "Existing Mac", platform: "darwin", registrationSecret: manualSecret, hardware: {}, installInvite: secondInvite }, 4_002);
    assert.equal(upgraded.registrationId, manual.registrationId);
    assert.equal(upgraded.status, "approved");
  } finally {
    db.close();
    if (old === undefined) delete process.env.PAI_WORKER_INSTALL_SOURCE_REF; else process.env.PAI_WORKER_INSTALL_SOURCE_REF = old;
  }
});

test("boot presence is shown independently from Worker connection", () => {
  assert.equal(bootPresenceLabel({ state: "ONLINE", lastSeenAt: "2026-12-03T00:00:00.000Z" }).startsWith("開機回報在線"), true);
  assert.equal(bootPresenceLabel({ state: "STALE", lastSeenAt: null }), "開機回報已過期");
  assert.equal(bootPresenceLabel({ state: "NOT_SEEN", lastSeenAt: null }), "尚無開機回報");
});

test("a newly downloaded invite upgrades an older manual pending registration", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pai-install-invite-client-")); const invite = `paii_${"x".repeat(43)}`;
  const pending = new MemoryStore<Pending>(); pending.write({ registrationId: "old-manual-registration", secret: "manual-registration-secret", origin: "https://control.example.test" });
  const token = new MemoryStore<{ workerId: string; token: string; origin: string }>(); writeFileSync(join(directory, "install-invite"), `${invite}\n`, { mode: 0o600 }); chmodSync(join(directory, "install-invite"), 0o600);
  const enrollment = new WorkerEnrollment({ dataDir: directory, origin: "https://control.example.test", name: "Mac", platform: "darwin", hostname: "mac", agentVersion: "test", hardware: {}, tokenStore: token, pendingStore: pending });
  const originalFetch = globalThis.fetch; let payload: Record<string, unknown> = {};
  globalThis.fetch = (async (_input, init) => { payload = JSON.parse(String(init?.body)); return new Response(JSON.stringify({ registrationId: "old-manual-registration" }), { status: 202, headers: { "content-type": "application/json" } }); }) as typeof fetch;
  try {
    assert.equal(await enrollment.ensure(), undefined);
    assert.equal(payload.install_invite, invite);
    assert.equal(payload.registration_secret, "manual-registration-secret");
    assert.equal(pending.read()?.registrationId, "old-manual-registration");
    assert.equal(pending.read()?.installInvite, invite);
  } finally { globalThis.fetch = originalFetch; rmSync(directory, { recursive: true, force: true }); }
});

test("invite expiry is surfaced and transient failures keep the same retry credential", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pai-install-invite-retry-")); const invite = `paii_${"y".repeat(43)}`;
  const pending = new MemoryStore<Pending>(); const token = new MemoryStore<{ workerId: string; token: string; origin: string }>(); writeFileSync(join(directory, "install-invite"), `${invite}\n`, { mode: 0o600 }); chmodSync(join(directory, "install-invite"), 0o600);
  const enrollment = new WorkerEnrollment({ dataDir: directory, origin: "https://control.example.test", name: "Mac", platform: "darwin", hostname: "mac", agentVersion: "test", hardware: {}, tokenStore: token, pendingStore: pending });
  const originalFetch = globalThis.fetch; let failOnce = true;
  globalThis.fetch = (async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    if (failOnce) { failOnce = false; return new Response(JSON.stringify({ error: { code: "TEMPORARY_FAILURE" } }), { status: 503 }); }
    assert.equal(body.registration_secret, pending.read()?.secret);
    assert.equal(body.install_invite, invite);
    return new Response(JSON.stringify({ registrationId: "paired-after-retry" }), { status: 202, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await assert.rejects(enrollment.ensure(), /TEMPORARY_FAILURE/);
    const stableSecret = pending.read()?.secret;
    assert.ok(stableSecret);
    assert.equal(await enrollment.ensure(), undefined);
    assert.equal(pending.read()?.secret, stableSecret);
    assert.equal(pending.read()?.registrationId, "paired-after-retry");
  } finally { globalThis.fetch = originalFetch; rmSync(directory, { recursive: true, force: true }); }
});
