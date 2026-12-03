import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlPlaneDatabase } from "../apps/control-plane/src/db/database.ts";
import { EventHub } from "../apps/control-plane/src/events/event-hub.ts";
import { ArtifactStorage } from "../apps/control-plane/src/artifacts/artifact-storage.ts";
import { TaskService } from "../apps/control-plane/src/tasks/task-service.ts";
import { WorkerService } from "../apps/control-plane/src/workers/worker-service.ts";
import { SettingsService } from "../apps/control-plane/src/settings/settings-service.ts";
import { HealthMonitor } from "../apps/control-plane/src/systems/health-monitor.ts";
import { createControlPlaneServer } from "../apps/control-plane/src/server.ts";
import type { WorkerCoordinator } from "../apps/control-plane/src/workers/worker-channel.ts";

const oldEnv = (key: string) => process.env[key];
function restoreEnv(values: Record<string, string | undefined>) { for (const [key, value] of Object.entries(values)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }

test("worker capabilities preserve grants and only auto-grant verified local model runtimes", () => {
  const db = new ControlPlaneDatabase(":memory:");
  const workers = new WorkerService(db, new EventHub());
  const registration = workers.register({ name: "Policy Worker", platform: "linux", registrationSecret: "policy-registration-secret", hardware: {} });
  const approved = workers.approveRegistration(registration.registrationId);
  const workerId = String(approved.workerId);
  const eligible = { capability: "llm.inference", runtime: "ollama", status: "READY", evidence_state: "VERIFIED", verification_expires_at: Date.now() + 60_000, descriptor: { capability: "llm.inference", runtime: "ollama", properties: { localEndpoint: true, agents: [{ workspaceId: "ws", id: "agent", mode: "primary" }, { workspaceId: "bad", id: "agent", mode: "invalid" }] } } };
  workers.updateCapabilities(workerId, [eligible]);
  const row = db.one<Record<string, any>>("SELECT * FROM worker_capabilities WHERE worker_id = ?", workerId)!;
  assert.equal(row.grant_status, "GRANTED");
  const descriptor = JSON.parse(String(row.descriptor_json));
  assert.equal(descriptor.properties.localEndpoint, true);
  assert.deepEqual(descriptor.properties.agents, [{ workspaceId: "ws", id: "agent", mode: "primary" }]);

  const capabilityId = Number(row.id);
  workers.revokeCapability(workerId, capabilityId, "owner@example.test");
  workers.updateCapabilities(workerId, [eligible]);
  assert.equal(db.one<Record<string, any>>("SELECT grant_status FROM worker_capabilities WHERE id = ?", capabilityId)?.grant_status, "REVOKED");
  workers.updateCapabilities(workerId, []);
  assert.equal(db.one<Record<string, any>>("SELECT grant_status, status FROM worker_capabilities WHERE id = ?", capabilityId)?.grant_status, "REVOKED");
  assert.equal(db.one<Record<string, any>>("SELECT status FROM worker_capabilities WHERE id = ?", capabilityId)?.status, "UNAVAILABLE");
  workers.updateCapabilities(workerId, [eligible]);
  assert.equal(db.one<Record<string, any>>("SELECT grant_status FROM worker_capabilities WHERE id = ?", capabilityId)?.grant_status, "REVOKED");

  const fresh = workers.register({ name: "Fresh", platform: "linux", registrationSecret: "fresh-policy-test-secret", hardware: {} });
  const freshId = String(workers.approveRegistration(fresh.registrationId).workerId);
  for (const [runtime, localEndpoint, evidence, status, expected] of [
    ["ollama", false, "VERIFIED", "READY", "DISCOVERED"],
    ["ollama", true, "ADVERTISED", "READY", "DISCOVERED"],
    ["codex", true, "VERIFIED", "READY", "DISCOVERED"],
    ["omlx", true, "VERIFIED", "DEGRADED", "DISCOVERED"],
  ] as const) {
    workers.updateCapabilities(freshId, [{ ...eligible, runtime, status, evidence_state: evidence, descriptor: { ...eligible.descriptor, runtime, properties: { localEndpoint } } }]);
    const current = db.one<Record<string, any>>("SELECT grant_status FROM worker_capabilities WHERE worker_id = ? AND capability = 'llm.inference' AND runtime = ?", freshId, runtime);
    assert.equal(current?.grant_status, expected, `${runtime} with locality=${localEndpoint}, evidence=${evidence}, status=${status}`);
  }
  db.close();
});

test("production worker management requires the configured Tailscale identity, peer, and origin", async () => {
  const envKeys = ["NODE_ENV", "PAI_ADMIN_LOGIN", "PAI_ADMIN_TRUSTED_PEER", "PAI_CONTROL_PLANE_ENTRY_URL", "PAI_WORKER_INSTALL_SOURCE_REF"];
  const env = Object.fromEntries(envKeys.map((key) => [key, oldEnv(key)]));
  process.env.NODE_ENV = "production";
  process.env.PAI_ADMIN_LOGIN = "owner@example.test";
  process.env.PAI_ADMIN_TRUSTED_PEER = "127.0.0.1";
  process.env.PAI_CONTROL_PLANE_ENTRY_URL = "https://control.example.test/";
  process.env.PAI_WORKER_INSTALL_SOURCE_REF = "a".repeat(40);
  const directory = await mkdtemp(join(tmpdir(), "pai-admin-policy-"));
  const db = new ControlPlaneDatabase(":memory:");
  const events = new EventHub();
  const workers = new WorkerService(db, events);
  const artifacts = new ArtifactStorage(directory);
  const settings = new SettingsService(db);
  const health = new HealthMonitor(db, events);
  health.seed();
  const tasks = new TaskService(db, events, { callbackEnabled: false });
  const coordinator = { closeWorker: () => {}, handleUpgrade: () => {}, isConnected: () => true, offer: () => true } as unknown as WorkerCoordinator;
  const server = createControlPlaneServer({ db, tasks, workers, coordinator, artifacts, settings, health, events, assetRoot: directory });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const local = `http://127.0.0.1:${address.port}`;
  const proxyHeaders = { "x-forwarded-host": "control.example.test", "x-forwarded-proto": "https" };
  const adminHeaders = { ...proxyHeaders, origin: "https://control.example.test", "tailscale-user-login": "owner@example.test" };
  try {
    const enrolled = await fetch(`${local}/api/v2/worker/registration`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Pending", registration_secret: "pending-registration-secret", platform: "linux", hardware: {} }) });
    assert.equal(enrolled.status, 202, "worker enrollment remains available through its credential protocol");
    const registrationId = String((await enrolled.json() as Record<string, unknown>).registrationId);

    const denied = await fetch(`${local}/api/v2/workers/registrations`, { headers: { "x-actor": "owner@example.test" } });
    assert.equal(denied.status, 403, "spoofed actor headers do not grant management access");
    const wrongOrigin = await fetch(`${local}/api/v2/workers/registrations/${registrationId}/approve`, { method: "POST", headers: { ...adminHeaders, origin: "https://attacker.example.test" } });
    assert.equal(wrongOrigin.status, 403);
    const crossSite = await fetch(`${local}/api/v2/workers/registrations/${registrationId}/approve`, { method: "POST", headers: { ...adminHeaders, "sec-fetch-site": "cross-site" } });
    assert.equal(crossSite.status, 403);
    const noIdentity = await fetch(`${local}/api/v2/workers/registrations/${registrationId}/approve`, { method: "POST", headers: { origin: "https://control.example.test" } });
    assert.equal(noIdentity.status, 403);
    const installerDenied = await fetch(`${local}/api/v2/workers/installers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "darwin" }) });
    assert.equal(installerDenied.status, 403, "installer issuance is owner-authenticated");
    const installerResponse = await fetch(`${local}/api/v2/workers/installers`, { method: "POST", headers: { ...adminHeaders, "content-type": "application/json" }, body: JSON.stringify({ platform: "darwin" }) });
    assert.equal(installerResponse.status, 200);
    assert.equal(installerResponse.headers.get("content-type"), "application/zip");
    assert.match(installerResponse.headers.get("content-disposition") ?? "", /install-worker-macos\.zip/);
    assert.match(installerResponse.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(Buffer.from(await installerResponse.arrayBuffer()).readUInt32LE(0), 0x04034b50);
    const noOrigin = await fetch(`${local}/api/v2/workers/registrations/${registrationId}/approve`, { method: "POST", headers: { "tailscale-user-login": "owner@example.test" } });
    assert.equal(noOrigin.status, 403, "mutating browser requests must identify the configured public origin");
    const registered = await fetch(`${local}/api/v2/workers/${registrationId}/onboarding`, { method: "POST", headers: proxyHeaders });
    assert.equal(registered.status, 403, "legacy worker onboarding writes are gated too");
    const setting = await fetch(`${local}/api/v2/settings`, { method: "PATCH", headers: { "content-type": "application/json", "x-actor": "owner@example.test" }, body: JSON.stringify({ registration_enabled: false }) });
    assert.equal(setting.status, 403, "registration policy changes are gated");

    const approved = await fetch(`${local}/api/v2/workers/registrations/${registrationId}/approve`, { method: "POST", headers: adminHeaders });
    assert.equal(approved.status, 200);
    const audit = db.one<Record<string, unknown>>("SELECT actor FROM audit_events WHERE action = 'worker.registration.approved'");
    assert.equal(audit?.actor, "owner@example.test");
    const listing = await fetch(`${local}/api/v2/workers`, { headers: adminHeaders });
    const listed = await listing.json() as Record<string, any>;
    assert.equal(listed.canManage, true);
    assert.equal(listed.registrationEnabled, true);
    const proxyListing = await fetch(`${local}/api/v2/workers/registrations`, { headers: { ...proxyHeaders, "tailscale-user-login": "owner@example.test" } });
    assert.equal(proxyListing.status, 200);
    const publicListing = await fetch(`${local}/api/v2/workers`);
    assert.equal((await publicListing.json() as Record<string, any>).canManage, false);
    assert.equal((await fetch(`${local}/readyz`)).status, 200);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    await rm(directory, { recursive: true, force: true });
    restoreEnv(env);
  }
});
