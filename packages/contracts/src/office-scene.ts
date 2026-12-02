/** Read-only presentation of persisted Office evidence. Animation never advances work. */
export type OfficeActivityState = "IDLE" | "WORKING" | "PLANNING" | "REVIEWING" | "DELIVERING" | "WAITING" | "OFFLINE" | "ERROR" | "UNKNOWN";
export type OfficeBindingStatus = "MATCHED" | "MISMATCH" | "STALE" | "UNAVAILABLE";
export interface OfficeActivity {
  state: OfficeActivityState;
  reason: string;
  missionId?: string;
  missionTitle?: string;
  taskId?: string;
  taskTitle?: string;
  stepKey?: string;
  workerId?: string;
  workerName?: string;
  runtime?: string;
  model?: string;
  bindingStatus?: OfficeBindingStatus;
  configured?: { workerId?: string; runtime?: string; model?: string; capabilities?: string[] };
  observed?: { workerId?: string; workerName?: string; status?: string; fresh?: boolean; runtimes?: string[]; capabilities?: Array<{ id: string; runtime?: string; status?: string }>; models?: Array<{ runtime: string; model: string; status?: string; present?: boolean }> };
  activeCount: number;
}
export interface OfficeSceneMember {
  id: string;
  displayName: string;
  seatKey: string;
  kind: "ROLE" | "WORKER" | "TOOL";
  role: { name: string };
  binding: Record<string, any>;
  maxConcurrency: number;
  activity: OfficeActivity;
  tool?: { workerId: string; workerName: string; runtime?: string; capabilities: string[]; models: string[] };
}
export interface OfficeSceneMission {
  id: string;
  title: string;
  phase: string;
  control: string;
  waitReason: string | null;
  bucket: "todo" | "active" | "attention" | "completed" | "closed";
  hasResult: boolean;
  updatedAt: string;
}
export interface OfficeSceneData {
  observedAt: string;
  members: OfficeSceneMember[];
  workerSummary: { total: number; online: number };
  orchestrator: OfficeActivity;
  board: { todo: number; active: number; attention: number; completed: number; closed: number; results: number };
  missions: OfficeSceneMission[];
  recentEvents: Array<{ id: string; type: string; missionId: string; title: string; at: string }>;
}
