# Personal AI Control Plane v2 — 使用說明

## 啟動 Control Plane

需要 Node.js 22.19+：

```bash
npm ci
npm run build:web
npm start
```

本機預設入口是 `http://127.0.0.1:8080/`。健康檢查為 `/healthz`，可寫 readiness 為 `/readyz`。Control Web 提供 Dashboard、Tasks、Workers、Models、Systems、Settings。

## 工作總覽、查找與成果

首頁分開顯示進行中工作、派工受阻超過 24 小時、最近成果與待處理事項。「最近 24 小時完成」按任務完成時間計算；派工受阻的時間依目前執行輪次判定。從「最近成果」開啟任務後，頁面會定位到成果區。

任務頁以網址保存已送出的搜尋、狀態、排序與頁面游標，可複製網址或用瀏覽器上一頁／下一頁還原查找。搜尋支援任務名稱、ID、來源參照及指定執行目標；輸入後稍候會自動搜尋，按 Enter 可立即送出。任務詳情的「返回任務清單」會保留原條件與捲動位置。若游標已過期，選「帶著條件回第一頁」重新載入同一查找條件。

詳情頁先顯示狀態、已知阻礙與執行目標，再於「成果」選擇目前或歷史輪次。輸出檔案提供預覽或原生下載；輸入檔案與事件紀錄位於技術資訊區。Hermes 傳輸狀態及回執分開列出。取消、重跑及投遞重送會顯示伺服器回覆；若網路中斷而結果未明，使用「查詢原操作結果」沿用相同請求 key 確認，不要另開一筆操作。

窄螢幕可用單欄任務清單與行內成果預覽。鍵盤使用 Tab 移動，Enter 開啟連結或送出搜尋；即時更新中斷時，已載入資料仍可查閱並可手動更新。

## 安裝 Worker

1. 使用 PA 擁有者帳號開啟「執行裝置 → 新增裝置」，選擇 Windows 或 macOS，下載短效安裝檔。
2. 在要加入的裝置開啟安裝檔。Windows 開啟 `.cmd`。macOS 解壓 ZIP，再開啟 `.command`。第一次啟用開機回報時，作業系統會要求管理員核准。安裝器會準備 Node.js、Worker 程式與使用者背景服務，並帶入 PA 網址和這台裝置的配對授權。
3. 回到「執行裝置」看狀態。「開機回報在線」表示已收到系統開機回報。登入後，Worker 開始回報心跳與工具的可用狀態。工具就緒且已授權時可接受工作。

macOS 的使用者工具在登入後執行，Windows 使用互動使用者排程。兩個平台的開機回報都需要作業系統已開機、機器未睡眠，而且可以連到 PA。正式 PA 走 Tailscale，Windows 要在登入前連線需使用 Run unattended，Mac GUI 版 Tailscale 則要等登入後才連線。如下載檔已過期，從 PA 重新下載。有效的既有裝置重裝會保留身分、資料及工作區。

| 工具 | 自動偵測資訊 |
| --- | --- |
| OpenCode 2 | 原生 CLI 版本和已登錄工作區的 agents，沿用本機模型及帳號 |
| Codex | 原生 CLI 和登入狀態，沿用本機設定 |
| Claude Code | 原生 CLI 和登入狀態，支援文字結果 |
| Ollama | 本機 `127.0.0.1:11434` 的模型 API |
| LM Studio | 本機 `127.0.0.1:1234/v1` 的模型 API |
| oMLX | 受支援 Apple Silicon Mac 上的本機 `127.0.0.1:8000/v1` 模型 API |

工具本身需要已安裝，並依各自的設定登入、啟動服務或下載模型。新增裝置時會準備 `pai-default`，供工具使用專用工作區。OpenCode 與 Codex 的程式碼工作使用既有能力授權。Computer Use 可在安裝時用 `PAI_CUA_ENABLED=true` 明確啟用，並依平台授予桌面權限及 `computer.use` 能力。

使用命令安裝或加入 Linux 時，沿用「新增裝置」提供的指令和 Pending enrollment 流程。macOS 憑證由 Keychain 保存，Windows 憑證由互動帳號的 DPAPI 保存。被移除的 Worker 憑證會失效；如要重新加入，先在原裝置明確執行 `reset`，再依新增裝置流程配對。手動安裝適合本機開發環境。

```bash
npm run worker:cli -- enroll --origin http://127.0.0.1:8080
# 在 PA 核准提出申請的裝置後啟動
npm run worker:cli -- start --origin http://127.0.0.1:8080
npm run worker:cli -- status --origin http://127.0.0.1:8080
```


## 啟用執行能力

Worker 會自動探測 oMLX、LM Studio 與 Ollama 的本機標準 API；未安裝或尚未啟動的 runtime 只會回報 `UNAVAILABLE`，不會產生模型或接收該 runtime 的工作。若要停用探測，可在啟動前設定：

```bash
PAI_OMLX_ENABLED=false \
PAI_LMSTUDIO_ENABLED=false \
PAI_OLLAMA_ENABLED=false \
npm run worker:cli -- start
```

oMLX 預設連到 `http://127.0.0.1:8000/v1`，並從使用者的 `~/.omlx/settings.json` 讀取 API key（只用於本機請求，不會送到 Control Plane）。可用 `PAI_OMLX_BASE_URL`、`PAI_OMLX_API_KEY_FILE` 覆寫。若 oMLX API 仍要求 key 但 key file 不可讀，Worker 會以 `/health` 顯示已載入的 default model，但 capability 與 model 會標記為 `UNAVAILABLE`，避免誤派工。LM Studio 可用 `PAI_LMSTUDIO_BASE_URL` 覆寫；Ollama 可用 `PAI_OLLAMA_BASE_URL` 覆寫。Codex、Python 需要 `PAI_CODEX_ENABLED` / `PAI_PYTHON_ENABLED` 和 logical workspace map；command executor 預設關閉，只有靜態 `PAI_COMMAND_PROFILES_JSON` 且 owner 明確啟用時才會接受。

## Hermes task API

Hermes 建立 task 時送 snake_case payload：

```bash
curl -X POST http://127.0.0.1:8080/api/v2/tasks \
  -H 'content-type: application/json' \
  -d '{"source":"hermes","title":"Local inference","task_type":"llm.inference","instruction":"Summarize this","context":{},"payload":{"prompt":"hello"},"execution":{"capabilities":["llm.inference"],"runtime":"auto","model":{"mode":"any"},"resources":{}},"limits":{"timeout_seconds":900,"max_attempts":2},"priority":"normal","input_artifact_ids":[]}'
```

查詢：`GET /api/v2/tasks`、`GET /api/v2/tasks/:id`、`GET /api/v2/tasks/:id/events`。可對 `QUEUED` / `ASSIGNED` / `RUNNING` task cancel，對 `FAILED` task retry。結果會透過設定好的 `PAI_HERMES_URL` 和 `PAI_HERMES_TASK_EVENT_PATH` callback；Control Plane 不代替 Hermes 解析或決定結果。

## Production cutover

production compose 是單一 service，使用 immutable image digest、單一 `/data` bind root 和 external `personal-ai-network`。正式操作順序：

1. CI 通過 check、typecheck、test、web build 並 publish image。
2. 將 repository `compose.prod.yml` 上傳至 deployment gateway 的 staging directory。
3. `validate` 成功後才 `deploy`，再以 `status`、`/healthz`、`/readyz` 驗證。
4. 改版沒有 migration；舊資料若需保留，先由 owner/operator 封存至 `/data/legacy/v1/`，新版本使用全新的 `controlplane.db`，所有 Worker 重新 enrollment。

不要把 production secret 寫入 repository 或 compose；不要直接呼叫 NAS Docker、root filesystem 或修改 root-owned compose。
