// 瀏覽器端到端測試：客戶首頁 → 客戶訂購表單 → 訂單管理中心，後端用真的 Code.gs（模擬試算表）
// 執行：node tests/e2e.js   （需要 Playwright；截圖輸出到 tests/screenshots/）
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const { createSheet, loadGas } = require('./gas-mock');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註','應收金額','收款日期','下次追蹤日期'];
const TOKEN = 'e2e-token';
const sheet = createSheet(HEADERS);
const gas = loadGas({ sheet, props: { ORDER_SHEET_ID: 'x', ORDERS_API_TOKEN: TOKEN } });

// 把 Apps Script 的 Index.html 樣板轉成一般網頁（展開 <? ?> 品項選單）
function renderFormTemplate() {
  const labels = {};
  for (const [k, p] of Object.entries(gas.MANGO_PRODUCTS)) labels[k] = p.label;
  const opts = Object.entries(labels).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  const html = fs.readFileSync(path.join(ROOT, 'apps-script', 'Index.html'), 'utf8')
    .replace(/<\? Object\.keys\(catalog\)[\s\S]*?\}\); \?>/, opts);
  assert.ok(!html.includes('<?'), 'Index.html 樣板仍有未展開的 scriptlet');
  return html;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__form') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(renderFormTemplate()); }
  const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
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
    catch (e) { results.push(['FAIL', name]); console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
  };

  async function newPage(viewport = { width: 1280, height: 900 }) {
    const ctx = await browser.newContext({ viewport });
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
  await step('首頁顯示兩種規格與含運價格，連到訂購表單與管理中心', async () => {
    const { page, ctx } = await newPage({ width: 390, height: 844 });
    await page.goto(base + '/');
    const text = await page.textContent('body');
    assert.ok(text.includes('5 斤裝') && text.includes('NT$600') && text.includes('10 斤裝') && text.includes('NT$1,100'));
    assert.match(await page.getAttribute('#mango-customer-order', 'href'), /script\.google\.com\/macros\/s\/.+\/exec$/);
    assert.equal(await page.getAttribute('footer a', 'href'), './admin.html');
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
    await page.goto(base + '/__form');
    const opts = await page.$$eval('#product option', os => os.map(o => o.textContent));
    assert.deepEqual(opts.slice(1), ['愛文芒果｜5斤裝　NT$600（含運）', '愛文芒果｜10斤裝　NT$1,100（含運）']);
    await page.fill('#name', '林小美');
    await page.fill('#phone', '0987654321');
    await page.fill('#address', '屏東縣枋寮鄉中山路一段100號');
    await page.selectOption('#product', '5jin');
    await page.fill('#quantity', '2');
    await page.check('#consent');
    await page.click('#send');
    await page.waitForSelector('#success:not([hidden])');
    customerId = (await page.textContent('#receipt')).trim();
    assert.match(customerId, /^MT-[0-9A-F]{18}$/);
    const row = sheet.data.find(r => r[0] === customerId);
    assert.ok(row, '試算表沒有這筆');
    assert.equal(row[13], 1200);
    const home = page.locator('#success a#home');
    assert.equal(await home.getAttribute('href'), 'https://jiaren-source.github.io/Mango_Tsai/');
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
    await page.selectOption('#product', '10jin');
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
    assert.ok((await card.textContent()).includes('NT$1,200'));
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
    await page.fill('#rawMessage', '王小明 0912-345-678 高雄市三民區建工路10號 兩箱10斤裝 管理室代收');
    await page.click('#parseButton');
    assert.equal(await page.inputValue('#nName'), '王小明');
    assert.equal(await page.inputValue('#nPhone'), '0912345678');
    assert.equal(await page.inputValue('#nAddress'), '高雄市三民區建工路10號');
    assert.equal(await page.inputValue('#nProduct'), '10jin');
    assert.equal(await page.inputValue('#nQty'), '2');
    assert.ok((await page.textContent('#nTotal')).includes('NT$2,200'));
    await page.screenshot({ path: path.join(SHOTS, '3-admin-new.png'), fullPage: true });
    await page.click('#newSubmit');
    await page.waitForSelector('#newNotice.ok');
    const row = sheet.data.find(r => r[2] === '王小明');
    assert.ok(row, '試算表沒有代客訂單');
    assert.deepEqual([row[5], row[6], row[8], row[13]], ['愛文芒果｜10斤裝', 2, '已確認／待出貨', 2200]);
  });

  await step('訂單篩選與統計：待出貨 1 筆、備貨 10斤裝 2 箱', async () => {
    await page.click('nav.tabs button[data-view=orders]');
    await page.click('.chip[data-filter=open]');
    assert.equal(await page.locator('.order').count(), 1);
    await page.screenshot({ path: path.join(SHOTS, '4-admin-orders.png'), fullPage: true });
    await page.click('nav.tabs button[data-view=stats]');
    const prep = await page.textContent('#prepTable');
    assert.ok(prep.includes('愛文芒果｜10斤裝') && prep.includes('2'));
    assert.ok((await page.textContent('#statCards')).includes('全部訂單3'));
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
    await m.page.screenshot({ path: path.join(SHOTS, '5-admin-mobile.png'), fullPage: true });
    await m.ctx.close();
  });

  await step('全程沒有 JavaScript 錯誤', async () => { assert.deepEqual(errors, []); });

  await browser.close();
  server.close();
  const failed = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} 通過，${failed} 失敗`);
  process.exit(failed ? 1 : 0);
})();
