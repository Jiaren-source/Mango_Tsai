/**
 * 枋寮蔡爸爸｜愛文芒果訂購 Apps Script（後端）
 *
 * 這個檔案是「唯一正本」：Apps Script 專案裡的 Code.gs 應與這裡完全相同。
 * 更新方式見 README.md「更新 Apps Script」。
 *
 * 指令碼屬性（專案設定 → 指令碼屬性）：
 *   ORDER_SHEET_ID    私人訂單試算表 ID（公開 repo 不放 ID）
 *   ORDERS_API_TOKEN  訂單管理中心（admin.html）用的同步密碼，自訂長字串
 *   MANGO_PRICES      各年度價格，由訂單管理中心「設定」頁寫入，不需手動填
 *   PAY_INFO          各人的收款帳號文字，由訂單管理中心「設定」頁寫入，不需手動填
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
 *        action=addOrder     order={...}               代客新增訂單（電話／LINE 訂單）
 *        action=updateOrder  id, fields={…}            更新一筆訂單
 *        action=updateOrders ids=[…], fields={…}       一次更新多筆（例如整批標記已出貨）
 *        action=planShipment planDate, nonce, items=[{id, kind, qty}]  確認出貨名單（可分批）
 *        action=setPrices    prices={k12: 1200, …}, recalc             設定當年度價格
 *        action=setPayInfo   payInfo={dad: '…', …}                     設定各人的收款帳號
 *   4. GET  /exec?action=orders|setStatus&token=…  舊版相容（建議改用 POST）
 */

/* ========== 基本設定（品項、歸屬與狀態名稱需與 shared.js 一致，tests 會檢查） ========== */
const MANGO_TAB = '訂單明細';
const MANGO_HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註'];
const MANGO_AMOUNT_HEADER = '應收金額';
// 排隊與出貨用的欄位；試算表沒有時，第一次寫入會自動加在最右邊
const EXTRA_HEADERS = ['訂單歸屬', '希望到貨', '指定日期前到', '預定出貨日', '出貨規格', '匯款末五碼'];

// 只賣 10 斤裝，依每箱顆數分規格。name 會寫進試算表，請勿更改。
// 價格每年不同，不寫在程式裡：由訂單管理中心「設定」頁填寫。
const MANGO_PRODUCTS = Object.freeze({
  k12: Object.freeze({ name: '愛文芒果｜10斤裝 12顆',     label: '10斤裝｜12顆' }),
  k15: Object.freeze({ name: '愛文芒果｜10斤裝 15顆',     label: '10斤裝｜15顆' }),
  k18: Object.freeze({ name: '愛文芒果｜10斤裝 18顆',     label: '10斤裝｜18顆' }),
  k20: Object.freeze({ name: '愛文芒果｜10斤裝 20~24顆',  label: '10斤裝｜20~24顆' }),
  any: Object.freeze({ name: '愛文芒果｜10斤裝 顆數都可以', label: '10斤裝｜顆數都可以，有貨先出' })
});
const ANY_KIND = 'any'; // 顆數不拘：出貨時才決定實際規格與金額

// 專屬連結 ?from=dad 的代碼 → 試算表「訂單歸屬」
const OWNERS = Object.freeze({ dad: '爸爸', mom: '媽媽', jiaren: 'Jiaren' });
const WISHES = ['不指定', '平日', '假日'];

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
  '應收金額': 'amount', '收款日期': 'paidDate', '下次追蹤日期': 'nextFollowUp',
  '訂單歸屬': 'owner', '希望到貨': 'wish', '指定日期前到': 'deadline', '預定出貨日': 'planDate', '出貨規格': 'shipKind',
  '匯款末五碼': 'payRef'
};
// updateOrder 可修改的欄位 → 試算表欄名
const EDITABLE_FIELDS = {
  status: '訂單狀態', paymentStatus: '付款狀態', trackingNo: '物流單號', followUpNotes: '追蹤備註', amount: '應收金額',
  owner: '訂單歸屬', wish: '希望到貨', deadline: '指定日期前到', planDate: '預定出貨日', shipKind: '出貨規格',
  payRef: '匯款末五碼', name: '姓名', phone: '電話', address: '地址', product: '訂購產品形式', quantity: '數量', notes: '備註'
};
const OPEN_STATUSES = ['待確認', CONFIRMED_STATUS];
const UNPAID_STATUSES = ['未付款', '貨到付款'];

/* ========== 入口 ========== */
function doGet(e) {
  if (e && e.parameter && e.parameter.action) return handleLegacyGet_(e.parameter);
  const page = HtmlService.createTemplateFromFile('Index');
  const prices = currentPrices_();
  page.catalog = formLabels_(prices);
  page.priced = realKinds_().every(k => prices[k]);
  const from = String((e && e.parameter && e.parameter.from) || '');
  page.owner = Object.prototype.hasOwnProperty.call(OWNERS, from) ? from : '';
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

function formLabels_(prices) {
  const labels = {};
  Object.keys(MANGO_PRODUCTS).forEach(k => {
    const suffix = k === ANY_KIND ? '（依實際出貨規格計價）'
      : prices[k] ? '　NT$' + prices[k].toLocaleString('en-US') + '（含運）' : '　價格待公布';
    labels[k] = MANGO_PRODUCTS[k].label + suffix;
  });
  return labels;
}

/* ========== 當年度價格 ========== */
function realKinds_() {
  return Object.keys(MANGO_PRODUCTS).filter(k => k !== ANY_KIND);
}

// 產季 5~7 月；9 月起的訂單算下一年度，避免沿用去年的價格
function seasonOf_(ymd) {
  const m = String(ymd).match(/(\d{4})[\/-](\d{1,2})/);
  if (!m) return '';
  return String(Number(m[1]) + (Number(m[2]) >= 9 ? 1 : 0));
}

function today_() {
  return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd');
}

function allPrices_() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty('MANGO_PRICES') || '{}') || {};
  } catch (_) {
    return {};
  }
}

function currentPrices_() {
  return allPrices_()[seasonOf_(today_())] || {};
}

function setPrices_(input, recalc) {
  if (!input || typeof input !== 'object') return { ok: false, error: '沒有價格資料' };
  const prices = {};
  for (const k of realKinds_()) {
    const v = input[k];
    if (v === '' || v === null || v === undefined) continue;
    if (!/^[1-9]\d{0,4}$/.test(String(v))) return { ok: false, error: MANGO_PRODUCTS[k].label + ' 的價格請填 1 至 99999 的整數' };
    prices[k] = Number(v);
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const season = seasonOf_(today_());
    const all = allPrices_();
    all[season] = prices;
    PropertiesService.getScriptProperties().setProperty('MANGO_PRICES', JSON.stringify(all));
    // 補算本年度訂單的應收金額；已有金額的只在 recalc 時更新，且不動已付款的
    const t = openTable_();
    let updated = 0;
    for (let r = 1; r < t.values.length; r++) {
      const row = t.values[r];
      const status = row[t.col('訂單狀態')];
      if (!row[t.col('訂單編號')] || seasonOf_(row[t.col('訂購日期')]) !== season || ORDER_STATUSES.indexOf(status) < 0 || status === '已取消') continue;
      const current = row[t.col(MANGO_AMOUNT_HEADER)];
      if (current && !(recalc === true && UNPAID_STATUSES.indexOf(row[t.col('付款狀態')]) >= 0)) continue;
      const amount = autoAmount_(kindOfRow_(t, row), Number(row[t.col('數量')]), season, all);
      if (amount === '' || String(amount) === current.replace(/[^\d.]/g, '')) continue;
      t.sheet.getRange(r + 1, t.col(MANGO_AMOUNT_HEADER) + 1).setValue(amount);
      updated++;
    }
    SpreadsheetApp.flush();
    return { ok: true, season: season, products: productList_(), updated: updated };
  } finally {
    lock.releaseLock();
  }
}

// 查不到價格（未公布，或顆數不拘還沒決定）時回傳空白
function autoAmount_(kind, qty, season, all) {
  const price = ((all || allPrices_())[season] || {})[kind];
  return price ? price * qty : '';
}

function kindByName_(name) {
  return Object.keys(MANGO_PRODUCTS).find(k => MANGO_PRODUCTS[k].name === name) || '';
}

// 實際出貨規格優先，沒有就用訂購規格
function kindOfRow_(t, row) {
  return kindByName_(row[t.col('出貨規格')]) || kindByName_(row[t.col('訂購產品形式')]);
}

/* ========== 收款帳號（公開 repo 不放帳號，存在指令碼屬性） ========== */
function payInfo_() {
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('PAY_INFO') || '{}') || {}; } catch (_) { /* 視為未設定 */ }
  const out = {};
  Object.keys(OWNERS).forEach(k => { out[k] = String(saved[k] || ''); });
  return out;
}

function setPayInfo_(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: '沒有收款帳號資料' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const info = payInfo_();
    for (const k of Object.keys(OWNERS)) {
      if (!Object.prototype.hasOwnProperty.call(input, k)) continue;
      if (typeof input[k] !== 'string' || input[k].length > 200) return { ok: false, error: OWNERS[k] + ' 的收款帳號請控制在 200 字內' };
      info[k] = input[k].trim();
    }
    PropertiesService.getScriptProperties().setProperty('PAY_INFO', JSON.stringify(info));
    return { ok: true, payInfo: info };
  } finally {
    lock.releaseLock();
  }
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
        return { ok: true, orders: readOrders_(), products: productList_(), season: seasonOf_(today_()), owners: OWNERS, payInfo: payInfo_() };
      case 'addOrder': {
        const order = validateOrder_(body.order, { requireConsent: false });
        const result = appendOrder_(order, { rateLimit: false, status: CONFIRMED_STATUS });
        if (result.created) notifySafely_(result, order, '店家代客下單');
        return { ok: true, id: result.id, created: result.created };
      }
      case 'updateOrder':
        return body.id ? updateOrders_([body.id], body.fields) : { ok: false, error: '缺少訂單編號' };
      case 'updateOrders':
        return updateOrders_(body.ids, body.fields);
      case 'planShipment':
        return planShipment_(body);
      case 'setPrices':
        return setPrices_(body.prices, body.recalc);
      case 'setPayInfo':
        return setPayInfo_(body.payInfo);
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
  const prices = currentPrices_();
  return Object.keys(MANGO_PRODUCTS).map(k => ({ key: k, name: MANGO_PRODUCTS[k].name, price: prices[k] || null }));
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

// 讀整張表；缺少排隊用欄位時自動補在最右邊。需在持有 lock 時呼叫。
function openTable_() {
  const sheet = getOrdersSheet_();
  let values = sheet.getDataRange().getDisplayValues();
  let headers = values[0].map(h => String(h).trim());
  if (headers.indexOf('訂單編號') < 0 || headers.indexOf('訂單狀態') < 0) throw new Error('試算表缺少必要欄位，請確認第 1 列標題。');
  const missing = [MANGO_AMOUNT_HEADER].concat(EXTRA_HEADERS).filter(h => headers.indexOf(h) < 0);
  if (missing.length) {
    let width = headers.length;
    while (width > 0 && !headers[width - 1]) width--;
    const need = width + missing.length - sheet.getMaxColumns();
    if (need > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), need);
    sheet.getRange(1, width + 1, 1, missing.length).setValues([missing]);
    values = sheet.getDataRange().getDisplayValues();
    headers = values[0].map(h => String(h).trim());
  }
  return { sheet: sheet, values: values, headers: headers, col: name => headers.indexOf(name) };
}

// 日期與文字欄一律存成純文字，避免試算表自動改格式
function setText_(sheet, row, col, value) {
  sheet.getRange(row, col).setNumberFormat('@');
  sheet.getRange(row, col).setValue(safeCell_(value));
}

function appendOrder_(order, opts) {
  const id = 'MT-' + hashOrder_(order.nonce).slice(0, 18).toUpperCase();
  const product = MANGO_PRODUCTS[order.product];
  const orderDate = order.orderedOn || new Date();
  const amount = autoAmount_(order.product, order.quantity, seasonOf_(Utilities.formatDate(orderDate, 'Asia/Taipei', 'yyyy/MM/dd')));
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(6000)) throw new Error('系統忙碌中，請稍後使用同一個表單重試。');
  try {
    const sh = getOrdersSheet_();
    const actual = sh.getRange(1, 1, 1, MANGO_HEADERS.length + 1).getDisplayValues()[0];
    if (!MANGO_HEADERS.every((label, i) => label === actual[i])) throw new Error('表單目前無法接單，請稍後再試。');
    const t = openTable_();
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
      id, orderDate, safeCell_(order.name), safeCell_(order.phone), safeCell_(order.address),
      product.name, order.quantity, safeCell_(order.notes),
      isTest ? '測試（不出貨）' : (opts.status || '待確認'), '未付款', '', '', ''
    ];
    const next = last + 1;
    if (next > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
    sh.getRange(next, 2).setNumberFormat('yyyy/mm/dd hh:mm:ss');
    sh.getRange(next, 3, 1, 4).setNumberFormat('@'); // 保留電話開頭的 0 與原始文字
    sh.getRange(next, 8).setNumberFormat('@');
    sh.getRange(next, 1, 1, row.length).setValues([row]);
    if (amount !== '') sh.getRange(next, t.col(MANGO_AMOUNT_HEADER) + 1).setValue(amount);
    if (order.owner) setText_(sh, next, t.col('訂單歸屬') + 1, order.owner);
    if (order.wish !== '不指定') setText_(sh, next, t.col('希望到貨') + 1, order.wish);
    if (order.deadline) setText_(sh, next, t.col('指定日期前到') + 1, order.deadline);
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

function checkFields_(fields) {
  const has = k => Object.prototype.hasOwnProperty.call(fields, k);
  if (has('status') && ORDER_STATUSES.indexOf(fields.status) < 0) return '不支援的狀態：' + fields.status;
  if (has('paymentStatus') && PAYMENT_STATUSES.indexOf(fields.paymentStatus) < 0) return '不支援的付款狀態：' + fields.paymentStatus;
  if (has('owner') && fields.owner !== '' && ownerNames_().indexOf(fields.owner) < 0) return '不支援的訂單歸屬：' + fields.owner;
  if (has('wish') && WISHES.indexOf(fields.wish) < 0) return '不支援的到貨時間：' + fields.wish;
  if (has('shipKind') && fields.shipKind !== '' && realKinds_().indexOf(fields.shipKind) < 0) return '不支援的出貨規格：' + fields.shipKind;
  if (has('amount') && !/^\d{0,7}$/.test(String(fields.amount))) return '應收金額請填整數';
  if (has('product') && !Object.prototype.hasOwnProperty.call(MANGO_PRODUCTS, String(fields.product))) return '不支援的訂購規格：' + fields.product;
  if (has('payRef') && !/^\d{0,5}$/.test(String(fields.payRef))) return '匯款末五碼請填 5 碼以內的數字';
  try {
    if (has('name')) cleanName_(fields.name);
    if (has('phone')) cleanPhone_(fields.phone);
    if (has('address')) cleanAddress_(fields.address);
    if (has('quantity')) cleanQuantity_(fields.quantity);
    if (has('notes')) cleanNotes_(fields.notes);
  } catch (err) {
    return err.message;
  }
  for (const k of ['deadline', 'planDate']) {
    if (has(k) && fields[k] !== '' && !parseYmd_(fields[k])) return '日期格式錯誤';
  }
  for (const k of ['trackingNo', 'followUpNotes']) {
    if (has(k) && (typeof fields[k] !== 'string' || fields[k].length > 400)) return '欄位內容過長或格式錯誤';
  }
  return '';
}

function ownerNames_() {
  return Object.keys(OWNERS).map(k => OWNERS[k]);
}

function updateOrders_(ids, fields) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) return { ok: false, error: '缺少訂單編號' };
  if (!fields || typeof fields !== 'object') return { ok: false, error: '沒有要更新的欄位' };
  const keys = Object.keys(fields).filter(k => Object.prototype.hasOwnProperty.call(EDITABLE_FIELDS, k));
  if (!keys.length) return { ok: false, error: '沒有可更新的欄位' };
  const problem = checkFields_(fields);
  if (problem) return { ok: false, error: problem };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const t = openTable_();
    const rows = {};
    for (let r = 1; r < t.values.length; r++) rows[t.values[r][t.col('訂單編號')]] = r;
    const missing = ids.filter(id => !rows[id]);
    if (missing.length) return { ok: false, error: '找不到訂單：' + missing.join('、') };
    ids.forEach(id => updateRow_(t, rows[id], keys, fields));
    SpreadsheetApp.flush();
    return { ok: true, id: ids[0], count: ids.length };
  } finally {
    lock.releaseLock();
  }
}

function updateRow_(t, r, keys, fields) {
  const before = t.values[r];
  const put = (name, value) => { if (t.col(name) >= 0) t.sheet.getRange(r + 1, t.col(name) + 1).setValue(value); };
  const text = (name, value) => { if (t.col(name) >= 0) setText_(t.sheet, r + 1, t.col(name) + 1, value); };
  keys.forEach(k => {
    const name = EDITABLE_FIELDS[k];
    const v = fields[k];
    if (k === 'status' || k === 'paymentStatus') put(name, v);
    else if (k === 'amount') put(name, v === '' ? '' : Number(v));
    else if (k === 'wish') text(name, v === '不指定' ? '' : v);
    else if (k === 'shipKind') text(name, v ? MANGO_PRODUCTS[v].name : '');
    else if (k === 'deadline' || k === 'planDate') text(name, v ? parseYmd_(v) : '');
    else if (k === 'product') put(name, MANGO_PRODUCTS[v].name);
    else if (k === 'quantity') put(name, cleanQuantity_(v));
    else if (k === 'name') text(name, cleanName_(v));
    else if (k === 'phone') text(name, cleanPhone_(v));
    else if (k === 'address') text(name, cleanAddress_(v));
    else if (k === 'notes') text(name, cleanNotes_(v));
    else if (k === 'payRef') text(name, String(v));
    else text(name, v);
  });
  // 出貨日期、收款日期跟著狀態走；按錯改回來時一併清掉
  if (fields.status === '已出貨' && !before[t.col('出貨日期')]) put('出貨日期', today_());
  if (OPEN_STATUSES.indexOf(fields.status) >= 0 && before[t.col('出貨日期')]) put('出貨日期', '');
  if (fields.paymentStatus === '已付款' && !before[t.col('收款日期')]) put('收款日期', today_());
  if (UNPAID_STATUSES.indexOf(fields.paymentStatus) >= 0 && before[t.col('收款日期')]) put('收款日期', '');
  // 移出出貨名單：規格恢復成客人原本訂的
  const clearPlan = fields.planDate === '' && !('shipKind' in fields);
  if (clearPlan && before[t.col('出貨規格')]) text('出貨規格', '');
  const oldOrdered = kindByName_(before[t.col('訂購產品形式')]);
  const oldShip = kindByName_(before[t.col('出貨規格')]);
  const ordered = 'product' in fields ? fields.product : oldOrdered;
  let ship = clearPlan ? '' : 'shipKind' in fields ? fields.shipKind : oldShip;
  // 已排定的訂單，客人改訂別種顆數時，要出的規格也跟著改（店家刻意換過規格的不動）
  if ('product' in fields && !('shipKind' in fields) && ship && oldShip === oldOrdered && ordered !== ANY_KIND) {
    ship = ordered;
    text('出貨規格', MANGO_PRODUCTS[ship].name);
  }
  // 規格或箱數改變時重算金額（這次有手動填金額則以手動為準）
  if (!('amount' in fields)) {
    const oldQty = Number(before[t.col('數量')]);
    const qty = 'quantity' in fields ? cleanQuantity_(fields.quantity) : oldQty;
    const kind = ship || ordered;
    const season = seasonOf_(before[t.col('訂購日期')]);
    if (kind !== (oldShip || oldOrdered)) {
      put(MANGO_AMOUNT_HEADER, autoAmount_(kind, qty, season));
    } else if (qty !== oldQty) {
      // 沿用這筆原本的單價，之前手動給的優惠才不會不見
      const amount = Number(before[t.col(MANGO_AMOUNT_HEADER)].replace(/[^\d.]/g, '')) || 0;
      put(MANGO_AMOUNT_HEADER, amount && oldQty ? Math.round(amount * qty / oldQty) : autoAmount_(kind, qty, season));
    }
  }
}

/* ========== 確認出貨名單 ========== */
// items: [{ id, kind, qty }]。qty 小於訂購數量時會拆單：這次出的另開一列，剩下的留在原本的順位。
// 先檢查全部、都沒問題才寫入；同一個 nonce 重送不會重複拆單。
function planShipment_(body) {
  const planDate = parseYmd_(body.planDate);
  if (!planDate) return { ok: false, error: '請選擇出貨日' };
  if (typeof body.nonce !== 'string' || body.nonce.length < 8 || body.nonce.length > 60) return { ok: false, error: '頁面已過期，請重新整理' };
  const items = body.items;
  if (!Array.isArray(items) || !items.length || items.length > 300) return { ok: false, error: '出貨名單是空的' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const t = openTable_();
    const rows = {};
    for (let r = 1; r < t.values.length; r++) rows[t.values[r][t.col('訂單編號')]] = r;
    const jobs = [];
    const seen = {};
    for (const item of items) {
      const id = String((item && item.id) || '');
      const r = rows[id];
      if (!r) return { ok: false, error: '找不到訂單：' + id };
      if (seen[id]) return { ok: false, error: '名單中有重複的訂單：' + id };
      seen[id] = true;
      const row = t.values[r];
      const who = row[t.col('姓名')];
      if (realKinds_().indexOf(item.kind) < 0) return { ok: false, error: who + '：請選擇要出的顆數' };
      const splitId = id + '-' + hashOrder_(body.nonce + id).slice(0, 4).toUpperCase();
      if (rows[splitId]) continue; // 上次已拆單完成
      const planned = row[t.col('預定出貨日')];
      if (planned && planned === planDate && row[t.col('出貨規格')] === MANGO_PRODUCTS[item.kind].name) continue; // 上次已寫入
      if (planned) return { ok: false, error: who + ' 已經排在 ' + planned + ' 出貨，請重新同步後再排' };
      if (OPEN_STATUSES.indexOf(row[t.col('訂單狀態')]) < 0) return { ok: false, error: who + ' 的訂單目前是「' + row[t.col('訂單狀態')] + '」，請重新同步後再排' };
      const total = Number(row[t.col('數量')]);
      const qty = Number(item.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > total) return { ok: false, error: who + ' 的箱數不正確，請重新同步後再排' };
      jobs.push({ r: r, row: row, kind: item.kind, qty: qty, total: total, splitId: splitId });
    }
    let next = t.sheet.getLastRow() + 1;
    jobs.forEach(j => {
      if (j.qty === j.total) return writePlan_(t, j.r + 1, j, planDate, j.row[t.col(MANGO_AMOUNT_HEADER)]);
      splitRow_(t, j, next, planDate);
      next++;
    });
    SpreadsheetApp.flush();
    return { ok: true, count: jobs.length };
  } finally {
    lock.releaseLock();
  }
}

function writePlan_(t, sheetRow, j, planDate, amountText) {
  setText_(t.sheet, sheetRow, t.col('預定出貨日') + 1, planDate);
  setText_(t.sheet, sheetRow, t.col('出貨規格') + 1, MANGO_PRODUCTS[j.kind].name);
  t.sheet.getRange(sheetRow, t.col('訂單狀態') + 1).setValue(CONFIRMED_STATUS);
  const ordered = kindByName_(j.row[t.col('訂購產品形式')]);
  if (!amountText || (ordered && ordered !== j.kind)) {
    const amount = autoAmount_(j.kind, j.qty, seasonOf_(j.row[t.col('訂購日期')]));
    t.sheet.getRange(sheetRow, t.col(MANGO_AMOUNT_HEADER) + 1).setValue(amount);
  }
}

function splitRow_(t, j, next, planDate) {
  const sh = t.sheet;
  const width = t.headers.length;
  const amountCol = t.col(MANGO_AMOUNT_HEADER);
  const amount = Number(j.row[amountCol].replace(/[^\d.]/g, '')) || 0;
  const part = amount ? Math.round(amount * j.qty / j.total) : '';
  const copy = sh.getRange(j.r + 1, 1, 1, width).getValues()[0].map(v => typeof v === 'string' ? safeCell_(v) : v);
  copy[t.col('訂單編號')] = j.splitId;
  copy[t.col('數量')] = j.qty;
  copy[amountCol] = part;
  if (next > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  sh.getRange(next, 2).setNumberFormat('yyyy/mm/dd hh:mm:ss');
  sh.getRange(next, 3, 1, 4).setNumberFormat('@');
  sh.getRange(next, 8).setNumberFormat('@');
  EXTRA_HEADERS.forEach(h => sh.getRange(next, t.col(h) + 1).setNumberFormat('@'));
  sh.getRange(next, 1, 1, width).setValues([copy]);
  writePlan_(t, next, j, planDate, String(part));
  sh.getRange(j.r + 1, t.col('數量') + 1).setValue(j.total - j.qty);
  if (amount) sh.getRange(j.r + 1, amountCol + 1).setValue(amount - part);
}

/* ========== 通知 ========== */
function notifyMangoOrder_(sheetId, id, order, amount, source) {
  const isTest = isTestOrder_(order);
  const product = MANGO_PRODUCTS[order.product];
  const subject = (isTest ? '【測試・不出貨】' : '') + '🥭 蔡爸爸芒果新訂單｜' + order.name + '｜' + product.label + '×' + order.quantity;
  const body = [
    isTest ? '這是一筆測試訂單，請勿出貨或聯絡。' : '有一筆新訂單，已存入私人訂單與出貨追蹤表。',
    '',
    '訂單編號：' + id,
    '來源：' + (source || '網頁'),
    '收件人：' + order.name,
    '電話：' + order.phone,
    '地址：' + order.address,
    '品項：' + product.name + ' × ' + order.quantity + ' 箱',
    '應收金額：' + (amount === '' ? '待定價' : 'NT$' + amount.toLocaleString('en-US') + '（含運）'),
    '訂單歸屬：' + (order.owner || '未指定'),
    '希望到貨：' + order.wish + (order.deadline ? '，' + order.deadline + ' 前要到' : ''),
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

// 客人送單、代客下單、管理中心修改共用同一套檢查
function cleanName_(v) {
  return field_(v, 2, 45, '請輸入收件人姓名。');
}

function cleanPhone_(v) {
  const phone = field_(v, 8, 24, '請輸入聯絡電話。').normalize('NFKC').replace(/[\s-]/g, '');
  if (!/^0[0-9]{7,10}$/.test(phone)) throw new Error('請輸入有效的台灣手機或市話（含區碼）。');
  return phone;
}

function cleanAddress_(v) {
  return field_(v, 8, 180, '請填寫完整收件地址（含縣市、區或鄉鎮及門牌）。');
}

function cleanQuantity_(v) {
  if ((typeof v !== 'string' && typeof v !== 'number') || !/^[1-9]\d?$/.test(String(v))) throw new Error('請填寫 1 至 99 箱的整數數量。');
  return Number(v);
}

function cleanNotes_(v) {
  return field_(v || '', 0, 400, '備註請控制在 400 字內。');
}

function validateOrder_(p, opts) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.website) throw new Error('訂購資料格式錯誤，請重新整理頁面。');
  if (opts.requireConsent && p.consent !== true) throw new Error('請勾選同意訂購資料使用說明後再送出。');
  const name = cleanName_(p.name);
  const phone = cleanPhone_(p.phone);
  const address = cleanAddress_(p.address);
  const product = p.product;
  if (typeof product !== 'string' || !Object.prototype.hasOwnProperty.call(MANGO_PRODUCTS, product)) throw new Error('請選擇訂購規格。');
  const qty = cleanQuantity_(p.quantity);
  const notes = cleanNotes_(p.notes);
  const nonce = p.nonce;
  if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) throw new Error('表單已失效，請重新整理頁面。');
  // 歸屬代碼不認得時當作未指定，不擋客人下單
  const owner = typeof p.owner === 'string' && Object.prototype.hasOwnProperty.call(OWNERS, p.owner) ? OWNERS[p.owner] : '';
  const wish = p.wish || '不指定';
  if (WISHES.indexOf(wish) < 0) throw new Error('請選擇希望到貨時間。');
  const deadline = p.deadline ? parseYmd_(p.deadline) : '';
  if (p.deadline && (!deadline || deadline < today_())) throw new Error('指定日期請選今天以後的日期。');
  // 店家補登較早的 LINE／電話訂單時，用客人實際訂購日排隊
  let orderedOn = null;
  if (!opts.requireConsent && p.orderedOn) {
    const d = parseYmd_(p.orderedOn);
    if (!d || d > today_()) throw new Error('客人訂購日不能晚於今天。');
    if (d < today_()) orderedOn = new Date(d.replace(/\//g, '-') + 'T12:00:00+08:00');
  }
  return {
    name: name, phone: phone, address: address, product: product, quantity: qty, notes: notes, nonce: nonce,
    owner: owner, wish: wish, deadline: deadline, orderedOn: orderedOn
  };
}

// '2027-05-20' 或 '2027/5/20' → '2027/05/20'；不是真實日期則回傳空字串
function parseYmd_(v) {
  const m = String(v || '').match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return '';
  return d.toISOString().slice(0, 10).replace(/-/g, '/');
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
