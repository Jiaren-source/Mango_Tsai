// 以 Node 模擬 Google Apps Script 服務，載入 apps-script/Code.gs 進行測試
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

// 與真實試算表「訂單明細」相同的下拉選單（資料驗證，strict）
const SHEET_VALIDATION = {
  9: ['待確認', '已確認／待出貨', '已出貨', '已送達', '已取消', '測試（不出貨）'],
  10: ['未付款', '已付款', '貨到付款', '已退款']
};

// 與 Apps Script Utilities.formatDate 相同的台北時間格式（只支援專案用到的樣式）
function taipei(date, pattern) {
  const d = new Date(date.getTime() + 8 * 3600e3).toISOString();
  return pattern.replace('yyyy', d.slice(0, 4)).replace('MM', d.slice(5, 7)).replace('dd', d.slice(8, 10))
    .replace('HH', d.slice(11, 13)).replace('mm', d.slice(14, 16)).replace('ss', d.slice(17, 19));
}

function createSheet(headers, rows = [], validation = SHEET_VALIDATION) {
  const data = [headers.slice(), ...rows.map(r => r.slice())];
  const check = (r, c, v) => {
    const list = validation[c];
    if (r > 1 && list && v !== '' && !list.includes(v)) {
      throw new Error(`儲存格 ${String.fromCharCode(64 + c)}${r} 設有資料驗證規則，而你在其中輸入的資料違反了相關規則。請輸入下列其中一個值：${list.join(', ')}。`);
    }
  };
  const width = () => Math.max(...data.map(r => r.length));
  const cell = (r, c) => (data[r - 1] || [])[c - 1];
  const display = v => Object.prototype.toString.call(v) === '[object Date]' ? taipei(v, 'yyyy/MM/dd HH:mm:ss') : (v === undefined || v === null ? '' : String(v));
  const range = (r, c, nr = 1, nc = 1) => ({
    getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => display(cell(r + i, c + j)))),
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => cell(r + i, c + j) ?? '')),
    setValues: vals => { vals.forEach((row, i) => row.forEach((v, j) => check(r + i, c + j, v))); vals.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] ||= [])[c - 1 + j] = v; })); },
    setValue: v => { check(r, c, v); (data[r - 1] ||= [])[c - 1] = v; },
    setNumberFormat: () => {},
    createTextFinder: text => ({ matchEntireCell: () => ({ findNext: () => {
      for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (display(cell(r + i, c + j)) === text) return {};
      return null;
    } }) })
  });
  return {
    data,
    getRange: range,
    getLastRow: () => data.length,
    getMaxRows: () => 1000,
    getMaxColumns: () => 26,
    insertColumnsAfter: () => {},
    insertRowsAfter: () => {},
    getDataRange: () => range(1, 1, data.length, width())
  };
}

function loadGas(opts = {}) {
  const { sheet, props = {}, mails = [] } = opts;
  const cache = new Map();
  const ctx = {
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: name => (name === '訂單明細' ? sheet : null) }), flush: () => {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    MailApp: { sendEmail: m => { if (opts.mailFails) throw new Error('沒有寄信權限'); mails.push(m); }, getRemainingDailyQuota: () => 100 },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getActiveUser: () => ({ getEmail: () => opts.activeUser ?? '' }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_a, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
      formatDate: (d, _tz, pattern) => taipei(d, pattern)
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    HtmlService: {
      createTemplateFromFile: () => ({ evaluate() { return { vars: { ...this }, setTitle() { return this; }, addMetaTag() { return this; } }; } })
    }
  };
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(src + '\n;this.__exports = { submitOrder, doPost, doGet, testOrderEmail, MANGO_PRODUCTS, MANGO_HEADERS, ORDER_STATUSES, PAYMENT_STATUSES, OWNERS, WISHES, seasonOf_, parseYmd_ };', ctx);
  return ctx.__exports;
}

// 展開 Apps Script 樣板（<? 程式 ?>、<?= 輸出 ?>），測試時看到的就是客人看到的表單
function renderTemplate(html, vars) {
  const code = html.split(/(<\?=?[\s\S]*?\?>)/).map(part => {
    if (part.startsWith('<?=')) return `out += esc(${part.slice(3, -2)});`;
    if (part.startsWith('<?')) return part.slice(2, -2);
    return `out += ${JSON.stringify(part)};`;
  }).join('\n');
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const names = Object.keys(vars).filter(k => k !== 'evaluate');
  return new Function('esc', ...names, `let out = '';\n${code}\nreturn out;`)(esc, ...names.map(k => vars[k]));
}

module.exports = { createSheet, loadGas, renderTemplate, taipei, SHEET_VALIDATION };
