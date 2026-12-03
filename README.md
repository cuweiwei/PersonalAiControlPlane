# Personal AI Control Plane v2

NAS 上的 execution control plane：Hermes 負責思考與規劃，ContextHub 負責長期語意記憶，Control Plane 管理 Task/Worker/dispatch/result，Worker 執行具體工作。

設計文件：

- [Hermes 中控大腦第二版 HLD](docs/hermes-control-brain-v2-hld.md) — Telegram／Hermes 入口、自主決策與全中控業務工具（核心已本機實作，待 live 驗收）
- [Hermes 中控大腦第二版 Detailed Design](docs/hermes-control-brain-v2-detailed-design.md) — 協定、資料、狀態機、排程、交付與驗收規格
- [Requirements](docs/personal-ai-control-plane-requirements.md)
- [HLD](docs/personal-ai-control-plane-hld.md)
- [虛擬辦公室 HLD（設計提案）](docs/virtual-office-hld.md)
- [虛擬辦公室 Detailed Design（待實作規格）](docs/virtual-office-detailed-design.md)
- [Detailed Design](docs/personal-ai-control-plane-detailed-design.md)
- [Worker 一鍵安裝 HLD](docs/worker-one-click-hld.md)
- [Worker 一鍵安裝 Detailed Design](docs/worker-one-click-detailed-design.md)
- [使用說明](docs/personal-ai-control-plane-user-guide.md)
- [Implementation Status](docs/implementation-status.md)

## Local development

需要 Node.js 22.19+：

```bash
npm ci
npm run check
npm run typecheck
npm test
npm run build:web
npm start
```

本機 Control Web 預設在 `http://127.0.0.1:8080/`；health 是 `/healthz`，readiness 是 `/readyz`。

## Worker

使用 PA 擁有者帳號開啟「執行裝置 → 新增執行裝置」，選擇 macOS 或 Windows，下載並在要加入的裝置開啟安裝檔。下載時先完成配對授權。Linux 與手動命令仍透過 Pending enrollment 核准。

安裝器準備 Node.js、使用者背景服務與開機回報。開機回報在作業系統和 PA 網路可用後啟動，首次安裝需要作業系統管理員核准。使用者登入後，Worker 會探測本機已安裝的 OpenCode、Codex、Claude Code、Ollama、LM Studio 和 oMLX。重裝保留原有裝置身分及工作區，工具能力變動仍依原有授權規則處理。

正式環境設定 `PAI_ADMIN_LOGIN` 為管理者的 Tailscale 登入帳號，`PAI_ADMIN_TRUSTED_PEER` 為 Control Plane 實際收到的 Serve TCP peer 位址，`PAI_CONTROL_PLANE_ENTRY_URL` 為 Serve 的公開入口。以正式入口確認管理頁可顯示核准操作後，再進行新增裝置驗收。

手動啟動與診斷仍可使用：

```bash
npm run worker:cli -- enroll --origin http://127.0.0.1:8080
# 啟動後在 Control Web 的新增執行裝置頁核准
npm run worker:cli -- start --origin http://127.0.0.1:8080
npm run worker:cli -- status
```

Worker 以 outbound WebSocket 連線。macOS 用 Keychain，Windows 用互動使用者的 DPAPI 保存派工憑證。管理頁分開顯示開機回報、登入後連線和派工資格。工具需使用本機帳號、模型及授權，既有 `PAI_*_ENABLED=false` 可以停用個別執行器。被移除的裝置必須明確執行 `reset` 才能重新配對。平台操作和各工具前置條件見[使用說明](docs/personal-ai-control-plane-user-guide.md#安裝-worker)。

## GoosePC 的 OpenCode agents

使用執行 Windows Worker 的同一帳號安裝並登入 OpenCode 2。Worker 會自動偵測原生 CLI。若既有安裝明確停用 OpenCode，可用 `PAI_OPENCODE_ENABLED=true` 重新啟用。自訂安裝路徑可用 `PAI_OPENCODE_EXECUTABLE` 指向原生執行檔。待 GoosePC 回報可用後，在裝置詳細頁授權程式碼派工。

Hermes 從 `find_capabilities` 取得 Worker ID 及該工作區的 `opencode_agents`。派工使用 `task_type: "opencode"`、`requirements.required_worker`、`requirements.workspace_ref: "goosepc-main"` 與 `input.agent`。主 agent 使用 `input.agent_mode: "primary"`，子 agent 使用 `"subagent"`。任務詳情會顯示 OpenCode 本機工作階段證實的執行者。

若要允許名稱為 `reviewer` 的子 agent，在 GoosePC 的 OpenCode v2 工作區設定加入專用主 agent。主 agent 的最後兩條規則會封鎖工具並只開放指定委派，子 agent 自己的配置決定其可用工具。

```json
{
  "agents": {
    "pai-hermes-delegate-reviewer": {
      "mode": "primary",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "deny" },
        { "action": "subagent", "resource": "reviewer", "effect": "allow" }
      ]
    }
  }
}
```

## Architecture boundary

Control Plane 使用一個 process/container、一個 `controlplane.db` 和一個 `/data` artifact root。Hermes brain v2 以 additive migration 保留既有 v1 Task／Mission run，只有設定啟用且 request 指定 `brain_protocol_version=2` 才建立 supervisor decision lane。Production image 必須經 CI immutable publish 與 NAS deployment gateway。
