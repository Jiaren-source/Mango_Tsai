# 枋寮蔡爸爸｜愛文芒果訂購網站

GitHub Pages（靜態網頁）＋ Google Apps Script（後端）＋ 私人 Google 試算表（訂單正本）。

## 架構

```
客戶 ──► index.html（GitHub Pages 首頁）
          └─► Apps Script 網頁（apps-script/Index.html）──submitOrder──► 私人試算表「訂單明細」
                                                                              ▲
店家 ──► admin.html（訂單管理中心）──POST API（同步密碼）──────────────────────┘
```

| 檔案 | 用途 |
|---|---|
| `index.html` | 客戶首頁：顆數說明、「填寫訂購表單」按鈕；`?from=dad` 等專屬連結會帶到表單 |
| `admin.html` | 店家訂單管理中心：排隊、採收排貨、收款、代客下單、價格設定、統計、匯出 CSV |
| `simple.html` | 大字簡易頁（爸爸用）：要寄的、幫朋友下單、收錢 |
| `shared.js` | `admin.html` 與 `simple.html` 共用：品項、歸屬、同步、排隊與排貨建議 |
| `historical-orders.html` | 舊網址，自動轉到 `admin.html`（本機舊訂單與同步設定沿用） |
| `admin.webmanifest`、`simple.webmanifest`、`icons/` | 放到手機桌面時的 App 名稱與圖示 |
| `apps-script/Code.gs` | Apps Script 後端（**唯一正本**） |
| `apps-script/Index.html` | Apps Script 客戶訂購表單（**唯一正本**） |
| `apps-script/appsscript.json` | Apps Script 專案設定（時區 Asia/Taipei、網頁應用程式權限） |
| `tests/` | 自動化測試 |
| `.github/workflows/deploy-apps-script.yml` | 自動部署到 Apps Script |
| `scripts/check-apps-script-files.js` | 部署前比對線上檔案，避免誤刪 |

## 規格與價格

只賣 10 斤裝，依每箱顆數分規格：

| 代碼 | 試算表品名 |
|---|---|
| `k12` | 愛文芒果｜10斤裝 12顆 |
| `k15` | 愛文芒果｜10斤裝 15顆 |
| `k18` | 愛文芒果｜10斤裝 18顆 |
| `k20` | 愛文芒果｜10斤裝 20~24顆 |
| `any` | 愛文芒果｜10斤裝 顆數都可以（出貨時才決定實際顆數與金額） |

**價格不寫在程式裡**：每年到管理中心「設定」填當年度價格（含運）即可，不必改程式或重新部署。沒填時表單顯示「價格待公布」、照樣接單，填好後自動補上應收金額。9 月起的訂單算下一年度，不會沿用去年的價格。

改品名、歸屬或狀態時，`apps-script/Code.gs` 與 `shared.js` 要一起改，`npm test` 會檢查是否一致。

## 排隊與出貨規則

- 先訂先出；訂單依訂購日期排，代客下單可填「客人哪天訂的」。
- 「指定日期前要到」且**已確認**的訂單，到期前 7 天起排到最前面（天數在 `shared.js` 的 `RUSH_DAYS`）。
- 指定平日／假日到貨的，依「預計到貨日」是週一至五或週六日判斷，不含國定假日。
- 箱數不夠整筆出時先跳過，也可以改少箱數分批出：這次出的另開一列（編號多 `-XXXX`），剩下的留在原順位。
- 一律先出貨再收款；出貨後才列入該歸屬人的未收款。

## 收款、重複訂單與修改訂單的規則

- 收款訊息含金額、物流單號與歸屬人的收款帳號。帳號在管理中心「設定」填，存在 Apps Script 的指令碼屬性 `PAY_INFO`，**不要寫進這個公開 repo**。
- 「○/○ 複製過」只記在該台手機，不寫進試算表。
- 可能重複：同電話，而且姓名或地址也相同，另一筆還沒出貨或訂購日相差 7 天內（`shared.js` 的 `DUP_DAYS`）。分批出貨拆出的不算。只提醒，不擋單。
- 改訂購顆數會用當年度價格重算金額；只改箱數則沿用該筆原本的單價。同時手動改金額時以手動為準。
- 已排定的訂單改訂購顆數時，出貨規格會跟著改；店家刻意換過規格的不動。

## 試算表「訂單明細」欄位（第 1 列標題，順序不可變）

訂單編號、訂購日期、姓名、電話、地址、訂購產品形式、數量、備註、訂單狀態、付款狀態、出貨日期、物流單號、追蹤備註、應收金額、收款日期、下次追蹤日期、訂單歸屬、希望到貨、指定日期前到、預定出貨日、出貨規格、匯款末五碼

後面六欄是排隊與對帳用的，試算表沒有時，第一次寫入會自動補在最右邊。

- 訂單狀態：待確認、已確認／待出貨、已出貨、已送達、已取消（測試單為「測試（不出貨）」，管理中心不顯示）
- 付款狀態：未付款、已付款、貨到付款、已退款
- 這兩欄在試算表設有下拉選單（資料驗證），程式用的名稱必須完全相同；要改選項時，試算表、`Code.gs`、`shared.js` 三處一起改

## 自動部署 Apps Script（GitHub Actions ＋ clasp）

設定完成後，`apps-script/` 有變動並推到 main，GitHub 會自動：跑測試 → 比對線上檔案（有 GitHub 沒有的檔案就停止，避免誤刪）→ 推送程式碼 → 用**同一個部署**發布新版本（網址不變）→ 檢查正式網址。也可以在 GitHub「Actions →部署 Apps Script → Run workflow」手動執行。

### 一次性設定（約 15 分鐘）

**1. 開啟 Apps Script API**
到 https://script.google.com/home/usersettings ，把「Google Apps Script API」切成「開啟」。

**2. 在自己電腦登入 clasp，取得授權檔**（Windows 用「命令提示字元」或 PowerShell；需先安裝 Node.js：https://nodejs.org ）
```bash
npm install -g @google/clasp@2.4.2
```
```bash
clasp login
```
瀏覽器會跳出 Google 登入，選擁有這個 Apps Script 的帳號並允許。完成後會產生授權檔：
- Windows：`C:\Users\你的使用者名稱\.clasprc.json`
- Mac：`~/.clasprc.json`

用記事本打開，**全選複製內容**。⚠️ 這是登入憑證，只貼到 GitHub Secret，不要貼到聊天、文件或程式碼裡。

**3. 存到 GitHub Secret**
GitHub repo →「Settings」→「Secrets and variables」→「Actions」→「Secrets」分頁 →「New repository secret」
- Name：`CLASPRC_JSON`
- Secret：貼上剛才複製的內容

**4. 設定兩個 Variables**（同一頁的「Variables」分頁 →「New repository variable」）
- `APPS_SCRIPT_ID`：Apps Script 編輯器 →左側「⚙️ 專案設定」→「指令碼 ID」
- `APPS_SCRIPT_DEPLOYMENT_ID`：Apps Script 編輯器 →「部署」→「管理部署作業」→ 目前的網頁應用程式部署 →「部署作業 ID」（AKfycb 開頭，就是網址 `/macros/s/` 後面那段）

**5. 第一次部署**
GitHub repo →「Actions」→「部署 Apps Script」→「Run workflow」。綠色勾勾代表完成。

> 第一次部署會用 GitHub 的 `apps-script/appsscript.json` 覆蓋線上專案設定（時區 Asia/Taipei、執行身分＝部署者、存取權＝所有人）。執行紀錄的「比對」步驟會列出線上與 GitHub 的差異。

## 手動更新 Apps Script（尚未設定自動部署時）

1. 打開 Apps Script 專案（試算表 →「擴充功能」→「Apps Script」，或 script.google.com）。
2. 把 `apps-script/Code.gs` 全部內容貼上，取代專案裡的 `Code.gs`。
3. 把 `apps-script/Index.html` 全部內容貼上，取代專案裡的 `Index.html`。
4. 儲存。
5. 「部署」→「管理部署作業」→ 選現有的部署 → ✏️ 編輯 →「版本」選 **新版本** →「部署」。
   - 用「編輯現有部署」網址才不會變；不要按「新增部署作業」。
6. 確認「專案設定 → 指令碼屬性」有：
   - `ORDER_SHEET_ID`：訂單試算表 ID
   - `ORDERS_API_TOKEN`：同步密碼（自訂一串長密碼，管理中心「設定」頁要填同一組）

## 新訂單通知信

客戶網頁下單、店家代客下單，都會寄通知信（含姓名、電話、地址、品項、金額）。
- 收件人：預設是 Apps Script 擁有者的 Gmail；要改或加人，在指令碼屬性新增 `NOTIFY_EMAIL`（多人用逗號分隔）。
- **第一次使用或收不到信**：Apps Script 編輯器上方函式選單選 `testOrderEmail` →「執行」→ 依指示授權，收到【測試】信即完成。
- 寄信失敗時訂單仍會成立，原因會寫在該筆的「追蹤備註」。

## 訂單管理中心使用方式

1. 打開 `admin.html` →「設定」→ 填入同步密碼（網址已預先帶入）→「儲存並測試連線」。
2. 「設定」：填當年度價格與三人的收款帳號；複製爸爸、媽媽、Jiaren 各自的專屬連結傳給朋友。
3. 「排貨」：採收後填各顆數箱數與出貨日 →「排出建議名單」→ 調整 →「確認這份名單」→「複製名單」貼到 LINE → 寄出後「全部標記已出貨」。
4. 「收款」：已出貨未收款的清單，可依歸屬篩選。按「複製收款訊息」貼給客人，收到錢填末五碼（可不填）再按「已收款」。
5. 「訂單」：確認訂單、編輯姓名／電話／地址／顆數／箱數／歸屬／金額／到貨需求／付款／物流，全部寫回試算表。
6. 「代客下單」：電話或 LINE 訂單貼上訊息，按「自動帶入」，確認後「寫入試算表」。
7. 「統計匯出」：三人各自的箱數與未收款、待出貨備貨量、匯出 CSV。

有新訂單還沒確認時，頁面最上方會提醒；可能重複的訂單會標紅。

大字簡易頁 `simple.html`：第一次打開選「誰在用」並填同步密碼，之後直接用；自己客人的新訂單會列在最上面等確認；按錯可在 10 秒內按「按錯了」復原。

同步密碼只存在該裝置的瀏覽器，不會上傳到 GitHub。

## 放到 iPhone 桌面

1. 用 Safari 開啟要放的頁面：`admin.html`（圖示「芒果管理」）或 `simple.html`（圖示「芒果大字版」）。
2. 「分享」→「加入主畫面」→ 開啟「打開為網頁 App」→「加入」。
3. 從桌面圖示打開，填一次同步密碼。桌面 App 與 Safari 的設定分開存放，在 Safari 填過也要再填一次。

網站更新後，桌面 App 重新打開就是新版，不必重新加入；只有換圖示或名稱時才需要移除後重加。

## 測試

```bash
npm test          # 後端 Code.gs（模擬試算表）、排隊規則（`shared.js`）與名稱一致性
npm run test:e2e  # 瀏覽器端到端：首頁 → 客戶表單送單 → 管理中心同步、改狀態、代客下單、匯出（需 Playwright）
```
