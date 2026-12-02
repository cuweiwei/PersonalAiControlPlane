import type { OfficeActivityState, OfficeSceneData } from "../../../../packages/contracts/src/office-scene.ts";

/** Explicit preview only. Never posted to the API or mixed into the live projection. */
export function demoOffice(tick = 0): OfficeSceneData {
  const states: OfficeActivityState[] = ["WORKING", "REVIEWING", "DELIVERING", "IDLE", "WAITING", "OFFLINE", "ERROR", "UNKNOWN"];
  const tools = [
    { workerId: "goosepc", workerName: "GoosePC", name: "Ollama", runtime: "ollama", capabilities: ["llm.inference"], models: ["llama3.2"] },
    { workerId: "goosepc", workerName: "GoosePC", name: "OpenCode", runtime: "opencode", capabilities: ["opencode"], models: [] },
    { workerId: "mac", workerName: "Mac Worker", name: "oMLX", runtime: "omlx", capabilities: ["llm.inference"], models: ["demo-model"] },
    { workerId: "mac", workerName: "Mac Worker", name: "Codex", runtime: "codex", capabilities: ["codex"], models: [] },
    { workerId: "nas", workerName: "NAS Worker", name: "Python", runtime: "python", capabilities: ["python"], models: [] },
  ];
  const titles = ["實作辦公室狀態呈現", "審閱研究資料", "交付團隊週報", "整理下一份研究題目", "等待補充參考資料"];
  const now = new Date().toISOString();
  const members = tools.map(({ name, ...tool }, i) => {
    const state = states[(i + tick) % states.length];
    return { id: `demo-${i}`, displayName: name, seatKey: `desk-${i}`, kind: "TOOL" as const, role: { name: "AI 工具" }, tool,
      binding: { kind: "WORKER_SELECTOR", worker_id: tool.workerId, runtime: tool.runtime }, maxConcurrency: 1,
      activity: { state, reason: "這是示範任務", missionId: `demo-mission-${i}`, missionTitle: titles[i], workerName: tool.workerName, runtime: tool.runtime, model: tool.models[0], activeCount: ["WORKING", "REVIEWING", "DELIVERING"].includes(state) ? 1 : 0 } };
  });
  return {
    observedAt: now, members, workerSummary: { total: 3, online: 3 },
    orchestrator: { state: tick % 2 ? "REVIEWING" : "PLANNING", reason: "示範動畫：Hermes 規劃與審閱姿態", missionTitle: "安排團隊的下一步", activeCount: 1 },
    board: { todo: 1, active: 2, attention: 1, completed: 1, closed: 0, results: 1 },
    missions: titles.map((title, i) => ({ id: `demo-mission-${i}`, title, phase: i === 2 ? "COMPLETED" : "EXECUTING", control: "ACTIVE", waitReason: i === 4 ? "WAITING_OWNER" : null, bucket: (["active", "active", "completed", "todo", "attention"] as const)[i], hasResult: i === 2, updatedAt: now })),
    recentEvents: [{ id: "demo-event", type: "step.execution.created", missionId: "demo-mission-0", title: "示範：Hermes 已安排工作", at: now }],
  };
}
