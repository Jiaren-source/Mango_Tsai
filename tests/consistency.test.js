// 檢查三個地方的價格、品名與表單網址一致
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadGas, createSheet, SHEET_VALIDATION } = require('./gas-mock');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('價格與品名：Code.gs、admin.html、index.html 一致', () => {
  const gas = loadGas({ sheet: createSheet([]) });
  const admin = read('admin.html');
  const index = read('index.html');
  for (const [key, p] of Object.entries(gas.MANGO_PRODUCTS)) {
    assert.match(admin, new RegExp(`key: '${key}',\\s*name: '${p.name}',\\s*price: ${p.price} }`), `admin.html 的 ${key}`);
    const jin = p.name.split('｜')[1].replace('斤裝', '');
    assert.match(index, new RegExp(`${jin} 斤裝<span class="price">NT\\$${p.price.toLocaleString('en-US')}</span>`), `index.html 的 ${p.name}`);
    assert.match(p.label, new RegExp(`NT\\$${p.price.toLocaleString('en-US')}`), `表單標籤 ${key}`);
  }
});

test('客戶表單網址：index.html 與 admin.html 相同', () => {
  const url = /https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/;
  const fromIndex = read('index.html').match(url)[0];
  const admin = read('admin.html');
  assert.ok(admin.includes(`const ORDER_FORM_URL = '${fromIndex}'`));
  for (const m of admin.match(new RegExp(url, 'g'))) assert.equal(m, fromIndex);
});

test('狀態名稱：Code.gs、admin.html、試算表下拉選單一致', () => {
  const gas = loadGas({ sheet: createSheet([]) });
  const admin = read('admin.html');
  const sheetStatuses = SHEET_VALIDATION[9].filter(s => s !== '測試（不出貨）');
  assert.deepEqual([...gas.ORDER_STATUSES], sheetStatuses);
  assert.deepEqual([...gas.PAYMENT_STATUSES], SHEET_VALIDATION[10]);
  const adminSheet = [...admin.matchAll(/sheet: '([^']+)' \}/g)].map(m => m[1]);
  assert.deepEqual(adminSheet, sheetStatuses);
  const payments = admin.match(/const PAYMENTS = \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map(x => x.slice(1, -1));
  assert.deepEqual(payments, SHEET_VALIDATION[10]);
});
