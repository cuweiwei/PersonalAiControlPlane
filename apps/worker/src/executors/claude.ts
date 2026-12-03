import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { resolvePathWithinRoots, type CapabilityDescriptor } from "../../../../packages/worker/src/index.ts";
import type { ExecutionEvent, WorkerExecutor, WorkerTaskOffer } from "../runtime.ts";

type ProcessResult = { code: number; stdout: string; stderr: string };
const OUTPUT_LIMIT = 2_000_000;

function digest(bytes: Uint8Array): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

/** Claude Code adapter. This intentionally exposes text-only, non-agentic calls. */
export class ClaudeExecutor implements WorkerExecutor {
  readonly type = "claude";
  readonly descriptor: CapabilityDescriptor;
  private readonly workspaces: Record<string, string>;
  private readonly executable: string;
  private readonly enabled: boolean;
  private readonly managedWorkspaceId?: string;
  private readonly children = new Map<string, ChildProcess>();

  constructor(workspaces: Record<string, string>, executable = "claude", enabled = true, managedWorkspaceId?: string) {
    this.workspaces = workspaces;
    this.executable = executable;
    this.enabled = enabled;
    this.managedWorkspaceId = managedWorkspaceId;
    this.descriptor = {
      capability: "claude", runtime: "claude", runtimeVersion: "1", status: "UNAVAILABLE", maxConcurrency: 1,
      properties: { workspaceIds: Object.keys(workspaces), ...(managedWorkspaceId ? { managedWorkspaceId } : {}), authState: "UNKNOWN", tools: "disabled" },
    };
  }

  canExecute(task: WorkerTaskOffer): boolean {
    return this.enabled && task.task_type === "claude" && Boolean((task.payload as any)?.workspace_id ?? (task.execution as any)?.workspace_id);
  }

  async discover() {
    if (!this.enabled) return { capabilities: [], models: [] };
    const version = await this.runProcess(this.executable, ["--version"], process.cwd(), 5_000, "discover-version").catch(() => undefined);
    const auth = version?.code === 0
      ? await this.runProcess(this.executable, ["auth", "status"], process.cwd(), 5_000, "discover-auth").catch(() => undefined)
      : undefined;
    const authText = `${auth?.stdout ?? ""}\n${auth?.stderr ?? ""}`;
    const loggedIn = auth?.code === 0 && !/not logged in|unauthenticated|login required/i.test(authText);
    const descriptor: CapabilityDescriptor = {
      ...this.descriptor,
      status: loggedIn ? "READY" : "UNAVAILABLE",
      properties: {
        workspaceIds: Object.keys(this.workspaces),
        ...(this.managedWorkspaceId ? { managedWorkspaceId: this.managedWorkspaceId } : {}),
        authState: version?.code !== 0 || !version ? "UNAVAILABLE" : loggedIn ? "AUTHENTICATED" : "NOT_AUTHENTICATED",
        tools: "disabled",
      },
      ...(version?.code === 0 ? { runtime_version: version.stdout.trim().slice(0, 120) } : {}),
    };
    return { capabilities: [{ capability: "claude", runtime: "claude", status: descriptor.status, max_concurrency: 1, descriptor }], models: [] };
  }

  async *execute(task: WorkerTaskOffer, context: { signal?: AbortSignal } = {}): AsyncIterable<ExecutionEvent> {
    const payload = task.payload as any;
    const id = String(payload?.workspace_id ?? (task.execution as any)?.workspace_id ?? "");
    const configured = this.workspaces[id];
    if (!configured || !existsSync(configured)) throw new Error("WORKSPACE_UNAVAILABLE");
    const cwd = resolve(configured);
    if (!resolvePathWithinRoots(cwd, [cwd])) throw new Error("WORKSPACE_PATH_INVALID");
    const instruction = String(payload?.instruction ?? task.instruction).trim();
    if (!instruction) throw new Error("CLAUDE_INSTRUCTION_REQUIRED");
    const timeoutMs = Math.min(Number(task.limits?.timeout_seconds ?? 1_800) * 1_000, 3_600_000);
    yield { type: "progress", progress: { phase: "claude.start", workspaceId: id, tools: "disabled" } };
    const output = await this.runProcess(this.executable, ["-p", "--output-format", "json", "--safe-mode", "--strict-mcp-config", "--mcp-config", "{}", "--tools", "", "--disallowed-tools", "*", "--permission-mode", "dontAsk", "--max-turns", "1"], cwd, timeoutMs, task.attempt_id, context.signal, instruction);
    if (output.code !== 0) throw new Error("CLAUDE_FAILED");
    let response: any;
    try { response = JSON.parse(output.stdout); } catch { response = undefined; }
    const answer = typeof response?.result === "string" ? response.result : output.stdout;
    const safeText = answer.slice(-OUTPUT_LIMIT);
    const result = {
      workspaceId: id, workspace: basename(cwd), runtime: "claude", stdout: safeText, stderr: output.stderr.slice(-20_000),
      ...(typeof response?.session_id === "string" ? { sessionId: response.session_id } : {}),
    };
    const bytes = Buffer.from(safeText, "utf8");
    const artifact = { artifact_key: "claude.output.v1", filename: "claude-output.txt", media_type: "text/plain", sha256: digest(bytes), data_base64: bytes.toString("base64") };
    yield { type: "artifact", artifact };
    yield {
      type: "result", result,
      result_manifest: {
        schema_version: 1, kind: "CLAUDE", summary: safeText.slice(0, 240), text: safeText, format: "plain",
        execution: { worker_id: task.execution?.worker_id ?? null, runtime: "claude", model_id: null, workspace_id: id },
        changes: { state: "NOT_PROVIDED", files: [], diff_artifact_id: null, attribution: "UNKNOWN" },
        validation: { state: "NOT_RUN", checks: [] },
        artifacts: [{ artifact_key: "claude.output.v1", filename: "claude-output.txt", media_type: "text/plain", size_bytes: bytes.byteLength, sha256: digest(bytes) }],
        metrics: { input_tokens: Number(response?.usage?.input_tokens ?? 0), output_tokens: Number(response?.usage?.output_tokens ?? 0) },
      },
    };
  }

  async cancel(attemptId: string): Promise<void> { this.children.get(attemptId)?.kill("SIGTERM"); }

  private runProcess(executable: string, args: string[], cwd: string, timeoutMs: number, attemptId: string, signal?: AbortSignal, stdinText?: string): Promise<ProcessResult> {
    return new Promise((resolveResult, reject) => {
      if (signal?.aborted) { reject(new Error("CLAUDE_CANCELLED")); return; }
      const windowsShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
      if (windowsShim) { reject(new Error("CLAUDE_NATIVE_EXECUTABLE_REQUIRED")); return; }
      const jsEntry = /\.(?:c|m)?js$/i.test(executable);
      const command = jsEntry ? process.execPath : executable;
      const commandArgs = jsEntry ? [executable, ...args] : args;
      const inherited = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "SystemRoot", "ComSpec", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_VERTEX_PROJECT_ID", "ANTHROPIC_VERTEX_REGION", "AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "GOOGLE_APPLICATION_CREDENTIALS", "CLOUD_ML_REGION", "NO_COLOR"];
      const env = Object.fromEntries(inherited.flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key] as string]]));
      const child = spawn(command, commandArgs, { cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, env });
      if (attemptId !== "discover-version" && attemptId !== "discover-auth") this.children.set(attemptId, child);
      let stdout = ""; let stderr = ""; let settled = false;
      const finish = (error?: Error, result?: ProcessResult): void => {
        if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); this.children.delete(attemptId);
        if (error) reject(error); else resolveResult(result!);
      };
      const onAbort = (): void => { child.kill("SIGTERM"); finish(new Error("CLAUDE_CANCELLED")); };
      const timer = setTimeout(() => { child.kill("SIGTERM"); finish(new Error("CLAUDE_TIMEOUT")); }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (chunk: Buffer) => { stdout = (stdout + chunk.toString("utf8")).slice(-OUTPUT_LIMIT); });
      child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-20_000); });
      child.once("error", (error) => finish(error));
      child.once("close", (code) => finish(undefined, { code: code ?? 1, stdout, stderr }));
      if (stdinText !== undefined) child.stdin?.end(stdinText, "utf8");
      else child.stdin?.end();
    });
  }
}
