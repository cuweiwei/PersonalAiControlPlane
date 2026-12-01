# Control Web 下一輪可用性改善計畫

2026-12-02 · 規格已可交付實作 · 本次交付計畫與詳細設計

## 目標

優先改善 Hermes 交辦後的三項操作，讓使用者能找到那筆工作、判斷要等還是要介入，以及拿到成果。這輪涵蓋 Control Web 的 `/`、`/tasks`、`/tasks/:id` 與相關導覽。使用者是平常查看自己交辦工作、遇到阻礙時處理的操作者。

## 現況與優先順序

以下是本機 checkout 的程式證據，基於 `26284f7` 與當時未提交的工作樹。操作頻率與時間目標是規劃假設，尚無使用者測試或正式環境數據。

| 優先 | 需求 | 現況 | 交付 | 驗收 |
| --- | --- | --- | --- | --- |
| 主流程 | FR-01 工作總覽 | 首頁「正在推進」混入結果，「今日已完成」以建立時間回推，派工受阻與持久化待處理使用近似名稱 | 首頁可直達進行中工作、已完成成果與待處理中心，明示各區的資料含義 | AC-01、AC-02 |
| 主流程 | FR-02 找回任務 | 搜尋改動或收到事件時整區卸載，可能失焦。路由只比對 pathname，分頁缺少明確返回及過期復原 | 搜尋、篩選、分頁可重現。回到任務清單能接續原查找 | AC-03、AC-04 |
| 主流程 | FR-03 狀態與操作回饋 | 詳情偏原始欄位，平台 v2 取消缺少要求的 idempotency key。操作失敗可能遮住詳情 | 先看到最新狀態、阻礙與下一步。取消、重跑與重送可辨識成功、衝突與結果未明 | AC-05、AC-06、AC-07 |
| 主流程 | FR-04 取得成果 | 首頁的最近成果無任務連結。檔案預覽通往 JSON API，輸入、輸出及歷史輪次混列 | 從首頁直達任務成果，分輪次閱讀、預覽和下載，清楚看到 Hermes 投遞狀態 | AC-08、AC-09 |
| 共通驗收 | FR-05 操作可及性與更新 | 同站連結一律被 SPA 攔截，SSE 事件使頁面重新讀取 | 小螢幕和鍵盤可走完主流程，更新保留焦點、結果、捲動與既有連結行為 | AC-10、AC-11 |

本輪沿用 Hermes 的交辦入口、既有派工／執行／投遞規則與 Attention 操作。Mission 建立導引、裝置 onboarding、跨類型統一搜尋是後續候選項目。裝置與 OpenCode 已有本機改動，實作時從當時的最新工作樹接續。

## 三條使用路徑

| 路徑 | 起點 | 預期完成 | 復原 |
| --- | --- | --- | --- |
| UJ-01 繼續追蹤工作 | 開首頁，或已知部分任務名稱 | 點進進行中工作，或用任務頁搜尋，從詳情可回到原條件 | 連線失敗時保留同條件的已載入結果。舊分頁失效時可帶著條件回第一頁 |
| UJ-02 處理卡住的工作 | 首頁出現派工受阻，或任務詳情顯示失敗、停機對帳 | 看見已知原因與可行下一步。確認後送出適用的操作並看到伺服器回報 | 修訂衝突時取得最新資料後再決定。回應遺失時以同一請求確認原操作 |
| UJ-03 取回成果 | 首頁的最近成果 | 一次點擊到任務成果，再一次點擊開啟可預覽檔案或下載。可辨識 Hermes 投遞狀態 | 檔案過期、遺失或無法預覽時，在成果區顯示原因與仍可用的選項 |

## 實作順序

估計單人 **5–7 個工作天**。估算含本機瀏覽器驗收，前提是現有資料契約與相關工作樹變動沒有重大漂移。

| 順序 | 工作包 | 交付與驗證 | 估計 |
| --- | --- | --- | --- |
| 1 | 固定版型草圖與資料樣本 | 用既有樣式確認首頁、清單與詳情的桌面／手機資訊順序。使用固定假資料涵蓋成功、派工受阻、結果未明和部分成果 | 0.5–1 天 |
| 2 | 接通主流程 | 接上真實 dashboard 投影、清單網址狀態與任務詳情。做到任務→成果與任務→原因／下一步。以本機 SQLite fixture 驗證 AC-01 至 AC-05、AC-08、AC-09 | 2.5–3 天 |
| 3 | 完成復原與操作驗收 | 補齊取消／重跑／重送、SSE 與連線復原、鍵盤／手機、導覽和檔案退化情境。驗證 AC-06、AC-07、AC-10、AC-11，更新操作手冊並跑完整檢查 | 2–3 天 |

固定草圖供實作時核對。三個工作包在後續獲准實作後可連續完成。

## 驗收方式

- 用本機種子資料走三條端到端路徑。補測舊的 legacy 任務、平台 v2、SSE 斷線、舊分頁、操作回應遺失、檔案過期與 Hermes 投遞失敗。
- 以 **1440 px** 與 **390 px** 瀏覽。用鍵盤搜尋、切頁、開詳情、預覽與返回。桌面與手機版各核對一次點擊從首頁已完成項目開到成果，以及下一次點擊預覽或下載。
- 規劃目標為使用者能從已知標題在 **30 秒內**找回任務，並從預先準備的受阻案例在 **15 秒內**說出目前原因和下一步。這兩項可在本機或測試環境計時，保留案例與測得時間，供後續比較。
- 完成條件是詳細設計 AC-01 至 AC-11 通過、`npm run check`、`npm run typecheck`、`npm test` 與 `npm run build:web` 通過，並記下實際瀏覽器驗收證據。正式部署適用既有授權流程。

## Codex Execution Contract

接手實作時，先讀本計畫、詳細設計與適用的 `AGENTS.md`，再確認路由、任務資料契約與未提交改動是否有實質漂移。沿用使用者屆時授權的執行方式及邊界。遇到會影響公開契約、權限或驗收的阻礙才提出確認。完成各項驗收後回報實作、驗證證據與剩餘限制。

## 本機實作驗證紀錄（2026-12-02）

- 已完成 FR-01 至 FR-05 的 Control Web／Control Plane 本機實作，保留原 dashboard 欄位並新增 `workOverview`；操作手冊補上總覽、任務查找、成果與操作結果未明的復原說明。
- `npm run check`、`npm run typecheck`、`npm test`、`npm run build:web` 通過。完整測試為 129 pass、0 fail、1 skip；skip 原因是未設定 `HERMES_SOURCE_ROOT`。Web build 仍提示現有 Office scene chunk 超過 500 kB。
- 本機 Chromium 驗收涵蓋 1440 px／390 px、首頁成果鍵盤導覽與焦點、HTML 文字純文字預覽及原生下載、任務 URL／上一頁／詳情返回焦點／過期 cursor 復原、同頁 query-only 導覽、SSE target filtering 與 burst 限流、停機等待原因與裝置入口、binary／過期／遺失檔案、預覽截斷與歷史輪次、操作回應遺失後用同 key/body replay（含空 202 不清除 pending）。
- 操作計時目標仍需由使用者或研究者以固定案例實測；目前工作樹不是正式環境，未驗證真實 Hermes 回執、正式資料規模或部署狀態。

[詳細設計與驗收矩陣](./control-web-usability-next-round-detailed-design.md) · [現有操作手冊](./personal-ai-control-plane-user-guide.md) · [待處理中心實作狀態](./attention-center-implementation-status.md)

## 2026-12-02 Production release verification

- Source commit: `655767acf92c3c3bdab5715887753b37ee8e80ea`; CI run [46769187973](https://github.com/cuweiwei/PersonalAiControlPlane/actions/runs/46769187973) passed check, typecheck, tests, web build, Windows installer parsing, and image publication.
- Immutable image: `ghcr.io/cuweiwei/personal-ai-control-plane@sha256:d5ebe1c52951bd638bd7d2bd7a1d2af84a768c75a73e93ca4956abdb90e8daeb`; production Compose pin commit: `2599812853ff22e68a06ac1b66420d98940e2ff9`; staged Compose SHA-256: `6e39e7359962aa406ea548d7abdb772a55df9995a77b67c387abc88f1e123ff0`.
- `/usr/local/bin/deployment PersonalAiControlPlane validate`, `deploy`, and `status` succeeded. Runtime RepoDigest matched the pin, OCI revision matched the source commit, and the service reported `running/healthy` with restart count 0.
- Post-deploy read-only smoke: `/healthz`, `/readyz`, `/api/v2/dashboard`, `/tasks`, and task detail returned 200. Dashboard retained all six legacy fields and exposed `workOverview`; `/tasks` served the new hashed JS/CSS assets. One existing SUCCEEDED task detail returned its current run and result. No production task or Mission was created or changed.
- Before deployment, RUNNING and ASSIGNED task counts and active Mission count were all 0. No schema migration was added; the existing `/data` bind was retained. Gateway preserved the previous Compose at `/volume1/docker/PersonalAiControlPlane/backups/docker-compose.20261202-072530.yml`; previous image digest was `sha256:6387c05891bdaffd817565a175ef30ab431c4a9d437accecdd6296101af1d794`.
- A clean release checkout passed `npm run check`, `npm run typecheck`, `npm test` (119 pass, 0 fail, 1 optional skip because `HERMES_SOURCE_ROOT` was not configured), and `npm run build:web`. Separate Chromium review passed all 12 assertions at 1440 px and 390 px. The build retains the existing >500 kB Office scene chunk warning.
