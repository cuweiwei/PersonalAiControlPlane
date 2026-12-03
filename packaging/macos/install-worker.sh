#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: install-worker.sh [origin] [data-directory] [worker-executable] [log-directory]

Installs the Personal AI Worker for the current macOS user. All arguments are
optional; the defaults target the production Control Plane and a user-local
LaunchAgent. The script bootstraps the source checkout and Node.js when they
are not already available.
EOF
}

die() { echo "install-worker: $*" >&2; exit 1; }
escape_sed() { printf '%s' "$1" | sed 's/[\\&|]/\\&/g'; }

if [[ $# -gt 4 ]]; then usage; exit 2; fi
[[ "$(uname -s)" == "Darwin" ]] || die "this installer only supports macOS"

label=com.personal-ai.worker
launch_agents="$HOME/Library/LaunchAgents"
plist_path="$launch_agents/$label.plist"
existing_plist_value() {
  local key=$1
  [[ -f "$plist_path" ]] || return 0
  /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:$key" "$plist_path" 2>/dev/null || true
}
existing_plist_argument() {
  local index=$1
  [[ -f "$plist_path" ]] || return 0
  /usr/libexec/PlistBuddy -c "Print :ProgramArguments:$index" "$plist_path" 2>/dev/null || true
}
default_origin=https://gnest.taila77e5f.ts.net
default_data_directory="$HOME/Library/Application Support/PersonalAiWorker"
existing_origin=$(existing_plist_argument 3)
existing_data_directory=$(existing_plist_argument 5)
origin=${1:-${PAI_CONTROL_PLANE_ORIGIN:-${existing_origin:-$default_origin}}}
data_directory=${2:-${existing_data_directory:-$default_data_directory}}
if [[ -n "$existing_origin" && "${origin%/}" != "${existing_origin%/}" && "$data_directory" == "$existing_data_directory" ]]; then
  die "an existing Worker uses a different Control Plane origin; supply a separate data directory"
fi
worker_executable=${3:-"$data_directory/bin/pai-worker"}
log_directory=${4:-"$HOME/Library/Logs/PersonalAiWorker"}
repository=${PAI_WORKER_REPOSITORY:-https://github.com/cuweiwei/PersonalAiControlPlane}
source_ref=${PAI_WORKER_REF:-main}
node_version=${PAI_NODE_VERSION:-22.19.0}
omlx_enabled=${PAI_OMLX_ENABLED:-$(existing_plist_value PAI_OMLX_ENABLED)}
omlx_enabled=${omlx_enabled:-true}
omlx_api_key_file=${PAI_OMLX_API_KEY_FILE:-$(existing_plist_value PAI_OMLX_API_KEY_FILE)}
omlx_api_key_file=${omlx_api_key_file:-"$HOME/.omlx/settings.json"}
lmstudio_enabled=${PAI_LMSTUDIO_ENABLED:-$(existing_plist_value PAI_LMSTUDIO_ENABLED)}
lmstudio_enabled=${lmstudio_enabled:-true}
ollama_enabled=${PAI_OLLAMA_ENABLED:-$(existing_plist_value PAI_OLLAMA_ENABLED)}
ollama_enabled=${ollama_enabled:-true}
opencode_enabled=${PAI_OPENCODE_ENABLED:-$(existing_plist_value PAI_OPENCODE_ENABLED)}
cua_enabled=${PAI_CUA_ENABLED:-$(existing_plist_value PAI_CUA_ENABLED)}
cua_enabled=${cua_enabled:-false}
cua_driver_executable=${PAI_CUA_DRIVER_EXECUTABLE:-$(existing_plist_value PAI_CUA_DRIVER_EXECUTABLE)}
cua_driver_executable=${cua_driver_executable:-"$HOME/.local/bin/cua-driver"}
cua_driver_socket=${PAI_CUA_DRIVER_SOCKET:-$(existing_plist_value PAI_CUA_DRIVER_SOCKET)}
cua_driver_socket=${cua_driver_socket:-"$HOME/Library/Caches/cua-driver/cua-driver.sock"}
cua_driver_mode=${PAI_CUA_DRIVER_MODE:-$(existing_plist_value PAI_CUA_DRIVER_MODE)}
cua_driver_mode=${cua_driver_mode:-mcp}
cua_driver_version=${PAI_CUA_DRIVER_VERSION:-$(existing_plist_value PAI_CUA_DRIVER_VERSION)}
refresh_source=${PAI_WORKER_REFRESH_SOURCE:-true}
for value in "$origin" "$data_directory" "$worker_executable" "$log_directory" "$repository" "$source_ref" "$node_version" "$omlx_enabled" "$omlx_api_key_file" "$lmstudio_enabled" "$ollama_enabled" "$opencode_enabled" "$cua_enabled" "$cua_driver_executable" "$cua_driver_socket" "$cua_driver_mode" "$cua_driver_version" "$refresh_source"; do
  [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || die "arguments must not contain newlines"
done
[[ "$omlx_enabled" == "true" || "$omlx_enabled" == "false" ]] || die "PAI_OMLX_ENABLED must be true or false"
[[ "$lmstudio_enabled" == "true" || "$lmstudio_enabled" == "false" ]] || die "PAI_LMSTUDIO_ENABLED must be true or false"
[[ "$ollama_enabled" == "true" || "$ollama_enabled" == "false" ]] || die "PAI_OLLAMA_ENABLED must be true or false"
[[ -z "$opencode_enabled" || "$opencode_enabled" == "true" || "$opencode_enabled" == "false" ]] || die "PAI_OPENCODE_ENABLED must be true or false"
[[ "$cua_enabled" == "true" || "$cua_enabled" == "false" ]] || die "PAI_CUA_ENABLED must be true or false"
[[ "$cua_driver_mode" == "mcp" || "$cua_driver_mode" == "cli" ]] || die "PAI_CUA_DRIVER_MODE must be mcp or cli"
if [[ "$cua_enabled" == "true" ]]; then
  [[ "$cua_driver_executable" == /* ]] || die "PAI_CUA_DRIVER_EXECUTABLE must be an absolute path when CUA is enabled"
  [[ -z "$cua_driver_version" || "$cua_driver_version" =~ ^[A-Za-z0-9._-]+$ ]] || die "PAI_CUA_DRIVER_VERSION contains unsupported characters"
  if [[ "$cua_driver_mode" == "mcp" ]]; then
    [[ "$cua_driver_socket" == /* ]] || die "PAI_CUA_DRIVER_SOCKET must be an absolute path in MCP mode"
  fi
fi
[[ "$refresh_source" == "true" || "$refresh_source" == "false" ]] || die "PAI_WORKER_REFRESH_SOURCE must be true or false"
[[ "$data_directory" != "/" && "$data_directory" != "$HOME" ]] || die "data directory must be a dedicated Worker directory"

# The download wrapper may pass the one-time invite in the process environment.
# Move it immediately to a private data file; it is never written into a launcher.
invite_provided=0
store_invite() {
  local staged
  staged=$(umask 077; mktemp "$data_directory/.install-invite.XXXXXX") || die "could not stage the install invite privately"
  local destination="$data_directory/install-invite"
  (umask 077; cat > "$staged")
  chmod 600 "$staged"
  [[ ! -L "$destination" && ! -d "$destination" ]] || { rm -f -- "$staged"; die "install invite destination is not a regular file"; }
  mv -f -- "$staged" "$destination"
}
if [[ -n "${PAI_WORKER_INSTALL_INVITE:-}" ]]; then
  invite_provided=1
  mkdir -p "$data_directory"
  printf '%s' "$PAI_WORKER_INSTALL_INVITE" | store_invite
  unset PAI_WORKER_INSTALL_INVITE
fi
if [[ -n "${PAI_WORKER_INSTALL_INVITE_FILE:-}" ]]; then
  invite_provided=1
  invite_input=$PAI_WORKER_INSTALL_INVITE_FILE
  [[ -f "$invite_input" && ! -L "$invite_input" ]] || die "install invite file is not a regular file"
  mkdir -p "$data_directory"
  cat -- "$invite_input" | store_invite
  rm -f -- "$invite_input"
  unset PAI_WORKER_INSTALL_INVITE_FILE
fi

script_path=${BASH_SOURCE[0]:-}
script_directory=""
local_source_root=""
if [[ -n "$script_path" ]]; then
  script_directory=$(cd -- "$(dirname -- "$script_path")" && pwd)
  local_source_root=$(cd -- "$script_directory/../.." && pwd)
fi
cached_source_root="$data_directory/source"
has_worker_source() {
  [[ -f "$1/package.json" && -f "$1/package-lock.json" && -f "$1/apps/worker/src/cli.ts" && -f "$1/packaging/macos/com.personal-ai.worker.plist" && -f "$1/packaging/macos/com.trycua.cua-driver.plist" ]]
}

tmp_directory=$(mktemp -d "${TMPDIR:-/tmp}/pai-worker-install.XXXXXX")
cleanup() { rm -rf "$tmp_directory"; }
trap cleanup EXIT

if [[ -n "$local_source_root" ]] && has_worker_source "$local_source_root"; then
  source_root=$local_source_root
elif has_worker_source "$cached_source_root" && [[ "$refresh_source" == "false" ]]; then
  source_root=$cached_source_root
else
  command -v curl >/dev/null 2>&1 || die "curl is required to bootstrap the Worker source"
  command -v tar >/dev/null 2>&1 || die "tar is required to bootstrap the Worker source"
  archive="$tmp_directory/source.tar.gz"
  archive_url="${repository%/}/archive/${source_ref}.tar.gz"
  echo "Downloading Worker source: $archive_url"
  curl --fail --location --silent --show-error --retry 3 "$archive_url" -o "$archive"
  archive_root=$(tar -tzf "$archive" | awk -F/ 'NF { print $1; exit }')
  [[ -n "$archive_root" ]] || die "downloaded Worker source archive is empty"
  [[ "$archive_root" =~ ^[A-Za-z0-9._-]+$ ]] || die "downloaded Worker source archive has an unsafe root"
  tar -xzf "$archive" -C "$tmp_directory"
  has_worker_source "$tmp_directory/$archive_root" || die "downloaded source does not contain a Worker checkout"
  source_root="$cached_source_root"
  mkdir -p "$data_directory"
  if [[ -e "$source_root" ]]; then rm -rf "$source_root"; fi
  mv "$tmp_directory/$archive_root" "$source_root"
fi

if [[ "$cua_enabled" == "true" ]]; then
  if [[ ! -x "$cua_driver_executable" ]]; then
    command -v curl >/dev/null 2>&1 || die "curl is required to install CUA Driver"
    cua_installer="$tmp_directory/cua-driver-install.sh"
    echo "Downloading the official CUA Driver installer"
    curl --fail --location --silent --show-error --retry 3 https://cua.ai/driver/install.sh -o "$cua_installer"
    if [[ -n "$cua_driver_version" ]]; then
      CUA_DRIVER_RS_VERSION="$cua_driver_version" /bin/bash "$cua_installer"
    else
      /bin/bash "$cua_installer"
    fi
  fi
  [[ -x "$cua_driver_executable" ]] || die "CUA Driver installer completed but executable was not found: $cua_driver_executable"
  driver_app_executable=/Applications/CuaDriver.app/Contents/MacOS/cua-driver
  [[ -x "$driver_app_executable" ]] || die "CuaDriver.app was not found at /Applications/CuaDriver.app; reinstall CUA Driver from the signed-in desktop account"
  driver_launch_agents="$HOME/Library/LaunchAgents"
  driver_plist="$driver_launch_agents/com.trycua.cua-driver.plist"
  driver_log_directory="$HOME/Library/Logs/CuaDriver"
  mkdir -p "$driver_launch_agents" "$driver_log_directory" "$(dirname -- "$cua_driver_socket")"
  sed \
    -e "s|REPLACE_CUA_DRIVER_APP_EXECUTABLE|$(escape_sed "$driver_app_executable")|g" \
    -e "s|REPLACE_CUA_DRIVER_SOCKET|$(escape_sed "$cua_driver_socket")|g" \
    -e "s|REPLACE_CUA_DRIVER_LOG_DIRECTORY|$(escape_sed "$driver_log_directory")|g" \
    "$source_root/packaging/macos/com.trycua.cua-driver.plist" > "$driver_plist"
  chmod 600 "$driver_plist"
  /usr/bin/plutil -lint "$driver_plist" >/dev/null
  uid=$(id -u)
  /bin/launchctl bootout "gui/$uid/com.trycua.cua-driver" >/dev/null 2>&1 || true
  /bin/launchctl bootstrap "gui/$uid" "$driver_plist" || die "launchctl could not bootstrap the CUA Driver LaunchAgent"
  /bin/launchctl kickstart -k "gui/$uid/com.trycua.cua-driver" || die "launchctl could not start CUA Driver"
  if ! "$cua_driver_executable" status >/dev/null 2>&1; then
    echo "warning: CUA Driver daemon is not ready yet; check ~/Library/Logs/CuaDriver and the macOS privacy permissions" >&2
  fi
  echo "CUA Driver installed and configured. macOS Accessibility and Screen Recording still require user approval in System Settings."
fi

node_version_ok() {
  local node_binary=$1
  "$node_binary" -e 'const [major, minor, patch] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && (minor > 19 || (minor === 19 && patch >= 0))) ? 0 : 1)' >/dev/null 2>&1
}

node_binary=${PAI_NODE_BINARY:-}
if [[ -z "$node_binary" ]]; then node_binary=$(command -v node 2>/dev/null || true); fi
install_node=0
if [[ -z "$node_binary" ]] || ! node_version_ok "$node_binary"; then
  install_node=1
else
  node_path_directory=$(dirname -- "$node_binary")
  export PATH="$node_path_directory:$PATH"
  command -v npm >/dev/null 2>&1 || install_node=1
fi
if (( install_node )); then
  command -v curl >/dev/null 2>&1 || die "curl is required to install Node.js"
  command -v tar >/dev/null 2>&1 || die "tar is required to install Node.js"
  command -v shasum >/dev/null 2>&1 || die "shasum is required to verify Node.js"
  case "$(uname -m)" in
    arm64) node_arch=arm64 ;;
    x86_64) node_arch=x64 ;;
    *) die "unsupported macOS architecture: $(uname -m)" ;;
  esac
  node_archive="node-v${node_version}-darwin-${node_arch}.tar.gz"
  node_base_url="https://nodejs.org/dist/v${node_version}"
  node_archive_path="$tmp_directory/$node_archive"
  node_checksums="$tmp_directory/SHASUMS256.txt"
  node_root="$data_directory/node-v${node_version}"
  mkdir -p "$data_directory"
  echo "Installing Node.js ${node_version} (${node_arch}) in the Worker data directory"
  curl --fail --location --silent --show-error --retry 3 "$node_base_url/$node_archive" -o "$node_archive_path"
  curl --fail --location --silent --show-error --retry 3 "$node_base_url/SHASUMS256.txt" -o "$node_checksums"
  node_expected_checksum=$(awk -v archive="$node_archive" '$2 == archive { print $1; exit }' "$node_checksums")
  [[ "$node_expected_checksum" =~ ^[0-9a-fA-F]{64}$ ]] || die "Node.js checksum is missing for $node_archive"
  printf '%s  %s\n' "$node_expected_checksum" "$node_archive_path" | shasum -a 256 -c -
  tar -xzf "$node_archive_path" -C "$tmp_directory"
  if [[ -e "$node_root" ]]; then rm -rf "$node_root"; fi
  mv "$tmp_directory/node-v${node_version}-darwin-${node_arch}" "$node_root"
  node_binary="$node_root/bin/node"
fi

node_version_ok "$node_binary" || die "Node.js ${node_binary} is older than the required 22.19.0"
node_bin_directory=$(dirname -- "$node_binary")
export PATH="$node_bin_directory:$PATH"
npm_binary=$(command -v npm 2>/dev/null || true)
[[ -n "$npm_binary" ]] || die "npm was not found beside Node.js"

echo "Installing Worker dependencies"
"$npm_binary" ci --prefix "$source_root"

if [[ $# -ge 3 ]]; then
  [[ -x "$worker_executable" ]] || die "worker executable is not executable: $worker_executable"
else
  mkdir -p "$(dirname -- "$worker_executable")"
  cat > "$worker_executable" <<EOF
#!/bin/sh
exec "$node_binary" --experimental-strip-types "$source_root/apps/worker/src/cli.ts" "\$@"
EOF
  chmod 700 "$worker_executable"
fi

template="$source_root/packaging/macos/com.personal-ai.worker.plist"
mkdir -p "$launch_agents" "$data_directory" "$log_directory"
sed \
  -e "s|REPLACE_WORKER_EXECUTABLE|$(escape_sed "$worker_executable")|g" \
  -e "s|REPLACE_ORIGIN|$(escape_sed "$origin")|g" \
  -e "s|REPLACE_DATA_DIRECTORY|$(escape_sed "$data_directory")|g" \
  -e "s|REPLACE_OMLX_ENABLED|$(escape_sed "$omlx_enabled")|g" \
  -e "s|REPLACE_OMLX_API_KEY_FILE|$(escape_sed "$omlx_api_key_file")|g" \
  -e "s|REPLACE_LMSTUDIO_ENABLED|$(escape_sed "$lmstudio_enabled")|g" \
  -e "s|REPLACE_OLLAMA_ENABLED|$(escape_sed "$ollama_enabled")|g" \
  -e "s|REPLACE_OPENCODE_ENABLED|$(escape_sed "$opencode_enabled")|g" \
  -e "s|REPLACE_CUA_ENABLED|$(escape_sed "$cua_enabled")|g" \
  -e "s|REPLACE_CUA_DRIVER_EXECUTABLE|$(escape_sed "$cua_driver_executable")|g" \
  -e "s|REPLACE_CUA_DRIVER_SOCKET|$(escape_sed "$cua_driver_socket")|g" \
  -e "s|REPLACE_CUA_DRIVER_MODE|$(escape_sed "$cua_driver_mode")|g" \
  -e "s|REPLACE_LOG_PATH|$(escape_sed "$log_directory")|g" \
  "$template" > "$plist_path"
if [[ -z "$opencode_enabled" ]]; then
  /usr/libexec/PlistBuddy -c 'Delete :EnvironmentVariables:PAI_OPENCODE_ENABLED' "$plist_path" >/dev/null 2>&1 || true
fi
chmod 600 "$plist_path"
/usr/bin/plutil -lint "$plist_path" >/dev/null

uid=$(id -u)
/bin/launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
bootstrapped=0
bootstrap_attempt=0
while (( bootstrap_attempt < 5 )); do
  bootstrap_attempt=$((bootstrap_attempt + 1))
  if /bin/launchctl bootstrap "gui/$uid" "$plist_path"; then
    bootstrapped=1
    break
  fi
  sleep 1
done
(( bootstrapped == 1 )) || die "launchctl could not bootstrap $label"
/bin/launchctl kickstart -k "gui/$uid/$label"

# Add a separate, capability-limited boot heartbeat. The system service runs as
# daemon and only reads a root-owned copy of its credential and runtime.
boot_config_tmp=$(mktemp "$data_directory/.boot-config.XXXXXX")
chmod 600 "$boot_config_tmp"
boot_configured=0
boot_attempt=0
boot_attempt_limit=1
if (( invite_provided == 1 )); then boot_attempt_limit=36; fi
while (( boot_attempt < boot_attempt_limit )); do
  boot_attempt=$((boot_attempt + 1))
  if "$node_binary" --experimental-strip-types "$source_root/apps/worker/src/cli.ts" boot-config \
    --output "$boot_config_tmp" --origin "$origin" --data-dir "$data_directory" 2>/dev/null; then
    boot_configured=1
    break
  fi
  if (( invite_provided == 1 )); then sleep 5; fi
done
boot_pending=0
if (( boot_configured != 1 )); then
  rm -f -- "$boot_config_tmp"
  if (( invite_provided == 0 )); then
    boot_pending=1
    echo "Worker desktop installation succeeded. Enrollment is pending; approve it at $origin/workers, then rerun this installer to add the pre-login heartbeat."
  else
    die "the paired Worker did not produce boot-presence credentials; check its log and download a fresh installer if the invite expired"
  fi
fi
if (( boot_pending == 0 )); then
[[ -f "$source_root/packaging/shared/worker-boot-presence.mjs" ]] || { rm -f -- "$boot_config_tmp"; die "boot-presence helper is missing from the Worker source"; }
command -v sudo >/dev/null 2>&1 || { rm -f -- "$boot_config_tmp"; die "sudo is required to install the pre-login heartbeat service"; }
echo "Administrator approval is required once to install the pre-login heartbeat service."
sudo -v || { rm -f -- "$boot_config_tmp"; die "administrator approval was not granted; the signed-in Worker remains installed"; }
boot_root="/Library/Application Support/PersonalAiWorker/Boot"
boot_logs="/Library/Logs/PersonalAiWorkerBoot"
boot_plist="/Library/LaunchDaemons/com.personal-ai.worker.boot-presence.plist"
sudo install -d -o root -g wheel -m 755 "$boot_root"
sudo install -d -o root -g wheel -m 755 "$boot_logs"
sudo install -o daemon -g daemon -m 640 /dev/null "$boot_logs/stdout.log"
sudo install -o daemon -g daemon -m 640 /dev/null "$boot_logs/stderr.log"
sudo install -o root -g wheel -m 555 "$node_binary" "$boot_root/node"
sudo install -o root -g wheel -m 444 "$source_root/packaging/shared/worker-boot-presence.mjs" "$boot_root/worker-boot-presence.mjs"
sudo install -o root -g daemon -m 640 "$boot_config_tmp" "$boot_root/boot-config.json"
rm -f -- "$boot_config_tmp"
boot_plist_tmp="$tmp_directory/com.personal-ai.worker.boot-presence.plist"
cat > "$boot_plist_tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.personal-ai.worker.boot-presence</string>
  <key>UserName</key><string>daemon</string>
  <key>ProgramArguments</key><array>
    <string>$boot_root/node</string><string>$boot_root/worker-boot-presence.mjs</string><string>$boot_root/boot-config.json</string>
  </array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>NetworkState</key><true/>
  <key>StandardOutPath</key><string>$boot_logs/stdout.log</string>
  <key>StandardErrorPath</key><string>$boot_logs/stderr.log</string>
</dict></plist>
EOF
/usr/bin/plutil -lint "$boot_plist_tmp" >/dev/null || die "generated boot-presence LaunchDaemon is invalid"
sudo install -o root -g wheel -m 644 "$boot_plist_tmp" "$boot_plist"
sudo /bin/launchctl bootout system/com.personal-ai.worker.boot-presence >/dev/null 2>&1 || true
sudo /bin/launchctl bootstrap system "$boot_plist" || die "could not load the pre-login heartbeat LaunchDaemon"
sudo /bin/launchctl kickstart -k system/com.personal-ai.worker.boot-presence || die "could not start the pre-login heartbeat service"
fi

echo "Worker installed and started: $label"
if (( boot_pending == 0 )); then echo "Pre-login heartbeat installed as the restricted daemon account. It cannot run tools or claim work."; fi
echo "Origin: $origin"
echo "Data: $data_directory"
echo "Logs: $log_directory"
if (( boot_pending == 0 )); then echo "Open $origin/workers to view this Worker."; fi
