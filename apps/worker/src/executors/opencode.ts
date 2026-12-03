import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { resolvePathWithinRoots, type CapabilityDescriptor } from "../../../../packages/worker/src/index.ts";
import type { ExecutionEvent, WorkerExecutor, WorkerTaskOffer } from "../runtime.ts";

type ProcessResult = { code: number; stdout: string; stderr: string };
type CommandObservation = { command: string; exitCode: number | null; status: string | null };
type OpenCodeAgentMode = "primary" | "subagent" | "all";
type OpenCodeAgent = { id: string; mode: OpenCodeAgentMode };
type OpenCodeRelease = "1" | "2";
type AgentRequest = { id: string; mode: "primary" | "subagent" };
type AgentReceipt = { requested: string; mode: AgentRequest["mode"]; actual: string; sessionId: string; childSessionId?: string; result?: string; parentAgent?: string };

const OUTPUT_LIMIT = 2_000_000;
const ARTIFACT_LIMIT = 20_000_000;

function digest(bytes: Uint8Array): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

function parseCommandObservations(stdout: string): CommandObservation[] {
  const result: CommandObservation[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as Record<string, any>;
      const item = event.item && typeof event.item === "object" ? event.item as Record<string, any> : event;
      if (typeof item.command !== "string") continue;
      result.push({ command: item.command, exitCode: typeof item.exit_code === "number" ? item.exit_code : typeof item.exitCode === "number" ? item.exitCode : null, status: typeof item.status === "string" ? item.status : null });
    } catch {
      // Keep raw OpenCode output in the artifact when a diagnostic line is not JSON.
    }
  }
  return result;
}

function commandMatches(actual: string, expected: string): boolean {
  const a = actual.trim(); const e = expected.trim();
  return a === e || a.includes(e) || a.includes(`'${e}'`) || a.includes(`\"${e}\"`);
}

function validation(expected: string | undefined, observations: CommandObservation[]): Record<string, any> {
  if (!expected) return { state: "NOT_RUN", checks: [] };
  const matched = observations.filter((item) => commandMatches(item.command, expected));
  return { state: matched.length === 0 ? "UNKNOWN" : matched.every((item) => item.exitCode === 0) ? "PASSED" : "FAILED", checks: [{ id: "opencode.expected_test_command", kind: "TEST_COMMAND", description: `指定測試命令必須成功：${expected}`, expected: { command: expected, exitCode: 0 }, actual: matched, evidence_refs: ["opencode.output.v1"] }] };
}

function parseAgents(output: string): OpenCodeAgent[] {
  const parsed: OpenCodeAgent[] = [];
  const add = (id: unknown, mode: unknown) => {
    if (typeof id !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,199}$/.test(id) || !["primary", "subagent", "all"].includes(String(mode))) return;
    if (!parsed.some((agent) => agent.id === id)) parsed.push({ id, mode: mode as OpenCodeAgentMode });
  };
  try {
    const value = JSON.parse(output);
    const list = Array.isArray(value) ? value : Array.isArray(value?.agents) ? value.agents : undefined;
    if (list) for (const item of list) if (item && typeof item === "object" && item.hidden !== true && item.disabled !== true) add(item.id ?? item.name, item.mode);
    if (list) return parsed;
  } catch { /* CLI versions that do not emit JSON use the documented text listing. */ }
  for (const line of output.split(/\r?\n/)) {
    // The native list prints one agent heading as `id (primary|subagent)`;
    // permission detail lines and descriptive labels are intentionally ignored.
    const match = /^\s*([A-Za-z0-9_./:-]{1,200})\s+\((primary|subagent|all)\)\s*$/.exec(line);
    if (match) add(match[1], match[2]);
  }
  return parsed;
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && /^ses_[A-Za-z0-9_-]{1,120}$/.test(value);
}

function parseRunEvidence(output: string): { sessionId?: string; delegated: Set<string> } {
  let sessionId: string | undefined;
  const delegated = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line);
      const part = event?.part;
      const id = part?.sessionID ?? event?.sessionID;
      if (event?.type === "step_start" && isSessionId(id)) sessionId ??= id;
      if (!sessionId || id !== sessionId || event?.type !== "tool_use") continue;
      if (!["subagent", "task"].includes(part?.tool) || part.state?.status !== "completed") continue;
      const metadata = part.state.metadata?.metadata ?? part.state.metadata;
      const childId = metadata?.sessionID ?? metadata?.sessionId ?? metadata?.session_id;
      if (isSessionId(childId) && childId !== sessionId) delegated.add(childId);
    } catch { /* The raw output also contains diagnostic lines. */ }
  }
  return { sessionId, delegated };
}

function parseJson(text: string): any {
  try { return JSON.parse(text); } catch { return undefined; }
}

function sessionAgent(session: Record<string, any> | undefined) {
  const info = session?.info ?? session?.session;
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const assistant = messages.filter((message: any) => {
    const metadata = message?.info ?? message;
    return (metadata?.role ?? metadata?.type) === "assistant";
  }).at(-1);
  const metadata = assistant?.info ?? assistant;
  const completed = Number(metadata?.time?.completed) > 0 && !metadata.error;
  const parts = completed ? assistant?.parts ?? assistant?.content : [];
  const result = Array.isArray(parts) ? parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n").trim() : "";
  return { sessionId: info?.id, parentId: info?.parentID, agent: completed ? metadata?.agent : undefined, result };
}

function mayDelegateTo(agent: Record<string, any> | undefined, target: string, release: OpenCodeRelease): boolean {
  if (agent?.mode !== "primary" || agent.hidden === true || agent.disabled === true) return false;
  const rules = release === "2" ? agent.permissions : agent.permission;
  if (!Array.isArray(rules)) return false;
  const normalized = rules.map((rule) => release === "2"
    ? [rule?.action, rule?.resource, rule?.effect]
    : [rule?.permission, rule?.pattern, rule?.action]);
  // The trailing catch-all deny overrides earlier defaults. The only later
  // permission is the exact named delegation, with an optional redundant deny.
  const tool = release === "2" ? "subagent" : "task";
  const isDeny = (rule: unknown[] | undefined, action: string) => rule?.[0] === action && rule[1] === "*" && rule[2] === "deny";
  const deny = isDeny(normalized.at(-2), tool) ? normalized.at(-3) : normalized.at(-2);
  const allow = normalized.at(-1);
  return isDeny(deny, "*") && allow?.[0] === tool && allow[1] === target && allow[2] === "allow";
}

export class OpenCodeExecutor implements WorkerExecutor {
  readonly type = "opencode";
  readonly descriptor: CapabilityDescriptor;
  private readonly workspaces: Record<string, string>;
  private readonly executable: string;
  private readonly enabled: boolean;
  private readonly managedWorkspaceId?: string;
  private readonly managedWorkspaceGitReady: boolean;
  private readonly children = new Map<string, ChildProcess>();

  constructor(workspaces: Record<string, string>, executable = "opencode", enabled = false, managedWorkspaceId?: string, managedWorkspaceGitReady = true) {
    this.workspaces = workspaces; this.executable = executable; this.enabled = enabled;
    this.managedWorkspaceId = managedWorkspaceId;
    this.managedWorkspaceGitReady = managedWorkspaceGitReady;
    this.descriptor = { capability: "opencode", runtime: "opencode", runtimeVersion: "1", status: "READY", maxConcurrency: 1, properties: { workspaceIds: Object.keys(workspaces), agents: [], ...(managedWorkspaceId ? { managedWorkspaceId, managedWorkspaceGitReady, managedWorkspacePrerequisite: managedWorkspaceGitReady ? "READY" : "GIT_REQUIRED" } : {}) } };
  }

  canExecute(task: WorkerTaskOffer): boolean { return this.enabled && task.task_type === "opencode" && Boolean((task.payload as any)?.workspace_id ?? (task.execution as any)?.workspace_id); }

  async discover() {
    if (!this.enabled) return { capabilities: [], models: [] };
    const version = await this.runProcess(this.executable, ["--version"], process.cwd(), 15_000, `discover-${Date.now()}`, undefined, 20_000).catch(() => undefined);
    const ready = version?.code === 0;
    const workspaces = Object.entries(this.workspaces).filter(([, path]) => existsSync(path));
    const agents: Array<{ workspaceId: string; id: string; mode: OpenCodeAgentMode }> = [];
    if (ready) await Promise.all(workspaces.map(async ([workspaceId, path]) => {
      const release = /(?:^|\D)([12])\.\d+/.exec(version?.stdout ?? "")?.[1] as OpenCodeRelease | undefined;
      const listing = await this.listAgents(resolve(path), `agents-${workspaceId}-${Date.now()}`, false, 3_000, this.executable, undefined, release).catch(() => undefined);
      if (listing) agents.push(...listing.map((agent) => ({ workspaceId, ...agent })));
    }));
    const auth = ready ? await this.runProcess(this.executable, ["auth", "list", "--format", "json"], process.cwd(), 5_000, `auth-${Date.now()}`).catch(() => undefined) : undefined;
    let authState = "UNKNOWN";
    if (auth?.code === 0) {
      try { const stored = JSON.parse(auth.stdout); authState = Array.isArray(stored) && stored.length > 0 ? "CONFIGURED" : "NOT_CONFIGURED"; } catch { authState = "UNKNOWN"; }
    }
    // Named-agent inventory is advisory. Preserve the legacy executor status
    // when the installed CLI can run, even if its version cannot list agents.
    const available = ready && this.managedWorkspaceGitReady;
    const descriptor = { ...this.descriptor, status: available ? "READY" as const : "UNAVAILABLE" as const, properties: { workspaceIds: workspaces.map(([id]) => id), agents: agents.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId) || a.id.localeCompare(b.id)), authState, ...(this.managedWorkspaceId ? { managedWorkspaceId: this.managedWorkspaceId, managedWorkspaceGitReady: this.managedWorkspaceGitReady, managedWorkspacePrerequisite: this.managedWorkspaceGitReady ? "READY" : "GIT_REQUIRED" } : {}) }, ...(ready && version ? { runtime_version: version.stdout.trim().slice(0, 120) } : {}) };
    return { capabilities: [{ capability: "opencode", runtime: "opencode", status: descriptor.status, max_concurrency: 1, descriptor }], models: [] };
  }

  async *execute(task: WorkerTaskOffer, context: { signal?: AbortSignal } = {}): AsyncIterable<ExecutionEvent> {
    const payload = task.payload as any;
    const resolvedWorkspace = task.execution?.workspace_id ?? task.workspace_id;
    const id = String(resolvedWorkspace ?? (payload?.agent === undefined ? payload?.workspace_id : "") ?? "");
    const configured = this.workspaces[id];
    if (!configured || !existsSync(configured)) throw new Error("WORKSPACE_UNAVAILABLE");
    const cwd = resolve(configured);
    if (!resolvePathWithinRoots(cwd, [cwd])) throw new Error("WORKSPACE_PATH_INVALID");
    const instruction = String(payload?.instruction ?? task.instruction).trim();
    if (!instruction) throw new Error("OPENCODE_INSTRUCTION_REQUIRED");
    const timeoutMs = Math.min(Number(task.limits?.timeout_seconds ?? 1_800) * 1_000, 86_400_000);
    const model = typeof payload?.model === "string" ? payload.model : typeof (task.execution as any)?.model?.name === "string" ? (task.execution as any).model.name : undefined;
    const agent = typeof payload?.agent === "string" ? payload.agent.trim() : undefined;
    const requestedMode = payload?.agent_mode === undefined ? "primary" : payload.agent_mode;
    if (agent && (typeof requestedMode !== "string" || !["primary", "subagent"].includes(requestedMode))) throw new Error("OPENCODE_AGENT_MODE_INVALID");
    if (!agent && payload?.agent_mode !== undefined) throw new Error("OPENCODE_AGENT_REQUIRED_FOR_MODE");
    const requested: AgentRequest | undefined = agent ? { id: agent, mode: requestedMode as AgentRequest["mode"] } : undefined;
    const nativeExecutable = requested ? this.resolveNativeExecutable() : this.executable;
    const version = await this.runProcess(nativeExecutable, ["--version"], cwd, 5_000, `version-${task.attempt_id}`, context.signal, 20_000).catch(() => undefined);
    const major = /(?:^|\D)([12])\.\d+/.exec(version?.stdout ?? "")?.[1] as OpenCodeRelease | undefined;
    if (requested && (version?.code !== 0 || !major)) throw new Error("OPENCODE_RUNTIME_VERSION_UNSUPPORTED");
    const inventory = requested ? await this.listAgents(cwd, `agent-verify-${task.attempt_id}`, true, 5_000, nativeExecutable, context.signal, major).catch(() => undefined) : undefined;
    if (requested && !inventory) throw new Error("OPENCODE_AGENT_INVENTORY_UNAVAILABLE");
    const entry = requested ? inventory?.find((item) => item.id === requested.id) : undefined;
    if (requested && !entry) throw new Error("OPENCODE_AGENT_UNAVAILABLE");
    if (requested && entry?.mode !== requested.mode && entry?.mode !== "all") throw new Error("OPENCODE_AGENT_MODE_UNAVAILABLE");
    let selectedAgent = agent;
    if (requested?.mode === "subagent" && major) {
      const dedicated = `pai-hermes-delegate-${requested.id}`;
      selectedAgent = inventory?.some((item) => item.id === dedicated && item.mode === "primary") ? dedicated : "pai-hermes-delegate";
      if (!inventory?.some((item) => item.id === selectedAgent && item.mode === "primary")) throw new Error("OPENCODE_SUBAGENT_PARENT_UNAVAILABLE");
      const args = major === "2" ? ["debug", "agents"] : ["debug", "agent", selectedAgent];
      const output = await this.runProcess(nativeExecutable, args, cwd, 5_000, `policy-${task.attempt_id}`, context.signal, OUTPUT_LIMIT, true);
      const resolved = parseJson(output.stdout);
      const configured = major === "2" && Array.isArray(resolved) ? resolved.find((item) => item?.id === selectedAgent) : resolved;
      if (output.code !== 0 || !mayDelegateTo(configured, requested.id, major)) throw new Error("OPENCODE_SUBAGENT_PARENT_POLICY_UNVERIFIED");
    }
    const runInstruction = requestedMode === "subagent" && requested
      ? `Delegate this entire task to the OpenCode subagent whose exact ID is ${requested.id}, using the native subagent/task tool. Do not perform the task yourself. Wait for that child session to complete and return its result. If that exact child cannot be launched, stop and fail.\n\nTask:\n${instruction}`
      : instruction;
    const args = ["run", "--format", "json", ...(major === "2" ? [] : ["--dir", cwd]), ...(model ? [`--model=${model}`] : []), ...(selectedAgent ? [`--agent=${selectedAgent}`] : []), "--", runInstruction];
    yield { type: "progress", progress: { phase: "opencode.start", workspaceId: id, runtime: "opencode", ...(requested ? { requestedAgent: requested } : {}) } };
    const output = await this.runProcess(nativeExecutable, args, cwd, timeoutMs, task.attempt_id, context.signal, OUTPUT_LIMIT, Boolean(requested));
    if (output.code !== 0) throw new Error("OPENCODE_FAILED");

    const opencodeAgent = requested && major ? await this.verifyRequestedAgent(cwd, requested, selectedAgent, output.stdout, task.attempt_id, nativeExecutable, major, context.signal) : undefined;

    const observations = parseCommandObservations(output.stdout);
    const expected = typeof payload?.expected_test_command === "string" && payload.expected_test_command.trim() ? payload.expected_test_command.trim() : undefined;
    const matched = expected ? observations.filter((item) => commandMatches(item.command, expected)) : [];
    const outputBytes = Buffer.from([`runner_exit_code=${output.code}`, `expected_test_command=${expected ?? ""}`, `observed_command_executions=${JSON.stringify(observations)}`, "", "----- opencode stdout -----", output.stdout, "----- opencode stderr -----", output.stderr].join("\n"), "utf8");
    const diff = await this.captureDiff(cwd, timeoutMs, task.attempt_id, context.signal);
    const diffBytes = Buffer.from(diff.patch, "utf8");
    const specs = [
      { artifactKey: "opencode.output.v1", filename: "opencode-output.log", mediaType: "application/jsonl", bytes: outputBytes },
      { artifactKey: "opencode.diff.v1", filename: "opencode-diff.patch", mediaType: "text/x-diff", bytes: diffBytes },
    ];
    for (const artifact of specs) {
      if (artifact.bytes.byteLength > ARTIFACT_LIMIT) throw new Error("OPENCODE_ARTIFACT_TOO_LARGE");
      yield { type: "artifact", artifact: { artifact_key: artifact.artifactKey, filename: artifact.filename, media_type: artifact.mediaType, sha256: digest(artifact.bytes), data_base64: artifact.bytes.toString("base64") } };
    }
    const artifacts = specs.map((artifact) => ({ artifact_key: artifact.artifactKey, filename: artifact.filename, media_type: artifact.mediaType, size_bytes: artifact.bytes.byteLength, sha256: digest(artifact.bytes) }));
    const result = { workspaceId: id, workspace: basename(cwd), runnerExitCode: output.code, exitCode: output.code, userCommandExitCode: matched.length ? matched.at(-1)?.exitCode ?? null : null, stdout: output.stdout.slice(-OUTPUT_LIMIT), stderr: output.stderr.slice(-20_000), ...(opencodeAgent ? { opencodeAgent } : {}), artifacts };
    yield { type: "result", result, result_manifest: { schema_version: 1, kind: "OPENCODE", summary: `OpenCode runner ${output.code}`, text: output.stdout.slice(-OUTPUT_LIMIT), format: "plain", execution: { worker_id: task.execution?.worker_id ?? null, runtime: "opencode", model_id: model ?? null, workspace_id: id, runner_exit_code: output.code, user_command_exit_code: matched.length ? matched.at(-1)?.exitCode ?? null : null }, changes: { state: "OBSERVED", files: diff.files, diff_artifact_key: "opencode.diff.v1", diff_artifact_id: null, attribution: "WORKER_OBSERVED" }, validation: validation(expected, observations), artifacts, metrics: { command_count: observations.length, command_exit_codes: observations.filter((item) => item.exitCode !== null).map((item) => item.exitCode as number) } } };
  }

  async cancel(attemptId: string): Promise<void> { this.children.get(attemptId)?.kill("SIGTERM"); }

  private async listAgents(cwd: string, attemptId: string, requireNative: boolean, timeoutMs: number, executable = this.executable, signal?: AbortSignal, release?: OpenCodeRelease): Promise<OpenCodeAgent[]> {
    const args = release === "2" ? ["debug", "agents"] : ["agent", "list"];
    const output = await this.runProcess(executable, args, cwd, timeoutMs, attemptId, signal, 1_000_000, requireNative);
    if (output.code !== 0) throw new Error("OPENCODE_AGENT_INVENTORY_UNAVAILABLE");
    return parseAgents(output.stdout);
  }

  private resolveNativeExecutable(): string {
    if (process.platform !== "win32") return this.executable;
    if (/\.exe$/i.test(this.executable)) return this.executable;
    if (/\.(cmd|bat)$/i.test(this.executable)) {
      const candidate = this.executable.replace(/\.(cmd|bat)$/i, ".exe");
      if (existsSync(candidate)) return candidate;
      throw new Error("OPENCODE_NAMED_AGENT_NATIVE_EXECUTABLE_REQUIRED");
    }
    // A bare command name is not evidence that CreateProcess will select the
    // native binary instead of a package-manager shim; require an explicit exe.
    throw new Error("OPENCODE_NAMED_AGENT_NATIVE_EXECUTABLE_REQUIRED");
  }

  private async readSession(cwd: string, sessionId: string, attemptId: string, executable: string, release: OpenCodeRelease, signal?: AbortSignal) {
    const read = async (args: string[], suffix: string) => {
      const output = await this.runProcess(executable, args, cwd, 8_000, `${suffix}-${attemptId}`, signal, OUTPUT_LIMIT, true);
      if (output.code !== 0) throw new Error("OPENCODE_SESSION_EVIDENCE_UNAVAILABLE");
      return parseJson(output.stdout);
    };
    if (release === "1") return sessionAgent(await read(["export", sessionId], "export"));
    const path = `/api/session/${encodeURIComponent(sessionId)}`;
    const info = await read(["api", "GET", path], "session");
    const response = await read(["api", "GET", `${path}/message?type=assistant&order=desc&limit=1`], "messages");
    return sessionAgent({ info, messages: response?.data });
  }

  private async verifyRequestedAgent(cwd: string, requested: AgentRequest, parentAgent: string | undefined, stdout: string, attemptId: string, executable: string, release: OpenCodeRelease, signal?: AbortSignal): Promise<AgentReceipt> {
    const { sessionId, delegated } = parseRunEvidence(stdout);
    if (!sessionId) throw new Error("OPENCODE_SESSION_EVIDENCE_MISSING");
    const root = await this.readSession(cwd, sessionId, attemptId, executable, release, signal);
    if (root.sessionId !== sessionId || root.agent !== parentAgent || root.parentId) throw new Error("OPENCODE_AGENT_EXECUTION_UNVERIFIED");
    if (requested.mode === "primary") {
      if (!root.result) throw new Error("OPENCODE_AGENT_RESULT_UNVERIFIED");
      return { requested: requested.id, mode: requested.mode, actual: requested.id, sessionId };
    }
    if (delegated.size !== 1) throw new Error("OPENCODE_SUBAGENT_EXECUTION_UNVERIFIED");
    const childSessionId = [...delegated][0];
    const child = await this.readSession(cwd, childSessionId, attemptId, executable, release, signal);
    if (child.sessionId !== childSessionId || child.parentId !== sessionId || child.agent !== requested.id || !child.result) {
      throw new Error("OPENCODE_SUBAGENT_RESULT_UNVERIFIED");
    }
    return { requested: requested.id, mode: requested.mode, actual: child.agent, sessionId, childSessionId, result: child.result.slice(-OUTPUT_LIMIT), parentAgent };
  }

  private async captureDiff(cwd: string, timeoutMs: number, attemptId: string, signal?: AbortSignal): Promise<{ patch: string; files: string[] }> {
    const status = await this.runProcess("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], cwd, timeoutMs, attemptId, signal).catch(() => ({ code: 1, stdout: "", stderr: "" }));
    if (status.code !== 0) return { patch: "", files: [] };
    const tracked = await this.runProcess("git", ["diff", "--binary", "--no-ext-diff", "--"], cwd, timeoutMs, attemptId, signal).catch(() => ({ code: 1, stdout: "", stderr: "" }));
    if (tracked.code !== 0) return { patch: "", files: [] };
    const files: string[] = []; const untracked: string[] = [];
    for (const entry of status.stdout.split("\0").filter(Boolean)) {
      const path = entry.slice(3); if (!path) continue; files.push(path);
      if (entry.startsWith("?? ")) { const absolute = resolve(cwd, path); if (!resolvePathWithinRoots(absolute, [cwd])) throw new Error("OPENCODE_DIFF_PATH_INVALID"); const item = await this.runProcess("git", ["diff", "--no-index", "--binary", "--", "/dev/null", absolute], cwd, timeoutMs, attemptId, signal).catch(() => ({ code: 1, stdout: "", stderr: "" })); if (item.code === 0 || item.code === 1) untracked.push(item.stdout); }
    }
    const patch = `${tracked.stdout}${untracked.join("")}`;
    return Buffer.byteLength(patch, "utf8") > ARTIFACT_LIMIT ? (() => { throw new Error("OPENCODE_ARTIFACT_TOO_LARGE"); })() : { patch, files: [...new Set(files)] };
  }

  private runProcess(executable: string, args: string[], cwd: string, timeoutMs: number, attemptId: string, signal?: AbortSignal, outputLimit = OUTPUT_LIMIT, requireNative = false): Promise<ProcessResult> {
    return new Promise((resolveResult, reject) => {
      if (signal?.aborted) { reject(new Error("OPENCODE_CANCELLED")); return; }
      const inherited = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "SystemRoot", "ComSpec", "XDG_CONFIG_HOME", "OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "NO_COLOR"];
      const env = Object.fromEntries(inherited.flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key] as string]]));
      const windowsShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
      if (windowsShim) { reject(new Error("OPENCODE_NATIVE_EXECUTABLE_REQUIRED")); return; }
      if (requireNative && process.platform === "win32" && !/\.exe$|\.(?:c|m)?js$/i.test(executable)) { reject(new Error("OPENCODE_NAMED_AGENT_NATIVE_EXECUTABLE_REQUIRED")); return; }
      const jsEntry = /\.(?:c|m)?js$/i.test(executable);
      const child = spawn(jsEntry ? process.execPath : executable, jsEntry ? [executable, ...args] : args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], env });
      this.children.set(attemptId, child);
      let stdout = ""; let stderr = ""; let settled = false;
      const timer = setTimeout(() => { child.kill("SIGTERM"); if (!settled) { settled = true; cleanup(); reject(new Error("OPENCODE_TIMEOUT")); } }, timeoutMs);
      const abort = () => { child.kill("SIGTERM"); if (!settled) { settled = true; cleanup(); reject(new Error("OPENCODE_CANCELLED")); } };
      signal?.addEventListener("abort", abort, { once: true });
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); this.children.delete(attemptId); };
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8").slice(0, Math.max(0, outputLimit - stdout.length)); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8").slice(0, Math.max(0, 20_000 - stderr.length)); });
      child.once("error", (error) => { if (settled) return; settled = true; cleanup(); reject(error); });
      child.once("close", (code) => { if (settled) return; settled = true; cleanup(); resolveResult({ code: code ?? 1, stdout, stderr }); });
    });
  }
}
