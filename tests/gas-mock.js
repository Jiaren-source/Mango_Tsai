// 以 Node 模擬 Google Apps Script 服務，載入 apps-script/Code.gs 進行測試
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function createSheet(headers, rows = []) {
  const data = [headers.slice(), ...rows.map(r => r.slice())];
  const width = () => Math.max(...data.map(r => r.length));
  const cell = (r, c) => (data[r - 1] || [])[c - 1];
  const display = v => v instanceof Date ? v.toISOString() : (v === undefined || v === null ? '' : String(v));
  const range = (r, c, nr = 1, nc = 1) => ({
    getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => display(cell(r + i, c + j)))),
    setValues: vals => vals.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] ||= [])[c - 1 + j] = v; })),
    setValue: v => { (data[r - 1] ||= [])[c - 1] = v; },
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
    insertRowsAfter: () => {},
    getDataRange: () => range(1, 1, data.length, width())
  };
}

function loadGas({ sheet, props = {}, mails = [] } = {}) {
  const cache = new Map();
  const ctx = {
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: name => (name === '訂單明細' ? sheet : null) }), flush: () => {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    MailApp: { sendEmail: m => mails.push(m) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_a, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
      formatDate: () => '2026/12/08'
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    HtmlService: {
      createTemplateFromFile: () => ({ evaluate() { return { setTitle() { return this; }, addMetaTag() { return this; } }; } })
    }
  };
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(src + '\n;this.__exports = { submitOrder, doPost, doGet, MANGO_PRODUCTS, MANGO_HEADERS };', ctx);
  return ctx.__exports;
}

module.exports = { createSheet, loadGas };
