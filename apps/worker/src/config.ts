import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type WorkerConfig = { version: number; executors: Record<string, { enabled?: boolean }>; workspaces: Record<string, { name: string; path: string }> };
const emptyConfig: WorkerConfig = { version: 1, executors: {}, workspaces: {} };

export function readWorkerConfig(path: string): WorkerConfig {
  if (!existsSync(path)) return structuredClone(emptyConfig);
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>; const executors = value.executors && typeof value.executors === "object" && !Array.isArray(value.executors) ? value.executors as Record<string, { enabled?: boolean }> : {}; const source = value.workspaces && typeof value.workspaces === "object" && !Array.isArray(value.workspaces) ? value.workspaces as Record<string, Record<string, unknown>> : {};
    const workspaces: WorkerConfig["workspaces"] = {};
    for (const [id, item] of Object.entries(source)) if (/^[A-Za-z0-9_-]{1,80}$/.test(id) && typeof item?.path === "string" && item.path.length > 0) workspaces[id] = { name: typeof item.name === "string" && item.name ? item.name.slice(0, 200) : id, path: item.path };
    return { version: Number(value.version) === 1 ? 1 : 1, executors, workspaces };
  } catch { return structuredClone(emptyConfig); }
}

export function writeWorkerConfig(path: string, value: WorkerConfig): void {
  const normalized: WorkerConfig = { version: 1, executors: value.executors ?? {}, workspaces: value.workspaces ?? {} }; const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try { renameSync(temporary, path); } catch (error) { try { if (existsSync(temporary)) renameSync(temporary, `${path}.recovery-${process.pid}`); } catch { /* preserve the original failure */ } throw error; }
}

export function addWorkspace(path: string, id: string, name: string, workspacePath: string): WorkerConfig {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error("INVALID_WORKSPACE_ID"); if (!name.trim() || name.length > 200) throw new Error("INVALID_WORKSPACE_NAME"); const resolved = resolve(workspacePath); if (!existsSync(resolved) || !statSync(resolved).isDirectory()) throw new Error("WORKSPACE_PATH_UNAVAILABLE"); const config = readWorkerConfig(path); if (config.workspaces[id]) throw new Error("WORKSPACE_ALREADY_EXISTS"); config.workspaces[id] = { name: name.trim(), path: resolved }; return config;
}

export function configPath(dataDir: string): string { return resolve(dirname(dataDir), dataDir.endsWith("/") ? "worker-config.json" : `${dataDir}/worker-config.json`); }

/** Resolve an installed CLI without relying on an interactive shell profile. */
export function resolveCliExecutable(name: string, explicit?: string, options: { path?: string; home?: string; platform?: NodeJS.Platform; appData?: string } = {}): string {
  if (explicit?.trim()) return explicit.trim();
  const os = options.platform ?? process.platform;
  const home = options.home ?? process.env.USERPROFILE ?? process.env.HOME ?? "";
  const pathEntries = (options.path ?? process.env.PATH ?? "").split(os === "win32" ? ";" : ":").filter(Boolean);
  const dirs = os === "win32"
    ? [
      ...pathEntries,
      home ? `${home}\\AppData\\Roaming\\npm` : "",
      home ? `${home}\\.local\\bin` : "",
      home ? `${home}\\scoop\\shims` : "",
      home ? `${home}\\AppData\\Local\\Programs\\${name}` : "",
      home ? `${home}\\AppData\\Local\\Microsoft\\WinGet\\Links` : "",
      "C:\\Program Files\\nodejs", "C:\\Program Files\\OpenAI\\Codex\\bin",
    ]
    : [
      ...pathEntries,
      home ? `${home}/.local/bin` : "",
      home ? `${home}/.npm-global/bin` : "",
      home ? `${home}/.opencode/bin` : "",
      home ? `${home}/.claude/local` : "",
      "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin",
    ];
  const searchDirs = [...new Set(dirs.filter(Boolean))];
  const executable = os === "win32" && !/[.](exe|cmd|bat)$/i.test(name) ? `${name}.exe` : name;
  const candidates = os === "win32" && /[.](cmd|bat)$/i.test(executable) ? [] : searchDirs.map((dir) => resolve(dir, executable));
  const tool = name.toLowerCase();
  if (tool === "opencode") {
    const alias = os === "win32" ? "opencode2.exe" : "opencode2";
    candidates.unshift(...searchDirs.map((dir) => resolve(dir, alias)));
  }
  if (os === "win32" && home && ["claude", "codex", "opencode"].includes(tool)) {
    const appData = options.appData ?? process.env.APPDATA ?? `${home}\\AppData\\Roaming`;
    const npmRoot = resolve(appData, "npm", "node_modules");
    const scripts = tool === "claude"
      ? ["@anthropic-ai/claude-code/bin/claude.exe", "@anthropic-ai/claude-code/cli.js", "@anthropic-ai/claude-code/cli.mjs"]
      : tool === "codex"
        ? ["@openai/codex/bin/codex.js", "@openai/codex/bin/codex.mjs"]
        : ["@opencode/cli/bin/opencode2.exe", "@opencode/cli/bin/opencode.exe", "opencode-ai/bin/opencode.exe", "@opencode-ai/cli/bin/opencode2.exe", "@opencode-ai/cli/bin/opencode.exe", "@opencode/cli/bin/opencode.js", "opencode-ai/bin/opencode.js", "@opencode-ai/cli/bin/opencode.js"];
    candidates.push(...scripts.map((script) => resolve(npmRoot, script)));
  }
  for (const candidate of candidates) {
    try { if (statSync(candidate).isFile()) return candidate; } catch { /* try the next known install location */ }
  }
  return name;
}

/** Create only the Worker-owned default workspace; explicit workspace maps win. */
export function ensureManagedWorkspace(dataDir: string, explicitWorkspaces: Record<string, string>): { id: "pai-default"; path: string; gitReady: boolean } | undefined {
  if (Object.hasOwn(explicitWorkspaces, "pai-default")) return undefined;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dataRoot = realpathSync(dataDir);
  const candidate = resolve(dataRoot, "pai-default");
  let candidateExists = false;
  try { const candidateInfo = lstatSync(candidate); if (candidateInfo.isSymbolicLink() || !candidateInfo.isDirectory()) throw new Error("WORKSPACE_PATH_INVALID"); candidateExists = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (!candidateExists) mkdirSync(candidate, { mode: 0o700 });
  const canonical = realpathSync(candidate);
  const childPath = relative(dataRoot, canonical);
  if (!childPath || childPath === ".." || childPath.startsWith(`..${sep}`) || isAbsolute(childPath)) throw new Error("WORKSPACE_PATH_INVALID");
  chmodSync(canonical, 0o700);
  const gitDir = resolve(canonical, ".git");
  let gitReady = false;
  try {
    if (existsSync(gitDir)) {
      const metadata = lstatSync(gitDir);
      const gitCanonical = realpathSync(gitDir);
      const gitRelative = relative(canonical, gitCanonical);
      const verified = spawnSync("git", ["-C", canonical, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8", shell: false, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true });
      gitReady = metadata.isDirectory() && !metadata.isSymbolicLink() && (gitRelative === ".git" || gitRelative.startsWith(`.git${sep}`)) && verified.status === 0 && verified.stdout.trim() === "true";
    } else {
      const initialized = spawnSync("git", ["-c", "init.templateDir=", "init", "--quiet"], { cwd: canonical, shell: false, stdio: "ignore", timeout: 5_000, windowsHide: true });
      if (initialized.status === 0 && existsSync(gitDir) && !lstatSync(gitDir).isSymbolicLink()) {
        const verified = spawnSync("git", ["-C", canonical, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8", shell: false, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true });
        gitReady = verified.status === 0 && verified.stdout.trim() === "true";
      }
    }
  } catch { gitReady = false; }
  return { id: "pai-default", path: canonical, gitReady };
}
