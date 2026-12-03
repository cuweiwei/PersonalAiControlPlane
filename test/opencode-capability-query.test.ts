import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ArtifactStorage } from "../apps/control-plane/src/artifacts/artifact-storage.ts";
import { ControlPlaneDatabase } from "../apps/control-plane/src/db/database.ts";
import { EventHub } from "../apps/control-plane/src/events/event-hub.ts";
import { ResourceScheduler } from "../apps/control-plane/src/scheduler/scheduler.ts";
import { createControlPlaneServer } from "../apps/control-plane/src/server.ts";
import { SettingsService } from "../apps/control-plane/src/settings/settings-service.ts";
import { HealthMonitor } from "../apps/control-plane/src/systems/health-monitor.ts";
import { TaskService } from "../apps/control-plane/src/tasks/task-service.ts";
import { WorkerCoordinator } from "../apps/control-plane/src/workers/worker-channel.ts";
import { WorkerService } from "../apps/control-plane/src/workers/worker-service.ts";
import { parseTaskContractV2Input } from "../packages/contracts/src/index.ts";

test("Hermes discovers verified OpenCode agents for the requested Worker and ready workspace", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pai-agent-query-"));
  const db = new ControlPlaneDatabase(":memory:");
  const events = new EventHub();
  const workers = new WorkerService(db, events);
  const tasks = new TaskService(db, events, { callbackEnabled: false });
  const coordinator = new WorkerCoordinator(workers, tasks, events);
  const server = createControlPlaneServer({
    db, workers, tasks, coordinator, events, artifacts: new ArtifactStorage(directory),
    settings: new SettingsService(db), health: new HealthMonitor(db, events),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const registration = workers.register({ name: "GoosePC", platform: "win32", hardware: {}, registrationSecret: "opencode-query-fixture-secret" });
    const { workerId } = workers.approveRegistration(registration.registrationId) as { workerId: string };
    workers.markConnected(workerId);
    const agent = { workspaceId: "goosepc-main", id: "reviewer", mode: "subagent" };
    workers.updateCapabilities(workerId, [{
      capability: "opencode", runtime: "opencode", status: "READY", evidence_state: "VERIFIED",
      descriptor: { properties: { workspaceIds: ["goosepc-main", "goosepc-secondary"], agents: [agent, { ...agent, workspaceId: "goosepc-secondary" }] } },
    }]);
    const capability = (workers.getWorker(workerId)?.capabilities as { id: number }[])[0];
    const query = async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v2/capabilities/query`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ requirements: { required_worker: workerId, workspace_ref: "goosepc-main", capabilities_all: [{ id: "opencode" }] } }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.deepEqual((await query()).matched_candidates, []);

    workers.grantCapability(workerId, capability.id);
    assert.deepEqual((await query()).matched_candidates[0]?.opencode_agents, [agent]);

    workers.setProtocolFeatures(workerId, [
      "resolved_execution_v1", "task_run_v1", "workspace_inventory_v1",
      "attempt_fencing_v1", "durable_result_ack_v1", "workspace_lock_v1",
    ]);
    const offers: string[] = [];
    const transport = {
      isConnected: () => true,
      offer: (id: string) => { offers.push(id); return true; },
    } as unknown as WorkerCoordinator;
    const scheduler = new ResourceScheduler(db, tasks, workers, transport, events);
    const delegate = (name: string) => tasks.delegate(parseTaskContractV2Input({
      schema_version: 2, idempotency_key: `agents:${name}`, source_intent_ref: `intent:${name}`, task_type: "opencode", description: "Read a test fixture",
      requirements: { required_worker: workerId, workspace_ref: "goosepc-main", capabilities_all: [{ id: "opencode" }] },
      input: { agent: name, agent_mode: "subagent" }, criteria: [],
      retry_policy: { max_attempts: 1, effect_class: "READ_ONLY" },
    }));
    const missing = delegate("missing-agent");
    assert.equal(scheduler.tick(), 0);
    assert.equal((tasks.detail(String(missing.task_id))?.dispatch as { primaryReason?: string })?.primaryReason, "OPENCODE_AGENT_UNAVAILABLE");
    delegate(agent.id);
    assert.equal(scheduler.tick(), 1);
    assert.deepEqual(offers, [workerId]);

    db.run("UPDATE worker_capabilities SET verification_expires_at = ? WHERE id = ?", Date.now() - 1, capability.id);
    assert.deepEqual((await query()).matched_candidates, []);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    coordinator.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
