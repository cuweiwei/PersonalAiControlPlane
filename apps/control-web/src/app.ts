import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AttentionPage } from "./attention/attention-page.ts";
import { OfficePage } from "./office/office-page.ts";

type Item = Record<string, any>;
const h = React.createElement;
const primaryNav = [["/", "總覽"], ["/tasks", "任務"], ["/attention", "待處理"], ["/workers", "執行裝置"]] as const;
const moreNav = [
  ["/office", "Virtual Office"], ["/missions", "Missions"], ["/skills", "工作技能"],
  ["/goals", "長期目標"], ["/routines", "例行工作"],
  ["/computers", "Computer Use"], ["/models", "模型"], ["/systems", "系統"], ["/settings", "設定"],
] as const;
const statusLabels: Record<string, string> = { QUEUED: "等待執行", ASSIGNED: "已派送", RUNNING: "執行中", STARTED: "執行中", ADMITTED: "已接案", NOT_STARTED: "尚未執行", APPLIED: "已套用", SUCCEEDED: "已完成", FAILED: "失敗", CANCELLED: "已取消", ONLINE: "線上", OFFLINE: "離線", DISABLED: "已停用", READY: "可用", HEALTHY: "健康", UNAVAILABLE: "目前無法使用", DEGRADED: "降級", UNKNOWN: "未知", OBSERVED: "已觀測", TERMINAL_CONFIRMED: "終態已確認", STOP_RECONCILIATION: "等待停機對帳", RECONCILIATION_REQUIRED: "需要對帳", NONE_CONFIRMED: "無副作用已確認", RELEASED: "已釋放", RELEASING: "釋放中", RESERVED: "已預留", HELD: "資源占用中", LOADED: "已載入", AVAILABLE: "可取得", PARTIAL: "部分可取得", PENDING: "等待中", RETRY_WAIT: "等待重試", IN_FLIGHT: "投遞中", DELIVERED: "已交付", ATTENTION: "需要處理" };

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function time(value: unknown): string {
  return value ? new Date(String(value)).toLocaleString("zh-TW") : "—";
}

function statusClass(value: unknown): string {
  const normalized = display(value).toLowerCase();
  if (["healthy", "online", "succeeded", "ready", "ok"].includes(normalized)) return "good";
  if (["offline", "failed", "cancelled", "disabled", "degraded"].includes(normalized)) return "bad";
  return "warn";
}

function Status({ value }: { value: unknown }) {
  const raw = display(value); return h("span", { className: `status-pill ${statusClass(value)}`, title: raw }, statusLabels[raw] ?? "未知狀態");
}

async function request(path: string, init: RequestInit = {}): Promise<Item> {
  const response = await fetch(path, {
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => ({})) as Item;
  if (!response.ok) {
    const error = new Error(display(body.error?.message ?? body.error?.code ?? `HTTP ${response.status}`)) as Error & { status: number; code?: string; requestId?: string };
    error.status = response.status; error.code = body.error?.code; error.requestId = body.requestId ?? response.headers.get("x-request-id") ?? undefined;
    throw error;
  }
  return body;
}

function useRefresh(): [number, () => void] {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  return [version, refresh];
}

function Layout({ children, path, refresh }: { children: React.ReactNode; path: string; refresh(): void }) {
  const [live, setLive] = useState(true);
  useEffect(() => {
    const source = new EventSource("/api/v2/events");
    let timer: number | undefined; let lastRead = 0; let invalidated = false;
    const pathname = path;
    const schedule = () => { invalidated = true; if (timer !== undefined) return; timer = window.setTimeout(() => {
      timer = undefined; const delay = Math.max(0, 1000 - (Date.now() - lastRead));
      if (delay) { timer = window.setTimeout(() => { timer = undefined; if (invalidated && document.visibilityState === "visible") { invalidated = false; lastRead = Date.now(); refresh(); } }, delay); return; }
      if (invalidated && document.visibilityState === "visible") { invalidated = false; lastRead = Date.now(); refresh(); }
    }, 500); };
    source.onmessage = (event) => { let data: Item = {}; try { data = JSON.parse(event.data); } catch { return; }
      const isTaskDetail = /^\/tasks\/[^/]+/.test(pathname); const relevant = isTaskDetail ? data.type === "task.updated" && data.taskId === decodeURIComponent(pathname.split("/")[2] ?? "") : pathname === "/tasks" ? data.type === "task.updated" : pathname === "/" ? ["task.updated", "system.updated"].includes(data.type) : true;
      if (relevant) schedule();
    };
    source.onopen = () => { setLive(true); lastRead = Date.now(); refresh(); };
    source.onerror = () => setLive(false);
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { source.close(); if (timer !== undefined) window.clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh, path]);
  return h(
    React.Fragment,
    null,
    h(
      "header",
      { className: "portal-header" },
      h("a", { className: "brand-link", href: "/" },
        h("span", { className: "brand-mark", "aria-hidden": true }, "P"),
        h("span", null, h("strong", null, "PERSONAL AI"), h("small", null, "CONTROL PLANE v2"))),
      h("nav", { className: "primary-nav", "aria-label": "主要導覽" },
        primaryNav.map(([href, label]) => h("a", { key: href, href, "aria-current": path === href || (href !== "/" && path.startsWith(href)) ? "page" : undefined }, label)),
        h("details", { className: "more-nav", open: moreNav.some(([href]) => path === href || path.startsWith(`${href}/`)) || undefined },
          h("summary", { "aria-current": moreNav.some(([href]) => path === href || path.startsWith(`${href}/`)) ? "page" : undefined }, "更多"),
          h("div", { className: "more-nav-menu" }, moreNav.map(([href, label]) => h("a", { key: href, href, "aria-current": path === href || path.startsWith(`${href}/`) ? "page" : undefined }, label))))),
      h("div", { className: "portal-connection", role: "status" }, h("i", { "aria-hidden": true }), h("span", null, live ? "即時更新" : "即時更新已中斷"), h("small", null, "v2")),
    ),
    h("main", null, children),
    h("footer", null, "Hermes thinks · ContextHub remembers · Control Plane coordinates · Workers execute"),
  );
}

function Card({ title, value, detail }: { title: string; value: unknown; detail?: string }) {
  return h("article", { className: "metric-card" }, h("span", null, title), h("strong", null, display(value)), detail ? h("small", null, detail) : null);
}

function Loading() { return h("p", { className: "notice loading", role: "status" }, "同步 Control Plane 狀態…"); }
function ErrorPanel({ error }: { error: unknown }) { return h("p", { className: "notice error", role: "alert" }, error instanceof Error ? error.message : "讀取失敗"); }
function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: string; description?: string; action?: React.ReactNode }) {
  return h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, eyebrow), h("h1", null, title), description ? h("p", null, description) : null), action ?? null);
}

function Details({ item }: { item: Item }) {
  return h("dl", null, Object.entries(item).filter(([, value]) => value !== undefined).flatMap(([key, value]) => [
    h("dt", { key: `${key}-label` }, key),
    h("dd", { key }, display(value)),
  ]));
}

function Home({ refreshVersion }: { refreshVersion: number }) {
  const [data, setData] = useState<Item | null>(null);
  const [error, setError] = useState<unknown>(null); const [lastReadAt, setLastReadAt] = useState("");
  const activeRead = useRef<{ id: number; controller: AbortController; promise: Promise<Item> } | null>(null); const nextReadId = useRef(0); const queuedRead = useRef(false);
  const load = useCallback((background = false): Promise<Item> => {
    if (activeRead.current) { if (background) { queuedRead.current = true; return activeRead.current.promise; } activeRead.current.controller.abort(); }
    const controller = new AbortController(); const readId = ++nextReadId.current;
    const promise = request("/api/v2/dashboard", { signal: controller.signal }).then((value) => { if (activeRead.current?.id === readId) { setData(value); setLastReadAt(new Date().toISOString()); setError(null); } return value; }).catch((reason) => { if (!controller.signal.aborted && activeRead.current?.id === readId) setError(reason); throw reason; }).finally(() => { if (activeRead.current?.id === readId) { activeRead.current = null; if (queuedRead.current) { queuedRead.current = false; queueMicrotask(() => void load(true).catch(() => {})); } } });
    activeRead.current = { id: readId, controller, promise }; return promise;
  }, []);
  useEffect(() => { void load(true).catch(() => {}); }, [refreshVersion, load]);
  useEffect(() => () => { queuedRead.current = false; activeRead.current?.controller.abort(); activeRead.current = null; nextReadId.current++; }, []);
  if (!data) return error ? h(React.Fragment, null, h(ErrorPanel, { error }), h("button", { type: "button", onClick: () => void load(false).catch(() => {}) }, "重新載入")) : h(Loading);
  const systems = data.systems?.items ?? []; const recent = data.recentTasks?.items ?? []; const latest = data.latestResults?.items ?? [];
  const overview = data.workOverview;
  const active = overview?.active?.items ?? recent.filter((task: Item) => ["QUEUED", "ASSIGNED", "RUNNING"].includes(task.status)).slice(0, 5);
  const stalled = overview?.stalled?.items ?? [];
  const results = overview?.recentResults?.items ?? latest.filter((task: Item) => task.status === "SUCCEEDED").slice(0, 5);
  const completed = overview?.completedLast24h ?? "暫無資料";
  const taskUrl = (statuses?: string, sort?: string) => { const params = new URLSearchParams(); if (statuses) params.set("status", statuses); if (sort) params.set("sort", sort); return `/tasks${params.size ? `?${params}` : ""}`; };
  return h(React.Fragment, null,
    error ? h("p", { className: "notice error", role: "alert" }, `目前顯示上次工作總覽資料：${(error as Error).message} · 最後觀察 ${time(overview?.observedAt ?? data.recentTasks?.observedAt ?? lastReadAt)}`, h("button", { type: "button", onClick: () => void load(false).catch(() => {}) }, "重新載入")) : null,
    h("section", { className: "portal-hero" },
      h("div", { className: "hero-copy" }, h("span", { className: "hero-monogram", "aria-hidden": true }, "P"), h("div", null,
        h("p", { className: "eyebrow" }, "WORKSPACE OVERVIEW / V2"),
        h("h1", null, "工作總覽"),
        h("p", null, "從 Hermes 交辦工作，並查看 ContextHub 記憶整合與執行狀態。"))),
      h("div", { className: "hero-actions" }, h("a", { className: "button-link", href: systems.find((item: Item) => item.id === "hermes")?.entryUrl ?? "/systems", target: systems.find((item: Item) => item.id === "hermes")?.entryUrl ? "_blank" : undefined, rel: "noreferrer" }, "開啟 Hermes →"), h("a", { className: "button-link secondary", href: systems.find((item: Item) => item.id === "contexthub")?.entryUrl ?? "/systems" }, "開啟 ContextHub →"))),
    h("section", { className: "metric-grid" },
      h(Card, { title: "Hermes", value: systems.find((item: Item) => item.id === "hermes")?.status ?? "UNKNOWN", detail: "服務健康" }),
      h(Card, { title: "ContextHub", value: systems.find((item: Item) => item.id === "contexthub")?.memoryIntegrationConfigured === true ? "已設定" : systems.find((item: Item) => item.id === "contexthub")?.memoryIntegrationConfigured === false ? "未設定" : systems.find((item: Item) => item.id === "contexthub")?.status ?? "UNKNOWN", detail: "Hermes 記憶整合" }),
      h(Card, { title: "進行中工作", value: overview?.active?.total ?? "暫無資料", detail: overview ? "等待、已派送與執行中" : "舊版快照僅能列出部分項目" }),
      h(Card, { title: "最近 24 小時完成", value: completed ?? "暫無資料", detail: "依完成時間計算" })),
    h("section", { className: "workspace-grid" },
      h("article", { className: "card workspace-team" },
        h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, "YOUR TEAM"), h("h2", null, "工作室裡的夥伴")), h("a", { className: "button-link secondary", href: "/office" }, "看 Office →")),
        systems.map((item: Item) => h("div", { className: "evidence-row", key: item.id }, h("span", { className: "avatar-mark" }, String(item.name ?? item.id).slice(0, 1)), h("div", { className: "grow" }, item.entryUrl ? h("a", { href: item.entryUrl, target: "_blank", rel: "noreferrer" }, h("strong", null, item.name ?? item.id)) : h("strong", null, item.name ?? item.id), h("small", null, `${display(item.type)} · ${time(item.checkedAt)}`)), h(Status, { value: item.status }))),
        h("div", { className: "subsection-heading" }, h("h3", null, "進行中工作"), h("a", { href: taskUrl("QUEUED,ASSIGNED,RUNNING") }, "查看進行中任務 →")),
        active.length ? active.map((task: Item) => h("div", { className: "evidence-row compact", key: task.id }, h("div", { className: "grow" }, h("a", { href: `/tasks/${encodeURIComponent(task.id)}` }, task.title), h("small", null, `最後更新 ${time(task.updatedAt)}`)), h(Status, { value: task.status }))) : h("p", { className: "empty-copy" }, "目前沒有進行中的工作。"),
        h("a", { className: "button-link secondary", href: taskUrl("QUEUED,ASSIGNED,RUNNING") }, "查看進行中工作 →"),
        h("div", { className: "subsection-heading" }, h("h3", null, "派工受阻超過 24 小時"), h("a", { href: taskUrl("QUEUED") }, "查看等待執行的任務 →")),
        stalled.length ? stalled.map((task: Item) => h("div", { className: "evidence-row compact", key: task.id }, h("div", { className: "grow" }, h("a", { href: `/tasks/${encodeURIComponent(task.id)}` }, task.title), h("small", null, `${task.primaryReason} · 受阻自 ${time(task.blockedSince)}`)), h(Status, { value: "QUEUED" }))) : h("p", { className: "empty-copy" }, overview ? "目前沒有符合條件的派工受阻工作。" : "舊版快照沒有足夠的受阻證據。")),
      h("aside", { className: "card attention-panel" },
        h("p", { className: "eyebrow" }, "NEEDS YOUR ATTENTION"), h("h2", null, "待處理中心"), h("p", null, "查看 Agent Work service 持久化的待處理項目。"),
        null,
        h("a", { className: "button-link secondary full-action", href: "/attention" }, "查看待處理 →"),
        h("div", { className: "subsection-heading result-heading" }, h("h3", null, "最近成果"), h("a", { href: taskUrl("SUCCEEDED", "finished_desc") }, "查看已完成任務 →")),
        results.length ? results.slice(0, 5).map((item: Item) => h("div", { className: "result-row", key: item.id }, h("strong", null, h("a", { href: `/tasks/${encodeURIComponent(item.id)}#results` }, item.title)), h("small", null, `完成於 ${time(item.finishedAt)}`), h("a", { href: `/tasks/${encodeURIComponent(item.id)}#results` }, "查看成果 →"))) : h("p", { className: "empty-copy" }, "目前沒有已完成成果.")),
      ),
    h("section", { className: "activity-strip" }, h("span", { className: "activity-title" }, `資料更新 ${time(overview?.observedAt ?? data.recentTasks?.observedAt ?? lastReadAt)}`)),
  );
}

function TaskDetail({ id, refreshVersion }: { id: string; refreshVersion: number }) {
  const [item, setItem] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(""); const [selectedRun, setSelectedRun] = useState(""); const [uncertain, setUncertain] = useState<Item | null>(null);
  const [preview, setPreview] = useState<Item | null>(null); const [previewError, setPreviewError] = useState(""); const [failedArtifact, setFailedArtifact] = useState<string | null>(null); const previewController = useRef<AbortController | null>(null);
  const [lastReadAt, setLastReadAt] = useState(""); const activeRead = useRef<{ id: number; controller: AbortController; promise: Promise<Item> } | null>(null); const readIdRef = useRef(0); const queuedRead = useRef(false); const latestRevision = useRef(-1);
  const load = useCallback((background = false): Promise<Item> => {
    if (activeRead.current) { if (background) { queuedRead.current = true; return activeRead.current.promise; } activeRead.current.controller.abort(); }
    const controller = new AbortController(); const readId = ++readIdRef.current;
    const promise = request(`/api/v2/tasks/${encodeURIComponent(id)}`, { signal: controller.signal }).then((value) => { if (activeRead.current?.id === readId && Number(value.revision ?? 0) >= latestRevision.current) { latestRevision.current = Number(value.revision ?? 0); setItem(value); setLastReadAt(new Date().toISOString()); setError(null); } return value; }).catch((reason) => { if (!controller.signal.aborted && activeRead.current?.id === readId) setError(reason); throw reason; }).finally(() => { if (activeRead.current?.id === readId) { activeRead.current = null; if (queuedRead.current) { queuedRead.current = false; queueMicrotask(() => void load(true).catch(() => {})); } } });
    activeRead.current = { id: readId, controller, promise }; return promise;
  }, [id]);
  useEffect(() => { void load(true).catch(() => {}); }, [id, refreshVersion, load]);
  useEffect(() => () => { queuedRead.current = false; activeRead.current?.controller.abort(); activeRead.current = null; readIdRef.current++; }, []);
  useEffect(() => { if (window.location.hash === "#results") requestAnimationFrame(() => { const heading = document.getElementById("results-heading"); heading?.scrollIntoView(); heading?.focus(); }); }, [item?.id]);
  useEffect(() => { previewController.current?.abort(); setPreview(null); setPreviewError(""); setFailedArtifact(null); return () => previewController.current?.abort(); }, [selectedRun, id]);
  useEffect(() => { try { const pending = sessionStorage.getItem(`task-op:${id}`); if (pending) { setUncertain(JSON.parse(pending)); setMessage("此分頁有尚未確認的操作；請讀取任務現況後查詢原操作結果。"); } } catch { /* Memory-only fallback when session storage is unavailable. */ } }, [id]);
  useEffect(() => { const states = (Array.isArray(item?.delivery) ? item.delivery : item?.delivery ? [item.delivery] : []).map((entry: Item) => entry.state); if (!states.some((state: string) => ["PENDING", "IN_FLIGHT", "RETRY_WAIT"].includes(state))) return; const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(true).catch(setError); }, 15_000); return () => window.clearInterval(timer); }, [item?.delivery, id, load]);
  if (error && !item) return h(React.Fragment, null, h("p", { className: "notice error", role: "alert" }, `讀取失敗：${(error as Error).message} · 最後成功讀取 ${time(lastReadAt)}`), h("button", { type: "button", onClick: () => void load(false).catch(setError) }, "重新載入"));
  if (!item) return h(Loading);
  const currentRun = item.currentRunId ?? ""; const defaultRun = (item.runs ?? []).some((value: Item) => value.id === currentRun) ? currentRun : ""; const chosenRun = selectedRun === "__legacy__" ? "" : selectedRun || defaultRun; const selectedRunOption = selectedRun === "__legacy__" ? "__legacy__" : chosenRun;
  const run = (item.runs ?? []).find((value: Item) => value.id === chosenRun);
  const dispatch = item.dispatch as Item | null; const reasons = item.executionSemantics === "platform_v2" && (["STOP_RECONCILIATION", "RECONCILIATION_REQUIRED"].includes(item.waitingReason) || (["FAILED", "CANCELLED"].includes(item.status) && (["UNKNOWN"].includes(item.executionCertainty) || ["HELD", "RELEASING", "UNKNOWN"].includes(item.occupancy))));
  const dispatchFromOldRun = dispatch?.runId ? dispatch.runId !== currentRun : item.executionSemantics === "platform_v2" || Boolean(item.currentRun?.createdAt && dispatch?.evaluatedAt && Date.parse(dispatch.evaluatedAt) < Date.parse(item.currentRun.createdAt));
  const primaryReason = dispatchFromOldRun ? null : dispatch?.primaryReason;
  const progress = item.progress?.message ?? item.progress?.text ?? item.progress?.phase;
  const storedResult = run ? run.result : item.executionSemantics !== "platform_v2" ? item.result : null; const plainResult = storedResult?.result && typeof storedResult.result === "object" ? storedResult.result : storedResult; const summaryText = (storedResult?.resultManifest?.text ?? plainResult?.text ?? plainResult?.stdout ?? storedResult?.resultManifest?.summary);
  const runArtifacts = (item.artifacts ?? []).filter((artifact: Item) => artifact.direction === "OUTPUT" && (run ? artifact.runId === chosenRun : !artifact.runId));
  const delivery = Array.isArray(item.delivery) ? item.delivery.filter((entry: Item) => run ? entry.runId === chosenRun : !entry.runId) : item.delivery ? [item.delivery] : [];
  const operation = async (kind: "cancel" | "retry" | "delivery", eventId?: string) => {
    if (uncertain) { setMessage("請先查詢尚未確認的原操作；目前已停用其他寫入。"); return; }
    if (kind === "cancel" && !window.confirm(`要取消「${item.title}」嗎？${item.executionSemantics === "platform_v2" && item.currentAttemptId ? "任務已派送；系統會等待停機證據確認結果與資源釋放。" : ""}`)) return;
    if (kind === "retry" && !window.confirm("這會建立新執行輪次，並保留舊輪次成果。要繼續嗎？")) return;
    const storageKey = `task-op:${id}`; let pending: Item;
    try { const saved = sessionStorage.getItem(storageKey); const prior = saved ? JSON.parse(saved) as Item : null;
      if (prior && prior.kind === kind && (kind !== "delivery" || prior.eventId === eventId)) pending = prior;
      else { const key = crypto.randomUUID(); const body = kind === "cancel" ? { expected_revision: item.revision } : kind === "retry" ? { expected_run_id: item.currentRunId, expected_task_revision: item.revision } : { event_id: eventId }; const endpoint = kind === "delivery" ? `/api/v2/tasks/${encodeURIComponent(id)}/delivery/retry` : `/api/v2/tasks/${encodeURIComponent(id)}/${kind}`; pending = { id, kind, eventId, key, body, endpoint, createdAt: Date.now() }; try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch { /* Page memory remains sufficient for this attempt. */ } }
    } catch { pending = { id, kind, key: crypto.randomUUID(), body: kind === "cancel" ? { expected_revision: item.revision } : kind === "retry" ? { expected_run_id: item.currentRunId, expected_task_revision: item.revision } : { event_id: eventId }, endpoint: kind === "delivery" ? `/api/v2/tasks/${encodeURIComponent(id)}/delivery/retry` : `/api/v2/tasks/${encodeURIComponent(id)}/${kind}` }; }
    setBusy(true); setMessage(""); setError(null);
    try { const result = await request(pending.endpoint, { method: "POST", headers: { "idempotency-key": pending.key }, body: JSON.stringify(pending.body) });
      const identifiable = kind === "cancel" ? result.id === id && ["CANCELLED", "SUCCEEDED", "FAILED"].includes(result.status) : kind === "retry" ? result.id === id && result.previousRunId === pending.body.expected_run_id && result.currentRunId && result.currentRunId !== pending.body.expected_run_id : result.taskId === id && result.eventId === eventId && ["PENDING", "IN_FLIGHT", "RETRY_WAIT", "ATTENTION", "DELIVERED"].includes(result.state);
      if (!identifiable) { setUncertain(pending); setMessage("操作結果待確認；可查詢原操作結果並安全重送。詳情仍可繼續查看。"); return; }
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable storage. */ }
      if (kind === "cancel" && result.status === "CANCELLED" && item.executionSemantics === "platform_v2" && item.currentAttemptId) setMessage("已提出取消，等待伺服器確認停機結果與資源釋放。");
      else setMessage(kind === "retry" ? `已建立新輪次，狀態為 ${statusLabels[result.status] ?? result.status ?? "等待派工"}。` : kind === "delivery" ? `Hermes 投遞已更新：${statusLabels[result.state] ?? result.state ?? "已安排"}。` : `伺服器回報：${statusLabels[result.status] ?? result.status}。`);
      if (kind === "retry") setSelectedRun(""); await load().catch(setError);
    } catch (reason) { const code = (reason as Item)?.code; if (["TASK_CHANGED", "INVALID_TASK_STATE", "RECOVERY_RECONCILIATION_REQUIRED", "DELIVERY_NOT_FOUND", "IDEMPOTENCY_CONFLICT"].includes(code)) { setMessage(`操作未套用：${code}。已更新最新任務資料；請確認後重新操作。`); try { sessionStorage.removeItem(storageKey); } catch {} await load().catch((loadError) => setError(loadError)); }
      else { setUncertain(pending); setMessage("操作結果待確認。使用下方控制以相同 key 與 body 查詢原操作；詳情資料已保留。"); }
    } finally { setBusy(false); }
  };
  const openPreview = async (artifact: Item) => { previewController.current?.abort(); const controller = new AbortController(); previewController.current = controller; setPreviewError(""); setFailedArtifact(null); const identity = `${id}:${chosenRun}:${artifact.id}`; setPreview({ loading: true, identity, artifact }); try { const result = await request(`/api/v2/artifacts/${encodeURIComponent(artifact.id)}/preview`, { signal: controller.signal }); setPreview((current) => current?.identity === identity ? { ...result, identity, artifact } : current); } catch (reason) { if (controller.signal.aborted) return; setPreview((current) => current?.identity === identity ? { ...current, loading: false } : current); const err = reason as Item; const knownFileError = err.code === "ARTIFACT_EXPIRED" ? "檔案已過期。" : err.code === "ARTIFACT_PURGING" ? "檔案正在清除。" : err.code === "ARTIFACT_MISSING" || err.code === "ARTIFACT_NOT_FOUND" || err.status === 404 ? "找不到檔案。" : err.code === "PREVIEW_UNSUPPORTED" || err.status === 415 ? "此檔案類型不支援預覽；仍可下載。" : err.message; setPreviewError(knownFileError); if (["ARTIFACT_EXPIRED", "ARTIFACT_PURGING", "ARTIFACT_MISSING", "ARTIFACT_NOT_FOUND"].includes(err.code) || err.status === 404) setFailedArtifact(artifact.id); } };
  const title = item.title;
  const reasonNames: Record<string, string> = { WORKER_OFFLINE: "執行裝置離線", CAPACITY_BUSY: "執行容量繁忙", WORKSPACE_MISSING: "找不到指定工作區", WORKER_DISABLED: "執行裝置已停用", WORKER_PAUSED: "執行裝置已暫停", MODEL_UNAVAILABLE: "指定模型目前無法使用", RUNTIME_UNAVAILABLE: "指定 runtime 目前無法使用" };
  const reasonHint = primaryReason ? `等待原因：${reasonNames[primaryReason] ?? primaryReason}${dispatch?.blockedSince ? ` · 自 ${time(dispatch.blockedSince)}` : ""}` : item.status === "QUEUED" ? "等待派工；目前沒有回報派工原因。" : "";
  const statusText = reasons ? "執行或停機結果待確認" : item.status === "QUEUED" ? (primaryReason ? `派工等待：${reasonNames[primaryReason] ?? primaryReason}` : "等待派工") : item.status === "ASSIGNED" ? "已派送" : item.status === "RUNNING" ? "執行中" : item.status === "FAILED" ? `執行失敗${item.failure?.message ? `：${item.failure.message}` : ""}` : item.status === "SUCCEEDED" ? "執行已完成" : item.status === "CANCELLED" ? "已取消" : statusLabels[item.status] ?? item.status;
  const nextStep = reasons ? "手動更新狀態，並檢查停止證據及執行裝置。" : primaryReason === "WORKER_OFFLINE" || primaryReason === "WORKER_DISABLED" || primaryReason === "WORKER_PAUSED" ? "請恢復執行裝置可用性，任務會在符合條件後繼續派送。" : primaryReason === "CAPACITY_BUSY" ? "目前裝置忙碌，可等待容量釋出後自動派工。" : primaryReason === "WORKSPACE_MISSING" ? `請核對指定工作區 ${item.execution?.workspaceId ?? ""} 是否存在並已授權。` : primaryReason ? `請核對指定執行條件：${reasonNames[primaryReason] ?? primaryReason}。` : item.status === "FAILED" ? "檢查失敗摘要；符合復原條件後可建立新輪次。" : item.status === "SUCCEEDED" ? "檢查成果、驗證與 Hermes 投遞。" : "等待下一次執行回報。";
  const targetWorker = item.resolvedExecution?.workerId ?? dispatch?.candidates?.[0]?.workerId;
  return h(React.Fragment, null,
    h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, "任務詳情"), h("h1", null, title)), h(Status, { value: item.status })),
    h("p", { className: "notice", role: message ? "status" : undefined }, statusText, reasonHint ? ` · ${reasonHint}` : ""),
    item.executionSemantics === "platform_v2" && item.waitingReason ? h("p", { className: "notice" }, `執行確定性：${statusLabels[item.executionCertainty] ?? item.executionCertainty} · 資源：${statusLabels[item.occupancy] ?? item.occupancy}`, item.resolvedExecution?.workerId ? ` · 裝置 ${item.resolvedExecution.workerId}` : "") : null,
    ["ASSIGNED", "RUNNING"].includes(item.status) ? h("p", { className: "notice" }, progress ? `進度：${progress}` : "尚無進度回報。", item.resolvedExecution?.workerId ? ` · 實際裝置 ${item.resolvedExecution.workerId}` : "") : null,
    error ? h("p", { className: "notice error", role: "alert" }, `目前顯示上次資料：${(error as Error).message} · 最後成功讀取 ${time(lastReadAt)}`) : null,
    h("div", { className: "actions" }, h("a", { className: "button-link secondary", href: window.history.state?.returnTo ?? "/tasks" }, "返回任務清單"), ["QUEUED", "ASSIGNED", "RUNNING"].includes(item.status) ? h("button", { type: "button", disabled: busy || Boolean(uncertain), onClick: () => void operation("cancel") }, "取消任務") : null, item.status === "FAILED" && !reasons ? h("button", { type: "button", disabled: busy || Boolean(uncertain) || (item.executionSemantics === "platform_v2" && (!["NOT_STARTED", "TERMINAL_CONFIRMED"].includes(item.executionCertainty) || !["RELEASED", "NONE"].includes(item.occupancy))), onClick: () => void operation("retry") }, "重新執行") : null, h("button", { type: "button", disabled: busy, onClick: () => void load(false).catch(setError) }, "更新狀態")),
    message ? h("p", { className: "notice", role: uncertain || message.includes("未套用") ? "alert" : "status" }, message, uncertain ? h("button", { type: "button", disabled: busy, onClick: async () => { setBusy(true); try { const result = await request(uncertain.endpoint, { method: "POST", headers: { "idempotency-key": uncertain.key }, body: JSON.stringify(uncertain.body) }); const kind = uncertain.kind; const confirmed = kind === "cancel" ? result.id === id && ["CANCELLED", "SUCCEEDED", "FAILED"].includes(result.status) : kind === "retry" ? result.id === id && result.previousRunId === uncertain.body.expected_run_id && result.currentRunId && result.currentRunId !== uncertain.body.expected_run_id : kind === "delivery" && result.taskId === id && result.eventId === uncertain.eventId && ["PENDING", "IN_FLIGHT", "RETRY_WAIT", "ATTENTION", "DELIVERED"].includes(result.state); if (!confirmed) { setMessage("伺服器回應尚無法確認原操作；原請求仍保留，可再查詢。"); return; } setMessage(`原操作回覆：${statusLabels[result.status ?? result.state] ?? result.status ?? result.state ?? "已確認"}。`); setUncertain(null); try { sessionStorage.removeItem(`task-op:${id}`); } catch {} await load().catch(setError); } catch (reason) { setMessage(`尚未取得原操作回覆：${(reason as Error).message}。可再次查詢。`); } finally { setBusy(false); } } }, "查詢原操作結果") : null) : null,
    h("section", { className: "detail-card card" }, h("h2", null, "狀態與下一步"), h("p", null, statusText), h("p", null, nextStep), (targetWorker || ["WORKER_OFFLINE", "WORKER_DISABLED", "WORKER_PAUSED"].includes(primaryReason)) && (reasons || primaryReason) ? h("a", { className: "button-link secondary", href: targetWorker ? `/workers/${encodeURIComponent(targetWorker)}` : "/workers" }, "查看執行裝置") : null, h(Details, { item: { taskType: item.taskType, source: item.source, executionSemantics: item.executionSemantics, executionCertainty: item.executionCertainty, waitingReason: item.waitingReason ?? "—", occupancy: item.occupancy, effectState: item.effectState, validation: item.validation?.state, resolvedWorker: item.resolvedExecution?.workerId ?? "未提供", specifiedWorker: item.execution?.workerId ?? "自動選擇", runtime: item.resolvedExecution?.runtime ?? item.execution?.runtime ?? "—", model: item.resolvedExecution?.model ?? item.execution?.model, workspace: item.resolvedExecution?.workspaceId ?? item.execution?.workspaceId ?? "—", run: item.currentRunId, priority: item.priority, attemptCount: item.attemptCount, createdAt: time(item.createdAt), updatedAt: time(item.updatedAt), failure: item.failure } })),
    item.taskType === "opencode" ? h("section", { className: "card" }, h("h2", null, "OpenCode 執行紀錄"), h(Details, { item: { requestedAgent: item.payload?.agent, actualAgent: item.result?.result?.opencodeAgent?.actual ?? item.result?.opencodeAgent?.actual, requestedMode: item.payload?.agent_mode, actualMode: item.result?.result?.opencodeAgent?.mode ?? item.result?.opencodeAgent?.mode, session: item.result?.result?.opencodeAgent?.sessionId ?? item.result?.opencodeAgent?.sessionId, childSessionId: item.result?.result?.opencodeAgent?.childSessionId ?? item.result?.opencodeAgent?.childSessionId } })) : null,
    h("section", { className: "card", id: "results" }, h("h2", { id: "results-heading", tabIndex: -1 }, "成果"), h("label", null, "執行輪次", h("select", { value: selectedRunOption, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { setSelectedRun(event.target.value); setPreview(null); } }, (item.runs ?? []).slice().reverse().map((value: Item) => h("option", { key: value.id, value: value.id }, `第 ${value.runNumber} 輪 · ${statusLabels[value.status] ?? value.status}`)), !(item.runs ?? []).length || (item.artifacts ?? []).some((artifact: Item) => !artifact.runId) ? h("option", { value: "__legacy__" }, "舊任務成果") : null)), run?.status && !["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.status) ? h("p", { className: "notice" }, "成果尚待產生。") : summaryText ? h("pre", { className: "result-text" }, String(summaryText)) : run?.status || item.status === "SUCCEEDED" ? h("p", { className: "empty-copy" }, `此輪次（${statusLabels[run?.status ?? item.status] ?? run?.status ?? item.status}）沒有文字成果。可查看可用檔案。`) : storedResult !== null && storedResult !== undefined ? h("details", null, h("summary", null, "查看純文字成果"), h("pre", null, display(storedResult))) : h("p", { className: "empty-copy" }, "目前沒有文字成果。"),
      runArtifacts.length ? h("ul", { className: "artifact-list" }, runArtifacts.slice().sort((a: Item, b: Item) => String(a.filename).localeCompare(String(b.filename)) || String(a.id).localeCompare(String(b.id))).map((artifact: Item) => h("li", { key: artifact.id }, h("strong", null, artifact.filename), h("small", null, ` · ${artifact.sizeBytes ?? 0} bytes · ${statusLabels[artifact.availability] ?? artifact.availability}`), artifact.availability === "AVAILABLE" && failedArtifact !== artifact.id ? h(React.Fragment, null, (artifact.previewKind || /^(text\/|application\/(json|.*markdown)|.*diff)/i.test(artifact.mediaType ?? "") ? h("button", { type: "button", "aria-expanded": preview?.artifact?.id === artifact.id, "aria-controls": "preview-panel", onClick: () => void openPreview(artifact) }, "預覽") : h("span", null, "此檔案類型可下載")), " ", h("a", { href: `/api/v2/artifacts/${encodeURIComponent(artifact.id)}/download`, download: artifact.filename }, "下載")) : h("span", null, ` · ${failedArtifact === artifact.id ? previewError || "檔案已過期或找不到" : artifact.availability === "EXPIRED" ? "檔案已過期" : artifact.availability === "PURGING" ? "檔案正在清除" : "檔案無法使用"} `, h("button", { type: "button", onClick: () => { setFailedArtifact(null); setPreviewError(""); void load(false).catch(setError); } }, "重新讀取成果"))))) : h("p", { className: "empty-copy" }, "此輪次沒有可用的輸出檔案。"),
      preview ? h("section", { id: "preview-panel", className: "preview-panel", role: "region", "aria-label": "檔案預覽" }, h("div", { className: "card-title-row" }, h("h3", null, preview.artifact.filename), h("button", { type: "button", onClick: (event: React.MouseEvent<HTMLButtonElement>) => { previewController.current?.abort(); setPreview(null); setPreviewError(""); (document.querySelector(`[aria-controls="preview-panel"][aria-expanded="true"]`) as HTMLElement | null)?.focus(); } }, "關閉預覽")), preview.loading ? h(Loading) : previewError ? h("p", { className: "notice error", role: "alert" }, previewError, h("button", { type: "button", onClick: () => void openPreview(preview.artifact) }, "重試")) : h(React.Fragment, null, h("pre", null, preview.text), preview.truncated ? h("p", { className: "notice" }, "預覽已截斷；請下載完整檔案。") : null)) : null),
    h("section", { className: "card" }, h("h2", null, "Hermes 投遞"), delivery.length ? delivery.map((entry: Item) => h("article", { className: "timeline", key: entry.eventId ?? entry.id ?? entry.state }, h("p", null, `傳輸：${entry.state === "DELIVERED" ? "已送達 Hermes" : statusLabels[entry.state] ?? entry.state} · Hermes 回執：${entry.replyState ?? "未提供"}`), entry.lastError ? h("p", { role: "alert" }, entry.lastError) : null, ["RETRY_WAIT", "ATTENTION"].includes(entry.state) && entry.eventId ? h("button", { type: "button", disabled: busy || Boolean(uncertain), onClick: () => void operation("delivery", entry.eventId) }, "重新投遞此事件") : null)) : h("p", null, "尚無 Hermes 投遞紀錄。")),
    h("details", { className: "card" }, h("summary", null, "執行紀錄與技術資訊"), h("h3", null, "輸入檔"), (item.artifacts ?? []).filter((artifact: Item) => artifact.direction === "INPUT").length ? (item.artifacts ?? []).filter((artifact: Item) => artifact.direction === "INPUT").map((artifact: Item) => h("p", { key: artifact.id }, `${artifact.filename} · ${artifact.sizeBytes} bytes · 來源：輸入檔`)) : h("p", null, "沒有輸入檔。"), h("h3", null, "事件時間線"), h("div", { className: "timeline" }, (item.events ?? []).map((event: Item) => h("article", { key: event.eventId }, h(Status, { value: event.type }), h("span", null, time(event.createdAt)), h("p", null, display(event.payload))))), h("pre", null, JSON.stringify({ dispatch, execution: item.execution, attempts: item.attempts }, null, 2))),
  );
}

function Tasks({ refreshVersion }: { refreshVersion: number }) {
  const readQuery = () => new URLSearchParams(window.location.search);
  const [queryVersion, setQueryVersion] = useState(0); const params = readQuery();
  const validStatus = (value: string) => ["", "QUEUED,ASSIGNED,RUNNING", "QUEUED", "ASSIGNED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"].includes(value) ? value : "";
  const [filter, setFilter] = useState(validStatus(params.get("status") ?? "")); const [search, setSearch] = useState(params.get("search") ?? ""); const [draft, setDraft] = useState(params.get("search") ?? "");
  const [sort, setSort] = useState(params.get("sort") === "finished_desc" && (params.get("status") ?? "").includes("SUCCEEDED") ? "finished_desc" : "created_desc"); const [cursor, setCursor] = useState(params.get("cursor"));
  const [items, setItems] = useState<Item[] | null>(null); const [loadedKey, setLoadedKey] = useState(""); const [page, setPage] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null); const [stale, setStale] = useState(false); const [observedAt, setObservedAt] = useState(""); const [previousCursors, setPreviousCursors] = useState<string[]>(() => window.history.state?.previousCursors ?? []);
  const loadId = useRef(0); const searchInput = useRef<HTMLInputElement>(null); const restored = useRef(false); const queryKey = JSON.stringify([filter, search, sort, cursor]); const visibleItems = loadedKey === queryKey ? items : null; const visiblePage = loadedKey === queryKey ? page : null;
  const commit = (next: { search?: string; status?: string; sort?: string; cursor?: string | null }, replace = false, historyStack = previousCursors) => {
    const url = new URL(window.location.href); const q = url.searchParams;
    const nextSearch = (next.search ?? search).trim(); const nextStatus = next.status ?? filter; const nextSort = next.sort ?? sort;
    for (const key of ["purpose", "limit", "search", "status", "sort", "cursor"]) q.delete(key);
    q.set("purpose", "USER"); q.set("limit", "50"); if (nextSearch) q.set("search", nextSearch); if (nextStatus) q.set("status", nextStatus); if (nextSort !== "created_desc") q.set("sort", nextSort); const nextCursor = next.cursor === undefined ? cursor : next.cursor; if (nextCursor) q.set("cursor", nextCursor);
    const state = { ...(window.history.state ?? {}), taskList: true, previousCursors: next.cursor === null ? [] : historyStack };
    window.history[replace ? "replaceState" : "pushState"](state, "", `${url.pathname}${url.search}${url.hash}`); setSearch(nextSearch); setDraft(nextSearch); setFilter(nextStatus); setSort(nextSort); setCursor(nextCursor ?? null); setStale(false); setQueryVersion((v) => v + 1);
  };
  useEffect(() => { const current = readQuery(); if (!validStatus(current.get("status") ?? "")) { current.delete("status"); const url = new URL(window.location.href); url.search = current.toString(); window.history.replaceState(window.history.state, "", url); } if (current.get("sort") === "finished_desc" && !(current.get("status") ?? "").includes("SUCCEEDED")) { current.delete("sort"); const url = new URL(window.location.href); url.search = current.toString(); window.history.replaceState(window.history.state, "", url); } const onPop = () => { const q = readQuery(); setSearch(q.get("search") ?? ""); setDraft(q.get("search") ?? ""); const status = q.get("status") ?? ""; setFilter(["QUEUED,ASSIGNED,RUNNING", "QUEUED", "ASSIGNED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", ""].includes(status) ? status : ""); setSort(q.get("sort") === "finished_desc" && status.includes("SUCCEEDED") ? "finished_desc" : "created_desc"); setCursor(q.get("cursor")); setPreviousCursors(window.history.state?.previousCursors ?? []); setQueryVersion((v) => v + 1); }; window.addEventListener("popstate", onPop); window.addEventListener("control:navigate", onPop); return () => { window.removeEventListener("popstate", onPop); window.removeEventListener("control:navigate", onPop); }; }, []);
  useEffect(() => { if (draft.trim() === search) return; const timer = window.setTimeout(() => commit({ search: draft, cursor: null }), 350); return () => window.clearTimeout(timer); }, [draft]);
  useEffect(() => { if (!items || restored.current || !window.history.state?.taskList) return; restored.current = true; const state = window.history.state; requestAnimationFrame(() => { window.scrollTo(0, Number(state.scrollY ?? 0)); const focusTarget = document.getElementById(state.focusedId ?? "") ?? searchInput.current; focusTarget?.focus(); }); }, [items]);
  useEffect(() => { const controller = new AbortController(); const id = ++loadId.current; const q = new URLSearchParams({ purpose: "USER", limit: "50" }); if (filter) q.set("status", filter); if (search) q.set("search", search); if (sort !== "created_desc") q.set("sort", sort); if (cursor) q.set("cursor", cursor);
    if (loadedKey !== queryKey) setError(null);
    request(`/api/v2/tasks?${q}`, { signal: controller.signal }).then((value) => { if (id !== loadId.current) return; setItems(value.items ?? []); setLoadedKey(queryKey); setPage(value.page ?? null); setObservedAt(value.observedAt ?? new Date().toISOString()); setError(null); setStale(false); }).catch((reason) => { if (controller.signal.aborted || id !== loadId.current) return; if ((reason as Item)?.code === "CURSOR_STALE") { setStale(true); setError(null); } else { setError(reason); } });
    return () => controller.abort();
  }, [filter, search, sort, cursor, refreshVersion, queryVersion]);
  const clear = () => commit({ search: "", status: "", sort: "created_desc", cursor: null });
  const taskLink = (item: Item) => `/tasks/${encodeURIComponent(item.id)}`;
  const statuses = ["QUEUED", "ASSIGNED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"];
  return h(React.Fragment, null,
    h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, "任務管理"), h("h1", null, "任務")), h("label", null, "狀態", h("select", { value: filter, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => commit({ status: event.target.value, sort: event.target.value === "SUCCEEDED" ? sort : "created_desc", cursor: null }) }, h("option", { value: "" }, "全部狀態"), h("option", { value: "QUEUED,ASSIGNED,RUNNING" }, "進行中"), statuses.map((value) => h("option", { key: value, value }, statusLabels[value])))), filter.includes("SUCCEEDED") ? h("label", null, "排序", h("select", { value: sort, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => commit({ sort: event.target.value, cursor: null }) }, h("option", { value: "created_desc" }, "建立時間"), h("option", { value: "finished_desc" }, "完成時間"))) : null),
    h("div", { className: "worker-toolbar" }, h("label", null, "搜尋任務", h("input", { ref: searchInput, value: draft, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value), onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") { event.preventDefault(); commit({ search: draft, cursor: null }); } }, placeholder: "名稱、ID、來源或指定執行目標" })), h("button", { className: "secondary", type: "button", onClick: clear }, "清除條件"), h("button", { className: "secondary", type: "button", disabled: !visibleItems, onClick: () => setQueryVersion((v) => v + 1) }, "重新整理")),
    error ? h("p", { className: "notice error", role: "alert" }, `更新失敗：${(error as Error).message} · 保留上次資料`) : null,
    stale ? h("div", { className: "notice", role: "alert" }, "此頁游標已過期；目前仍保留原搜尋條件。", h("button", { type: "button", onClick: () => { setPreviousCursors([]); commit({ cursor: null }, true); } }, "帶著條件回第一頁")) : null,
    !visibleItems ? (error ? h("p", { className: "notice error", role: "alert" }, `載入失敗：${(error as Error).message} `, h("button", { type: "button", onClick: () => setQueryVersion((v) => v + 1) }, "重試")) : h(Loading)) : visibleItems.length === 0 ? h("p", { className: "notice" }, search || filter ? "目前條件沒有符合的任務。" : "尚未建立正式任務；可從 Hermes 交辦工作。") : null,
    visibleItems?.length ? h("p", { className: "empty-copy", role: "status" }, `本頁 ${visibleItems.length} 筆 · 資料更新 ${time(observedAt)}`) : null,
    visibleItems?.length ? h("div", { className: "task-layout" }, h("div", { className: "task-results" }, visibleItems.map((item) => h("article", { className: "task-result card", key: item.id }, h("div", { className: "card-title-row" }, h("h2", null, h("a", { id: `task-${item.id}`, href: taskLink(item) }, item.title)), h(Status, { value: item.status })), h("p", null, `最後更新 ${time(item.updatedAt ?? item.createdAt)}`), h("small", null, item.id), h("p", null, `指定目標：${display(item.execution?.workerId ?? "自動分派")}`))))) : null,
    h("div", { className: "actions" }, previousCursors.length ? h("button", { className: "secondary", type: "button", onClick: () => { const prev = previousCursors.at(-1)!; const stack = previousCursors.slice(0, -1); setPreviousCursors(stack); commit({ cursor: prev || null }, true, stack); } }, "上一頁") : cursor ? h("button", { className: "secondary", type: "button", onClick: clear }, "回第一頁") : null, h("button", { className: "secondary", type: "button", disabled: !visiblePage?.nextCursor || stale, onClick: () => { if (visiblePage?.nextCursor) { const stack = [...previousCursors, cursor ?? ""]; setPreviousCursors(stack); commit({ cursor: visiblePage.nextCursor }, false, stack); } } }, "下一頁"), h("small", null, visiblePage?.hasMore ? "還有更多任務" : `${visibleItems?.length ?? 0} 筆`)),
  );
}

function Workers({ refreshVersion }: { refreshVersion: number }) {
  const [data, setData] = useState<Item | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  useEffect(() => { Promise.all([request("/api/v2/workers"), request("/api/v2/workers/registrations")]).then(([workers, registrations]) => setData({ workers: workers.items ?? [], registrations: registrations.items ?? [] })).catch(setError); }, [refreshVersion]);
  if (!data) return error ? h(ErrorPanel, { error }) : h(Loading);
  const reload = async () => setData({ workers: (await request("/api/v2/workers")).items ?? [], registrations: (await request("/api/v2/workers/registrations")).items ?? [] });
  const run = async (path: string, method = "POST", body?: unknown) => { try { await request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); await reload(); } catch (reason) { setError(reason); } };
  const workers = data.workers.filter((item: Item) => {
    const needle = search.trim().toLowerCase();
    const matches = !needle || [item.name, item.hostname, item.id, item.platform].some((value) => String(value ?? "").toLowerCase().includes(needle));
    const state = item.connection?.state;
    return matches && (filter === "all" || (filter === "online" && state === "ONLINE") || (filter === "attention" && ["STALE", "NO_HEARTBEAT"].includes(state)) || (filter === "drained" && ["DRAINING", "DRAINED"].includes(item.dispatch?.state)));
  });
  const allWorkers = data.workers as Item[];
  const pending = data.registrations.filter((item: Item) => item.status === "PENDING");
  const unresolved = data.registrations.filter((item: Item) => item.status !== "PENDING" && !item.workerId);
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "WORKER DIRECTORY", title: "執行裝置", description: `${allWorkers.length} 台已註冊 · ${allWorkers.filter((item) => item.connection?.state === "ONLINE").length} 台線上`, action: h("a", { className: "button-link", href: "/workers/new" }, "＋ 新增執行裝置") }),
    h("div", { className: "metric-grid" }, h(Card, { title: "Online", value: allWorkers.filter((item) => item.connection?.state === "ONLINE").length }), h(Card, { title: "Needs attention", value: allWorkers.filter((item) => ["STALE", "NO_HEARTBEAT"].includes(item.connection?.state)).length }), h(Card, { title: "Drained", value: allWorkers.filter((item) => ["DRAINING", "DRAINED"].includes(item.dispatch?.state)).length }), h(Card, { title: "Pending enrollment", value: pending.length })),
    h("div", { className: "worker-toolbar" }, h("input", { value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value), placeholder: "搜尋名稱、主機或 Worker ID", "aria-label": "搜尋 Worker" }), h("select", { value: filter, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setFilter(event.target.value), "aria-label": "Worker 篩選" }, h("option", { value: "all" }, "全部"), h("option", { value: "online" }, "Online"), h("option", { value: "attention" }, "Needs attention"), h("option", { value: "drained" }, "Drained"))),
    pending.length ? h("section", { className: "card pending" }, h("h2", null, "待核准 Enrollment"), pending.map((item: Item) => h("article", { className: "registration", key: item.id }, h("strong", null, item.name), h(Status, { value: item.phase ?? item.status }), h("p", null, `${item.platform} · ${item.hostname ?? ""} · expires ${time(item.expiresAt)}`), h("div", { className: "actions" }, h("button", { type: "button", onClick: () => void run(`/api/v2/workers/registrations/${item.id}/approve`) }, "Approve"), h("button", { className: "danger", type: "button", onClick: () => window.confirm("刪除此 enrollment request？") && void run(`/api/v2/workers/registrations/${item.id}`, "DELETE") }, "Delete"))))) : null,
    unresolved.length ? h("section", { className: "card pending" }, h("h2", null, "未完成 / 已過期 Enrollment"), unresolved.map((item: Item) => h("article", { className: "registration", key: item.id }, h("strong", null, item.name), h(Status, { value: item.phase ?? item.status }), h("p", null, `${item.platform} · ${item.hostname ?? ""} · ${item.workerId ? `worker ${item.workerId}` : "尚未建立 Worker"}`), item.removable ? h("button", { className: "danger", type: "button", onClick: () => window.confirm("永久清除此 enrollment request？") && void run(`/api/v2/workers/registrations/${item.id}`, "DELETE") }, "Delete") : null))) : null,
    h("div", { className: "card-grid" }, workers.map((item: Item) => h("article", { className: "card", key: item.id },
      h("div", { className: "card-title-row" }, h("h2", null, h("a", { href: `/workers/${item.id}` }, item.name)), h(Status, { value: item.connection?.state ?? item.status })),
      h("p", null, `${item.platform} · ${item.hostname ?? "—"} · ${item.connection?.reason ?? (item.heartbeatAgeSeconds === null ? "尚無 heartbeat" : `heartbeat ${item.heartbeatAgeSeconds}s ago`)}`),
      h("p", null, `派工 ${item.dispatch?.state ?? item.drainState}${item.dispatch?.reason ? ` · ${item.dispatch.reason}` : ""}`),
      h("p", null, `活動 ${item.activity?.activeAttempts ?? item.runningTasks ?? 0}/${item.activity?.maxConcurrency ?? item.maxConcurrency ?? 1} · capability ${(item.capabilities ?? []).map((capability: Item) => capability.capability).join(", ") || "—"}`),
      h("p", null, `Models: ${(item.models ?? []).map((model: Item) => model.model).join(", ") || "—"}`),
      h("div", { className: "actions" }, item.enabled ? h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/disable`) }, "Disable") : h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/enable`) }, "Enable"), item.drain ? h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/resume`) }, "Resume") : h("button", { type: "button", onClick: () => void run(`/api/v2/workers/${item.id}/drain`) }, "Drain"), h("button", { type: "button", disabled: !item.availableActions?.wake, title: item.availableActions?.wakeReason ?? undefined }, "Wake"), h("button", { type: "button", onClick: () => { const name = window.prompt("Worker 顯示名稱", item.name); if (name) void run(`/api/v2/workers/${item.id}`, "PATCH", { name }); } }, "Rename"), h("button", { className: "danger", type: "button", disabled: item.availableActions?.remove === false, title: item.availableActions?.remove === false ? "仍有活動中的工作" : undefined, onClick: () => window.confirm("永久移除 Worker 並撤銷 credential？") && void run(`/api/v2/workers/${item.id}`, "DELETE") }, "Remove")),
    )))
  );
}

function Computers({ refreshVersion }: { refreshVersion: number }) {
  const [data, setData] = useState<Item | null>(null); const [sessions, setSessions] = useState<Item[]>([]); const [error, setError] = useState<unknown>(null); const [selected, setSelected] = useState(""); const [session, setSession] = useState<Item | null>(null); const [busy, setBusy] = useState(false);
  const requestedSessionId = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("session_id") ?? "";
  const reload = useCallback(() => { Promise.all([request("/api/v2/computers"), request("/api/v2/computer-sessions")]).then(([value, sessionValue]) => { setData(value); setSessions(sessionValue.items ?? []); if (!selected && value.items?.[0]?.workerId) setSelected(value.items[0].workerId); }).catch(setError); }, [selected]);
  useEffect(() => { void reload(); }, [refreshVersion]);
  useEffect(() => { if (!requestedSessionId) return; setBusy(true); request(`/api/v2/computer-sessions/${encodeURIComponent(requestedSessionId)}`).then((value) => { setSession(value); setError(null); }).catch(setError).finally(() => setBusy(false)); }, [requestedSessionId, refreshVersion]);
  const open = async (workerId = selected) => { if (!workerId) return; setBusy(true); try { const result = await request("/api/v2/computer-sessions", { method: "POST", headers: { "idempotency-key": `computer-session-${workerId}-${Date.now()}` }, body: JSON.stringify({ worker_id: workerId, desktop_kind: "desktop", capture_scope: "desktop", allowed_operations: ["observe", "list_windows", "click", "move", "drag", "scroll", "type_text", "press_key", "hotkey", "launch_app", "focus_window"], allowed_apps: ["*"], delivery_modes: ["background"], model: { provider: "hermes", id: "configured" } }) }); setSession(await request(`/api/v2/computer-sessions/${result.id}`)); await reload(); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const act = async (path: string, body: Item) => { setBusy(true); try { setSession(await request(path, { method: "POST", headers: { "idempotency-key": `computer-control-${Date.now()}` }, body: JSON.stringify(body) })); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const deleteSession = async (item: Item) => { setBusy(true); try { const value = await request(`/api/v2/computer-sessions/${encodeURIComponent(item.id)}`, { method: "DELETE", headers: { "idempotency-key": `computer-delete-${item.id}-${Date.now()}` }, body: JSON.stringify({ expected_revision: item.revision }) }); if (session?.id === item.id) setSession(value); await reload(); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  if (!data) return error ? h(ErrorPanel, { error }) : h(Loading);
  const items = data.items ?? [];
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "COMPUTER USE", title: "Computer Use", description: "已 Grant computer.use 的 Hermes 可直接建立或重用桌面 session。Session 不會因閒置或時間自動過期；你可在此撤銷並刪除。" }),
    error ? h(ErrorPanel, { error }) : null,
    h("section", { className: "card-grid" }, items.map((item: Item) => h("article", { className: "card", key: item.workerId }, h("div", { className: "card-title-row" }, h("h2", null, item.name), h(Status, { value: item.online ? "ONLINE" : item.status })), h("p", null, `${item.platform} · ${item.capabilities?.map((capability: Item) => `${capability.capability} ${capability.grantStatus}`).join(", ") || "尚未授權 computer.use"}`), h("p", null, `桌面：${(item.desktops ?? []).map((desktop: Item) => `${desktop.desktopId} (${desktop.state})`).join(", ") || "—"}`), h("button", { type: "button", disabled: busy || !item.online || !item.capabilities?.some((capability: Item) => capability.capability === "computer.use" && capability.grantStatus === "GRANTED" && capability.evidenceState === "VERIFIED"), onClick: () => { setSelected(item.workerId); void open(item.workerId); } }, "建立桌面 session")))),
    h("section", { className: "card" },
      h("h2", null, "Sessions"),
      sessions.length ? sessions.map((item: Item) => h("article", { className: "registration", key: item.id },
        h("div", { className: "card-title-row" }, h("strong", null, `${item.workerId} · ${item.desktopId}`), h(Status, { value: item.state })),
        h("p", null, `${item.id} · ${item.persistent ? "無期限" : `expires ${time(item.expiresAt)}`} · ${item.actionCount ?? 0} actions · stop ${item.stopState ?? "UNKNOWN"}`),
        h("div", { className: "actions" },
          h("button", { type: "button", disabled: busy, onClick: () => { setSession(item); window.history.replaceState(null, "", `/computers?session_id=${encodeURIComponent(item.id)}`); } }, "檢視"),
          h("button", { className: "danger", type: "button", disabled: busy, onClick: () => window.confirm("撤銷並刪除此 computer session？操作與稽核證據會保留。") && void deleteSession(item) }, "刪除 session"),
        ),
      )) : h("p", null, "目前沒有 computer sessions."),
    ),
    session ? h("section", { className: "card" }, h("h2", null, `Session ${session.id}`), h(Status, { value: session.state }), h(Details, { item: { workerId: session.workerId, desktopId: session.desktopId, desktopEpoch: session.desktopEpoch, scope: session.scope, model: session.model, authorizationMode: session.authorizationMode, persistent: session.persistent, expiresAt: time(session.expiresAt), nextSequence: session.nextSequence, revision: session.revision, lock: session.lock } }), ["ACTIVE", "PAUSED"].includes(session.state) ? h("div", { className: "actions" }, h("button", { type: "button", disabled: busy, onClick: () => void act(`/api/v2/computer-sessions/${session.id}/control`, { action: session.state === "PAUSED" ? "resume" : "pause", expected_revision: session.revision }) }, session.state === "PAUSED" ? "Resume" : "Pause"), h("button", { type: "button", disabled: busy, onClick: () => void act(`/api/v2/computer-sessions/${session.id}/control`, { action: "close", expected_revision: session.revision }) }, "Close"), h("button", { className: "danger", type: "button", disabled: busy, onClick: () => void deleteSession(session) }, "刪除 session")) : null) : null,
  );
}

function WorkerDetail({ id, refreshVersion }: { id: string; refreshVersion: number }) {
  const [item, setItem] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { request(`/api/v2/workers/${encodeURIComponent(id)}`).then(setItem).catch(setError); }, [id, refreshVersion]);
  if (error) return h(ErrorPanel, { error }); if (!item) return h(Loading);
  const run = async (path: string) => { setBusy(true); try { await request(path, { method: "POST" }); setItem(await request(`/api/v2/workers/${encodeURIComponent(id)}`)); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const savePreferences = async (mode: string) => { setBusy(true); try { const version = Number(item.preferences?.version ?? 0); await request(`/api/v2/workers/${encodeURIComponent(id)}/preferences`, { method: "PATCH", headers: { "if-match": `worker-preferences-${version}`, "idempotency-key": `ui-preferences-${id}-${Date.now()}` }, body: JSON.stringify({ mode }) }); setItem(await request(`/api/v2/workers/${encodeURIComponent(id)}`)); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const capabilityRows = (item.capabilities ?? []).map((capability: Item) => h("tr", { key: capability.id },
    h("td", null, capability.capability),
    h("td", null, capability.runtime ?? "—"),
    h("td", null, capability.grantStatus),
    h("td", null, h(Status, { value: capability.status })),
    h("td", null, h("code", null, capability.descriptorHash ?? "—")),
    h("td", null, ["DISCOVERED", "REQUIRES_REVIEW"].includes(String(capability.grantStatus)) ? h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/capabilities/${capability.id}/grant`) }, "Grant") : capability.grantStatus === "GRANTED" ? h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/capabilities/${capability.id}/revoke`) }, "Revoke") : h("span", null, "—"))));
  const capabilityTable = (item.capabilities ?? []).length === 0 ? h("p", null, "尚未回報 capability") : h("div", { className: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Capability", "Runtime", "Grant", "Health", "Descriptor", "Action"].map((header) => h("th", { key: header }, header)))),
    h("tbody", null, capabilityRows)));
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "WORKER DETAIL", title: item.name, description: `${item.platform} · ${item.hostname ?? "—"} · ${item.id}`, action: h(Status, { value: item.connection?.state ?? item.status }) }),
    h("div", { className: "detail-grid" }, h("section", { className: "card" }, h("h2", null, "Connection"), h(Details, { item: item.connection })), h("section", { className: "card" }, h("h2", null, "Dispatch / Activity"), h(Details, { item: { ...item.dispatch, ...item.activity } })), h("section", { className: "card" }, h("h2", null, "Credential / Diagnostics"), h(Details, { item: { ...item.credential, ...item.diagnostics } }))),
    h("section", { className: "card" }, h("h2", null, "Capabilities"), capabilityTable),
    h("section", { className: "card" }, h("h2", null, "接案設定"), h(Details, { item: item.preferences }), h("div", { className: "actions" }, h("button", { type: "button", disabled: busy, onClick: () => void savePreferences("NORMAL") }, "正常接案"), h("button", { type: "button", disabled: busy, onClick: () => void savePreferences("IDLE_ONLY") }, "僅閒置時接案")), h("p", null, "暫停接案不會中止已接受的工作。")),
    h("section", { className: "card" }, h("h2", null, "專案與模型"), h(Details, { item: { workspaces: item.workspaces, models: item.models } })),
    h("section", { className: "card" }, h("h2", null, "Providers"), h(Details, { item: { providers: item.providers } })),
    h("div", { className: "actions" }, item.drain ? h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/resume`) }, "Resume") : h("button", { type: "button", disabled: busy, onClick: () => void run(`/api/v2/workers/${id}/drain`) }, "Drain")),
    h("p", null, h("a", { href: "/workers" }, "← 回到 Workers")));
}

function WorkerOnboarding() {
  const [platformChoice, setPlatformChoice] = useState("darwin"); const [capabilities, setCapabilities] = useState<string[]>(["llm.inference"]); const [item, setItem] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null);
  const create = async (event: React.FormEvent) => { event.preventDefault(); try { const result = await request("/api/v2/worker-onboarding", { method: "POST", body: JSON.stringify({ platform: platformChoice, selected_capabilities: capabilities }) }); setItem(result); } catch (reason) { setError(reason); } };
  if (error) return h(React.Fragment, null, h(ErrorPanel, { error }), h("button", { type: "button", onClick: () => setError(null) }, "重新開始"));
  if (item) return h(React.Fragment, null, h(PageHeader, { eyebrow: "WORKER ONBOARDING", title: "安裝導引", description: `導引 ID：${item.id}` }), h("section", { className: "card" }, h("h2", null, `目前步驟：${item.inferredStep}`), h("p", null, "請在本機完成安裝；完成依據以 Worker 回報為準。"), h("a", { className: "button-link", href: `/api/v2/worker-installer?platform=${platformChoice}&onboarding_id=${item.id}`, target: "_blank", rel: "noreferrer" }, "取得安裝資訊"), h("p", null, h("a", { href: `/api/v2/worker-onboarding/${item.id}` }, "重新整理導引狀態（API）"))), h("p", null, h("a", { href: "/workers" }, "← 回到執行裝置")));
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "WORKER ONBOARDING", title: "Worker 安裝導引", description: "只選擇這台裝置需要的能力；未選擇的 executor 不會被要求設定。" }), h("form", { className: "editor", onSubmit: create }, h("label", null, "平台", h("select", { value: platformChoice, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setPlatformChoice(event.target.value) }, h("option", { value: "darwin" }, "macOS"), h("option", { value: "win32" }, "Windows"), h("option", { value: "linux" }, "Linux"))), h("label", null, "能力", h("span", null, h("input", { type: "checkbox", checked: capabilities.includes("llm.inference"), onChange: (event: React.ChangeEvent<HTMLInputElement>) => setCapabilities(event.target.checked ? ["llm.inference"] : []) }), " 本機模型推論"), h("span", null, h("input", { type: "checkbox", checked: capabilities.includes("codex"), onChange: (event: React.ChangeEvent<HTMLInputElement>) => setCapabilities((current) => event.target.checked ? [...new Set([...current, "codex"])] : current.filter((value) => value !== "codex")) }), " Codex 專案工作"), h("span", null, h("input", { type: "checkbox", checked: capabilities.includes("opencode"), onChange: (event: React.ChangeEvent<HTMLInputElement>) => setCapabilities((current) => event.target.checked ? [...new Set([...current, "opencode"])] : current.filter((value) => value !== "opencode")) }), " OpenCode 專案工作"), h("span", null, h("input", { type: "checkbox", checked: capabilities.includes("computer.use"), onChange: (event: React.ChangeEvent<HTMLInputElement>) => setCapabilities((current) => event.target.checked ? [...new Set([...current, "computer.use"])] : current.filter((value) => value !== "computer.use")) }), " Computer Use")), h("button", { type: "submit" }, "建立安裝導引")));
}

function Models({ refreshVersion }: { refreshVersion: number }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<unknown>(null); const [search, setSearch] = useState(""); const [selected, setSelected] = useState<string[]>([]); const [message, setMessage] = useState(""); const [testInput, setTestInput] = useState(""); const [preferences, setPreferences] = useState<Item[]>([]);
  const load = () => { const params = new URLSearchParams(); if (search) params.set("search", search); params.set("dispatchable", "false"); Promise.all([request(`/api/v2/models?${params}`), request("/api/v2/model-preferences")]).then(([models, prefs]) => { setItems(models.items ?? []); setPreferences(prefs.items ?? []); setError(null); }).catch(setError); };
  useEffect(() => { void load(); }, [refreshVersion, search]);
  if (!items) return error ? h(React.Fragment, null, h(ErrorPanel, { error }), h("button", { type: "button", onClick: load }, "重新載入")) : h(Loading);
  const toggle = (key: string) => setSelected((current) => current.includes(key) ? current.filter((value) => value !== key) : current.length >= 8 ? current : [...current, key]);
  const runTest = async () => { const input = testInput.trim() || window.prompt("輸入同一段測試文字")?.trim(); if (!input || selected.length === 0) return; try { const targets = selected.map((key) => items.find((item) => item.instanceKey === key)).filter((item): item is Item => Boolean(item)).map((item) => ({ worker_id: item.workerId, runtime: item.runtime, model_id: item.model })); const created = await request("/api/v2/model-tests", { method: "POST", headers: { "idempotency-key": `ui-model-test-${Date.now()}` }, body: JSON.stringify({ template_id: "short-summary-v1", template_version: 1, input_text: input, targets }) }); setMessage(`試跑已建立：${created.id}`); setTestInput(""); } catch (reason) { setMessage(reason instanceof Error ? reason.message : "試跑建立失敗"); } };
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "MODEL CATALOG", title: "模型", description: "查看已觀測的模型實例，並比較已驗證的執行目標。" }), h("div", { className: "worker-toolbar" }, h("label", null, "搜尋模型", h("input", { value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value), placeholder: "Worker、runtime 或模型名稱" })), h("label", null, "比較輸入", h("input", { value: testInput, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setTestInput(event.target.value), placeholder: "最多選 8 個實例" })), h("button", { type: "button", onClick: () => void runTest(), disabled: selected.length === 0 }, `開始試跑 (${selected.length}/8)`)), message ? h("p", { className: "notice", role: "status" }, message) : null,
    items.length === 0 ? h("p", { className: "notice" }, "尚未發現模型，或目前篩選沒有結果。") : h("div", { className: "table-wrap" }, h("table", null, h("thead", null, h("tr", null, ["比較", "Worker", "Runtime", "模型實例", "服務", "載入", "可接案", "最後確認"].map((header) => h("th", { key: header }, header)))), h("tbody", null, items.map((item) => { const loaded = item.loaded === true ? "LOADED" : item.loaded === false ? "AVAILABLE" : "UNKNOWN"; return h("tr", { key: item.instanceKey }, h("td", null, h("input", { type: "checkbox", checked: selected.includes(item.instanceKey), onChange: () => toggle(item.instanceKey), disabled: !item.present || selected.length >= 8 && !selected.includes(item.instanceKey), "aria-label": `選取 ${item.model}` })), h("td", null, item.worker), h("td", null, item.runtime), h("td", null, h("code", null, item.displayName ?? item.model), h("small", null, item.instanceKey)), h("td", null, h(Status, { value: item.status })), h("td", null, h(Status, { value: loaded })), h("td", null, h(Status, { value: item.dispatchable ? "READY" : "UNAVAILABLE" })), h("td", null, time(item.lastSeenAt))); })))),
    h("section", { className: "card" }, h("h2", null, "用途偏好"), preferences.length ? preferences.map((preference) => h("p", { key: preference.id }, h("strong", null, preference.name), ` · ${preference.targets?.length ?? 0} 個 target · fallback ${preference.allowFallback ? "開啟" : "關閉"}`)) : h("p", null, "尚未保存模型用途偏好。")));
}

function Systems({ refreshVersion }: { refreshVersion: number }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<unknown>(null); useEffect(() => { request("/api/v2/systems").then((value) => { setItems(value.items ?? []); setError(null); }).catch(setError); }, [refreshVersion]);
  if (!items) return error ? h(React.Fragment, null, h(ErrorPanel, { error }), h("button", { type: "button", onClick: () => setError(null) }, "重新載入")) : h(Loading);
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "SYSTEM ROOM", title: "系統", description: "分開查看 health、readiness 與目前可觀測的服務證據。" }),
    h("div", { className: "card-grid" }, items.map((item) => h("article", { className: "card", key: item.id },
      h("div", { className: "card-title-row" }, h("h2", null, item.name), h(Status, { value: item.status })),
      h("p", null, `${display(item.type)} · 最後確認 ${time(item.checkedAt)} · ${display(item.latencyMs)} ms`),
      item.status !== "HEALTHY" && item.message ? h("p", { className: "notice error" }, `健康檢查：${item.message}`) : null,
      item.entryUrl ? h("a", { className: "button-link secondary", href: item.entryUrl, target: "_blank", rel: "noreferrer" }, `開啟 ${item.name}`) : h("p", { className: "notice" }, "尚未設定可由瀏覽器開啟的入口。"),
      h("details", { className: "system-evidence" }, h("summary", null, "查看健康檢查證據"), h(Details, { item: { baseUrl: item.baseUrl, healthPath: item.healthPath, message: item.message } }))
    )))
  );
}

function Settings({ refreshVersion }: { refreshVersion: number }) {
  const [values, setValues] = useState<Item | null>(null);
  const [fields, setFields] = useState<Item[]>([]); const [draft, setDraft] = useState<Item | null>(null); const [etag, setEtag] = useState(""); const [message, setMessage] = useState(""); const [dirty, setDirty] = useState(false);
  const load = () => fetch("/api/v2/settings/effective", { headers: { accept: "application/json" } }).then(async (response) => { const value = await response.json() as Item; if (!response.ok) throw new Error(value.error?.message ?? "讀取設定失敗"); setValues(value.values); setDraft(value.values); setFields(value.fields ?? []); setEtag(response.headers.get("etag") ?? ""); setDirty(false); }).catch(setMessage);
  useEffect(() => { if (!dirty) void load(); }, [refreshVersion, dirty]);
  if (!values || !draft) return message ? h(React.Fragment, null, h(ErrorPanel, { error: message }), h("button", { type: "button", onClick: () => { setMessage(""); void load(); } }, "重新載入")) : h(Loading);
  const save = async (event: React.FormEvent) => { event.preventDefault(); const changed = Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(values[key]))); if (!Object.keys(changed).length) { setMessage("沒有變更。"); setDirty(false); return; } try { const response = await fetch("/api/v2/settings", { method: "PATCH", headers: { accept: "application/json", "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) }, body: JSON.stringify(changed) }); const result = await response.json() as Item; if (!response.ok) throw new Error(result.error?.message ?? `HTTP ${response.status}`); setValues(result.values ?? result); setDraft(result.values ?? result); setEtag(response.headers.get("etag") ?? etag); setDirty(false); setMessage("設定已保存；Worker 套用狀態請查看執行裝置。"); } catch (error) { setMessage(error instanceof Error ? error.message : "保存失敗；草稿已保留。 "); } };
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "CONTROL ROOM SETTINGS", title: "設定", description: "只送出有變更的欄位；環境變數鎖定的欄位不能在此修改。" }), dirty ? h("p", { className: "notice", role: "status" }, "目前有未保存草稿；背景同步已暫停。") : null, h("form", { className: "editor", onSubmit: save }, fields.map((field) => { const value = draft[field.key]; const locked = field.editable === false; return h("label", { key: field.key }, `${field.label}${field.unit ? `（${field.unit}）` : ""}`, h("small", null, `${field.description} · 來源：${field.source} · 套用：${field.applyScope}`), h("input", { type: field.type === "boolean" ? "checkbox" : field.type === "integer" ? "number" : "text", disabled: locked, checked: field.type === "boolean" ? Boolean(value) : undefined, value: field.type !== "boolean" ? value ?? "" : undefined, min: field.min ?? undefined, max: field.max ?? undefined, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setDirty(true); setDraft({ ...draft, [field.key]: field.type === "boolean" ? event.target.checked : field.type === "integer" ? Number(event.target.value) : event.target.value }); } })); }), h("button", { type: "submit" }, "保存設定"), message ? h("p", { className: "notice", role: "status" }, message) : null));
}

function AgentWorkPage({ kind, refreshVersion }: { kind: "skills" | "goals" | "routines" | "browser-sessions"; refreshVersion: number }) {
  const labels: Record<string, string> = { skills: "工作技能", goals: "長期目標", routines: "例行工作", "browser-sessions": "工作電腦" };
  const [data, setData] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null);
  useEffect(() => { const listPath = kind === "browser-sessions" ? "/api/v2/browser-sessions" : kind === "routines" ? "/api/v2/routine-bindings" : `/api/v2/${kind}`; Promise.all([request(listPath), request("/api/v2/agent-work/capabilities")]).then(([items, capabilities]) => setData({ items: items.items ?? [], capabilities })).catch(setError); }, [kind, refreshVersion]);
  if (!data) return error ? h(ErrorPanel, { error }) : h(Loading);
  const capability = data.capabilities?.[kind === "browser-sessions" ? "browser" : kind] ?? null; const items = data.items as Item[];
  return h(React.Fragment, null,
    h(PageHeader, { eyebrow: "PERSONAL AGENT WORK", title: labels[kind], description: "保留 Control Plane 已持久化的工作資產與目前能力證據。", action: h(Status, { value: capability?.available ? "READY" : capability?.configured ? "UNAVAILABLE" : "DISABLED" }) }),
    capability && !capability.available ? h("p", { className: "notice" }, `目前不能執行此能力：${capability.reason ?? "等待依賴驗證"}。頁面只顯示 Control Plane 已持久化的事實。`) : null,
    h("div", { className: "metric-grid" }, h(Card, { title: "記錄數", value: items.length }), h(Card, { title: "最後觀察", value: time(items[0]?.updatedAt ?? items[0]?.observedAt) }), h(Card, { title: "能力", value: capability?.available ? "可用" : "未驗證" })),
    items.length === 0 ? h("p", { className: "notice" }, "目前沒有已持久化的記錄。") : h("div", { className: "card-grid" }, items.map((item) => h("article", { className: "card", key: item.id ?? item.sourceKey }, h("div", { className: "card-title-row" }, h("h2", null, item.name ?? item.title ?? item.reasonCode ?? item.profileRef ?? item.id), h(Status, { value: item.lifecycle ?? item.state ?? item.syncState ?? item.severity ?? "UNKNOWN" })), h(Details, { item: Object.fromEntries(Object.entries(item).filter(([key]) => !["spec", "objective", "scope", "limits", "evidence", "payload", "milestones", "missions", "versions", "refs"].includes(key))) }), item.versions ? h("p", null, `版本 ${item.versions.length} · active ${item.activeVersion ?? "—"}`) : null, item.milestones ? h("p", null, `里程碑 ${item.milestones.filter((milestone: Item) => milestone.state === "ACCEPTED").length}/${item.milestones.length} 已驗收`) : null))));
}

function OfficeMembers({ refreshVersion }: { refreshVersion: number }) {
  const [office, setOffice] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null);
  useEffect(() => { request("/api/v2/offices").then((value) => value.items?.[0] ? request(`/api/v2/offices/${encodeURIComponent(value.items[0].id)}`) : null).then(setOffice).catch(setError); }, [refreshVersion]);
  if (!office) return error ? h(ErrorPanel, { error }) : h(Loading);
  const cards = (office.members ?? []).map((member: Item) => {
    const summary = { memberId: member.id, role: member.role?.id, roleVersion: member.role?.version, worker: member.binding?.worker_id ?? member.binding?.workerId, runtime: member.binding?.runtime, model: member.binding?.model_id ?? member.binding?.modelId, workspace: member.binding?.workspace_id ?? member.binding?.workspaceId, capabilities: member.binding?.capabilities, maxConcurrency: member.maxConcurrency };
    return h("article", { className: "card", key: member.id }, h("div", { className: "card-title-row" }, h("h2", null, member.displayName), h(Status, { value: member.binding?.worker_id ? "READY" : "UNKNOWN" })), h("p", null, `${member.role?.name ?? "—"} · seat ${member.seatKey}`), h(Details, { item: summary }));
  });
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "OFFICE MEMBERS", title: "成員與綁定", description: "角色與 binding 是 Mission admission 的來源；變更前請確認 Worker capability、model 與 workspace scope。", action: h("a", { className: "button-link secondary", href: "/office" }, "回到 Office") }), h("div", { className: "card-grid" }, cards));
}

function MissionList({ refreshVersion }: { refreshVersion: number }) {
  const [items, setItems] = useState<Item[] | null>(null); const [error, setError] = useState<unknown>(null); const [phase, setPhase] = useState("");
  useEffect(() => { const query = phase ? `?phase=${encodeURIComponent(phase)}` : ""; request(`/api/v2/missions${query}`).then((value) => setItems(value.items ?? [])).catch(setError); }, [refreshVersion, phase]);
  if (!items) return error ? h(ErrorPanel, { error }) : h(Loading);
  const bucketFor = (item: Item) => {
    const current = item.run?.phase;
    if (current === "COMPLETED") return "completed";
    if (item.run?.waitSummary?.reason || ["FAILED", "CANCELLED"].includes(current)) return "attention";
    if (["EXECUTING", "REVIEWING"].includes(current)) return "active";
    return "todo";
  };
  const buckets = [{ key: "todo", label: "待辦" }, { key: "active", label: "進行中" }, { key: "attention", label: "等你處理" }, { key: "completed", label: "已完成" }];
  const board = h("div", { className: "mission-board" }, buckets.map(({ key, label }) => {
    const bucketItems = items.filter((item) => bucketFor(item) === key);
    return h("section", { className: "mission-column", key }, h("div", { className: "mission-column-heading" }, h("h2", null, label), h("span", null, bucketItems.length)), bucketItems.length ? bucketItems.map((item) => h("article", { className: "mission-card", key: item.id }, h(Status, { value: item.run?.phase ?? "UNKNOWN" }), h("h3", null, h("a", { href: `/missions/${item.id}` }, item.title)), h("p", null, item.goal), item.run?.waitSummary?.reason ? h("small", null, `等待：${item.run.waitSummary.reason}`) : null, h("time", null, time(item.updatedAt)))) : h("p", { className: "empty-copy" }, "目前沒有交辦"));
  }));
  const phases = ["PLANNING", "EXECUTING", "REVIEWING", "COMPLETED", "FAILED", "CANCELLED"].map((value) => h("option", { key: value, value }, value));
  return h(React.Fragment, null, h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, "MISSION CONTROL"), h("h1", null, "團隊交辦"), h("p", null, "每一份交辦，都有清楚的進度與下一步。")), h("div", { className: "actions" }, h("select", { value: phase, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setPhase(event.target.value) }, h("option", { value: "" }, "全部階段"), phases), h("a", { className: "button-link", href: "/missions/new" }, "＋ 建立 Mission"))), h("div", { className: "mission-summary" }, h(Card, { title: "全部交辦", value: items.length }), h(Card, { title: "進行中", value: items.filter((item) => bucketFor(item) === "active").length }), h(Card, { title: "等你處理", value: items.filter((item) => bucketFor(item) === "attention").length }), h(Card, { title: "已完成", value: items.filter((item) => bucketFor(item) === "completed").length })), items.length === 0 ? h("p", { className: "notice" }, "目前沒有符合條件的 Mission。") : board);
}

function MissionIntake() {
  const [title, setTitle] = useState(""); const [goal, setGoal] = useState(""); const [input, setInput] = useState(""); const [scope, setScope] = useState(""); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false); const [key] = useState(() => `ui-mission-${Date.now()}`);
  const create = async (event: React.FormEvent) => { event.preventDefault(); setBusy(true); try { const result = await request("/api/v2/missions", { method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ office_id: "office-1", title, goal, inputs: input.trim() ? [{ kind: "TEXT", text: input }] : [], scope: { workspace_ids: scope.split(",").map((value) => value.trim()).filter(Boolean), capabilities: [], external_effects: [] }, delivery: { mode: "OFFICE_ONLY" } }) }); window.history.pushState({}, "", `/missions/${result.missionId}`); window.dispatchEvent(new PopStateEvent("popstate")); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "MISSION INTAKE", title: "建立 Mission", description: "先交辦目標與 scope；Hermes 會提出 versioned plan，Control Plane 只在合法 DAG 與 admission gate 後派工。" }), error ? h(ErrorPanel, { error }) : null, h("form", { className: "editor mission-editor", onSubmit: create }, h("label", null, "標題", h("input", { required: true, maxLength: 200, value: title, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setTitle(event.target.value) })), h("label", null, "目標", h("textarea", { required: true, rows: 5, value: goal, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setGoal(event.target.value) })), h("label", null, "輸入資料（可選）", h("textarea", { rows: 4, value: input, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setInput(event.target.value) })), h("label", null, "允許的 workspace ID（逗號分隔）", h("input", { value: scope, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setScope(event.target.value), placeholder: "workspace-1" })), h("button", { type: "submit", disabled: busy || !title.trim() || !goal.trim() }, busy ? "建立中…" : "送出 Mission")));
}

function MissionDetail({ id, refreshVersion }: { id: string; refreshVersion: number }) {
  const [item, setItem] = useState<Item | null>(null); const [results, setResults] = useState<Item | null>(null); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const load = () => Promise.all([request(`/api/v2/missions/${encodeURIComponent(id)}`), request(`/api/v2/missions/${encodeURIComponent(id)}/results`)]).then(([mission, output]) => { setItem(mission); setResults(output); }).catch(setError);
  useEffect(() => { void load(); }, [id, refreshVersion]);
  if (!item) return error ? h(ErrorPanel, { error }) : h(Loading);
  const run = item.run ?? {}; const control = async (action: string) => { setBusy(true); try { await request(`/api/v2/missions/${encodeURIComponent(id)}/control`, { method: "POST", headers: { "idempotency-key": `ui-mission-${id}-${action}-${run.controlRevision ?? 0}` }, body: JSON.stringify({ action, expected_control_revision: run.controlRevision }) }); await load(); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const retryCommand = async (command: Item) => { setBusy(true); try { await request(`/api/v2/missions/${encodeURIComponent(id)}/commands/${encodeURIComponent(command.id)}/retry`, { method: "POST", headers: { "idempotency-key": `ui-mission-${id}-command-retry-${command.id}`, }, body: JSON.stringify({ expected_control_revision: run.controlRevision }) }); await load(); } catch (reason) { setError(reason); } finally { setBusy(false); } };
  const commands = (item.commands ?? []) as Item[];
  return h(React.Fragment, null, h(PageHeader, { eyebrow: "MISSION DETAIL", title: item.title, description: item.goal, action: h(Status, { value: run.phase ?? "UNKNOWN" }) }), h("div", { className: "actions" }, run.control !== "CANCEL_REQUESTED" && !["COMPLETED", "FAILED", "CANCELLED"].includes(run.phase) ? h("button", { type: "button", disabled: busy, onClick: () => void control(run.control === "PAUSE_REQUESTED" ? "RESUME" : "PAUSE") }, run.control === "PAUSE_REQUESTED" ? "繼續" : "暫停") : null, !["COMPLETED", "FAILED", "CANCELLED"].includes(run.phase) ? h("button", { className: "danger", type: "button", disabled: busy, onClick: () => window.confirm("取消這個 Mission？") && void control("CANCEL") }, "取消 Mission") : null, h("a", { className: "button-link secondary", href: "/missions" }, "全部 Missions")), h("section", { className: "detail-grid" }, h("article", { className: "card" }, h("h2", null, "Run"), h(Details, { item: { missionRunId: run.id, runNumber: run.runNumber, phase: run.phase, control: run.control, planRevision: run.activePlanRevision, wait: run.waitSummary?.reason, authorityEpoch: run.authorityEpoch, startedAt: time(run.startedAt), finishedAt: time(run.finishedAt) } })), h("article", { className: "card" }, h("h2", null, "Acceptance"), h(Details, { item: { availability: results?.availability, acceptedSteps: results?.acceptance?.acceptedSteps, requiredSteps: results?.acceptance?.requiredSteps, finalManifest: results?.finalManifest, delivery: results?.delivery?.state } }))), h("section", { className: "card" }, h("div", { className: "section-heading" }, h("h2", null, "Plan / Steps"), h("span", null, `revision ${item.plan?.revision ?? "—"}`)), item.plan ? h("div", { className: "mission-steps" }, (item.steps ?? []).map((step: Item) => h("article", { className: "mission-step", key: step.id }, h("div", { className: "card-title-row" }, h("strong", null, step.key), h(Status, { value: step.state })), h("p", null, `${step.kind} · ${step.member?.displayName ?? step.member?.id ?? "—"}`), step.waitReason ? h("small", null, `等待：${step.waitReason}`) : null, step.failure ? h("pre", null, display(step.failure)) : null))) : h("p", { className: "notice" }, "等待 Hermes plan。")), h("section", { className: "card" }, h("h2", null, "Commands"), commands.length ? commands.map((command) => h("article", { className: "timeline", key: command.id }, h("div", { className: "card-title-row" }, h("strong", null, command.kind), h(Status, { value: command.transportState })), h("p", null, `${command.processingState} · attempts ${command.deliveryAttempts}/${command.brainAttempts} · ${command.lastError ?? "—"}`), command.transportState === "ATTENTION" && command.processingState === "NOT_STARTED" ? h("button", { type: "button", disabled: busy, onClick: () => void retryCommand(command) }, "重試這個 command") : null)) : h("p", { className: "notice" }, "尚無 command。")), h("section", { className: "card" }, h("h2", null, "Timeline"), h("div", { className: "timeline" }, (item.events ?? []).map((event: Item) => h("article", { key: event.eventId }, h(Status, { value: event.type }), h("span", null, time(event.createdAt)), h("p", null, display(event.payload))))), h("p", null, h("a", { href: `/api/v2/missions/${encodeURIComponent(id)}/results` }, "開啟 results API"))));
}

function currentPath(): string { return typeof window === "undefined" ? "/" : `${window.location.pathname}${window.location.search}${window.location.hash}`; }

export function App({ initialPath = currentPath() }: { initialPath?: string }) {
  const [path, setPath] = useState(initialPath);
  const [refreshVersion, refresh] = useRefresh();
  useEffect(() => {
    const onPopState = () => setPath(currentPath());
    const onClick = (event: MouseEvent) => {
      const target = (event.target as HTMLElement).closest("a");
      if (!target || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || target.hasAttribute("download")) return;
      const destination = new URL(target.href, window.location.href); const current = new URL(window.location.href);
      if (destination.origin !== current.origin || !["", "_self"].includes(target.getAttribute("target") ?? "") || (destination.pathname === current.pathname && destination.search === current.search)) return;
      const supported = /^\/(?:|tasks(?:\/[^/]+)?|attention(?:\/[^/]+)?|workers(?:\/new|\/[^/]+)?|office(?:\/members)?|missions(?:\/new|\/[^/]+)?|skills|goals|routines|browser-sessions|computers|models|systems|settings)(?:\/)?$/.test(destination.pathname);
      if (!supported) return;
      event.preventDefault();
      const state = { ...(window.history.state ?? {}) } as Item;
      if (/^\/tasks\/[^/]+/.test(destination.pathname) && current.pathname === "/tasks") {
        const listUrl = `${current.pathname}${current.search}${current.hash}`;
        const focused = target.id || undefined;
        const listState = { ...state, taskList: true, listUrl, scrollY: window.scrollY, focusedId: focused, previousCursors: state.previousCursors ?? [] };
        window.history.replaceState(listState, "", current.href);
        Object.assign(state, listState, { returnTo: listUrl });
      }
      window.history.pushState(state, "", destination.href);
      setPath(currentPath());
      window.dispatchEvent(new PopStateEvent("popstate")); window.dispatchEvent(new Event("control:navigate"));
    };
    window.addEventListener("popstate", onPopState);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("popstate", onPopState); document.removeEventListener("click", onClick); };
  }, []);
  const content = useMemo(() => {
    const route = new URL(path, typeof window === "undefined" ? "http://localhost" : window.location.origin);
    const parts = route.pathname.split("/").filter(Boolean);
    if (parts[0] === "tasks" && parts[1]) return h(TaskDetail, { key: parts[1], id: parts[1], refreshVersion });
    if (parts[0] === "tasks") return h(Tasks, { refreshVersion });
    if (parts[0] === "office" && parts[1] === "members") return h(OfficeMembers, { refreshVersion });
    if (parts[0] === "office") return h(OfficePage, { refreshVersion });
    if (parts[0] === "missions" && parts[1] === "new") return h(MissionIntake);
    if (parts[0] === "missions" && parts[1]) return h(MissionDetail, { id: parts[1], refreshVersion });
    if (parts[0] === "missions") return h(MissionList, { refreshVersion });
    if (parts[0] === "attention") return h(AttentionPage, { attentionId: parts[1], refreshVersion, key: parts[1] ?? "attention-list" });
    if (["skills", "goals", "routines", "browser-sessions"].includes(parts[0] ?? "")) return h(AgentWorkPage, { kind: (parts[0] ?? "skills") as "skills" | "goals" | "routines" | "browser-sessions", refreshVersion });
    if (parts[0] === "computers") return h(Computers, { refreshVersion });
    if (parts[0] === "workers" && parts[1] === "new") return h(WorkerOnboarding);
    if (parts[0] === "workers" && parts[1]) return h(WorkerDetail, { id: parts[1], refreshVersion });
    if (parts[0] === "workers") return h(Workers, { refreshVersion });
    if (parts[0] === "models") return h(Models, { refreshVersion });
    if (parts[0] === "systems") return h(Systems, { refreshVersion });
    if (parts[0] === "settings") return h(Settings, { refreshVersion });
    return h(Home, { refreshVersion });
  }, [path, refreshVersion]);
  return h(Layout, { path: new URL(path, typeof window === "undefined" ? "http://localhost" : window.location.origin).pathname, refresh, children: content });
}
