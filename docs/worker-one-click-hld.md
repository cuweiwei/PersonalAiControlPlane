# Worker 一鍵安裝高階設計

## 目標

從 PA 的「新增裝置」取得對應 Windows 或 macOS 的安裝檔，下載後在該機器開啟。安裝器自備 Node.js、Worker 程式與依賴，使用下載時選定的 PA，不需要輸入網址、貼 API key、手動設定 PATH 或回 PA 做第二次裝置核准。同一個使用者重裝保留 Worker 身分、資料、工作區和明確的停用設定。

機器開機且 PA 網路可用時回報裝置已連線。登入前使用低權限開機服務回報，登入後由既有使用者背景 Worker 派工。PA 分開呈現裝置上線與可執行，避免把還無法讀取使用者憑證或桌面程式的裝置排入工作。睡眠、網路未就緒和 FileVault 開機解鎖前仍受平台限制。

## 現況

| 項目 | 現有行為 | 缺口 |
| --- | --- | --- |
| macOS | 安裝腳本下載 Node.js 和 Worker，建立 Aqua LaunchAgent | 需要先在終端機執行，GUI 登入才啟動 |
| Windows | PowerShell 安裝腳本建立目前使用者的 Interactive Scheduled Task | 需先執行命令，使用者未登入時不啟動 |
| 註冊 | 新 Worker 送出申請，管理員在 PA 再次核准 | 安裝檔無法承接操作前已完成的擁有者授權 |
| 工具 | 預設探測 Ollama、LM Studio、oMLX。OpenCode 與 Codex 須明確啟用，Claude Code 缺執行器 | macOS 與 Windows 的背景 PATH 不保證可找到 CLI，也無法區分已安裝、已登入和可派工 |
| 可用性 | CLI agent 執行要求受控工作區 | 安裝後缺少一個可直接指派的工作區 |

## 設計

1. PA 擁有者下載短效且限平台的安裝檔，下載本身就是核准一台新 Worker 的動作。保留 CLI 指令和手動核准給未攜帶邀請的舊版流程。
2. 每台機器維持既有使用者 Worker，透過 Keychain 或 DPAPI 保存身分。開機回報使用同一個 Worker ID 和另一個只允許寫入存活訊號的憑證。開機程序不需要使用者登入、工具帳號或可派工的 Worker 憑證。
3. 安裝器自動準備專用受控工作區，保留既有路徑與來源。預設探測現有 OpenCode 2、Codex、Claude Code、Ollama、LM Studio、oMLX。環境中的工具授權和模型沿用使用者現有設定。第三方程式缺少、尚未登入或伺服器未啟動時顯示實際狀態。
4. PA 依工具回報和已核准的能力派工。使用者提供的既有專案維持原本的工作區與審核規則。開機服務永遠不能領工作、執行工具、讀取使用者的工具憑證或寫入工具可用性。
5. 用 CI 驗證安裝工件和兩種啟動定義。正式驗收包含重開機未登入、登入、暫時斷網、再次安裝、不同平台六項工具的實際狀態。使用者應能從同一頁理解等待的原因。

## 平台邊界

- macOS 使用系統 LaunchDaemon 做開機回報，現有 LaunchAgent 執行使用者工具。Windows 使用開機排程和內建 LocalService 回報，原 Interactive 任務執行工具。首次建立系統層級項目需要一次作業系統管理員核准。
- 現有正式 PA 透過 Tailscale。Windows 的登入前回報需要 Tailscale Run unattended。macOS 的 App Store 與 Standalone GUI 版本在登入後提供連線。若要在登入前回報，系統必須已有可到達同一 PA 的網路路徑，例如既有的系統 `tailscaled` 或區域網路的 HTTPS 入口。
- oMLX 以支援的 Apple Silicon macOS 環境驗收。Windows 上有相容服務時可沿用端點整合，無本機 oMLX 時顯示不可用。
- Worker 安裝只準備 PA 元件和 Node.js。工具授權、第三方登入或模型下載由工具本身管理。下載腳本與正式簽名的原生套件有不同的作業系統信任提示。

## 平台參考

- [Apple Launch Daemons and Agents](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)
- [Microsoft Task Scheduler 登入模式](https://learn.microsoft.com/en-us/windows/win32/api/taskschd/ne-taskschd-task_logon_type)
- [OpenCode CLI](https://opencode.ai/docs/cli)
- [Claude Code 自動化](https://code.claude.com/docs/en/overview)
- [oMLX 的平台需求](https://omlx.ai/)
- [Tailscale Windows 無人值守](https://tailscale.com/docs/how-to/run-unattended)
- [macOS 上的三種 Tailscale 版本](https://tailscale.com/docs/concepts/macos-variants)
