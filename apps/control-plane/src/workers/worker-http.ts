import type { IncomingMessage, ServerResponse } from "node:http";
import { parseRegistrationInput } from "../../../../packages/contracts/src/index.ts";
import type { ControlPlaneDatabase } from "../db/database.ts";
import { bodyJson, json, writeJson } from "../http.ts";
import type { SettingsService } from "../settings/settings-service.ts";
import { safeHash, type TaskService } from "../tasks/task-service.ts";
import type { OnboardingService } from "./onboarding-service.ts";
import { adminAuthorization, requireAdmin } from "./worker-management-auth.ts";
import type { WorkerCoordinator } from "./worker-channel.ts";
import type { WorkerService } from "./worker-service.ts";

type WorkerRouteServices = {
  db: ControlPlaneDatabase;
  workers: WorkerService;
  coordinator: WorkerCoordinator;
  settings: SettingsService;
  tasks: TaskService;
  onboarding?: OnboardingService;
};
type Row = Record<string, any>;

export async function handleWorkerRoutes(options: WorkerRouteServices, request: IncomingMessage, response: ServerResponse, parts: string[], query: URLSearchParams): Promise<boolean> {
  const method = request.method ?? "GET";
  if (parts[2] === "workers") {
    if (method === "GET" && parts.length === 3) { const canManage = Boolean(adminAuthorization(request)); return writeJson(response, 200, { items: options.workers.listWorkers().map((worker) => ({ ...worker, canManage })), canManage, registrationEnabled: options.settings.get().registration_enabled !== false }), true; }
    if (method === "POST" && parts[3] === "installers" && parts.length === 4) {
      const actor = requireAdmin(request);
      if (options.settings.get().registration_enabled === false) throw new Error("REGISTRATION_DISABLED");
      const input = await bodyJson(request);
      const artifact = options.workers.createWorkerInstaller(String(input.platform ?? ""), actor, String(process.env.PAI_CONTROL_PLANE_ENTRY_URL ?? process.env.PAI_CONTROL_PLANE_ORIGIN ?? ""));
      const body = artifact.content as string | Uint8Array;
      response.writeHead(200, { "content-type": String(artifact.mediaType ?? "application/octet-stream"), "content-disposition": `attachment; filename="${artifact.filename}"`, "content-length": Buffer.byteLength(body), "cache-control": "no-store, private", pragma: "no-cache", expires: "0", "x-content-type-options": "nosniff" });
      response.end(body);
      return true;
    }
    // Boot-presence routing is registered in server.ts before this worker router.
    if (parts[3] === "registrations") {
      const adminActor = requireAdmin(request);
      if (method === "GET" && parts.length === 4) return writeJson(response, 200, { items: options.workers.listRegistrations() }), true;
      const registrationId = parts[4];
      if (method === "POST" && parts[5] === "approve") return writeJson(response, 200, options.workers.approveRegistration(registrationId, adminActor)), true;
      if (method === "POST" && parts[5] === "reject") { options.workers.rejectRegistration(registrationId, adminActor); return writeJson(response, 200, { status: "rejected", registrationId }), true; }
      if (method === "DELETE" && parts.length === 5) return writeJson(response, 200, options.workers.removeRegistration(registrationId, adminActor)), true;
    }
    if (method === "GET" && parts.length === 4) { const worker = options.workers.getWorker(parts[3]); if (!worker) throw new Error("WORKER_NOT_FOUND"); return writeJson(response, 200, { ...worker, canManage: Boolean(adminAuthorization(request)) }), true; }
    const workerId = parts[3]; if (!workerId) throw new Error("WORKER_NOT_FOUND");
    const adminActor = requireAdmin(request);
    if (method === "POST" && parts[4] === "onboarding") { if (!options.onboarding) throw new Error("ONBOARDING_UNAVAILABLE"); return writeJson(response, 201, options.onboarding.createForWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "diagnostics") {
      const key = request.headers["idempotency-key"]?.toString(); if (!key) throw new Error("MISSING_IDEMPOTENCY_KEY"); const input = await bodyJson(request); const requestHash = safeHash(input); const scope = `worker:${workerId}:diagnostics`; const prior = options.db.one<Row>("SELECT * FROM operation_receipts WHERE scope = ? AND operation_key = ?", scope, key); if (prior) { if (prior.request_hash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT"); return writeJson(response, Number(prior.status_code), json(prior.response_json)), true; }
      const kind = String(input.kind ?? ""); if (!["MODEL", "CODEX"].includes(kind)) throw new Error("INVALID_DIAGNOSTIC_KIND"); const workspaceId = input.workspace_id === undefined ? undefined : String(input.workspace_id); if (kind === "CODEX" && workspaceId && !options.db.one("SELECT workspace_id FROM worker_workspaces WHERE worker_id = ? AND workspace_id = ?", workerId, workspaceId)) throw new Error("WORKSPACE_MISSING");
      const created = options.tasks.create({ source: "control-plane", title: `${kind === "MODEL" ? "模型" : "Codex"} 診斷`, taskType: kind === "MODEL" ? "llm.inference" : "codex", purpose: "WORKER_TEST", instruction: kind === "MODEL" ? "回覆 OK，這是唯讀模型連線診斷。" : "只讀檢查指定 workspace 是否可讀，回覆專案摘要；不得修改檔案或執行專案測試。", context: { diagnostic: true, kind }, payload: { target: (input.target ?? null) as any }, execution: { capabilities: [kind === "MODEL" ? "llm.inference" : "codex"], workerId, runtime: kind === "MODEL" ? "auto" : "auto", ...(workspaceId ? { workspaceId } : {}), resources: {} }, limits: { timeoutSeconds: 120, maxAttempts: 1 }, priority: "normal", inputArtifactIds: [] }, Date.now());
      const result = { taskId: created.id, status: created.status, kind, workerId }; options.db.run("INSERT INTO operation_receipts(scope, operation_key, request_hash, status_code, response_json, created_at) VALUES (?, ?, ?, 202, ?, ?)", scope, key, requestHash, JSON.stringify(result), Date.now()); return writeJson(response, 202, result), true;
    }
    if (method === "PATCH" && parts[4] === "preferences") {
      const key = request.headers["idempotency-key"]?.toString(); if (!key) throw new Error("MISSING_IDEMPOTENCY_KEY"); const match = request.headers["if-match"]?.toString().match(/worker-preferences-(\d+)/); if (!match) throw new Error("MISSING_IF_MATCH"); const input = await bodyJson(request); const requestHash = safeHash(input); const scope = `worker:${workerId}:preferences`; const prior = options.db.one<Row>("SELECT * FROM operation_receipts WHERE scope = ? AND operation_key = ?", scope, key); if (prior) { if (prior.request_hash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT"); return writeJson(response, Number(prior.status_code), json(prior.response_json)), true; }
      const preference = options.workers.updatePreferences(workerId, { mode: input.mode as "NORMAL" | "IDLE_ONLY" | undefined, idleThresholdSeconds: input.idle_threshold_seconds === null ? null : input.idle_threshold_seconds === undefined ? undefined : Number(input.idle_threshold_seconds), pause: input.pause as { kind: "NONE" | "TIMED" | "INDEFINITE"; durationSeconds?: number } | undefined }, Number(match[1])); const result = { desired: preference, applied: { state: "PENDING", preferencesVersion: preference.version } }; options.db.run("INSERT INTO operation_receipts(scope, operation_key, request_hash, status_code, response_json, created_at) VALUES (?, ?, ?, 200, ?, ?)", scope, key, requestHash, JSON.stringify(result), Date.now()); return writeJson(response, 200, result), true;
    }
    if (method === "PATCH" && parts.length === 4) { const input = await bodyJson(request); options.workers.rename(workerId, String(input.name ?? ""), adminActor); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "enable") { options.workers.setEnabled(workerId, true, adminActor); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "disable") { options.workers.setEnabled(workerId, false, adminActor); options.coordinator.closeWorker(workerId, 4005, "worker disabled"); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "drain") { options.workers.setDrain(workerId, true, adminActor); options.workers.updatePreferences(workerId, { pause: { kind: "INDEFINITE" } }); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "resume") { options.workers.setDrain(workerId, false, adminActor); options.workers.updatePreferences(workerId, { pause: { kind: "NONE" } }); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "capabilities" && parts[6] === "grant") { options.workers.grantCapability(workerId, parts[5], adminActor); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "POST" && parts[4] === "capabilities" && parts[6] === "revoke") { options.workers.revokeCapability(workerId, parts[5], adminActor); return writeJson(response, 200, options.workers.getWorker(workerId)), true; }
    if (method === "DELETE" && parts.length === 4) { const removed = options.workers.remove(workerId, adminActor); options.coordinator.closeWorker(workerId); return writeJson(response, 200, removed), true; }
  }
  if (parts[2] === "worker" && parts[3] === "registration") {
    if (method === "POST" && parts.length === 4) { const input = parseRegistrationInput(await bodyJson(request)); if (options.settings.get().registration_enabled === false) throw new Error("REGISTRATION_DISABLED"); return writeJson(response, 202, options.workers.register(input)), true; }
    const registrationId = parts[4]; const secret = request.headers["x-registration-secret"]?.toString() ?? ""; if (method === "GET" && registrationId) return writeJson(response, 200, options.workers.pollRegistration(registrationId, secret)), true;
  }
  if (parts[2] === "worker-onboarding" && options.onboarding) {
    if (method === "POST" && parts.length === 3) { requireAdmin(request); const input = await bodyJson(request); return writeJson(response, 201, options.onboarding.create(String(input.platform ?? ""), Array.isArray(input.selected_capabilities) ? input.selected_capabilities : [])), true; }
    const onboardingId = parts[3]; if (!onboardingId) throw new Error("ONBOARDING_NOT_FOUND"); if (method === "GET") { const result = options.onboarding.get(onboardingId); if (!result) throw new Error("ONBOARDING_NOT_FOUND"); return writeJson(response, 200, result), true; } if (method === "PATCH") { requireAdmin(request); return writeJson(response, 200, options.onboarding.update(onboardingId, await bodyJson(request))), true; }
  }
  if (parts[2] === "worker-installer" && method === "GET" && options.onboarding) return writeJson(response, 200, options.onboarding.installer(String(query.get("platform") ?? ""), query.get("onboarding_id"))), true;
  return false;
}
