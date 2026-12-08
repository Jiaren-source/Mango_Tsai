/**
 * Google Apps Script 訂購表單（GitHub 存放副本；實際執行的是 Apps Script 專案裡的版本）。
 * 需設定指令碼屬性 ORDER_SHEET_ID 與 ORDERS_API_TOKEN。
 * Deploy as web app: execute as owner; access anyone. Never publish this project or the Sheet.
 *
 * 2026-12-08 更新：
 *   - 規格只剩 5斤裝 NT$600、10斤裝 NT$1100（價格均已含運費）
 *   - 新訂單會自動寫入「應收金額」欄（N 欄，標題須為「應收金額」）
 *   - 新增訂單管理中心同步 API（doGet 帶 action 參數時使用，需指令碼屬性 ORDERS_API_TOKEN）
 */
const MANGO_TAB = '訂單明細';
const MANGO_HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註'];
const MANGO_AMOUNT_HEADER = '應收金額';

// 試算表裡記錄的品名（訂單管理中心靠這個名稱對應規格，請勿更改）
const MANGO_CATALOG = Object.freeze({
  '5jin': '愛文芒果｜5斤裝',
  '10jin': '愛文芒果｜10斤裝'
});
// 每箱價格（已含運費）
const MANGO_PRICES = Object.freeze({
  '5jin': 600,
  '10jin': 1100
});
// 表單上顯示的選項文字
const MANGO_FORM_LABELS = Object.freeze({
  '5jin': '愛文芒果｜5斤裝　NT$600（含運）',
  '10jin': '愛文芒果｜10斤裝　NT$1,100（含運）'
});

function doGet(e) {
  if (e && e.parameter && e.parameter.action) return handleOrdersApi_(e);
  const page = HtmlService.createTemplateFromFile('Index');
  page.catalog = MANGO_FORM_LABELS;
  return page.evaluate().setTitle('枋寮蔡爸爸｜愛文芒果訂購')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getOrderSheetId_() {
  return PropertiesService.getScriptProperties().getProperty('ORDER_SHEET_ID') || ''; // 請在指令碼屬性設定 ORDER_SHEET_ID（公開 repo 不放試算表 ID）
}

// Public callback. Only returns a receipt number; never returns order fields.
function submitOrder(data) {
  const order = validateOrder_(data);
  const key = getOrderSheetId_();
  if (!key) throw new Error('表單尚未開放，請稍後再試。');
  const id = 'MT-' + hashOrder_(order.nonce).slice(0, 18).toUpperCase();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(6000)) throw new Error('系統忙碌中，請稍後使用同一個表單重試。');
  try {
    const sh = SpreadsheetApp.openById(key).getSheetByName(MANGO_TAB);
    if (!sh) throw new Error('表單尚未開放，請稍後再試。');
    const actual = sh.getRange(1,1,1,MANGO_HEADERS.length + 1).getDisplayValues()[0];
    if (!MANGO_HEADERS.every((label, i) => label === actual[i])) throw new Error('表單目前無法接單，請稍後再試。');
    const hasAmountColumn = String(actual[MANGO_HEADERS.length]).trim() === MANGO_AMOUNT_HEADER;
    const last = sh.getLastRow();
    if (last > 1 && sh.getRange(2,1,last-1,1).createTextFinder(id).matchEntireCell(true).findNext()) return {id};
    const cache = CacheService.getScriptCache();
    const phoneKey = 'phone:' + hashOrder_(order.phone).slice(0, 24);
    const n = Number(cache.get(phoneKey) || '0');
    if (n >= 8) throw new Error('同一電話短時間內已送出多筆訂單，請稍後再試。');
    const isTest = order.name === '系統測試不出貨' && order.notes === '【GMAIL測試 74D96F0B】不出貨、不聯繫';
    const row = [
      id, new Date(), safeCell_(order.name), safeCell_(order.phone), safeCell_(order.address),
      MANGO_CATALOG[order.product], order.quantity, safeCell_(order.notes),
      isTest ? '測試（不出貨）' : '待確認','未付款','','',''
    ];
    if (hasAmountColumn) row.push(MANGO_PRICES[order.product] * order.quantity);
    const next = last + 1;
    if (next > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
    sh.getRange(next, 2).setNumberFormat('yyyy/mm/dd hh:mm:ss');
    sh.getRange(next, 3, 1, 4).setNumberFormat('@'); // preserve leading zeroes and original text
    sh.getRange(next, 8).setNumberFormat('@');
    sh.getRange(next, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
    try { cache.put(phoneKey, String(n+1), 900); } catch (_) { /* order already committed */ }
  } finally { lock.releaseLock(); }
  // Notify only for a newly committed order, without holding the spreadsheet lock.
  try {
    notifyMangoOrder_(key, id, MANGO_CATALOG[order.product], order.quantity,
      MANGO_PRICES[order.product] * order.quantity,
      order.name === '系統測試不出貨' && order.notes === '【GMAIL測試 74D96F0B】不出貨、不聯繫');
  } catch (_) {
    // A mail failure must not turn a stored order into a form failure.
    console.error('Mango order notification not sent: ' + id);
  }
  return {id};
}

function notifyMangoOrder_(sheetId, id, product, quantity, amount, isTest) {
  const prefix = isTest ? '【測試・不出貨】' : '';
  const subject = prefix + '🥭 蔡爸爸芒果新訂單｜' + id;
  const body = [
    isTest ? '這是一筆測試訂單，請勿出貨或聯絡。' : '網頁訂單已存入私人訂單與出貨追蹤表。',
    '訂單編號：' + id,
    '品項：' + product,
    '數量：' + quantity + ' 箱',
    '應收金額：NT$' + amount + '（含運）',
    '',
    '開啟私人訂單與出貨追蹤表：',
    'https://docs.google.com/spreadsheets/d/' + sheetId + '/edit'
  ].join('\n');
  MailApp.sendEmail({to:Session.getEffectiveUser().getEmail(),subject:subject,body:body,name:'蔡爸爸芒果訂單通知'});
}

function validateOrder_(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.consent !== true || p.website) {
    throw new Error('請勾選同意訂購資料使用說明後再送出。');
  }
  const name = field_(p.name, 2, 45, '請輸入收件人姓名。');
  const phone = field_(p.phone, 8, 24, '請輸入聯絡電話。').normalize('NFKC').replace(/[\s-]/g,'');
  if (!/^0[0-9]{7,10}$/.test(phone)) throw new Error('請輸入有效的台灣手機或市話（含區碼）。');
  const address = field_(p.address, 8, 180, '請填寫完整收件地址（含縣市、區或鄉鎮及門牌）。');
  const product = p.product;
  if (typeof product !== 'string' || !Object.prototype.hasOwnProperty.call(MANGO_CATALOG,product)) throw new Error('請選擇訂購規格。');
  if (typeof p.quantity !== 'string' || !/^[1-9]\d?$/.test(p.quantity)) throw new Error('請填寫 1 至 99 箱的整數數量。');
  const notes = field_(p.notes || '', 0, 400, '備註請控制在 400 字內。');
  const nonce = p.nonce;
  if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) throw new Error('表單已失效，請重新整理頁面。');
  return {name,phone,address,product,quantity:Number(p.quantity),notes,nonce};
}
function field_(v,min,max,message) {
  if (typeof v !== 'string') throw new Error(message);
  v=v.trim();
  if (v.length<min || v.length>max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(v)) throw new Error(message);
  return v;
}
function safeCell_(v) {
  // A single quote forces strings that could be interpreted as formulas to plain text.
  return /^[\s​﻿]*[=+\-@＝＋－＠]/.test(v) ? "'" + v : v;
}
function hashOrder_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s,Utilities.Charset.UTF_8)
    .map(n => ('0' + ((n + 256) % 256).toString(16)).slice(-2)).join('');
}

/* =========================================================
 * 訂單管理中心同步 API（historical-orders.html 使用）
 *   ?action=orders&token=...                 讀取訂單
 *   ?action=setStatus&id=...&status=...&token=...  寫回訂單狀態
 * 需在「專案設定 → 指令碼屬性」新增 ORDERS_API_TOKEN（自訂長密碼）。
 * ========================================================= */
const ORDERS_COLUMN_MAP = {
  '訂單編號': 'id', '訂購日期': 'orderDate', '姓名': 'name', '電話': 'phone', '地址': 'address',
  '訂購產品形式': 'product', '數量': 'quantity', '備註': 'notes', '訂單狀態': 'status',
  '付款狀態': 'paymentStatus', '出貨日期': 'shipDate', '物流單號': 'trackingNo', '追蹤備註': 'followUpNotes',
  '應收金額': 'amount', '收款日期': 'paidDate', '下次追蹤日期': 'nextFollowUp'
};
const ALLOWED_STATUSES = ['待確認', '已出貨', '已完成'];

function handleOrdersApi_(e) {
  try {
    const token = PropertiesService.getScriptProperties().getProperty('ORDERS_API_TOKEN');
    if (!token) return ordersJson_({ ok: false, error: '尚未設定 ORDERS_API_TOKEN' });
    if (e.parameter.token !== token) return ordersJson_({ ok: false, error: '同步密碼錯誤' });
    if (e.parameter.action === 'orders') return ordersJson_({ ok: true, orders: readOrders_() });
    if (e.parameter.action === 'setStatus') return ordersJson_(setOrderStatus_(e.parameter.id, e.parameter.status));
    return ordersJson_({ ok: false, error: '未知的 action' });
  } catch (err) {
    return ordersJson_({ ok: false, error: String((err && err.message) || err) });
  }
}

function getOrdersSheet_() {
  const sheet = SpreadsheetApp.openById(getOrderSheetId_()).getSheetByName(MANGO_TAB);
  if (!sheet) throw new Error('找不到工作表：' + MANGO_TAB);
  return sheet;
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

function setOrderStatus_(id, status) {
  if (!id) return { ok: false, error: '缺少訂單編號' };
  if (ALLOWED_STATUSES.indexOf(status) < 0) return { ok: false, error: '不支援的狀態：' + status };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrdersSheet_();
    const values = sheet.getDataRange().getDisplayValues();
    const headers = values[0].map(h => String(h).trim());
    const idCol = headers.indexOf('訂單編號');
    const statusCol = headers.indexOf('訂單狀態');
    const shipCol = headers.indexOf('出貨日期');
    if (idCol < 0 || statusCol < 0) return { ok: false, error: '試算表缺少「訂單編號」或「訂單狀態」欄' };
    for (let r = 1; r < values.length; r++) {
      if (values[r][idCol] === id) {
        sheet.getRange(r + 1, statusCol + 1).setValue(status);
        if (status === '已出貨' && shipCol >= 0 && !values[r][shipCol]) {
          sheet.getRange(r + 1, shipCol + 1).setValue(Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd'));
        }
        return { ok: true, id: id, status: status };
      }
    }
    return { ok: false, error: '找不到訂單：' + id };
  } finally {
    lock.releaseLock();
  }
}

function ordersJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
