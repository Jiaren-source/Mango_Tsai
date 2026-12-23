// 檢查三個地方的價格、品名與表單網址一致
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadGas, createSheet, SHEET_VALIDATION } = require('./gas-mock');
const shared = require('../shared.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('品名、歸屬、到貨選項：Code.gs 與 shared.js 一致', () => {
  const gas = loadGas({ sheet: createSheet([]) });
  const plain = v => JSON.parse(JSON.stringify(v));
  assert.deepEqual(shared.PRODUCTS.map(p => [p.key, p.name]), Object.entries(gas.MANGO_PRODUCTS).map(([k, p]) => [k, p.name]));
  assert.deepEqual(shared.OWNERS, plain(gas.OWNERS));
  assert.deepEqual(shared.WISHES, plain(gas.WISHES));
});

test('網頁不寫死價格、不再出現停售的 5 斤裝', () => {
  for (const f of ['index.html', 'admin.html', 'simple.html', 'shared.js', 'apps-script/Index.html']) {
    assert.doesNotMatch(read(f), /NT\$\s?\d|5\s?斤裝/, f);
  }
});

test('客戶表單網址：index.html、admin.html、shared.js 相同', () => {
  const url = /https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/;
  const fromIndex = read('index.html').match(url)[0];
  const admin = read('admin.html');
  assert.equal(shared.ORDER_FORM_URL, fromIndex);
  for (const m of admin.match(new RegExp(url, 'g'))) assert.equal(m, fromIndex);
});

test('狀態名稱：Code.gs、shared.js、試算表下拉選單一致', () => {
  const gas = loadGas({ sheet: createSheet([]) });
  const sheetStatuses = SHEET_VALIDATION[9].filter(s => s !== '測試（不出貨）');
  assert.deepEqual([...gas.ORDER_STATUSES], sheetStatuses);
  assert.deepEqual([...gas.PAYMENT_STATUSES], SHEET_VALIDATION[10]);
  assert.deepEqual(Object.values(shared.STATUS).map(v => v.sheet), sheetStatuses);
  assert.deepEqual(shared.PAYMENTS, SHEET_VALIDATION[10]);
});

test('桌面 App：設定檔的啟動頁與圖示檔都存在', () => {
  const exists = f => assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f);
  for (const page of ['admin', 'simple']) {
    const m = JSON.parse(read(`${page}.webmanifest`));
    assert.equal(m.start_url, `./${page}.html`);
    m.icons.forEach(i => exists(i.src));
    const html = read(`${page}.html`);
    assert.ok(html.includes(`href="./${page}.webmanifest"`));
    exists(html.match(/apple-touch-icon" href="([^"]+)"/)[1]);
  }
  exists(read('index.html').match(/apple-touch-icon" href="([^"]+)"/)[1]);
});
