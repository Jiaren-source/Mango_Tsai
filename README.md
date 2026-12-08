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
| `index.html` | 客戶首頁：規格、價格、「填寫訂購表單」按鈕 |
| `admin.html` | 店家訂單管理中心：同步試算表、確認／出貨／完成、付款與物流、代客下單、統計、匯出 CSV |
| `historical-orders.html` | 舊網址，自動轉到 `admin.html`（本機舊訂單與同步設定沿用） |
| `apps-script/Code.gs` | Apps Script 後端（**唯一正本**） |
| `apps-script/Index.html` | Apps Script 客戶訂購表單（**唯一正本**） |
| `apps-script/appsscript.json` | Apps Script 專案設定（時區 Asia/Taipei、網頁應用程式權限） |
| `tests/` | 自動化測試 |

## 規格與價格

| 代碼 | 試算表品名 | 每箱（含運） |
|---|---|---|
| `5jin` | 愛文芒果｜5斤裝 | NT$600 |
| `10jin` | 愛文芒果｜10斤裝 | NT$1,100 |

改價格時，三個地方要一起改：`apps-script/Code.gs` 的 `MANGO_PRODUCTS`、`admin.html` 的 `PRODUCTS`、`index.html` 的價格清單。`npm test` 會檢查三者是否一致。

## 試算表「訂單明細」欄位（第 1 列標題，順序不可變）

訂單編號、訂購日期、姓名、電話、地址、訂購產品形式、數量、備註、訂單狀態、付款狀態、出貨日期、物流單號、追蹤備註、應收金額、收款日期、下次追蹤日期

- 訂單狀態：待確認、已確認、已出貨、已完成、已取消（測試單為「測試（不出貨）」，管理中心不顯示）
- 付款狀態：未付款、已付款、貨到付款

## 更新 Apps Script（GitHub 改完後一定要做，否則兩邊不一致）

1. 打開 Apps Script 專案（試算表 →「擴充功能」→「Apps Script」，或 script.google.com）。
2. 把 `apps-script/Code.gs` 全部內容貼上，取代專案裡的 `Code.gs`。
3. 把 `apps-script/Index.html` 全部內容貼上，取代專案裡的 `Index.html`。
4. 儲存。
5. 「部署」→「管理部署作業」→ 選現有的部署 → ✏️ 編輯 →「版本」選 **新版本** →「部署」。
   - 用「編輯現有部署」網址才不會變；不要按「新增部署作業」。
6. 確認「專案設定 → 指令碼屬性」有：
   - `ORDER_SHEET_ID`：訂單試算表 ID
   - `ORDERS_API_TOKEN`：同步密碼（自訂一串長密碼，管理中心「設定」頁要填同一組）

## 訂單管理中心使用方式

1. 打開 `admin.html` →「設定」→ 填入同步密碼（網址已預先帶入）→「儲存並測試連線」。
2. 「訂單」：按按鈕依序「確認訂單 → 標記已出貨 → 標記已完成」；「編輯」可改付款、物流單號、追蹤備註，全部寫回試算表。
3. 「代客下單」：電話或 LINE 訂單貼上訊息，按「自動帶入」，確認後「寫入試算表」。
4. 「統計匯出」：待出貨備貨量、應收／已收金額、匯出 CSV。

同步密碼只存在該裝置的瀏覽器，不會上傳到 GitHub。

## 測試

```bash
npm test          # 後端 Code.gs（模擬試算表）與價格一致性
npm run test:e2e  # 瀏覽器端到端：首頁 → 客戶表單送單 → 管理中心同步、改狀態、代客下單、匯出（需 Playwright）
```
