import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCodeExecutor } from "../apps/worker/src/executors/opencode.ts";

const execFileAsync = promisify(execFile);

test("OpenCode executor runs in the selected workspace and returns output/diff artifacts", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-opencode-executor-"));
  const workspace = join(root, "workspace");
  const executable = join(root, "fake-opencode.sh");
  try {
    await execFileAsync("mkdir", [workspace]);
    await execFileAsync("git", ["init", "-q"], { cwd: workspace });
    await writeFile(join(workspace, "smoke.txt"), "opencode smoke\n", "utf8");
    await writeFile(executable, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo opencode-test-1.0; exit 0; fi\nif [ \"$1\" = \"agent\" ]; then echo 'build (primary)'; echo 'general (subagent)'; exit 0; fi\nprintf '%s\\n' '{\"type\":\"tool_use\",\"item\":{\"command\":\"npm test -- smoke\",\"exit_code\":0,\"status\":\"completed\"}}'\n", "utf8");
    await chmod(executable, 0o700);
    const executor = new OpenCodeExecutor({ smoke: workspace }, executable, true);
    assert.equal((await executor.discover()).capabilities?.[0]?.status, "READY");
    const task = { task_id: "task-opencode-test", attempt_id: "attempt-opencode-test", task_type: "opencode", instruction: "run bounded smoke", payload: { workspace_id: "smoke", expected_test_command: "npm test -- smoke" }, execution: { workspace_id: "smoke", worker_id: "worker-opencode-test", runtime: "opencode" }, limits: { timeout_seconds: 60 } } as any;
    const events: any[] = [];
    for await (const event of executor.execute(task)) events.push(event);
    const artifacts = events.filter((event) => event.type === "artifact");
    assert.deepEqual(artifacts.map((event) => event.artifact.artifact_key), ["opencode.output.v1", "opencode.diff.v1"]);
    assert.match(Buffer.from(artifacts[0].artifact.data_base64, "base64").toString("utf8"), /npm test -- smoke/);
    assert.match(Buffer.from(artifacts[1].artifact.data_base64, "base64").toString("utf8"), /smoke\.txt/);
    const result = events.find((event) => event.type === "result");
    assert.equal(result.result.runnerExitCode, 0);
    assert.equal(result.result.userCommandExitCode, 0);
    assert.equal(result.result_manifest.kind, "OPENCODE");
    assert.equal(result.result_manifest.validation.state, "PASSED");
    assert.equal(result.result_manifest.artifacts[0].sha256, artifacts[0].artifact.sha256);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("OpenCode named primary agent is selected and reported from session evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-opencode-agent-"));
  const workspace = join(root, "workspace"); const executable = join(root, "fake-opencode.sh");
  try {
    await execFileAsync("mkdir", [workspace]); await execFileAsync("git", ["init", "-q"], { cwd: workspace });
    await writeFile(executable, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.18.35"; exit 0; fi
if [ "$1" = "agent" ]; then echo "goosepc-main (primary)"; exit 0; fi
if [ "$1" = "export" ] && [ "$2" = "ses_parent" ]; then echo '{"info":{"id":"ses_parent"},"messages":[{"info":{"role":"assistant","agent":"goosepc-main","time":{"completed":5}},"parts":[{"type":"text","text":"primary receipt"}]}]}'; exit 0; fi
if [ "$1" = "run" ]; then
  case "$*" in *"--agent=goosepc-main"*) ;; *) exit 2 ;; esac
  echo '{"type":"step_start","sessionID":"ses_parent","part":{"type":"step-start","sessionID":"ses_parent"}}'
  exit 0
fi
exit 2
`, "utf8"); await chmod(executable, 0o700);
    const executor = new OpenCodeExecutor({ smoke: workspace }, executable, true);
    const task = { task_id: "t", attempt_id: "a", task_type: "opencode", instruction: "bounded", payload: { workspace_id: "smoke", agent: "goosepc-main" }, execution: { workspace_id: "smoke" }, limits: {} } as any;
    const events: any[] = []; for await (const event of executor.execute(task)) events.push(event);
    const result = events.find((event) => event.type === "result").result;
    assert.deepEqual(result.opencodeAgent, { requested: "goosepc-main", mode: "primary", actual: "goosepc-main", sessionId: "ses_parent" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("OpenCode named subagent requires a linked child session and reports its result", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-opencode-subagent-"));
  const workspace = join(root, "workspace"); const executable = join(root, "fake-opencode.sh");
  try {
    await execFileAsync("mkdir", [workspace]); await execFileAsync("git", ["init", "-q"], { cwd: workspace });
    const fixture = `#!/bin/sh
case "$1 $2" in
  "--version ") echo '2.0.21' ;;
  "debug agents")
    echo '[{"id":"pai-hermes-delegate","mode":"primary","permissions":[{"action":"*","resource":"*","effect":"deny"},{"action":"subagent","resource":"worker","effect":"allow"}]},{"id":"worker","mode":"subagent"}]' ;;
  "api GET") case "$3" in
    "/api/session/ses_parent") echo '{"id":"ses_parent"}' ;;
    "/api/session/ses_child") echo '{"id":"ses_child","parentID":"ses_parent"}' ;;
    "/api/session/ses_parent/message?type=assistant&order=desc&limit=1")
      echo '{"data":[{"type":"assistant","agent":"pai-hermes-delegate","time":{"completed":5},"content":[{"type":"text","text":"delegated"}]}]}' ;;
    "/api/session/ses_child/message?type=assistant&order=desc&limit=1")
      echo '{"data":[{"type":"assistant","agent":"worker","time":{"completed":4},"content":[{"type":"text","text":"child receipt"}]}]}' ;;
    *) exit 2 ;; esac ;;
  "run --format") case "$*" in
    *"--agent=pai-hermes-delegate"*) ;;
    *) exit 2 ;; esac
    echo '{"type":"step_start","sessionID":"ses_parent","part":{"type":"step-start","sessionID":"ses_parent"}}'
    echo '{"type":"tool_use","sessionID":"ses_parent","part":{"type":"tool","tool":"subagent","sessionID":"ses_parent","state":{"status":"completed","metadata":{"metadata":{"sessionID":"ses_child"}}}}}' ;;
  *) exit 2 ;;
esac
`;
    await writeFile(executable, fixture, "utf8"); await chmod(executable, 0o700);
    const executor = new OpenCodeExecutor({ smoke: workspace }, executable, true);
    const task = { task_id: "t", attempt_id: "a", task_type: "opencode", instruction: "bounded", payload: { workspace_id: "smoke", agent: "worker", agent_mode: "subagent" }, execution: { workspace_id: "smoke" }, limits: {} } as any;
    const events: any[] = []; for await (const event of executor.execute(task)) events.push(event);
    const result = events.find((event) => event.type === "result").result;
    assert.equal(result.opencodeAgent.actual, "worker"); assert.equal(result.opencodeAgent.sessionId, "ses_parent");
    assert.equal(result.opencodeAgent.childSessionId, "ses_child"); assert.equal(result.opencodeAgent.result, "child receipt");
    await writeFile(executable, fixture.replace('"parentID":"ses_parent"', '"parentID":"ses_other"'), "utf8");
    await assert.rejects(async () => { for await (const _event of executor.execute(task)) { /* drain */ } }, /OPENCODE_SUBAGENT_RESULT_UNVERIFIED/);
    await writeFile(executable, fixture.replace('"resource":"worker","effect":"allow"}]', '"resource":"worker","effect":"allow"},{"action":"shell","resource":"*","effect":"allow"}]'), "utf8");
    await assert.rejects(async () => { for await (const _event of executor.execute(task)) { /* drain */ } }, /OPENCODE_SUBAGENT_PARENT_POLICY_UNVERIFIED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("OpenCode named agent fails closed when absent from the workspace inventory", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-opencode-agent-missing-"));
  const workspace = join(root, "workspace"); const executable = join(root, "fake-opencode.sh");
  try {
    await execFileAsync("mkdir", [workspace]); await writeFile(executable, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 1.18.35; exit 0; fi\nif [ \"$1\" = \"agent\" ]; then echo 'build (primary)'; exit 0; fi\nexit 2\n", "utf8"); await chmod(executable, 0o700);
    const executor = new OpenCodeExecutor({ smoke: workspace }, executable, true);
    const task = { task_id: "t", attempt_id: "a", task_type: "opencode", instruction: "bounded", payload: { workspace_id: "smoke", agent: "missing" }, execution: { workspace_id: "smoke" }, limits: {} } as any;
    await assert.rejects(async () => { for await (const _event of executor.execute(task)) { /* drain */ } }, /OPENCODE_AGENT_UNAVAILABLE/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
