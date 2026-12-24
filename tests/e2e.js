// 瀏覽器端到端測試：客戶首頁 → 客戶訂購表單 → 訂單管理中心，後端用真的 Code.gs（模擬試算表）
// 執行：node tests/e2e.js   （需要 Playwright；截圖輸出到 tests/screenshots/）
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const { createSheet, loadGas, renderTemplate } = require('./gas-mock');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註','應收金額','收款日期','下次追蹤日期'];
const TOKEN = 'e2e-token';
const sheet = createSheet(HEADERS);
const gas = loadGas({ sheet, props: { ORDER_SHEET_ID: 'x', ORDERS_API_TOKEN: TOKEN } });

// 用真的 doGet 展開 Apps Script 的 Index.html 樣板
function renderFormTemplate(params = {}) {
  const html = renderTemplate(fs.readFileSync(path.join(ROOT, 'apps-script', 'Index.html'), 'utf8'), gas.doGet({ parameter: params }).vars);
  assert.ok(!html.includes('<?'), 'Index.html 樣板仍有未展開的 scriptlet');
  return html;
}
const cell = (id, name) => sheet.data.find(r => r[0] === id)?.[sheet.data[0].indexOf(name)] ?? '';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__form') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(renderFormTemplate(Object.fromEntries(url.searchParams))); }
  const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const errors = [];
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push(['ok', name]); console.log('ok   ' + name); }
    catch (e) { results.push(['FAIL', name]); console.log('FAIL ' + name + '\n     ' + e.message.split('\n').slice(0, 12).join('\n     ')); }
  };

  async function newPage(viewport = { width: 1280, height: 900 }) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    ctx.setDefaultTimeout(6000);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    // 攔截 Apps Script：POST 交給 Code.gs 的 doPost，GET 回應客戶表單
    await ctx.route('https://script.google.com/**', async route => {
      const req = route.request();
      if (req.method() === 'POST') {
        const out = gas.doPost({ postData: { contents: req.postData() || '' } });
        return route.fulfill({ status: 200, contentType: 'application/json', body: out.text });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: renderFormTemplate() });
    });
    return { ctx, page };
  }

  // 1. 客戶首頁
  await step('首頁顯示四種顆數、不寫死價格，專屬連結會帶到訂購表單', async () => {
    const { page, ctx } = await newPage({ width: 390, height: 844 });
    await page.goto(base + '/');
    const text = await page.textContent('body');
    for (const t of ['12 顆', '15 顆', '18 顆', '20~24 顆', '含運費']) assert.ok(text.includes(t), t);
    assert.ok(!text.includes('NT$'));
    assert.match(await page.getAttribute('#mango-customer-order', 'href'), /script\.google\.com\/macros\/s\/.+\/exec$/);
    assert.equal(await page.getAttribute('footer a', 'href'), './admin.html');
    await page.goto(base + '/?from=mom');
    assert.match(await page.getAttribute('#mango-customer-order', 'href'), /\/exec\?from=mom$/);
    await page.screenshot({ path: path.join(SHOTS, '1-index-mobile.png'), fullPage: true });
    await ctx.close();
  });

  // 2. 客戶訂購表單（google.script.run 接到 Code.gs.submitOrder）
  let customerId = '';
  await step('客戶表單送單 → 顯示訂單編號，試算表新增一列', async () => {
    const { page, ctx } = await newPage({ width: 390, height: 844 });
    await page.exposeFunction('__submit', data => {
      try { return { ok: true, value: gas.submitOrder(data) }; } catch (e) { return { ok: false, error: e.message }; }
    });
    await page.addInitScript(() => {
      window.google = { script: { run: (() => {
        const make = (ok, fail) => ({
          withSuccessHandler: f => make(f, fail), withFailureHandler: f => make(ok, f),
          submitOrder: d => window.__submit(d).then(r => r.ok ? ok(r.value) : fail(new Error(r.error)))
        });
        return make(() => {}, () => {});
      })() } };
    });
    await page.goto(base + '/__form?from=mom');
    const opts = await page.$$eval('#product option', os => os.map(o => o.textContent));
    assert.deepEqual(opts.slice(1), ['10斤裝｜12顆　價格待公布', '10斤裝｜15顆　價格待公布', '10斤裝｜18顆　價格待公布', '10斤裝｜20~24顆　價格待公布', '10斤裝｜顆數都可以，有貨先出（依實際出貨規格計價）']);
    await page.fill('#name', '林小美');
    await page.fill('#phone', '0987654321');
    await page.fill('#address', '屏東縣枋寮鄉中山路一段100號');
    await page.selectOption('#product', 'k12');
    await page.fill('#quantity', '2');
    await page.selectOption('#wish', '假日');
    await page.check('#consent');
    await page.screenshot({ path: path.join(SHOTS, '2-form.png'), fullPage: true });
    await page.click('#send');
    await page.waitForSelector('#success:not([hidden])');
    customerId = (await page.textContent('#receipt')).trim();
    assert.match(customerId, /^MT-[0-9A-F]{18}$/);
    const row = sheet.data.find(r => r[0] === customerId);
    assert.ok(row, '試算表沒有這筆');
    assert.equal(row[13] ?? '', '');
    assert.deepEqual([cell(customerId, '訂單歸屬'), cell(customerId, '希望到貨')], ['媽媽', '假日']);
    const home = page.locator('#success a#home');
    assert.equal(await home.getAttribute('href'), 'https://jiaren-source.github.io/Mango_Tsai/?from=mom');
    assert.equal(await home.getAttribute('target'), '_top');
    assert.ok(await home.isVisible(), '成功畫面沒有回首頁按鈕');
    await page.screenshot({ path: path.join(SHOTS, '2-form-success.png'), fullPage: true });
    await ctx.close();
  });

  await step('客戶表單送出錯誤資料 → 顯示具體原因（例如電話格式）', async () => {
    const { page, ctx } = await newPage({ width: 390, height: 844 });
    await page.exposeFunction('__submit', data => {
      try { return { ok: true, value: gas.submitOrder(data) }; } catch (e) { return { ok: false, error: e.message }; }
    });
    await page.addInitScript(() => {
      window.google = { script: { run: (() => {
        const make = (ok, fail) => ({
          withSuccessHandler: f => make(f, fail), withFailureHandler: f => make(ok, f),
          submitOrder: d => window.__submit(d).then(r => r.ok ? ok(r.value) : fail(new Error(r.error)))
        });
        return make(() => {}, () => {});
      })() } };
    });
    await page.goto(base + '/__form');
    const before = sheet.data.length;
    await page.fill('#name', '林小美');
    await page.fill('#phone', '12345678');
    await page.fill('#address', '屏東縣枋寮鄉中山路一段100號');
    await page.selectOption('#product', 'k15');
    await page.fill('#quantity', '1');
    await page.check('#consent');
    await page.click('#send');
    await page.waitForFunction(() => document.getElementById('error').textContent.length > 0);
    assert.equal(await page.textContent('#error'), '請輸入有效的台灣手機或市話（含區碼）。');
    assert.equal(sheet.data.length, before);
    await ctx.close();
  });

  // 3. 訂單管理中心
  const { page, ctx } = await newPage();
  await step('舊網址 historical-orders.html 轉到 admin.html，保留本機舊訂單', async () => {
    await page.goto(base + '/index.html');
    await page.evaluate(() => localStorage.setItem('tsaiPapaAiwen_orders_v1', JSON.stringify([
      { id: 'MG20260601001', createdAt: '2026-06-01T10:00:00+08:00', customerName: '舊客戶', phone: '0911111111', address: '台南市東區舊路1號',
        items: [{ name: '愛文芒果｜10斤裝', quantity: 1, unit: '箱', price: 1100 }], payment: '匯款', status: 'completed' }
    ])));
    await page.goto(base + '/historical-orders.html');
    await page.waitForURL(/admin\.html/);
    await page.waitForSelector('.order');
    assert.ok((await page.textContent('#orderList')).includes('舊客戶'));
    assert.ok((await page.textContent('#orderList')).includes('本機舊訂單'));
  });

  await step('設定同步密碼 → 讀到客戶剛下的訂單', async () => {
    await page.click('nav.tabs button[data-view=settings]');
    assert.match(await page.inputValue('#syncUrl'), /\/exec$/);
    await page.fill('#syncToken', TOKEN);
    await page.click('#settingsForm button[type=submit]');
    await page.waitForSelector('#settingsNotice.ok');
    await page.click('nav.tabs button[data-view=orders]');
    const card = page.locator(`.order[data-id="${customerId}"]`);
    await card.waitFor();
    assert.ok((await card.textContent()).includes('林小美'));
    assert.ok((await card.textContent()).includes('待定價'));
    assert.ok((await card.textContent()).includes('媽媽'));
  });

  await step('設定今年價格 → 補上應收金額；同步不會蓋掉正在填的價格', async () => {
    await page.click('nav.tabs button[data-view=settings]');
    for (const [k, v] of [['k12', 1500], ['k15', 1300], ['k18', 1200], ['k20', 1100]]) await page.fill('#price-' + k, String(v));
    await page.click('#syncButton');
    await page.waitForFunction(() => !document.getElementById('syncButton').disabled);
    assert.equal(await page.inputValue('#price-k12'), '1500');
    await page.click('#priceForm button[type=submit]');
    await page.waitForSelector('#priceNotice.ok');
    assert.equal(cell(customerId, '應收金額'), 3000);
    assert.equal(await page.locator('#ownerLinks input').first().inputValue(), base + '/?from=dad');
    await page.screenshot({ path: path.join(SHOTS, '6-admin-settings.png'), fullPage: true });
    await page.click('nav.tabs button[data-view=orders]');
  });

  await step('錯誤密碼會顯示同步失敗', async () => {
    const p2 = await ctx.newPage();
    await p2.goto(base + '/admin.html');
    await p2.evaluate(() => localStorage.setItem('tsaiPapaAiwen_sheetSync_v1', JSON.stringify({ url: 'https://script.google.com/macros/s/x/exec', token: 'bad' })));
    await p2.reload();
    await p2.waitForFunction(() => document.getElementById('syncStatus').textContent.includes('同步失敗'));
    assert.ok((await p2.textContent('#syncStatus')).includes('同步密碼錯誤'));
    await p2.evaluate(t => localStorage.setItem('tsaiPapaAiwen_sheetSync_v1', JSON.stringify({ url: 'https://script.google.com/macros/s/x/exec', token: t })), TOKEN);
    await p2.close();
  });

  await step('未確認訂單會提醒；填收款帳號', async () => {
    await page.reload();
    await page.waitForSelector('#todo:not([hidden])');
    assert.match(await page.textContent('#todo'), /1 筆新訂單還沒確認/);
    await page.click('nav.tabs button[data-view=settings]');
    await page.waitForFunction(() => !document.getElementById('syncButton').disabled);
    await page.fill('#pay-jiaren', '測試銀行 111-222'); await page.fill('#pay-dad', '爸爸測試帳號 333');
    await page.click('#payForm button[type=submit]');
    await page.waitForSelector('#payNotice.ok');
    await page.click('#todo [data-todo=pending]');
    assert.equal(await page.locator('.order').count(), 1);
    await page.click('.chip[data-filter=all]');
  });

  await step('按「確認訂單」→ 試算表狀態變已確認／待出貨', async () => {
    await page.reload();
    const card = page.locator(`.order[data-id="${customerId}"]`);
    await card.waitFor();
    await card.locator('button[data-act=next]').click();
    await page.waitForFunction(id => document.querySelector(`.order[data-id="${id}"] .badge`).textContent === '已確認／待出貨', customerId);
    assert.equal(sheet.data.find(r => r[0] === customerId)[8], '已確認／待出貨');
  });

  await step('編輯：已出貨＋已付款＋物流單號 → 寫回試算表', async () => {
    const card = page.locator(`.order[data-id="${customerId}"]`);
    await card.locator('button[data-act=edit]').click();
    await page.selectOption('#eStatus', 'shipped');
    await page.selectOption('#ePayment', '已付款');
    await page.fill('#eTracking', '黑貓 9988');
    await page.click('#eSave');
    await page.waitForFunction(() => !document.getElementById('editDialog').open);
    const row = sheet.data.find(r => r[0] === customerId);
    assert.deepEqual([row[8], row[9], row[11]], ['已出貨', '已付款', '黑貓 9988']);
    assert.ok(row[10] && row[14], '出貨日期與收款日期應自動填入');
  });

  await step('代客下單：貼訊息自動帶入 → 寫入試算表（已確認／待出貨）', async () => {
    await page.click('nav.tabs button[data-view=new]');
    await page.fill('#rawMessage', '王小明 0912-345-678 高雄市三民區建工路10號 兩箱15顆 管理室代收');
    await page.click('#parseButton');
    assert.equal(await page.inputValue('#nName'), '王小明');
    assert.equal(await page.inputValue('#nPhone'), '0912345678');
    assert.equal(await page.inputValue('#nAddress'), '高雄市三民區建工路10號');
    assert.equal(await page.inputValue('#nProduct'), 'k15');
    assert.equal(await page.inputValue('#nQty'), '2');
    assert.ok((await page.textContent('#nTotal')).includes('NT$2,600'));
    await page.screenshot({ path: path.join(SHOTS, '3-admin-new.png'), fullPage: true });
    await page.selectOption('#nOwner', 'jiaren');
    await page.click('#newSubmit');
    await page.waitForSelector('#newNotice.ok');
    const row = sheet.data.find(r => r[2] === '王小明');
    assert.ok(row, '試算表沒有代客訂單');
    assert.deepEqual([row[5], row[6], row[8], row[13]], ['愛文芒果｜10斤裝 15顆', 2, '已確認／待出貨', 2600]);
  });

  await step('重複下單會先提醒，取消就不新增', async () => {
    const before = sheet.data.length;
    await page.fill('#nName', '王小明'); await page.fill('#nPhone', '0912345678'); await page.fill('#nAddress', '高雄市三民區建工路10號');
    await page.selectOption('#nProduct', 'k15');
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await page.click('#newSubmit');
    await page.waitForSelector('#newNotice.warn');
    assert.match(asked, /王小明 已經有訂單/);
    assert.equal(sheet.data.length, before);
  });

  await step('編輯：直接改姓名、電話、地址、箱數、顆數，金額自動重算', async () => {
    await page.click('nav.tabs button[data-view=orders]');
    const card = page.locator('.order', { hasText: '王小明' });
    const edit = async values => {
      await card.locator('button[data-act=edit]').click();
      for (const [k, v] of Object.entries(values)) k === '#eProduct' ? await page.selectOption(k, v) : await page.fill(k, v);
      await page.click('#eSave');
    };
    const row = () => sheet.data.find(r => r[2] === '王小明');
    await edit({ '#ePhone': '123' });
    await page.waitForSelector('#editNotice.err');
    await page.click('#eCancel');
    await edit({ '#ePhone': '0922333444', '#eAddress': '台中市西區測試路9號', '#eQty': '3', '#eProduct': 'k12' });
    await page.waitForFunction(() => !document.getElementById('editDialog').open);
    assert.deepEqual([3, 4, 5, 6, 13].map(i => row()[i]), ['0922333444', '台中市西區測試路9號', '愛文芒果｜10斤裝 12顆', 3, 4500]);
    await card.locator('button[data-act=edit]').click();
    await page.screenshot({ path: path.join(SHOTS, '16-admin-edit.png') });
    await page.click('#eCancel');
    await edit({ '#eQty': '2', '#eProduct': 'k15' });
    await page.waitForFunction(() => !document.getElementById('editDialog').open);
    assert.equal(row()[13], 2600);
  });

  await step('訂單篩選與統計：待出貨 1 筆、備貨 15顆 2 箱', async () => {
    await page.click('nav.tabs button[data-view=orders]');
    await page.click('.chip[data-filter=open]');
    assert.equal(await page.locator('.order').count(), 1);
    await page.screenshot({ path: path.join(SHOTS, '4-admin-orders.png'), fullPage: true });
    await page.click('nav.tabs button[data-view=stats]');
    const prep = await page.textContent('#prepTable');
    assert.ok(prep.includes('愛文芒果｜10斤裝 15顆') && prep.includes('2'));
    assert.ok((await page.textContent('#statCards')).includes('全部訂單3'));
  });

  await step('採收排貨：輸入箱數 → 建議名單 → 分批 → 確認 → 複製 → 已排定', async () => {
    const call = o => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify({ token: TOKEN, ...o }) } }).text);
    const add = (name, product, quantity, extra) => call({ action: 'addOrder', order: { name, phone: '0911222333', address: '台南市東區測試路100號', product, quantity, nonce: require('crypto').randomUUID(), owner: 'dad', ...extra } }).id;
    const big = add('陳大單', 'k15', 5), any = add('張都可', 'any', 1), weekday = add('李平日', 'k15', 1, { wish: '平日' });
    await page.click('nav.tabs button[data-view=ship]');
    await page.fill('#shipDate', '2027-05-21'); // 週五出、週六到
    await page.dispatchEvent('#shipDate', 'change');
    assert.equal(await page.inputValue('#arriveDate'), '2027-05-22');
    await page.fill('#stock-k15', '4'); await page.fill('#stock-k18', '1');
    await page.click('#suggestButton');
    await page.waitForSelector('#planCard:not([hidden])');
    const text = await page.textContent('#planRows');
    assert.ok(text.includes('要 5 箱，只剩 2 箱') && text.includes('要平日到貨'));
    assert.equal(await page.locator('#planRows input[type=checkbox]:checked').count(), 2);
    // 大單先出 3 箱會超過可出數，按鈕要鎖住；改 2 箱才可以
    const row = page.locator('.prow', { hasText: '陳大單' });
    await row.locator('[data-f=qty]').fill('3'); await row.locator('[data-f=qty]').blur();
    assert.equal(await page.isDisabled('#confirmPlan'), true);
    await row.locator('[data-f=qty]').fill('2'); await row.locator('[data-f=qty]').blur();
    await page.screenshot({ path: path.join(SHOTS, '7-admin-plan.png'), fullPage: true });
    await page.click('#confirmPlan');
    await page.waitForSelector('#shipNotice.ok');
    assert.equal(cell(big, '數量'), 3);
    assert.equal(cell(any, '出貨規格'), '愛文芒果｜10斤裝 18顆');
    assert.equal(cell(weekday, '預定出貨日'), '');
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#plannedList [data-act=copy]');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes('5/21（五）') && copied.includes('陳大單 2 箱') && copied.includes('合計 5 箱、3 筆'), copied);
    await page.screenshot({ path: path.join(SHOTS, '8-admin-planned.png'), fullPage: true });
  });

  await step('大字簡易頁：設定 → 寄出 → 按錯復原 → 收錢 → 幫朋友下單', async () => {
    const m = await newPage({ width: 390, height: 844 });
    const p = m.page;
    await m.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    const mk = o => gas.submitOrder({ name: '趙新單', phone: '0955666777', address: '高雄市鳳山區測試路5號', product: 'k18', quantity: '1', consent: true, nonce: require('crypto').randomUUID(), owner: 'dad', ...o }).id;
    const fresh = mk({ deadline: '2027-06-10' }); mk({}); mk({ name: '媽媽客人', phone: '0955000111', owner: 'mom' });
    await p.goto(base + '/simple.html');
    await p.fill('#token', 'wrong'); await p.click('#setupForm button');
    await p.waitForSelector('#msg.err');
    await p.fill('#token', TOKEN); await p.click('#setupForm button');
    await p.waitForSelector('#shipList .card');
    await p.screenshot({ path: path.join(SHOTS, '9-simple-ship.png') });
    const pend = await p.textContent('#pendingList');
    assert.ok(pend.includes('2 筆') && pend.includes('可能重複') && !pend.includes('媽媽客人'), pend);
    await p.locator(`#pendingList [data-id="${fresh}"] button`).click();
    await p.waitForFunction(i => !document.querySelector(`#pendingList [data-id="${i}"]`), fresh);
    assert.equal(cell(fresh, '訂單狀態'), '已確認／待出貨');
    const id = await p.locator('#shipList .card', { hasText: '陳大單' }).getAttribute('data-id');
    const ship = () => p.locator(`#shipList [data-id="${id}"] button`).click();
    await ship(); await p.waitForSelector('#undo:not([hidden])');
    await p.waitForFunction(i => !document.querySelector(`#shipList [data-id="${i}"]`), id);
    assert.equal(cell(id, '訂單狀態'), '已出貨');
    await p.click('#undoBtn'); await p.waitForSelector(`#shipList [data-id="${id}"]`);
    assert.deepEqual([cell(id, '訂單狀態'), cell(id, '出貨日期')], ['已確認／待出貨', '']);
    await ship(); await p.waitForFunction(i => !document.querySelector(`#shipList [data-id="${i}"]`), id);
    await p.click('nav button[data-v=money]');
    const text = await p.textContent('#v-money');
    assert.ok(text.includes('陳大單') && text.includes('NT$2,600') && !text.includes('林小美'), text);
    await p.screenshot({ path: path.join(SHOTS, '10-simple-money.png') });
    await p.locator(`#moneyList [data-id="${id}"] [data-act=ask]`).click();
    await p.waitForFunction(() => document.getElementById('moneyList').textContent.includes('去 LINE 貼上'));
    assert.ok((await p.evaluate(() => navigator.clipboard.readText())).includes('爸爸測試帳號 333'));
    // 填到一半時重新讀取，不會清掉
    await p.locator(`#moneyList [data-ref="${id}"]`).fill('01234');
    await p.click('#refresh'); await p.waitForFunction(() => !document.getElementById('refresh').disabled);
    await p.locator(`#moneyList [data-id="${id}"] [data-act=paid]`).click();
    await p.waitForFunction(() => document.getElementById('moneyList').textContent.includes('都收齊了'));
    assert.deepEqual([cell(id, '付款狀態'), cell(id, '匯款末五碼')], ['已付款', '01234']);
    await p.click('nav button[data-v=new]');
    await p.fill('#paste', '周阿姨 0933444555 屏東縣枋寮鄉中山路12號 12顆');
    await p.click('#fill'); await p.click('[data-step="1"]');
    await p.screenshot({ path: path.join(SHOTS, '11-simple-new.png'), fullPage: true });
    await p.click('#save'); await p.waitForSelector('#newMsg.ok');
    const added = sheet.data.find(r => r[2] === '周阿姨');
    assert.deepEqual([added[5], added[6], cell(added[0], '訂單歸屬')], ['愛文芒果｜10斤裝 12顆', 2, '爸爸']);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await m.ctx.close();
  });

  await step('收款分頁：各自未收款、按已收款', async () => {
    await page.click('nav.tabs button[data-view=ship]');
    await page.click('#syncButton');
    page.once('dialog', d => d.accept());
    await page.waitForFunction(() => !document.getElementById('syncButton').disabled);
    await page.click('#plannedList [data-act=shipAll]');
    await page.waitForFunction(() => document.getElementById('plannedList').textContent.includes('沒有排定'));
    await page.click('nav.tabs button[data-view=money]');
    await page.click('#moneyFilters [data-owner=Jiaren]');
    const text = await page.textContent('#moneyList');
    assert.ok(text.includes('王小明') && !text.includes('張都可') && text.includes('今天出貨'), text);
    await page.screenshot({ path: path.join(SHOTS, '12-admin-money.png'), fullPage: true });
    await page.click('#moneyList [data-act=ask]');
    await page.waitForFunction(() => document.getElementById('moneyList').textContent.includes('複製過'));
    const msg = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(msg.includes('王小明') && msg.includes('NT$2,600') && msg.includes('測試銀行 111-222'), msg);
    await page.click('#moneyList [data-act=paid]');
    await page.waitForFunction(() => document.getElementById('moneyList').textContent.includes('沒有未收款'));
    await page.click('nav.tabs button[data-view=stats]');
  });

  await step('匯出 CSV 可下載', async () => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#csvButton')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(csv.includes('王小明') && csv.includes('林小美') && csv.includes('舊客戶'));
  });

  await step('手機版訂單管理中心可正常顯示', async () => {
    const m = await newPage({ width: 390, height: 844 });
    await m.page.goto(base + '/admin.html');
    await m.page.evaluate(t => localStorage.setItem('tsaiPapaAiwen_sheetSync_v1', JSON.stringify({ url: 'https://script.google.com/macros/s/x/exec', token: t })), TOKEN);
    await m.page.reload();
    await m.page.waitForFunction(() => document.getElementById('syncStatus').textContent.startsWith('已同步'));
    const overflow = await m.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, '手機版出現水平捲動');
    await m.page.click('nav.tabs button[data-view=ship]');
    assert.equal(await m.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '排貨頁水平捲動');
    await m.page.click('nav.tabs button[data-view=orders]');
    await m.page.click('#todo [data-todo=dup]');
    assert.ok(await m.page.locator('.order').count() >= 2);
    assert.equal(await m.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '訂單頁水平捲動');
    await m.page.screenshot({ path: path.join(SHOTS, '5-admin-mobile.png') });
    await m.page.click('nav.tabs button[data-view=money]');
    await m.page.screenshot({ path: path.join(SHOTS, '17-admin-money-mobile.png') });
    assert.equal(await m.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '收款頁水平捲動');
    await m.ctx.close();
  });

  await step('iPhone 桌面 App：第一次開直接到填密碼，填完可同步；瀏覽器裡則顯示加入步驟', async () => {
    const m = await newPage({ width: 390, height: 844 });
    await m.page.goto(base + '/simple.html');
    assert.ok(await m.page.isVisible('#installCard'));
    await m.page.screenshot({ path: path.join(SHOTS, '13-simple-install.png'), fullPage: true });
    await m.page.goto(base + '/admin.html');
    assert.equal(await m.page.isVisible('#view-settings'), false);
    await m.page.click('nav.tabs button[data-view=settings]');
    assert.ok(await m.page.isVisible('#installCard'));
    await m.page.locator('#installCard').screenshot({ path: path.join(SHOTS, '14-admin-install.png') });
    await m.ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await m.page.goto(base + '/admin.html');
    assert.equal(await m.page.isVisible('#installCard'), false);
    assert.ok(await m.page.isVisible('#syncToken'));
    await m.page.screenshot({ path: path.join(SHOTS, '15-admin-app-first.png') });
    await m.page.fill('#syncToken', TOKEN);
    await m.page.click('#settingsForm button[type=submit]');
    await m.page.waitForSelector('#settingsNotice.ok');
    await m.page.goto(base + '/admin.html');
    await m.page.waitForFunction(() => document.getElementById('syncStatus').textContent.startsWith('已同步'));
    assert.ok(await m.page.isVisible('#view-orders'));
    await m.page.goto(base + '/simple.html');
    assert.ok(await m.page.isVisible('#v-ship'));
    await m.ctx.close();
  });

  await step('全程沒有 JavaScript 錯誤', async () => { assert.deepEqual(errors, []); });

  await browser.close();
  server.close();
  const failed = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} 通過，${failed} 失敗`);
  process.exit(failed ? 1 : 0);
})();
