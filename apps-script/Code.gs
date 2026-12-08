/**
 * 枋寮蔡爸爸｜愛文芒果訂購 Apps Script（後端）
 *
 * 這個檔案是「唯一正本」：Apps Script 專案裡的 Code.gs 應與這裡完全相同。
 * 更新方式見 README.md「更新 Apps Script」。
 *
 * 指令碼屬性（專案設定 → 指令碼屬性）：
 *   ORDER_SHEET_ID    私人訂單試算表 ID（公開 repo 不放 ID）
 *   ORDERS_API_TOKEN  訂單管理中心（admin.html）用的同步密碼，自訂長字串
 *   NOTIFY_EMAIL      （選填）新訂單通知信收件人，多人用逗號分隔；未設定則寄給擁有者
 *
 * 新訂單通知信：第一次使用或寄不出信時，在編輯器上方選 testOrderEmail →「執行」，
 * 依指示授權「代表你傳送電子郵件」，收到測試信即完成。
 *
 * 部署：網頁應用程式；執行身分＝我（擁有者）；存取權＝所有人。
 * 更新程式後請用「管理部署作業 → 編輯 → 新版本」，網址才會維持不變。
 *
 * 對外功能：
 *   1. GET  /exec                          客戶訂購表單（Index.html）
 *   2. google.script.run.submitOrder(data) 客戶送出訂單（只回傳訂單編號）
 *   3. POST /exec  {action, token, ...}    訂單管理中心 API（需 ORDERS_API_TOKEN）
 *        action=orders                      讀取全部訂單
 *        action=addOrder   order={...}      代客新增訂單（電話／LINE 訂單）
 *        action=updateOrder id, fields={…}  更新訂單狀態／付款／物流
 *   4. GET  /exec?action=orders|setStatus&token=…  舊版相容（建議改用 POST）
 */

/* ========== 基本設定（品項與價格只改這裡，並同步改 index.html、admin.html） ========== */
const MANGO_TAB = '訂單明細';
const MANGO_HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註'];
const MANGO_AMOUNT_HEADER = '應收金額';

// key：表單代碼；name：試算表記錄的品名（訂單管理中心靠此名稱對應，請勿更改）；price：每箱含運價
const MANGO_PRODUCTS = Object.freeze({
  '5jin':  Object.freeze({ name: '愛文芒果｜5斤裝',  price: 600,  label: '愛文芒果｜5斤裝　NT$600（含運）' }),
  '10jin': Object.freeze({ name: '愛文芒果｜10斤裝', price: 1100, label: '愛文芒果｜10斤裝　NT$1,100（含運）' })
});

// 必須與試算表「訂單狀態」「付款狀態」欄的下拉選單（資料驗證）完全一致
const ORDER_STATUSES = ['待確認', '已確認／待出貨', '已出貨', '已送達', '已取消'];
const PAYMENT_STATUSES = ['未付款', '已付款', '貨到付款', '已退款'];
const CONFIRMED_STATUS = '已確認／待出貨';
// 舊版管理中心送來的狀態名稱 → 試算表名稱
const LEGACY_STATUS = { '已確認': '已確認／待出貨', '已完成': '已送達' };
const TEST_NAME = '系統測試不出貨';

const ORDERS_COLUMN_MAP = {
  '訂單編號': 'id', '訂購日期': 'orderDate', '姓名': 'name', '電話': 'phone', '地址': 'address',
  '訂購產品形式': 'product', '數量': 'quantity', '備註': 'notes', '訂單狀態': 'status',
  '付款狀態': 'paymentStatus', '出貨日期': 'shipDate', '物流單號': 'trackingNo', '追蹤備註': 'followUpNotes',
  '應收金額': 'amount', '收款日期': 'paidDate', '下次追蹤日期': 'nextFollowUp'
};
// updateOrder 可修改的欄位 → 試算表欄名
const EDITABLE_FIELDS = { status: '訂單狀態', paymentStatus: '付款狀態', trackingNo: '物流單號', followUpNotes: '追蹤備註' };

/* ========== 入口 ========== */
function doGet(e) {
  if (e && e.parameter && e.parameter.action) return handleLegacyGet_(e.parameter);
  const page = HtmlService.createTemplateFromFile('Index');
  page.catalog = formLabels_();
  return page.evaluate().setTitle('枋寮蔡爸爸｜愛文芒果訂購')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (_) {
    return json_({ ok: false, error: '請求格式錯誤' });
  }
  return json_(handleApi_(body));
}

function formLabels_() {
  const labels = {};
  Object.keys(MANGO_PRODUCTS).forEach(k => { labels[k] = MANGO_PRODUCTS[k].label; });
  return labels;
}

/* ========== 客戶送單 ========== */
// Public callback. Only returns a receipt number; never returns order fields.
function submitOrder(data) {
  const order = validateOrder_(data, { requireConsent: true });
  const result = appendOrder_(order, { rateLimit: true });
  if (result.created) notifySafely_(result, order, '客戶網頁表單');
  return { id: result.id };
}

// 寄通知信；失敗時不影響訂單，並把原因寫進該筆的「追蹤備註」，避免默默失敗
function notifySafely_(result, order, source) {
  try {
    notifyMangoOrder_(getOrderSheetId_(), result.id, order, result.amount, source);
  } catch (err) {
    const msg = String((err && err.message) || err);
    console.error('Mango order notification not sent: ' + result.id + ' ' + msg);
    try {
      const sh = getOrdersSheet_();
      const col = MANGO_HEADERS.indexOf('追蹤備註') + 1;
      sh.getRange(result.row, col).setValue('⚠ 通知信寄送失敗：' + msg.slice(0, 200) + '（請在 Apps Script 執行 testOrderEmail 重新授權）');
    } catch (_) { /* 訂單已寫入 */ }
  }
}

// 在 Apps Script 編輯器手動執行：完成寄信授權並寄一封測試信。網頁訪客無法執行。
function testOrderEmail() {
  const me = Session.getEffectiveUser().getEmail();
  if (!me || Session.getActiveUser().getEmail() !== me) throw new Error('只能由擁有者在 Apps Script 編輯器執行。');
  const to = notifyRecipients_();
  MailApp.sendEmail({
    to: to,
    subject: '【測試】🥭 蔡爸爸芒果訂單通知設定成功',
    body: '收到這封信，代表有新訂單時會自動寄通知到：' + to + '\n\n今日剩餘可寄信額度：' + MailApp.getRemainingDailyQuota(),
    name: '蔡爸爸芒果訂單通知'
  });
  return '已寄出測試信到 ' + to;
}

function notifyRecipients_() {
  const custom = (PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL') || '').trim();
  return custom || Session.getEffectiveUser().getEmail();
}

/* ========== 管理 API ========== */
function handleApi_(body) {
  try {
    const token = PropertiesService.getScriptProperties().getProperty('ORDERS_API_TOKEN');
    if (!token) return { ok: false, error: '尚未設定 ORDERS_API_TOKEN' };
    if (!body || body.token !== token) return { ok: false, error: '同步密碼錯誤' };
    switch (body.action) {
      case 'orders':
        return { ok: true, orders: readOrders_(), products: productList_() };
      case 'addOrder': {
        const order = validateOrder_(body.order, { requireConsent: false });
        const result = appendOrder_(order, { rateLimit: false, status: CONFIRMED_STATUS });
        if (result.created) notifySafely_(result, order, '店家代客下單');
        return { ok: true, id: result.id, created: result.created };
      }
      case 'updateOrder':
        return updateOrder_(body.id, body.fields);
      default:
        return { ok: false, error: '未知的 action' };
    }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// 舊版訂單管理中心使用 GET；保留相容，避免舊頁面失效
function handleLegacyGet_(p) {
  if (p.action === 'orders') return json_(handleApi_({ action: 'orders', token: p.token }));
  if (p.action === 'setStatus') {
    return json_(handleApi_({ action: 'updateOrder', token: p.token, id: p.id, fields: { status: LEGACY_STATUS[p.status] || p.status } }));
  }
  return json_({ ok: false, error: '未知的 action' });
}

function productList_() {
  return Object.keys(MANGO_PRODUCTS).map(k => ({ key: k, name: MANGO_PRODUCTS[k].name, price: MANGO_PRODUCTS[k].price }));
}

/* ========== 試算表存取 ========== */
function getOrderSheetId_() {
  return PropertiesService.getScriptProperties().getProperty('ORDER_SHEET_ID') || '';
}

function getOrdersSheet_() {
  const key = getOrderSheetId_();
  if (!key) throw new Error('表單尚未開放，請稍後再試。');
  const sheet = SpreadsheetApp.openById(key).getSheetByName(MANGO_TAB);
  if (!sheet) throw new Error('表單尚未開放，請稍後再試。');
  return sheet;
}

function appendOrder_(order, opts) {
  const id = 'MT-' + hashOrder_(order.nonce).slice(0, 18).toUpperCase();
  const product = MANGO_PRODUCTS[order.product];
  const amount = product.price * order.quantity;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(6000)) throw new Error('系統忙碌中，請稍後使用同一個表單重試。');
  try {
    const sh = getOrdersSheet_();
    const actual = sh.getRange(1, 1, 1, MANGO_HEADERS.length + 1).getDisplayValues()[0];
    if (!MANGO_HEADERS.every((label, i) => label === actual[i])) throw new Error('表單目前無法接單，請稍後再試。');
    const hasAmountColumn = String(actual[MANGO_HEADERS.length]).trim() === MANGO_AMOUNT_HEADER;
    const last = sh.getLastRow();
    // 同一個 nonce 重送（網路不穩時）只回傳既有編號，不重複建單
    if (last > 1 && sh.getRange(2, 1, last - 1, 1).createTextFinder(id).matchEntireCell(true).findNext()) {
      return { id: id, amount: amount, created: false, row: 0 };
    }
    const cache = CacheService.getScriptCache();
    const phoneKey = 'phone:' + hashOrder_(order.phone).slice(0, 24);
    const n = Number(cache.get(phoneKey) || '0');
    if (opts.rateLimit && n >= 8) throw new Error('同一電話短時間內已送出多筆訂單，請稍後再試。');
    const isTest = isTestOrder_(order);
    const row = [
      id, new Date(), safeCell_(order.name), safeCell_(order.phone), safeCell_(order.address),
      product.name, order.quantity, safeCell_(order.notes),
      isTest ? '測試（不出貨）' : (opts.status || '待確認'), '未付款', '', '', ''
    ];
    if (hasAmountColumn) row.push(amount);
    const next = last + 1;
    if (next > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
    sh.getRange(next, 2).setNumberFormat('yyyy/mm/dd hh:mm:ss');
    sh.getRange(next, 3, 1, 4).setNumberFormat('@'); // 保留電話開頭的 0 與原始文字
    sh.getRange(next, 8).setNumberFormat('@');
    sh.getRange(next, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
    if (opts.rateLimit) {
      try { cache.put(phoneKey, String(n + 1), 900); } catch (_) { /* 訂單已寫入 */ }
    }
    return { id: id, amount: amount, created: true, row: next };
  } finally {
    lock.releaseLock();
  }
}

function readOrders_() {
  const values = getOrdersSheet_().getDataRange().getDisplayValues();
  if (values.length < 2) return [];
  const headers = values[0].map(h => String(h).trim());
  const orders = [];
  for (let r = 1; r < values.length; r++) {
    const order = {};
    headers.forEach((h, c) => { const key = ORDERS_COLUMN_MAP[h]; if (key) order[key] = values[r][c]; });
    if (order.id) orders.push(order);
  }
  return orders;
}

function updateOrder_(id, fields) {
  if (!id) return { ok: false, error: '缺少訂單編號' };
  if (!fields || typeof fields !== 'object') return { ok: false, error: '沒有要更新的欄位' };
  const keys = Object.keys(fields).filter(k => Object.prototype.hasOwnProperty.call(EDITABLE_FIELDS, k));
  if (!keys.length) return { ok: false, error: '沒有可更新的欄位' };
  if ('status' in fields && ORDER_STATUSES.indexOf(fields.status) < 0) return { ok: false, error: '不支援的狀態：' + fields.status };
  if ('paymentStatus' in fields && PAYMENT_STATUSES.indexOf(fields.paymentStatus) < 0) return { ok: false, error: '不支援的付款狀態：' + fields.paymentStatus };
  for (const k of ['trackingNo', 'followUpNotes']) {
    if (k in fields && (typeof fields[k] !== 'string' || fields[k].length > 400)) return { ok: false, error: '欄位內容過長或格式錯誤' };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrdersSheet_();
    const values = sheet.getDataRange().getDisplayValues();
    const headers = values[0].map(h => String(h).trim());
    const col = name => headers.indexOf(name);
    if (col('訂單編號') < 0) return { ok: false, error: '試算表缺少「訂單編號」欄' };
    for (let r = 1; r < values.length; r++) {
      if (values[r][col('訂單編號')] !== id) continue;
      const today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd');
      keys.forEach(k => {
        const c = col(EDITABLE_FIELDS[k]);
        if (c >= 0) sheet.getRange(r + 1, c + 1).setValue(k === 'status' || k === 'paymentStatus' ? fields[k] : safeCell_(fields[k]));
      });
      if (fields.status === '已出貨' && col('出貨日期') >= 0 && !values[r][col('出貨日期')]) {
        sheet.getRange(r + 1, col('出貨日期') + 1).setValue(today);
      }
      if (fields.paymentStatus === '已付款' && col('收款日期') >= 0 && !values[r][col('收款日期')]) {
        sheet.getRange(r + 1, col('收款日期') + 1).setValue(today);
      }
      return { ok: true, id: id };
    }
    return { ok: false, error: '找不到訂單：' + id };
  } finally {
    lock.releaseLock();
  }
}

/* ========== 通知 ========== */
function notifyMangoOrder_(sheetId, id, order, amount, source) {
  const isTest = isTestOrder_(order);
  const product = MANGO_PRODUCTS[order.product];
  const subject = (isTest ? '【測試・不出貨】' : '') + '🥭 蔡爸爸芒果新訂單｜' + order.name + '｜' + product.name.replace('愛文芒果｜', '') + '×' + order.quantity;
  const body = [
    isTest ? '這是一筆測試訂單，請勿出貨或聯絡。' : '有一筆新訂單，已存入私人訂單與出貨追蹤表。',
    '',
    '訂單編號：' + id,
    '來源：' + (source || '網頁'),
    '收件人：' + order.name,
    '電話：' + order.phone,
    '地址：' + order.address,
    '品項：' + product.name + ' × ' + order.quantity + ' 箱',
    '應收金額：NT$' + amount.toLocaleString('en-US') + '（含運）',
    '備註：' + (order.notes || '（無）'),
    '',
    '開啟訂單與出貨追蹤表：https://docs.google.com/spreadsheets/d/' + sheetId + '/edit',
    '訂單管理中心：https://jiaren-source.github.io/Mango_Tsai/admin.html'
  ].join('\n');
  MailApp.sendEmail({ to: notifyRecipients_(), subject: subject, body: body, name: '蔡爸爸芒果訂單通知' });
}

/* ========== 驗證與工具 ========== */
function isTestOrder_(order) {
  return order.name === TEST_NAME;
}

function validateOrder_(p, opts) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.website) throw new Error('訂購資料格式錯誤，請重新整理頁面。');
  if (opts.requireConsent && p.consent !== true) throw new Error('請勾選同意訂購資料使用說明後再送出。');
  const name = field_(p.name, 2, 45, '請輸入收件人姓名。');
  const phone = field_(p.phone, 8, 24, '請輸入聯絡電話。').normalize('NFKC').replace(/[\s-]/g, '');
  if (!/^0[0-9]{7,10}$/.test(phone)) throw new Error('請輸入有效的台灣手機或市話（含區碼）。');
  const address = field_(p.address, 8, 180, '請填寫完整收件地址（含縣市、區或鄉鎮及門牌）。');
  const product = p.product;
  if (typeof product !== 'string' || !Object.prototype.hasOwnProperty.call(MANGO_PRODUCTS, product)) throw new Error('請選擇訂購規格。');
  const qty = String(p.quantity);
  if ((typeof p.quantity !== 'string' && typeof p.quantity !== 'number') || !/^[1-9]\d?$/.test(qty)) throw new Error('請填寫 1 至 99 箱的整數數量。');
  const notes = field_(p.notes || '', 0, 400, '備註請控制在 400 字內。');
  const nonce = p.nonce;
  if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) throw new Error('表單已失效，請重新整理頁面。');
  return { name: name, phone: phone, address: address, product: product, quantity: Number(qty), notes: notes, nonce: nonce };
}

function field_(v, min, max, message) {
  if (typeof v !== 'string') throw new Error(message);
  v = v.trim();
  if (v.length < min || v.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(v)) throw new Error(message);
  return v;
}

function safeCell_(v) {
  // 開頭若像公式，加單引號強制為文字
  return /^[\s​﻿]*[=+\-@＝＋－＠]/.test(v) ? "'" + v : v;
}

function hashOrder_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(n => ('0' + ((n + 256) % 256).toString(16)).slice(-2)).join('');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
