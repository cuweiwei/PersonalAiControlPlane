import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

const macInstaller = new URL("../packaging/macos/install-worker.sh", import.meta.url);
const windowsInstaller = new URL("../packaging/windows/install-worker.ps1", import.meta.url);
const bootHelper = new URL("../packaging/shared/worker-boot-presence.mjs", import.meta.url);

test("macOS installer keeps the desktop Worker and installs a protected pre-login heartbeat", () => {
  const path = macInstaller.pathname;
  const source = readFileSync(path, "utf8");
  assert.equal(spawnSync("bash", ["-n", path]).status, 0);
  for (const marker of [
    "launchctl bootstrap \"gui/$uid\"",
    "boot-config",
    "packaging/shared/worker-boot-presence.mjs",
    "/Library/LaunchDaemons/com.personal-ai.worker.boot-presence.plist",
    "UserName</key><string>daemon",
    "install -o root -g wheel -m 555",
    "install -o root -g daemon -m 640",
    "install -o daemon -g daemon -m 640 /dev/null",
    "launchctl bootstrap system",
    "boot_attempt_limit=1",
    "mv -f -- \"$staged\" \"$destination\"",
    "! -L \"$destination\"",
    "PAI_WORKER_INSTALL_INVITE_FILE",
    "unset PAI_WORKER_INSTALL_INVITE",
    "existing_plist_value PAI_OPENCODE_ENABLED",
    "Delete :EnvironmentVariables:PAI_OPENCODE_ENABLED",
  ]) assert.ok(source.includes(marker), `expected macOS installer to include ${marker}`);
  assert.match(source, /administrator approval was not granted; the signed-in Worker remains installed/);
  assert.match(source, /approve it at \$origin\/workers, then rerun this installer/);
  assert.match(source, /PAI_OPENCODE_ENABLED.*existing_plist_value/);
  assert.match(readFileSync(new URL("../packaging/macos/com.personal-ai.worker.plist", import.meta.url), "utf8"), /REPLACE_OPENCODE_ENABLED/);
});

test("Windows installer keeps the interactive Worker and registers a protected LocalService boot task", () => {
  const source = readFileSync(windowsInstaller, "utf8");
  for (const marker of [
    "-EncodedCommand",
    "bootElevatedScriptTemplate",
    "__BOOT_INPUT_BASE64__",
    "Assert-NoReparsePath",
    "S-1-3-4",
    "-AtStartup",
    "S-1-5-19' -LogonType ServiceAccount -RunLevel Limited",
    'Join-Path $env:ProgramFiles \'Personal AI Worker\'',
    'Join-Path $programRoot \'Boot\'',
    "S-1-5-19:(OI)(CI)RX",
    "'/setowner' '*S-1-5-18'",
    "worker-boot-presence.mjs",
    "boot-config",
    "PAI_WORKER_INSTALL_INVITE_FILE",
    "[IO.File]::Replace($staged, $destination, $null)",
    "Assert-NoReparsePath $DataDirectory",
    "$bootAttemptLimit = if ($inviteWasProvided) { 36 } else { 1 }",
    "Remove-Item Env:PAI_WORKER_INSTALL_INVITE",
    "New-ScheduledTaskTrigger -AtLogOn -User $principalUser",
    "RunLevel Limited",
    "-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)",
    "ConvertTo-Json -Compress",
    "[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($elevatedScript))",
    "Refusing a reparse point in a boot-service path",
    "Worker desktop installation succeeded. Enrollment is pending",
  ]) assert.ok(source.includes(marker), `expected Windows installer to include ${marker}`);
  assert.equal([...source.matchAll(/-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/g)].length, 2, "both Windows scheduled tasks must run on battery without an execution time limit");
  assert.doesNotMatch(source, /Start-Process[^\n]+-File\s+\$currentScript/);
  assert.doesNotMatch(source, /ProgramData/);
  assert.match(source, /administrator approval was not granted; the signed-in Worker remains installed/);
  assert.match(source, /if \(\$opencodeEnabled\) \{ 'set "PAI_OPENCODE_ENABLED=/, "a fresh install must leave automatic discovery enabled by omission");
  assert.match(source, /Get-PreviousSetting "PAI_OPENCODE_ENABLED"/, "reinstall must preserve an explicit OpenCode setting");
});

test("boot-presence helper accepts exactly one absolute protected config path", () => {
  const source = readFileSync(bootHelper, "utf8");
  assert.match(source, /process\.argv\.length !== 3/);
  assert.match(source, /!isAbsolute\(path\)/);
  assert.match(source, /\/api\/v2\/worker\/boot-presence/);
  assert.match(source, /AbortSignal\.timeout\(5_000\)/);
  assert.match(source, /JSON\.stringify\(\{ worker_id: workerId \}\)/);
  assert.doesNotMatch(source, /claim|assignment|executor/i);
});
