# Control Web 下一輪可用性改善 Detailed Design

2026-12-02 · 規格已可交付實作 · [實作計畫](./control-web-usability-next-round-plan.md)

## 1. 範圍與資料權威

這輪處理工作總覽、任務清單、任務詳情和成果。Control Plane 繼續提供任務、輪次、派工、檔案及投遞資料。Web 做狀態呈現與既有操作的請求協調。Attention 持久化項目繼續由 Agent Work service 提供。任務讀寫同時支援既有 `legacy` 與 `platform_v2` 記錄。資料庫採用現有表與索引，部署可使用既有版本回滾機制。

## 2. 頁面與導覽

```text
總覽   任務   待處理   執行裝置   更多

工作總覽                              [開啟 Hermes]
進行中工作                            [查看進行中任務]
  任務標題 · 狀態 · 最後更新
派工受阻超過 24 小時                   [查看等待執行的任務]
  任務標題 · 主要原因 · 受阻起始時間
最近成果                              [查看已完成任務]
  任務標題 · 完成時間                   [查看成果]
系統狀態                              [查看系統]

任務                  [搜尋任務] [狀態] [清除條件]
  標題 · 狀態 · 最後更新               [開啟任務]
  [上一頁] [下一頁]

任務名稱 · 狀態                       [返回任務清單]
狀態與下一步                           [當下適用的操作]
成果                                  [輪次] [預覽] [下載]
Hermes 投遞                            [當下適用的重送操作]
執行紀錄                               [查看技術資訊]
```

- 首頁最近成果的標題與動作進入 `/tasks/:id#results`。載入後捲動到成果標題並移入焦點。再次刷新資料保留原位置。派工受阻從任務標題進入 `/tasks/:id`。待處理中心維持獨立的一級導覽項目，其內容仍走 `/attention`。
- 桌面可沿用清單右側預覽。每列用原生連結開啟詳情。若保留右側摘要，以有可見標籤的按鈕選取。窄版收成單欄，每列直接顯示標題、狀態與更新時間。頁面在 390 px 寬時維持可見的主要動作，長檔名與 ID 換行，技術長文只在內容容器內捲動。
- 控制項有可見標籤、焦點框及清楚的 disabled 語意。更新、成功用 `role="status"`，操作失敗或需介入用 `role="alert"`，只在訊息改變時公告。確認取消後焦點回到可操作的相鄰控制項。可用 `Esc` 關閉的預覽對話框需保留焦點在框內並在關閉後還給觸發按鈕。若用行內預覽，保持對應按鈕與區域的展開關聯。
- SPA 僅攔截已支援的同來源頁面路徑、未修飾的左鍵與當前分頁目標。使用 URL 物件維護 pathname、search、hash，`popstate` 時同步三者。API、download、外部、hash-only、`target` 指向其他視窗，以及有修飾鍵的連結由瀏覽器處理。保留 `/computers?session_id=…` 等既有深連結。

## 3. FR-01 工作總覽

`GET /api/v2/dashboard` 新增 `workOverview`，保留原有 keys 給既有消費者。以同一個伺服器時間 `t` 建立以下投影，時間皆為 ISO 8601。

| 欄位 | 內容與語意 |
| --- | --- |
| `observedAt` | 本次工作總覽的 `t` |
| `active` | `{ total, items }`。`purpose=USER`、未封存，狀態是 `QUEUED`、`ASSIGNED` 或 `RUNNING`。以 `TaskService.summary` 計算總數，`listPage` 依 `created_desc` 取 5 筆。每筆只回 `id`、`title`、`status`、`updatedAt` |
| `stalled` | `{ items }`。`task_dispatch_state` 連接 task，條件為 `purpose=USER`、未封存、`QUEUED`、`run_id IS current_run_id` 且有原因及 `blocked_since`。受阻起點取 `blocked_since` 與該輪建立時間中較晚者，舊資料取現有 `blocked_since`。只取起點 `<= t - 24h`，依起點由舊到新，再按 task ID，最多 5 筆。每筆回 `id`、`title`、`primaryReason`、`blockedSince`（ISO） |
| `recentResults` | `{ items }`。`purpose=USER`、未封存且 `SUCCEEDED`，`listPage` 依 `finished_desc` 取 5 筆。每筆回 `id`、`title`、`finishedAt`。可能包含較早完成的工作 |
| `completedLast24h` | 整數。`purpose=USER`、未封存且 `SUCCEEDED`，`finishedAt` 落在 `[t−24h, t)`。以 `TaskService.summary` 的 `finishedFrom`、`finishedTo` 計算。標籤「最近 24 小時完成」 |

`active` 提供日常追蹤，`stalled` 特別指出久候項目。同一任務可同時符合兩個檢視。派工受阻區的「查看等待執行的任務」指向 `/tasks?status=QUEUED`，首頁的進行中入口用 `/tasks?status=QUEUED,ASSIGNED,RUNNING`，已完成入口用 `/tasks?status=SUCCEEDED&sort=finished_desc`，實際網址由 `URLSearchParams` 產生。待處理導覽直接連 `/attention`，首頁派工受阻項目只在任務詳情查看。現有系統健康區保留 Hermes、ContextHub 入口與已知健康狀態。

每個區塊分別有空狀態文字。Dashboard 初次讀取失敗時顯示「重新載入」，按下實際重發 GET。背景刷新失敗保留已載入的總覽及最後觀察時間。舊 API 缺少 `workOverview` 時以既有 `recentTasks`、`latestResults` 陣列過濾可確定的狀態並標註有限快照。缺少可計算的總數、日期區間或有效受阻證據時用「暫無資料」，避免將一頁的長度或舊的 `summary24h` 當成新指標。

## 4. FR-02 任務清單與查找

### 4.1 查詢與歷史

| 網址參數 | 約定 |
| --- | --- |
| `search` | 350 ms debounce 後提交，Enter 立即提交。送出 trim 值。搜尋提示對應現有 API 可查的名稱、任務 ID、來源參照與**指定**執行目標 |
| `status` | 空值、既有單一狀態或 `QUEUED,ASSIGNED,RUNNING`。相同集合正規化成固定順序。無效狀態回到全部 |
| `sort` | 預設 `created_desc`。篩選「已完成」可使用 `finished_desc`，可從首頁既有連結進入。已完成之外的狀態使用預設排序 |
| `cursor` | 原始 opaque token，沿用 server 驗證。新搜尋、篩選或排序移除 cursor。既有 `purpose=USER`、`limit=50` 舊網址可讀，API 請求固定送出這兩個值 |

以網址為已提交條件的來源。輸入草稿獨立保留。搜尋提交、篩選變更及翻頁形成可返回的 history entry，連續打字只在 debounce 後提交。`popstate` 或同頁連結同步表單並取消未提交的 debounce。API 直接使用既有 `/api/v2/tasks` 查詢，前端顯示「本頁 N 筆」，以 `hasMore`／`nextCursor` 管理下一頁。用 history state 在每筆翻頁 entry 保存前一頁游標，上一頁導覽建立原查詢。直接分享有 `cursor` 的網址且無上一頁資訊時，提供「回第一頁」。

從任務清單進詳情時，利用本站 history state 附上來源清單網址、捲動位置與觸發項目 ID。返回時恢復該清單狀態，渲染完成後將焦點還給原連結，若該列已離開結果則給搜尋欄。詳情網址直接開啟時，返回目的地為 `/tasks`。只接受 pathname 精確為 `/tasks` 的站內來源。

### 4.2 清單請求狀態

- 搜尋工具列常駐。新搜尋條件載入中顯示結果區 loading。同一查詢背景重讀時保留資料、焦點、捲動與操作狀態。使用 `AbortController` 與 request identity，較早請求的成功或錯誤皆由當前 query key 隔離。
- 初次載入失敗提供可操作的重試。背景更新失敗顯示小型提示及最後成功時間。沒有符合項目時可清除查詢，無任務時顯示既有 Hermes 交辦入口。
- 收到 `CURSOR_STALE` 時保留搜尋、狀態與排序，停用下一頁並提供「帶著條件回第一頁」。同一查詢已有結果時標示這是上一次成功快照。修復時用 `replaceState` 移除失效 cursor 與翻頁歷史參照，再請求第一頁。
- 清單只把 `execution` 描述為指定目標。實際執行目標由詳情的 `resolvedExecution` 取得。未知值顯示「尚未分派」或「未提供」，視已知狀態而定。

## 5. FR-03 任務狀態、下一步與操作

`GET /api/v2/tasks/:id` 提供任務與輪次權威狀態。現有 `dispatch` 增加 `runId`，畫面只採信對應目前輪次的原因與受阻時間，受阻時間依 §3 取較晚的值。讀取舊 API 時，若有目前輪次，須能確認 `evaluatedAt` 位於該輪開始後才顯示原因。若任務與派工資料都缺少輪次，沿用 legacy 投影。按下列優先序選摘要提示，其他事實仍可在相應區塊查閱。畫面用一致的繁體中文詞彙，原始代碼、歷史 attempt 與 OpenCode requested／actual 紀錄放在執行紀錄。未知代碼用一般說明並保留原始值供診斷。

| 條件 | 主要訊息與下一步 |
| --- | --- |
| `platform_v2` 且 `waitingReason` 為 `STOP_RECONCILIATION`／`RECONCILIATION_REQUIRED`，或已失敗／取消但執行狀態 `UNKNOWN` 或資源 `HELD`／`RELEASING`／`UNKNOWN` | 「執行或停機結果待確認」。顯示停機／資源狀態，提供手動更新與已知裝置連結。待伺服器回報符合重跑條件才顯示重跑 |
| `QUEUED` 且有 `dispatch.primaryReason` | 顯示等待原因、`blockedSince` 及對應建議。離線／停用／暫停／需更新指向執行裝置。能力、模型、runtime、workspace 或 OpenCode agent 條件未滿足時，顯示應核對的指定條件。容量忙碌／等待閒置顯示可等待。其餘情況提供查看詳情的建議 |
| `QUEUED` 無派工證據 | 「等待派工」，原因未回報 |
| `ASSIGNED`／`RUNNING` | 已派送或執行中。顯示已回報的實際目標與時間。有可辨識的文字進度時顯示，缺資料時顯示「尚無進度回報」 |
| `FAILED` | 顯示已知失敗摘要及適用的重跑動作。系統原始錯誤可展開 |
| `SUCCEEDED` | 「執行已完成」，提供成果跳轉。驗證與投遞用各自的欄位顯示 |
| `CANCELLED` 且無已知待確認條件 | 「已取消」與伺服器回報的時間。其餘證據依可用性顯示 |

### 5.1 操作契約

| 動作 | UI 觸發條件 | 請求 |
| --- | --- | --- |
| 取消任務 | 狀態 `QUEUED`、`ASSIGNED`、`RUNNING`，顯示任務名稱與確認。平台 v2 有執行嘗試時預告需等待停機證據 | `POST /api/v2/tasks/:id/cancel`，`Idempotency-Key`，body `{ "expected_revision": revision }` |
| 重新執行 | 已失敗。平台 v2 額外確認 `executionCertainty` 與 `occupancy` 通過現有 `retryWithOptions` gate。點擊時說明會開新輪次並保留舊輪次 | `POST /api/v2/tasks/:id/retry`，`Idempotency-Key`，body `{ "expected_run_id": currentRunId, "expected_task_revision": revision }`。舊資料缺 run ID 時送出 revision 即可 |
| 重新投遞 | 選定輪次的回呼 `state` 是 `RETRY_WAIT` 或 `ATTENTION`。明示動作針對 Hermes 的投遞事件 | `POST /api/v2/tasks/:id/delivery/retry`，`Idempotency-Key`，body `{ "event_id": eventId }` |

發送前建立一筆使用者操作，凍結 endpoint、隨機 key 與 body。以同來源、同分頁 `sessionStorage` 保留每個 task 尚未確認的操作，資料只含任務 ID、操作種類及其 revision／run ID／event ID、key 與 body。儲存不可用時至少維持頁面記憶體。送出中鎖定同任務的其他寫入控制。操作回報走以下狀態，詳情資料可繼續查閱。

| 結果 | 後續行為 |
| --- | --- |
| 可辨識的 2xx 確認 | 取消核對同 task ID 及終態，重跑核對同 task ID 與新 `currentRunId`，重送核對同 task／event ID 與已知 `state`。清除 pending，立即讀詳情。取消回傳 `SUCCEEDED`／`FAILED` 時顯示該終態。已派送的 v2 任務回傳 `CANCELLED` 時先顯示「已提出取消」，直到伺服器確認結果與資源釋放。重跑顯示新輪次與狀態。重送依 `state` 顯示已安排、投遞中或已送達 Hermes |
| 已知業務拒絕 | 清除 pending，保留詳情與行內錯誤。`TASK_CHANGED`、`INVALID_TASK_STATE`、`RECOVERY_RECONCILIATION_REQUIRED`、`DELIVERY_NOT_FOUND` 或 `IDEMPOTENCY_CONFLICT` 立刻重新抓取並依最新狀態判斷操作資格。新操作由使用者再次確認 |
| 網路錯誤、逾時、5xx 或不可辨識的回應 | 「操作結果待確認」。按「查詢原操作結果」以相同 key 與 body 重送。恢復同分頁時先讀現況，再提供重送原請求。已載入的 GET 快照供判斷下一步。最新狀態與原回應各自標示 |

共用 `request()` 保留 `Error` 形態及既有 `message`，新增可讀取的 `status`、`code`、`requestId`，並讓這輪用到的端點將不可辨識的 2xx 視為未確認。由 server 保持 idempotency 和 revision 權威。配送重送使用每次使用者意圖的新 key，原意圖 replay 使用同 key，藉此支援同一事件在再次失敗後手動重送。現有後端對 `IN_FLIGHT`／`DELIVERED` 回當前資料，跑在不同頁籤的操作仍以後端回報為準。

## 6. FR-04 成果、檔案預覽與投遞

### 6.1 成果呈現

- 預設選 `currentRunId`，以 `runs` 提供歷史選擇。順序由新到舊。開詳情後保留使用者明選的輪次，只有預設跟隨模式會在出現新輪次時切換。明選輪次消失時切回目前輪次並提示。若舊記錄無輪次，提供「舊任務成果」，使用 task 級 `result`、無輪次 output 與無輪次 callback。
- 成果與檔案從當前的詳情 snapshot 投影。沿用 `TaskService.resultView` 的 run/result wrapper 語意，顯示文字依序取 `resultManifest.text`、`result.text`、`result.stdout`、`resultManifest.summary` 中首個非空字串。沒有結構化文字時，對有值的舊格式提供可展開的純文字表示。非終態輪次顯示「成果尚待產生」。終態且無正文時顯示該輪狀態與「沒有文字成果」，有可用檔案時可繼續查看。
- 成果檔案清單取 `direction=OUTPUT` 且 `runId` 對應所選輪次，依檔名、ID 排序。無法歸屬輪次的舊 output 在「舊任務成果」供查看。輸入檔案保留在執行紀錄下的「輸入檔」，標示資料來源。`resultManifest.artifacts` 與 `changes.diff_artifact_id` 只用來補充說明授權清單中同 ID 的 output。顯示檔名、大小、可用性。歷史輪次與輸入檔案可依相同可用性規則存取。
- Hermes 投遞讀取所選輪次對應的 `delivery[]`，分列事件傳輸狀態 `state` 和 Hermes 回執 `replyState`。傳輸 `DELIVERED` 的文案為「已送達 Hermes」。若有舊 API 的單一 delivery 物件，只顯示其提供的資訊，沒有 `eventId` 時提供更新控制。空陣列顯示「尚無 Hermes 投遞紀錄」。有可用成果時，投遞錯誤放在獨立區塊。

### 6.2 預覽與下載

以既有 `/api/v2/artifacts/:id/preview` 讀取 `{ id, text, truncated, downloadUrl }`，呈現純文字，保留原換行與空白。URL 由已載入的 artifact ID 以固定站內路由組合。預覽功能依現有 server 允許的 media type 顯示，包含 `text/*` 與現有 JSON、Markdown、diff 判斷。文字預覽上限沿用 256 KiB，截斷時顯示提示與下載動作。伺服器的 preview 在讀檔前沿用 download 的 `computer_observations.expires_at` 檢查，使有觀察期限的檔案在兩條路徑都回 `ARTIFACT_EXPIRED`。其餘存取條件維持現有控制。

| 情況 | 呈現 |
| --- | --- |
| `AVAILABLE` 且支援預覽 | 類型相符時顯示預覽按鈕與原生下載連結 |
| `PREVIEW_UNSUPPORTED`／已知不支援 | 「此檔案類型可下載」，保留下載 |
| `EXPIRED`／`PURGING`、404、`ARTIFACT_MISSING` 或 `ARTIFACT_EXPIRED` | 指出已過期、正在清除或找不到檔案，在當前資料禁用預覽與下載，提供重讀成果 |
| 其餘預覽錯誤 | 檔案旁顯示錯誤與重試。下載依最後可用狀態呈現 |

下載使用瀏覽器原生同站連結，以既有 HTTP attachment 回應處理。檔案剛好在點擊後到期時，server 仍回現有錯誤，瀏覽器返回即可重新整理成果。每次開啟預覽將其綁定 task、run 與 artifact identity，關閉、切換輪次或離開時取消請求。只處理符合當前 identity 的結果。

## 7. FR-05 更新與一致性

- 沿用 `/api/v2/events`。首頁關注 `task.updated`、`system.updated`。任務清單關注 `task.updated`。任務詳情只接收對應 `taskId` 的 `task.updated`。維持其他頁原先的 `refreshVersion` 使用方式。這輪頁面將事件當作 GET invalidation，在連續 500 ms 事件群內合併，每個畫面至多每秒發起一次 SSE 驅動的讀取。使用者手動載入、換查詢及操作完成後的核對可立即執行。
- 既有 EventSource 的 `open` 重連後做一次 GET。頁面重新可見及手動刷新做一次 GET。詳情有 `PENDING`、`IN_FLIGHT` 或 `RETRY_WAIT` callback 時，頁面可見期間每 15 秒補讀詳情，因 callback outbox 與回執更新未提供對應 SSE。取得終態或離頁後清理 timer。其他 callback 狀態仍可手動刷新。
- 同一讀取通道最多一個在途請求，期間的 SSE invalidation 合併為一次後續讀取。換頁／換 query abort 舊請求。寫入完成後的讀取要淘汰寫入前仍在途的快照。結果以 request identity 為準，避免舊回應覆蓋新頁或清除新錯誤。當有更早的 task revision 時亦忽略該快照。
- SSE 斷線顯示「即時更新已中斷」，保留資料與手動刷新。GET 失敗顯示「目前顯示上次資料」與時間。每頁直接以成功讀取的時間標示資料時效。

## 8. 檔案與實作定位

| 路徑 | 變更 | 工作包 |
| --- | --- | --- |
| `apps/control-web/src/app.ts`、`apps/control-web/src/styles.css` | 首頁、導覽、SSE 與版面，接回任務清單與詳情 | 1–3 |
| `apps/control-web/src/tasks/task-pages.ts`（建議新增） | 從 `app.ts` 接手這輪的任務清單與詳情，包含輪次與成果。沿用現有 React 建構方式 | 2–3 |
| `apps/control-web/src/portal-ui.ts` | 共用請求錯誤形態與可存取的局部狀態呈現 | 2–3 |
| `apps/control-plane/src/server.ts`、`apps/control-plane/src/tasks/task-service.ts` | Dashboard additive 投影、詳情派工輪次與預覽觀察檔期限，使用 `TaskService` 的現有篩選 | 2–3 |
| `test/functional-ux.test.ts`、`test/v2-http.test.ts`、`test/platform-v2-contract.test.ts` | 擴充對應 HTTP／資料／操作用例。另補 Web 純函式與瀏覽器驗收所需案例 | 2–3 |
| `docs/personal-ai-control-plane-user-guide.md` | 更新總覽、任務查找、成果與錯誤復原的操作說明 | 3 |

## 9. 驗收矩陣

| AC | 需求／路徑 | 可判定的通過條件 | 驗證 |
| --- | --- | --- | --- |
| AC-01 | FR-01／UJ-01、UJ-03 | 放入最近建立但尚未完成、較早建立但 24 小時內成功、最近取消、舊成功及測試／封存任務。列表、成功項目連結與完成數符合 §3，舊 dashboard 欄位仍可讀 | 本機 SQLite＋HTTP |
| AC-02 | FR-01／UJ-02 | 建立符合門檻、時限未達、重跑後新一輪尚未滿 24 小時及不同輪次快照。首頁的受阻標題、原因、時間只來自符合 §3 的任務。待處理導覽通往 `/attention`。模擬首次 dashboard 失敗後點重新載入，看到真正發出 GET 並取得資料 | HTTP＋瀏覽器 |
| AC-03 | FR-02／UJ-01 | 快速輸入時搜尋欄保持焦點，舊回應晚到被忽略。分享網址與重整還原條件。下一頁、上一頁、任務詳情返回與瀏覽器上一頁可重現清單。原連結存在時恢復焦點 | 瀏覽器＋可控制延遲的 fixture |
| AC-04 | FR-02／UJ-01 | 用失效 cursor 開啟，仍可看到原查詢條件。點「帶著條件回第一頁」重新取得正確結果。區分尚無任務、篩選無結果、首次錯誤與背景錯誤 | HTTP＋瀏覽器 |
| AC-05 | FR-03／UJ-02 | 離線、容量忙、工作區缺、未知原因、停止待確認、已完成與舊 legacy fixture 都依 §5 顯示。冷啟和路由切換後的失敗狀態可重試，切換 task 後只顯示該 task 結果 | Web 投影測試＋瀏覽器 |
| AC-06 | FR-03／UJ-02 | 平台 v2 取消送出 key 與 revision，已派送取消顯示待停機證據。失敗可重跑且舊輪次可查。`UNKNOWN` 或資源未釋放先顯示復原提示。修訂衝突在詳情內顯示並刷新，新操作需要重新觸發 | HTTP＋瀏覽器 |
| AC-07 | FR-03／UJ-02 | 故意丟失已處理的回應後，原請求重送的 key 和 body 完全相同，DB 只有一次有效操作。回呼再次進入 `ATTENTION` 可用新意圖重新投遞。操作期間的錯誤留在操作區 | HTTP／代理故障注入＋瀏覽器 |
| AC-08 | FR-04／UJ-03 | 從首頁成果連結進入成果錨點。切兩輪結果與 output 正確匹配，輸入另有標示，舊無輪次任務仍可讀。成果成功、投遞失敗及已送達但無 Hermes 回執能同時如實顯示 | HTTP fixture＋瀏覽器 |
| AC-09 | FR-04／UJ-03 | 純文字、含 HTML 字串、截斷、binary、遺失與過期檔案符合 §6.2。過期 observation 的預覽與下載皆失敗。預覽中的切頁或換輪次只顯示當前檔。可下載檔提供原生下載並取得正確內容 | HTTP＋瀏覽器 |
| AC-10 | FR-05／UJ-01、UJ-03 | 1440 px、390 px 鍵盤可完成搜尋、進詳情、預覽、返回，焦點與狀態可辨識。一般站內、原生下載、API、錨點、query-only 深連結及修飾鍵點擊都走正確路徑 | 瀏覽器手動與回歸檢查 |
| AC-11 | FR-05／UJ-01、UJ-02 | SSE 事件群遵守刷新速率。斷線保留快照，重連、手動更新、恢復可見能取得最新資料。持續刷新不重置輸入、所選輪次及捲動。回呼沒有 SSE 時補讀可關閉的 timer 能更新狀態 | 可控制時鐘／事件的 Web 測試＋瀏覽器 |

## 10. 實作風險與完成條件

既有 Worker 頁面和 OpenCode 相關改動可能與首頁、導覽或任務資料形態同時演進。實作前先在當時的工作樹核對路由與欄位，並在瀏覽器回歸裝置詳情深連結與 OpenCode 任務紀錄。舊任務缺少輪次、驗證或回執時依 §5、§6 的退化樣式顯示。後續驗收應以 fixture 模擬 callback 延遲與復原，實際 Hermes 回執的能力以環境證據為準。

實作完成需留下上述本機證據、瀏覽器驗收結果與既有檢查結果。現況依據見下列模組。 [Control Web](../apps/control-web/src/app.ts) · [HTTP server](../apps/control-plane/src/server.ts) · [Task Service](../apps/control-plane/src/tasks/task-service.ts) · [Callback Outbox](../apps/control-plane/src/callbacks/outbox.ts)
