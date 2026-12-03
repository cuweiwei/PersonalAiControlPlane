# Worker 一鍵安裝詳細設計

## 下載、配對與相容性

- 入口沿用 `/workers/new`。新增裝置頁的有權限使用者可選 macOS 或 Windows 下載安裝檔。保留指令版與 Linux 路徑。
- 伺服器向擁有者發行至少 256 位元隨機的邀請，短效、限平台、限用一次，資料庫只存雜湊。使用原有管理端授權和註冊開關。產生下載必須為具授權的 POST，回應禁止快取。邀請未出現在命令列、URL、遙測或服務環境，經受限本機檔或程序範圍變數交給安裝器並於領取後清除。
- 新 worker 的 registration POST 可附邀請。限同平台，邀請驗證與認領使用同一資料庫交易。網路中斷後允許同一個註冊秘密重取同一註冊及同一身分，其他設備無法重播。重裝沿用既有 token。沒有邀請時走既有 Pending 流程。邀請失效提供可執行的下載提示。
- 公開下載內容固定同一個 Worker 原始碼 revision、安裝器 revision 和 PA HTTPS origin。不能從可變動 `main` 取得後續執行內容。只下載或執行安裝檔不代表已連線。
- macOS 下載 ZIP，解壓後開啟保留執行權限的 `.command`。Windows 開啟 `.cmd`，由 PowerShell 啟動安裝器。沿用平台的簽署與安全政策。下載工件由擁有者在目標機開啟。

## 開機回報和登入 Worker

- 登入 Worker 沿用 outbound WebSocket 與 HTTP fallback，依原設定儲存 token 和輪替。工具可用狀態、Worker 心跳及排程仍屬此程序。Worker 退出或網路恢復後由既有 OS supervisor 和重連流程復原。
- 開機回報是另一個低權限常駐程序。安裝時從已配對的本機 Worker 取得 `workerId` 和用途受限的 token，並保存至 OS 存取控制保護的專屬資料夾。服務的程式檔、origin 和啟動定義由管理員安裝並保護。不得從一般使用者可寫入的目錄啟動系統服務程式。
- `pai-worker boot-config --output <path> --origin <origin> --data-dir <existing>` 只寫入開機回報憑證 JSON，禁止將 token 印到 stdout 或傳給子程序參數。格式為 `{workerId, token, origin}`。呼叫端需要以現有 Worker 使用者身分執行，並維持暫存檔的私密權限。
- `packaging/shared/worker-boot-presence.mjs` 用 Node.js 執行，唯一參數為該 JSON 的絕對路徑。預設每 30 秒呼叫 `POST /api/v2/worker/boot-presence`，使用 `Authorization: Bearer <boot token>` 和 `{worker_id}`。HTTP 有五秒逾時，失敗時可重試，沒有工作領取或執行程式邏輯。
- token 從正式 Worker token 之雜湊與用途標識派生。PA 用同一 Worker 的有效 token 雜湊驗證並計入到期、停用及移除狀態。開機 API 只能更新裝置存活時間。現有 Worker 管理輸出擴充 `bootPresence` 的時間與新鮮度，現有 `connection` 與 scheduler 不使用這個時間。
- Windows 內建 LocalService 安全識別碼和開機觸發執行。macOS 系統 launchd domain 搭配 `daemon` 帳號。系統服務只執行隔離的 heartbeat script，保留使用者層級的執行器。安裝或升級時如有執行中工作，保留既有安全處理。
- 登入前需要 DNS、HTTPS 與可用的出站路由。使用現有 PA Tailnet 時，要用 Windows Run unattended 或在 Mac 開機時已可使用的網路路徑。安裝器沿用機器的網路設定。

## 工具與派工

| 顯示 | runtime | 探測與執行 |
| --- | --- | --- |
| OpenCode 2 | `opencode` | 讀取 CLI 版本與工作區原生 agent 清單，保留既有 v1 相容，v2 使用既有命名 agent 邏輯與 receipts |
| Codex | `codex` | 探測 CLI 與登入狀態，沿用 sandbox、workspace 及 diff 收據 |
| Claude Code | `claude` | 探測 CLI 與登入狀態，有限時間的 headless JSON 呼叫，初始模式提供文字回覆 |
| Ollama | `ollama` | `127.0.0.1:11434` 的原生 API |
| LM Studio | `lmstudio` | `127.0.0.1:1234/v1` 的模型 API |
| oMLX | `omlx` | `127.0.0.1:8000/v1` 的模型 API及原本的本機憑證來源 |

macOS 與 Windows 擴展可信的發行商、使用者安裝目錄和系統 PATH 候選，支援含空格路徑。偵測不需要 shell profile，受逾時限制，正常繼續回報。用已有工具的登入資訊，探測不發出付費模型請求。既有 `PAI_*_ENABLED`、執行檔、端點及 config 明確覆寫自動預設。缺少程式或模型時不會假報可用。

預設工作區 `pai-default` 位於 Worker 自己的資料目錄，供安裝後第一次派工使用。工作區使用正規化路徑並保留明確的本機設定。驗證過的本機推理沿用既有自動授權。OpenCode、Codex 和 Claude Code 使用現有能力授權。工具需使用 Git 專案才能產生程式碼變更證據時，優先使用機器上已安裝的 Git。

## 驗收

- 冷安裝 Windows 與 macOS，無預裝 Node 和 Git，安裝器啟動後可自行連線。開機前網路未就緒攔不住後續重試。
- 重開機而未登入時，PA 收到 boot presence，工具無派工資格。登入後，同 ID 上報工具；鎖定/解鎖、登出、短暫斷網、重裝都符合各自狀態。
- 每個 CLI 驗證探測、缺少、未登入、逾時及錯誤路徑。fixture 能覆蓋兩個 OpenCode 主要版本。HTTP fixture 驗證三組本機模型服務及沒有模型的情況。
- 邀請測試包含非擁有者、重播、到期、錯平台、斷線重試及關閉註冊。boot-only 憑證不能當 Worker 執行憑證，撤銷或 token 過期後不再接受開機回報。
- 對既有 Worker 驗證原身份、工作區、授權和手動註冊都可延用。實機受限時，分開記錄 fixture、原生平台執行與實際第三方模型呼叫的證據。

## 本機驗證紀錄（2026-12-03）

- Node.js 22.19 的 148 項測試、型別檢查、專案檢查與前端建置通過。
- macOS 使用原生解壓工具驗證下載的 `.command` 保留 `0755` 權限。Windows `.cmd` 內的 PowerShell、安裝器和提升權限後的排程定義均通過 PowerShell 剖析。
- 開機回報程序在第一次收到 HTTP 503 後重試成功。同一 Worker ID 的開機回報與登入後心跳分開判定。
- macOS 本機 Worker 從隔離的 PA 接到 Ollama `phi3:latest` 任務並成功回傳結果。官方 OpenCode `2.4.4` 原生 CLI 成功回報四個內建 agent。Codex 與 Claude Code 原生 CLI 另核對了登入狀態。
- 正式 PA 尚未部署本版。兩台實機未執行重開機及登入前回報驗收。macOS ZIP 目前尚未公證。
