import React from "react";

export type Item = Record<string, any>;
const h = React.createElement;

export const statusLabels: Record<string, string> = { QUEUED: "等待執行", ASSIGNED: "已派送", RUNNING: "執行中", STARTED: "執行中", ADMITTED: "已接案", NOT_STARTED: "尚未執行", APPLIED: "已套用", SUCCEEDED: "已完成", FAILED: "失敗", CANCELLED: "已取消", ONLINE: "線上", OFFLINE: "離線", DISABLED: "已停用", READY: "可用", HEALTHY: "健康", UNAVAILABLE: "目前無法使用", DEGRADED: "降級", UNKNOWN: "未知", OBSERVED: "已觀測", TERMINAL_CONFIRMED: "終態已確認", STOP_RECONCILIATION: "等待停機對帳", RECONCILIATION_REQUIRED: "需要對帳", NONE_CONFIRMED: "無副作用已確認", RELEASED: "已釋放", RELEASING: "釋放中", RESERVED: "已預留", HELD: "資源占用中", LOADED: "已載入", AVAILABLE: "可取得", PARTIAL: "部分可取得", PENDING: "等待中", RETRY_WAIT: "等待重試", IN_FLIGHT: "投遞中", DELIVERED: "已交付", ATTENTION: "需要處理" };

export function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function time(value: unknown): string {
  return value ? new Date(String(value)).toLocaleString("zh-TW") : "—";
}

function statusClass(value: unknown): string {
  const normalized = display(value).toLowerCase();
  if (["healthy", "online", "succeeded", "ready", "ok"].includes(normalized)) return "good";
  if (["offline", "failed", "cancelled", "disabled", "degraded"].includes(normalized)) return "bad";
  return "warn";
}

export function Status({ value, label }: { value: unknown; label?: string }) {
  const raw = display(value); return h("span", { className: `status-pill ${statusClass(value)}`, title: raw }, label ?? statusLabels[raw] ?? "未知狀態");
}

export async function request(path: string, init: RequestInit = {}): Promise<Item> {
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

export function Card({ title, value, detail }: { title: string; value: unknown; detail?: string }) {
  return h("article", { className: "metric-card" }, h("span", null, title), h("strong", null, display(value)), detail ? h("small", null, detail) : null);
}

export function Loading() { return h("p", { className: "notice loading", role: "status" }, "同步 Control Plane 狀態…"); }
export function ErrorPanel({ error }: { error: unknown }) { return h("p", { className: "notice error", role: "alert" }, error instanceof Error ? error.message : "讀取失敗"); }
export function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: string; description?: string; action?: React.ReactNode }) {
  return h("div", { className: "section-heading" }, h("div", null, h("p", { className: "eyebrow" }, eyebrow), h("h1", null, title), description ? h("p", null, description) : null), action ?? null);
}

export function Details({ item }: { item: Item }) {
  return h("dl", null, Object.entries(item).filter(([, value]) => value !== undefined).flatMap(([key, value]) => [
    h("dt", { key: `${key}-label` }, key),
    h("dd", { key }, display(value)),
  ]));
}
