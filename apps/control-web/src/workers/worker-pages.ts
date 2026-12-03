import React, { useCallback, useEffect, useState } from "react";
import { Card, Details, display, ErrorPanel, Loading, PageHeader, request, Status, time, type Item } from "../portal-ui.ts";

const h = React.createElement;

type Directory = { workers: Item[]; registrations: Item[]; canManage: boolean; registrationEnabled: boolean };
type Platform = "darwin" | "linux" | "win32";

function useWorkerDirectory(refreshVersion: number, pollIntervalMs: number) {
  const [data, setData] = useState<Directory | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(async () => {
    const workers = await request("/api/v2/workers");
    const registrations = workers.canManage ? await request("/api/v2/workers/registrations") : { items: [] };
    setData({
      workers: workers.items ?? [], registrations: registrations.items ?? [],
      canManage: workers.canManage === true, registrationEnabled: workers.registrationEnabled !== false,
    });
    setError(null);
  }, []);
  useEffect(() => { void load().catch(setError); }, [load, refreshVersion]);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void load().catch(setError); }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [load, pollIntervalMs]);
  return { data, error, load };
}

export function enrollmentPhase(registration: Item, worker?: Item): { label: string; detail: string; state: string } {
  const phase = registration.phase ?? registration.status;
  if (phase === "PENDING") return { label: "等待核准", detail: "管理者核准後，裝置會自動連線。", state: "PENDING" };
  if (phase === "EXPIRED") return { label: "註冊已過期", detail: "確認裝置上的 Worker 仍在運行。它會重送註冊。", state: "OFFLINE" };
  if (phase === "REJECTED") return { label: "註冊已拒絕", detail: "請確認主機名稱，等待裝置重新送出申請。", state: "OFFLINE" };
  if (!worker?.connection?.lastHeartbeatAt && !worker?.lastHeartbeatAt) {
    return { label: "已核准，等待首次心跳", detail: "確認裝置上的 Worker 服務已啟動，並能連到 Control Plane。", state: "PENDING" };
  }
  const state = worker.connection?.state ?? worker.status;
  if (state === "ONLINE") return { label: "已連線", detail: worker.dispatch?.reason ?? "裝置已回報心跳。", state: "ONLINE" };
  return { label: "裝置離線", detail: "Heartbeat 過期或已中斷；請檢查裝置服務和網路。", state: "OFFLINE" };
}

function EnrollmentList({ registrations, workers, canManage, onChange, showRecent = false }: {
  registrations: Item[]; workers: Item[]; canManage: boolean; onChange: () => Promise<void>; showRecent?: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  if (!canManage) return null;
  const visible = registrations.filter((item) => item.removable || showRecent).slice(0, 10);
  const change = async (path: string, id: string, method = "POST") => {
    setBusyId(id); setError(null);
    try { await request(path, { method }); await onChange(); }
    catch (reason) { setError(reason); }
    finally { setBusyId(null); }
  };
  return h("section", { className: "card pending" }, h("h2", null, "裝置註冊"),
    error ? h(ErrorPanel, { error }) : null,
    visible.length === 0 ? h("p", null, "目前沒有等待核准的裝置。") : null,
    visible.map((registration) => {
      const worker = workers.find((item) => item.id === registration.workerId);
      const phase = enrollmentPhase(registration, worker);
      const path = `/api/v2/workers/registrations/${encodeURIComponent(registration.id)}`;
      return h("article", { className: "registration", key: registration.id },
        h("div", null,
          h("strong", null, registration.name || registration.hostname || "新裝置"),
          h("small", { className: "registration-host" }, `${registration.hostname ?? "主機名稱待回報"} · ${registration.platform ?? "平台待回報"}`),
        ),
        h(Status, { value: phase.state, label: phase.label }), h("p", null, phase.detail),
        registration.status === "PENDING" && registration.expiresAt ? h("small", null, `註冊期限 ${time(registration.expiresAt)}`) : null,
        h("div", { className: "actions" },
          registration.status === "PENDING" ? h("button", { type: "button", disabled: busyId !== null, onClick: () => void change(`${path}/approve`, registration.id) }, "核准") : null,
          registration.removable ? h("button", { className: "danger", type: "button", disabled: busyId !== null, onClick: () => {
            if (window.confirm("清除此裝置的註冊記錄？")) void change(path, registration.id, "DELETE");
          } }, "清除") : null,
          worker ? h("a", { href: `/workers/${encodeURIComponent(worker.id)}` }, "查看裝置") : null,
        ),
      );
    }),
  );
}

export function workerInstallCommand(platform: Platform, origin: string, configuredRef?: string): string {
  const entry = new URL(origin);
  if (!["https:", "http:"].includes(entry.protocol) || !/^[A-Za-z0-9.:[\]-]+$/.test(entry.hostname) || entry.username || entry.password) throw new Error("INVALID_WORKER_ORIGIN");
  const workerRef = configuredRef && /^[0-9a-f]{40}$/i.test(configuredRef) ? configuredRef : "main";
  const installer = `https://raw.githubusercontent.com/cuweiwei/PersonalAiControlPlane/${workerRef}/packaging`;
  if (platform === "win32") {
    return `$installer = Join-Path ([IO.Path]::GetTempPath()) ('pai-worker-' + [guid]::NewGuid() + '.ps1'); try { Invoke-WebRequest -ErrorAction Stop -UseBasicParsing '${installer}/windows/install-worker.ps1' -OutFile $installer; & $installer -Origin '${entry.origin}' -SourceRef '${workerRef}' } finally { Remove-Item -LiteralPath $installer -ErrorAction SilentlyContinue }`;
  }
  const script = String.raw`file=$(mktemp) && trap "rm -f -- \"$file\"" EXIT && curl -fsSL "$1" -o "$file" && PAI_WORKER_REF="$2" bash "$file" "$3"`;
  return `bash -c '${script}' _ '${installer}/${platform === "darwin" ? "macos" : "linux"}/install-worker.sh' '${workerRef}' '${entry.origin}'`;
}

function dispatchLabel(worker: Item): string {
  if (!worker.enabled) return "已停用";
  if (worker.connection?.state !== "ONLINE") return worker.bootPresence?.state === "ONLINE" ? "已開機，等待 Worker 連線" : "離線";
  const state = worker.dispatch?.state ?? worker.drainState;
  if (["DRAINING", "DRAINED"].includes(state)) return "暫停接案";
  if ((worker.activity?.activeAttempts ?? worker.runningTasks ?? 0) >= (worker.activity?.maxConcurrency ?? worker.maxConcurrency ?? 1)) return "忙碌";
  return state === "READY" ? "可接工作" : "需設定";
}

export function bootPresenceLabel(value: Item | undefined): string {
  if (!value) return "尚無開機回報";
  const state = value.state === "ONLINE" ? "開機回報在線" : value.state === "STALE" ? "開機回報已過期" : "尚無開機回報";
  return value.lastSeenAt ? `${state} · ${time(value.lastSeenAt)}` : state;
}

async function downloadOwnerInstaller(platform: Exclude<Platform, "linux">): Promise<void> {
  const response = await fetch("/api/v2/workers/installers", { method: "POST", headers: { accept: "application/octet-stream", "content-type": "application/json" }, body: JSON.stringify({ platform }) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as Item;
    throw new Error(display(body.error?.message ?? body.error?.code ?? `HTTP ${response.status}`));
  }
  const blob = await response.blob();
  const fallback = platform === "darwin" ? "install-worker-macos.zip" : "install-worker.cmd";
  const filename = /filename="([^"]+)"/i.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? fallback;
  const url = URL.createObjectURL(blob); const link = document.createElement("a");
  link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
}

export function Workers({ refreshVersion }: { refreshVersion: number }) {
  const { data, error, load } = useWorkerDirectory(refreshVersion, 15_000);
  const [actionError, setActionError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  if (!data) return error ? h(ErrorPanel, { error }) : h(Loading);
  const run = async (path: string, method = "POST", body?: unknown) => {
    setActionError(null);
    try {
      await request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      await load();
    } catch (reason) { setActionError(reason); }
  };
  const workers = data.workers.filter((item: Item) => {
    const needle = search.trim().toLowerCase();
    const matches = !needle || [item.name, item.hostname, item.id, item.platform].some((value) => String(value ?? "").toLowerCase().includes(needle));
    const state = item.connection?.state;
    return matches && (filter === "all" || (filter === "online" && state === "ONLINE") || (filter === "attention" && ["STALE", "NO_HEARTBEAT"].includes(state)) || (filter === "drained" && ["DRAINING", "DRAINED"].includes(item.dispatch?.state)));
  });
  const allWorkers = data.workers as Item[];
  const pending = data.registrations.filter((item: Item) => item.status === "PENDING");
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "WORKER DIRECTORY", title: "執行裝置", description: `${allWorkers.length} 台已註冊 · ${allWorkers.filter((item) => item.connection?.state === "ONLINE").length} 台運作中`, action: h("a", { className: "button-link", href: "/workers/new" }, "＋ 新增裝置") }),
    h("div", { className: "metric-grid" }, h(Card, { title: "Online", value: allWorkers.filter((item) => item.connection?.state === "ONLINE").length }), h(Card, { title: "Needs attention", value: allWorkers.filter((item) => ["STALE", "NO_HEARTBEAT"].includes(item.connection?.state)).length }), h(Card, { title: "Drained", value: allWorkers.filter((item) => ["DRAINING", "DRAINED"].includes(item.dispatch?.state)).length }), h(Card, { title: "Pending enrollment", value: pending.length })),
    actionError || error ? h(ErrorPanel, { error: actionError ?? error }) : null,
    data.registrationEnabled === false ? h("p", { className: "notice" }, "目前已關閉新 Worker 註冊。") : null,
    h("div", { className: "worker-toolbar" }, h("input", { value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value), placeholder: "搜尋名稱、主機或 Worker ID", "aria-label": "搜尋 Worker" }), h("select", { value: filter, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setFilter(event.target.value), "aria-label": "Worker 篩選" }, h("option", { value: "all" }, "全部"), h("option", { value: "online" }, "Online"), h("option", { value: "attention" }, "Needs attention"), h("option", { value: "drained" }, "Drained"))),
    h(EnrollmentList, { registrations: data.registrations, workers: allWorkers, canManage: data.canManage, onChange: load }),
    h("div", { className: "card-grid" }, workers.map((item: Item) => h("article", { className: "card", key: item.id },
      h("div", { className: "card-title-row" }, h("h2", null, h("a", { href: `/workers/${item.id}` }, item.name)), h(Status, { value: item.connection?.state ?? item.status })),
      h("p", null, `${item.platform} · ${item.hostname ?? "—"} · ${item.connection?.reason ?? (item.heartbeatAgeSeconds === null ? "尚無 heartbeat" : `heartbeat ${item.heartbeatAgeSeconds}s ago`)}`),
      h("p", { className: "boot-presence" }, bootPresenceLabel(item.bootPresence)),
      h("p", null, `${dispatchLabel(item)}${item.dispatch?.reason ? ` · ${item.dispatch.reason}` : ""}`),
      item.readiness ? h("details", { className: "worker-readiness" }, h("summary", null, `Readiness · ${display(item.readiness.state ?? item.readiness)}`), h("p", null, item.readiness.reason ?? item.readiness.message ?? "目前沒有額外的 readiness 說明。")) : null,
      h("p", null, `活動 ${item.activity?.activeAttempts ?? item.runningTasks ?? 0}/${item.activity?.maxConcurrency ?? item.maxConcurrency ?? 1} · capability ${(item.capabilities ?? []).map((capability: Item) => capability.capability).join(", ") || "—"}`),
      h("p", null, `Models: ${(item.models ?? []).map((model: Item) => model.model).join(", ") || "—"}`),
      data.canManage ? h("div", { className: "actions" }, item.enabled ? h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/disable`) }, "停用") : h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/enable`) }, "啟用"), item.drain ? h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/resume`) }, "恢復接案") : h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/drain`) }, "暫停接案"), h("button", { type: "button", disabled: !item.availableActions?.wake, title: item.availableActions?.wakeReason ?? undefined }, "喚醒"), h("button", { type: "button", onClick: () => { const name = window.prompt("Worker 顯示名稱", item.name); if (name) void run(`/api/v2/workers/${item.id}`, "PATCH", { name }); } }, "重新命名"), h("button", { className: "danger", type: "button", disabled: item.availableActions?.remove === false, title: item.availableActions?.remove === false ? "仍有活動中的工作" : undefined, onClick: () => window.confirm("永久移除 Worker 並撤銷 credential？") && void run(`/api/v2/workers/${item.id}`, "DELETE") }, "移除")) : null,
    )))
  );
}

export function WorkerDetail({ id, refreshVersion }: { id: string; refreshVersion: number }) {
  const [item, setItem] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () => request(`/api/v2/workers/${encodeURIComponent(id)}`).then(setItem).catch(setError);
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(timer);
  }, [id, refreshVersion]);
  if (!item) return error ? h(ErrorPanel, { error }) : h(Loading);
  const canManage = item.canManage === true;
  const run = async (path: string) => { setBusy(true); setError(null); try { await request(path, { method: "POST" }); setItem(await request(`/api/v2/workers/${encodeURIComponent(id)}`)); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const savePreferences = async (mode: string) => { setBusy(true); setError(null); try { const version = Number(item.preferences?.version ?? 0); await request(`/api/v2/workers/${encodeURIComponent(id)}/preferences`, { method: "PATCH", headers: { "if-match": `worker-preferences-${version}`, "idempotency-key": `ui-preferences-${id}-${Date.now()}` }, body: JSON.stringify({ mode }) }); setItem(await request(`/api/v2/workers/${encodeURIComponent(id)}`)); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const openCode = (item.capabilities ?? []).find((capability: Item) => capability.capability === "opencode");
  const agents: Item[] = openCode?.descriptor?.properties?.agents ?? [];
  const capabilityRows = (item.capabilities ?? []).map((capability: Item) => h("tr", { key: capability.id },
    h("td", null, capability.capability),
    h("td", null, capability.runtime ?? "—"),
    h("td", null, capability.grantStatus),
    h("td", null, h(Status, { value: capability.status })),
    h("td", null, h("code", null, capability.descriptorHash ?? "—")),
    h("td", null, canManage && ["DISCOVERED", "REQUIRES_REVIEW", "REVOKED"].includes(String(capability.grantStatus)) ? h("button", { type: "button", disabled: busy || capability.status === "UNAVAILABLE", onClick: () => void run(`/api/v2/workers/${id}/capabilities/${capability.id}/grant`) }, "啟用能力") : canManage && capability.grantStatus === "GRANTED" ? h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/capabilities/${capability.id}/revoke`) }, "撤銷能力") : h("span", null, "—"))));
  const capabilityTable = (item.capabilities ?? []).length === 0 ? h("p", null, "尚未回報 capability") : h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Capability", "Runtime", "Grant", "Health", "Descriptor", "Action"].map((header) => h("th", { key: header }, header)))),
    h("tbody", null, capabilityRows)));
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "WORKER DETAIL", title: item.name, description: `${item.platform} · ${item.hostname ?? "—"} · ${item.id}`, action: h(Status, { value: item.connection?.state ?? item.status }) }),
    error ? h(ErrorPanel, { error }) : null,
    h("div", { className: "detail-grid" }, h("section", { className: "card" }, h("h2", null, "Connection"), h(Details, { item: item.connection })), h("section", { className: "card" }, h("h2", null, "Boot presence"), h(Details, { item: item.bootPresence ?? { state: "NOT_SEEN", lastSeenAt: null } }), h("p", null, "開機回報只表示 PA 可達，不能接工作。睡眠、網路尚未就緒，以及 macOS FileVault 解鎖前仍受作業系統限制。登入後的 Worker 心跳才會更新工具狀態並參與派工。")), h("section", { className: "card" }, h("h2", null, "Dispatch / Activity"), h(Details, { item: { ...item.dispatch, ...item.activity } })), h("section", { className: "card" }, h("h2", null, "Credential / Diagnostics"), h(Details, { item: { ...item.credential, ...item.diagnostics } }))),
    h("section", { className: "card" }, h("h2", null, "Capabilities"), capabilityTable),
    h("section", { className: "card" }, h("h2", null, "接案設定"), h(Details, { item: item.preferences }), canManage ? h("div", { className: "actions" }, h("button", { type: "button", disabled: busy, onClick: () => void savePreferences("NORMAL") }, "正常接案"), h("button", { type: "button", disabled: busy, onClick: () => void savePreferences("IDLE_ONLY") }, "僅閒置時接案")) : null, h("p", null, "暫停接案不會中止已接受的工作。")),
    h("section", { className: "card" }, h("h2", null, "專案與模型"), h(Details, { item: { workspaces: item.workspaces, models: item.models } })),
    h("section", { className: "card" }, h("h2", null, "Providers"), h(Details, { item: { providers: item.providers } })),
    openCode ? h("section", { className: "card" },
      h("h2", null, "OpenCode agents"),
      agents.length ? h("ul", null, agents.map((agent) => h("li", { key: `${agent.workspaceId}:${agent.id}` },
        h("strong", null, agent.id), ` · ${agent.mode} · ${agent.workspaceId}`,
      ))) : h("p", null, "此裝置尚未回報 OpenCode agents。"),
    ) : null,
    canManage ? h("div", { className: "actions" }, item.drain ? h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/resume`) }, "恢復接案") : h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/drain`) }, "暫停接案")) : null,
    h("p", null, h("a", { href: "/workers" }, "← 回到 Workers")));
}

export function WorkerOnboarding({ refreshVersion }: { refreshVersion: number }) {
  const [platformChoice, setPlatformChoice] = useState<Platform>("darwin");
  const { data, error, load } = useWorkerDirectory(refreshVersion, 5_000);
  const [copyMessage, setCopyMessage] = useState("");
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const origin = typeof window === "undefined" ? "https://control-plane.example" : window.location.origin;
  const command = workerInstallCommand(platformChoice, origin, import.meta.env?.VITE_PAI_WORKER_REF);
  const linuxCommand = workerInstallCommand("linux", origin, import.meta.env?.VITE_PAI_WORKER_REF);
  const copy = async () => {
    try { await navigator.clipboard.writeText(command); setCopyMessage("已複製安裝指令"); }
    catch { setCopyMessage("無法使用剪貼簿，請手動複製指令。"); }
  };
  if (!data) return error ? h(ErrorPanel, { error }) : h(Loading);
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "ADD A WORKER", title: "新增裝置", description: "下載 macOS 或 Windows 一鍵安裝檔，在目標裝置開啟即可完成擁有者配對。重裝會沿用既有裝置身份。" }),
    error || downloadError ? h(ErrorPanel, { error: downloadError ?? error }) : null,
    data.registrationEnabled === false ? h("p", { className: "notice" }, "目前已關閉新 Worker 註冊；安裝命令暫不可用。") : null,
    h("section", { className: "card installer-card" }, h("div", { className: "worker-toolbar" }, h("label", null, "作業系統", h("select", { value: platformChoice, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setPlatformChoice(event.target.value as Platform) }, h("option", { value: "darwin" }, "macOS"), h("option", { value: "win32" }, "Windows"), h("option", { value: "linux" }, "Linux")))), h("p", null, "擁有者下載即授權一台新裝置配對。安裝檔限用一次並於 15 分鐘後失效；請只在目標裝置開啟。安裝檔包含短效配對邀請。"), platformChoice !== "linux" ? h("button", { type: "button", disabled: downloadBusy || data.registrationEnabled === false || !data.canManage, onClick: () => { setDownloadBusy(true); setDownloadError(null); void downloadOwnerInstaller(platformChoice).catch(setDownloadError).finally(() => setDownloadBusy(false)); } }, downloadBusy ? "正在建立安裝檔…" : `下載 ${platformChoice === "darwin" ? "macOS ZIP (.command)" : ".cmd"} 安裝檔`) : null, !data.canManage ? h("p", { className: "notice" }, "只有擁有者或具裝置管理權限的管理者可以建立一鍵配對安裝檔。") : null, h("p", null, "macOS 解壓 ZIP 後開啟 install-worker.command；首次開啟可能顯示 Gatekeeper 安全提示。安裝開機回報需一次管理員授權。Windows 開機回報使用內建 LocalService。開機回報只表示 PA 可達，不能接工作。睡眠、網路未就緒，以及 macOS FileVault 解鎖前仍受作業系統限制。"), h("p", null, "登入後的 Worker 才會回報工具可用狀態並參與派工。Coding agent 和 Computer Use 等能力仍須由擁有者在裝置頁明確啟用。"), h("details", null, h("summary", null, "Linux 與舊版安裝命令"), h("p", null, "Linux 暫保留命令安裝和既有手動核准流程。"), h("div", { className: "command-box" }, h("pre", null, linuxCommand), h("button", { type: "button", disabled: data.registrationEnabled === false, onClick: () => { void navigator.clipboard.writeText(linuxCommand).then(() => setCopyMessage("已複製 Linux 安裝命令")).catch(() => setCopyMessage("無法使用剪貼簿，請手動複製指令。")); } }, "複製 Linux 命令"))), h("p", null, "安裝後，此頁面會顯示開機回報與登入後 Worker 連線狀態。")),
    copyMessage ? h("p", { role: "status" }, copyMessage) : null,
    data.canManage ? h(EnrollmentList, { registrations: data.registrations, workers: data.workers, canManage: true, onChange: load, showRecent: true })
      : h("p", { className: "notice" }, "安裝後請由管理者核准這台裝置。"),
    h("p", null, h("a", { href: "/workers" }, "← 回到 Workers")));
}
