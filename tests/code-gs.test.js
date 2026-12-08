const test = require('node:test');
const assert = require('node:assert');
const { createSheet, loadGas } = require('./gas-mock');

const HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註','應收金額','收款日期','下次追蹤日期'];
const PROPS = { ORDER_SHEET_ID: 'sheet-123', ORDERS_API_TOKEN: 'secret-token' };
const nonce = () => require('crypto').randomUUID();
const good = over => ({ name: '王小明', phone: '0912-345-678', address: '高雄市三民區建工路10號', product: '10jin', quantity: '2', notes: '管理室代收', consent: true, nonce: nonce(), ...over });
const post = (gas, body) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body) } }).text);

function setup(rows) {
  const sheet = createSheet(HEADERS, rows);
  const mails = [];
  return { sheet, mails, gas: loadGas({ sheet, props: PROPS, mails }) };
}

test('客戶送單：寫入一列、金額正確、寄通知', () => {
  const { sheet, mails, gas } = setup();
  const r = gas.submitOrder(good());
  assert.match(r.id, /^MT-[0-9A-F]{18}$/);
  const row = sheet.data[1];
  assert.equal(row[0], r.id);
  assert.equal(row[3], '0912345678');
  assert.equal(row[5], '愛文芒果｜10斤裝');
  assert.equal(row[6], 2);
  assert.equal(row[8], '待確認');
  assert.equal(row[9], '未付款');
  assert.equal(row[13], 2200);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@example.com');
  assert.match(mails[0].subject, /王小明｜10斤裝×2/);
  assert.match(mails[0].body, /NT\$2,200/);
  assert.match(mails[0].body, /0912345678/);
  assert.deepEqual(Object.keys(r), ['id']); // 不回傳個資
});

test('客戶送單：同一 nonce 重送不重複建單、不重複寄信', () => {
  const { sheet, mails, gas } = setup();
  const o = good();
  const a = gas.submitOrder(o);
  const b = gas.submitOrder(o);
  assert.equal(a.id, b.id);
  assert.equal(sheet.data.length, 2);
  assert.equal(mails.length, 1);
});

test('客戶送單：5斤裝價格 600', () => {
  const { sheet, gas } = setup();
  gas.submitOrder(good({ product: '5jin', quantity: '3' }));
  assert.equal(sheet.data[1][13], 1800);
});

test('驗證：未同意、錯電話、錯規格、錯數量都拒絕', () => {
  const { gas, sheet } = setup();
  assert.throws(() => gas.submitOrder(good({ consent: false })), /同意/);
  assert.throws(() => gas.submitOrder(good({ phone: '12345' })), /電話/);
  assert.throws(() => gas.submitOrder(good({ product: '20jin' })), /規格/);
  assert.throws(() => gas.submitOrder(good({ quantity: '0' })), /1 至 99/);
  assert.throws(() => gas.submitOrder(good({ website: 'spam' })), /格式錯誤/);
  assert.equal(sheet.data.length, 1);
});

test('公式注入：開頭為 = 的欄位會加單引號', () => {
  const { sheet, gas } = setup();
  gas.submitOrder(good({ notes: '=HYPERLINK("x")' }));
  assert.equal(sheet.data[1][7], "'=HYPERLINK(\"x\")");
});

test('測試單：標記測試（不出貨）', () => {
  const { sheet, mails, gas } = setup();
  gas.submitOrder(good({ name: '系統測試不出貨' }));
  assert.equal(sheet.data[1][8], '測試（不出貨）');
  assert.match(mails[0].subject, /測試/);
});

test('API：密碼錯誤或未設定都拒絕', () => {
  const { gas } = setup();
  assert.deepEqual(post(gas, { action: 'orders', token: 'wrong' }), { ok: false, error: '同步密碼錯誤' });
  const noToken = loadGas({ sheet: createSheet(HEADERS), props: { ORDER_SHEET_ID: 'x' } });
  assert.equal(post(noToken, { action: 'orders', token: '' }).ok, false);
});

test('API：讀取訂單', () => {
  const { gas } = setup();
  gas.submitOrder(good());
  const r = post(gas, { action: 'orders', token: 'secret-token' });
  assert.equal(r.ok, true);
  assert.equal(r.orders.length, 1);
  assert.equal(r.orders[0].product, '愛文芒果｜10斤裝');
  assert.equal(r.orders[0].amount, '2200');
  assert.deepEqual(r.products.map(p => p.price), [600, 1100]);
});

test('API：代客新增訂單 → 狀態已確認／待出貨、寄一次通知、可重送', () => {
  const { sheet, mails, gas } = setup();
  const order = good({ consent: undefined });
  const a = post(gas, { action: 'addOrder', token: 'secret-token', order });
  const b = post(gas, { action: 'addOrder', token: 'secret-token', order });
  assert.equal(a.ok, true);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(sheet.data.length, 2);
  assert.equal(sheet.data[1][8], '已確認／待出貨');
  assert.equal(mails.length, 1);
  assert.match(mails[0].body, /店家代客下單/);
});

test('API：更新狀態、付款、物流，自動填出貨與收款日期', () => {
  const { sheet, gas } = setup();
  const { id } = gas.submitOrder(good());
  let r = post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { status: '已出貨', trackingNo: '黑貓 1234' } });
  assert.equal(r.ok, true);
  r = post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { paymentStatus: '已付款' } });
  assert.equal(r.ok, true);
  const row = sheet.data[1];
  assert.equal(row[8], '已出貨');
  assert.equal(row[10], '2026/12/08');
  assert.equal(row[11], '黑貓 1234');
  assert.equal(row[9], '已付款');
  assert.equal(row[14], '2026/12/08');
});

test('API：拒絕不支援的狀態與不存在的訂單', () => {
  const { gas } = setup();
  const { id } = gas.submitOrder(good());
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { status: '亂填' } }).error, /不支援/);
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id: 'MT-NONE', fields: { status: '已送達' } }).error, /找不到/);
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { name: '改名' } }).error, /沒有可更新/);
});

test('舊版 GET API 仍可用', () => {
  const { sheet, gas } = setup();
  const { id } = gas.submitOrder(good());
  const r = JSON.parse(gas.doGet({ parameter: { action: 'setStatus', token: 'secret-token', id, status: '已完成' } }).text);
  assert.equal(r.ok, true);
  assert.equal(sheet.data[1][8], '已送達'); // 舊名稱「已完成」對應到試算表的「已送達」
  const list = JSON.parse(gas.doGet({ parameter: { action: 'orders', token: 'secret-token' } }).text);
  assert.equal(list.orders.length, 1);
});

test('試算表標題不符時拒絕接單', () => {
  const sheet = createSheet(['訂單編號', '錯誤欄位']);
  const gas = loadGas({ sheet, props: PROPS });
  assert.throws(() => gas.submitOrder(good()), /無法接單/);
});

test('所有訂單狀態與付款狀態都能寫入（符合試算表下拉選單）', () => {
  const { sheet, gas } = setup();
  const { id } = gas.submitOrder(good());
  for (const status of gas.ORDER_STATUSES) assert.equal(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { status } }).ok, true, status);
  for (const paymentStatus of gas.PAYMENT_STATUSES) assert.equal(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { paymentStatus } }).ok, true, paymentStatus);
  assert.equal(sheet.data[1][9], '已退款');
});

test('通知信：寄不出去時訂單照樣成立，並在追蹤備註留下原因', () => {
  const sheet = createSheet(HEADERS);
  const gas = loadGas({ sheet, props: PROPS, mailFails: true });
  const r = gas.submitOrder(good());
  assert.match(r.id, /^MT-/);
  assert.match(sheet.data[1][12], /通知信寄送失敗：沒有寄信權限/);
});

test('通知信：NOTIFY_EMAIL 可指定收件人', () => {
  const sheet = createSheet(HEADERS); const mails = [];
  const gas = loadGas({ sheet, props: { ...PROPS, NOTIFY_EMAIL: 'a@example.com,b@example.com' }, mails });
  gas.submitOrder(good());
  assert.equal(mails[0].to, 'a@example.com,b@example.com');
});

test('testOrderEmail：擁有者可執行，網頁訪客不行', () => {
  const mails = [];
  const owner = loadGas({ sheet: createSheet(HEADERS), props: PROPS, mails, activeUser: 'owner@example.com' });
  assert.match(owner.testOrderEmail(), /owner@example.com/);
  assert.equal(mails.length, 1);
  const visitor = loadGas({ sheet: createSheet(HEADERS), props: PROPS, activeUser: '' });
  assert.throws(() => visitor.testOrderEmail(), /擁有者/);
});
