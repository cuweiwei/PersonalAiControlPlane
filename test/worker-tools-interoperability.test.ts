import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { parseTaskContractV2Input } from "../packages/contracts/src/index.ts";
import { ensureManagedWorkspace, resolveCliExecutable } from "../apps/worker/src/config.ts";
import { ClaudeExecutor } from "../apps/worker/src/executors/claude.ts";
import { CodexExecutor } from "../apps/worker/src/executors/codex.ts";
import { createWorkerDaemon } from "../apps/worker/src/service.ts";

test("private pai-default workspace is generated under Worker data and never marks explicit mappings", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-worker-data-"));
  try {
    const managed = ensureManagedWorkspace(root, {});
    assert.equal(managed?.id, "pai-default");
    assert.equal(managed?.path, await realpath(join(root, "pai-default")));
    assert.equal((await stat(managed!.path)).mode & 0o777, 0o700);
    if (managed!.gitReady) {
      assert.equal((await stat(join(managed!.path, ".git"))).isDirectory(), true);
      const fakeCodex = join(root, "codex");
      await writeFile(fakeCodex, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex 1'; exit 0; fi\nif [ \"$1\" = \"login\" ]; then echo 'Logged in'; exit 0; fi\nexit 0\n"); await chmod(fakeCodex, 0o700);
      const executor = new CodexExecutor({ [managed.id]: managed.path }, fakeCodex, true, managed.id, managed.gitReady);
      const events = [];
      for await (const event of executor.execute({ task_id: "task", attempt_id: "attempt", task_type: "codex", instruction: "inspect", execution: { workspace_id: managed.id }, payload: { workspace_id: managed.id }, limits: { timeout_seconds: 5 } })) events.push(event);
      assert.equal(events.at(-1)?.type, "result");
      assert.equal(events.at(-1)?.result_manifest?.kind, "CODEX");
      assert.equal((events.at(-1)?.result_manifest?.changes as any).state, "OBSERVED");
    }
    const explicit = ensureManagedWorkspace(root, { "pai-default": "/tmp/user-workspace" });
    assert.equal(explicit, undefined);
    const outside = await mkdtemp(join(tmpdir(), "pai-worker-outside-"));
    try {
      await rm(join(root, "pai-default"), { recursive: true });
      const { symlink } = await import("node:fs/promises");
      await symlink(outside, join(root, "pai-default"));
      assert.throws(() => ensureManagedWorkspace(root, {}), /WORKSPACE_PATH_INVALID/);
    } finally { await rm(outside, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("code executors can require Git for the private default while text-only Claude remains usable", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-worker-no-git-"));
  const previousPath = process.env.PATH;
  try {
    process.env.PATH = root;
    const managed = ensureManagedWorkspace(root, {});
    assert.equal(managed?.gitReady, false);
    const claude = new ClaudeExecutor({ [managed!.id]: managed!.path }, process.execPath, true, managed!.id);
    assert.equal(claude.canExecute({ task_id: "task", attempt_id: "attempt", task_type: "claude", instruction: "answer", payload: { workspace_id: managed!.id } }), true);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI lookup uses supervised PATH and explicit executable overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-cli-path-"));
  try {
    const cli = join(root, "claude");
    await writeFile(cli, "#!/bin/sh\nexit 0\n"); await chmod(cli, 0o700);
    assert.equal(resolveCliExecutable("claude", undefined, { path: root, home: root, platform: process.platform }), cli);
    assert.equal(resolveCliExecutable("claude", "/custom/claude", { path: root }), "/custom/claude");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows CLI lookup finds native npm package executables and JS entrypoints without cmd shims", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-win-cli-packages-"));
  try {
    const opencode = join(root, "npm", "node_modules", "@opencode", "cli", "bin", "opencode2.exe");
    const codex = join(root, "npm", "node_modules", "@openai", "codex", "bin", "codex.js");
    const claude = join(root, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(join(root, "npm", "node_modules", "@opencode", "cli", "bin"), { recursive: true }), mkdir(join(root, "npm", "node_modules", "@openai", "codex", "bin"), { recursive: true }), mkdir(join(root, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin"), { recursive: true })]));
    for (const candidate of [opencode, codex, claude]) await writeFile(candidate, "fixture");
    const options = { path: "", home: root, appData: root, platform: "win32" as NodeJS.Platform };
    assert.equal(resolveCliExecutable("opencode", undefined, options), opencode);
    assert.equal(resolveCliExecutable("codex", undefined, options), codex);
    assert.equal(resolveCliExecutable("claude", undefined, options), claude);
    const legacy = join(root, "opencode.exe");
    const aliases = join(root, "npm", "node_modules", "@opencode", "cli", "bin");
    await writeFile(legacy, "fixture");
    assert.equal(resolveCliExecutable("opencode", undefined, { ...options, path: `${root};${aliases}` }), opencode);
    assert.equal(resolveCliExecutable("opencode", legacy, { ...options, path: `${root};${aliases}` }), legacy);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Worker service auto-detects authenticated OpenCode, Codex, and Claude from PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-worker-service-tools-"));
  const bin = join(root, "bin");
  const previousPath = process.env.PATH;
  const previousFlags = Object.fromEntries(["PAI_CODEX_ENABLED", "PAI_OPENCODE_ENABLED", "PAI_CLAUDE_ENABLED"].map((key) => [key, process.env[key]]));
  try {
    const { mkdir } = await import("node:fs/promises"); await mkdir(bin);
    const fake = `#!/bin/sh
if [ "$1" = "--version" ]; then echo '2.1.330'; exit 0; fi
if [ "$1" = "login" ] || [ "$1" = "auth" ]; then echo '{"loggedIn":true}'; exit 0; fi
echo '[]'
`;
    for (const name of ["codex", "opencode", "claude"]) { const executable = join(bin, name); await writeFile(executable, fake); await chmod(executable, 0o700); }
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
    for (const key of Object.keys(previousFlags)) delete process.env[key];
    const service = createWorkerDaemon({ dataDir: join(root, "data"), origin: "https://control.example" });
    assert.equal(service.managedWorkspaceId, "pai-default");
    assert.equal(service.workspaces["pai-default"], await realpath(join(root, "data", "pai-default")));
    for (const type of ["codex", "opencode", "claude"]) {
      const executor = service.executors.find((item) => item.type === type)!;
      const inventory = await executor.discover?.();
      assert.equal(inventory?.capabilities?.[0]?.status, "READY", `${type} should be auto-discovered and authenticated`);
      assert.equal((inventory?.capabilities?.[0]?.descriptor as any)?.properties?.managedWorkspaceId, "pai-default");
    }
    service.db.close();
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    for (const [key, value] of Object.entries(previousFlags)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(root, { recursive: true, force: true });
  }
});

test("Claude discovery checks local auth without a model call and execution is text-only", async () => {
  const root = await mkdtemp(join(tmpdir(), "pai-claude-cli-"));
  try {
    const cli = join(root, "claude");
    const argsFile = join(root, "args.txt");
    const promptFile = join(root, "prompt.txt");
    await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('2.1.330\\n'); process.exit(0); }
if (args[0] === 'auth') { process.stdout.write('{"loggedIn":true}\\n'); process.exit(0); }
fs.writeFileSync('${argsFile}', JSON.stringify(args));
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => prompt += chunk); process.stdin.on('end', () => { fs.writeFileSync('${promptFile}', prompt); process.stdout.write('{"result":"plain response","usage":{"input_tokens":3,"output_tokens":2}}\\n'); });
`);
    await chmod(cli, 0o700);
    const executor = new ClaudeExecutor({ "pai-default": root }, cli, true, "pai-default");
    const discovery = await executor.discover();
    assert.equal(discovery.capabilities?.[0]?.status, "READY");
    assert.equal((discovery.capabilities?.[0]?.descriptor as any).properties.managedWorkspaceId, "pai-default");
    const prompt = `quote: "'\npercent %PATH%\nshell & | < > $()\nline 2`;
    const task = { task_id: "task", attempt_id: "attempt", task_type: "claude", instruction: prompt, payload: { workspace_id: "pai-default" }, execution: { workspace_id: "pai-default" }, limits: { timeout_seconds: 5 } };
    assert.equal(executor.canExecute(task), true);
    const events = [];
    for await (const event of executor.execute(task)) events.push(event);
    const args = JSON.parse(await readFile(argsFile, "utf8")) as string[];
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
    assert.equal(args[args.indexOf("--max-turns") + 1], "1");
    assert.ok(args.includes("--safe-mode"));
    assert.equal(args[args.indexOf("--mcp-config") + 1], "{}");
    assert.equal(args[args.indexOf("--disallowed-tools") + 1], "*");
    assert.ok(!args.some((argument) => argument.includes("%PATH%") || argument.includes("line 2")));
    assert.equal(await readFile(promptFile, "utf8"), prompt);
    assert.equal(events.at(-1)?.type, "result");
    assert.equal(events.at(-1)?.result?.stdout, "plain response");
    assert.equal(events.at(-1)?.result_manifest?.kind, "CLAUDE");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("v2 Claude task contract requires its capability and a registered workspace", () => {
  const base = {
    schema_version: 2, idempotency_key: "claude-task", source_intent_ref: "intent-1", task_type: "claude", description: "answer",
    input: {}, requirements: { capabilities_all: [{ id: "claude", contract_version: 2 }], workspace_ref: "pai-default" },
    criteria: [], execution_timeout_seconds: 30, retry_policy: { max_attempts: 1, effect_class: "READ_ONLY" },
  };
  assert.equal(parseTaskContractV2Input(base).taskType, "claude");
  assert.throws(() => parseTaskContractV2Input({ ...base, requirements: { capabilities_all: [{ id: "claude", contract_version: 2 }] } }), /WORKSPACE_REQUIRED_FOR_CLAUDE/);
});
