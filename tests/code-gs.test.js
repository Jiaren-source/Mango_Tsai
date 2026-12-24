const test = require('node:test');
const assert = require('node:assert');
const { createSheet, loadGas, taipei } = require('./gas-mock');

const HEADERS = ['訂單編號','訂購日期','姓名','電話','地址','訂購產品形式','數量','備註','訂單狀態','付款狀態','出貨日期','物流單號','追蹤備註','應收金額','收款日期','下次追蹤日期'];
const PROPS = { ORDER_SHEET_ID: 'sheet-123', ORDERS_API_TOKEN: 'secret-token' };
const TODAY = taipei(new Date(), 'yyyy/MM/dd');
const PRICES = { k12: 1500, k15: 1300, k18: 1200, k20: 1100 };
const nonce = () => require('crypto').randomUUID();
const good = over => ({ name: '王小明', phone: '0912-345-678', address: '高雄市三民區建工路10號', product: 'k15', quantity: '2', notes: '管理室代收', consent: true, nonce: nonce(), ...over });
const post = (gas, body) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body) } }).text);

// 欄位名稱 → 該列的值
const cell = (sheet, r, name) => sheet.data[r][sheet.data[0].indexOf(name)] ?? '';

function setup(rows, prices = PRICES) {
  const sheet = createSheet(HEADERS, rows);
  const mails = [];
  const gas = loadGas({ sheet, props: { ...PROPS }, mails });
  if (prices) assert.equal(post(gas, { action: 'setPrices', token: 'secret-token', prices }).ok, true);
  return { sheet, mails, gas };
}

test('客戶送單：寫入一列、金額正確、寄通知', () => {
  const { sheet, mails, gas } = setup();
  const r = gas.submitOrder(good());
  assert.match(r.id, /^MT-[0-9A-F]{18}$/);
  const row = sheet.data[1];
  assert.equal(row[0], r.id);
  assert.equal(row[3], '0912345678');
  assert.equal(row[5], '愛文芒果｜10斤裝 15顆');
  assert.equal(row[6], 2);
  assert.equal(row[8], '待確認');
  assert.equal(row[9], '未付款');
  assert.equal(row[13], 2600);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@example.com');
  assert.match(mails[0].subject, /王小明｜10斤裝｜15顆×2/);
  assert.match(mails[0].body, /NT\$2,600/);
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

test('停售的 5 斤裝與舊規格不再接單', () => {
  const { gas } = setup();
  assert.throws(() => gas.submitOrder(good({ product: '5jin' })), /規格/);
  assert.throws(() => gas.submitOrder(good({ product: '10jin' })), /規格/);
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
  assert.equal(r.orders[0].product, '愛文芒果｜10斤裝 15顆');
  assert.equal(r.orders[0].amount, '2600');
  assert.deepEqual(r.products.map(p => p.price), [1500, 1300, 1200, 1100, null]);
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
  assert.equal(row[10], TODAY);
  assert.equal(row[11], '黑貓 1234');
  assert.equal(row[9], '已付款');
  assert.equal(row[14], TODAY);
});

test('API：拒絕不支援的狀態與不存在的訂單', () => {
  const { gas } = setup();
  const { id } = gas.submitOrder(good());
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { status: '亂填' } }).error, /不支援/);
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id: 'MT-NONE', fields: { status: '已送達' } }).error, /找不到/);
  assert.match(post(gas, { action: 'updateOrder', token: 'secret-token', id, fields: { id: '改編號' } }).error, /沒有可更新/);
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

/* ===== 歸屬、到貨時間、排隊日期 ===== */
const call = (gas, body) => post(gas, { token: 'secret-token', ...body });

test('送單：記下歸屬、希望到貨、指定日期；不認得的歸屬不擋單', () => {
  const { sheet, mails, gas } = setup();
  gas.submitOrder(good({ owner: 'mom', wish: '假日', deadline: '2099-06-20' }));
  assert.deepEqual(['訂單歸屬', '希望到貨', '指定日期前到'].map(n => cell(sheet, 1, n)), ['媽媽', '假日', '2099/06/20']);
  assert.match(mails[0].body, /訂單歸屬：媽媽/);
  gas.submitOrder(good({ owner: 'constructor' }));
  assert.equal(cell(sheet, 2, '訂單歸屬'), '');
  assert.throws(() => gas.submitOrder(good({ deadline: '2020-01-01' })), /指定日期/);
  assert.throws(() => gas.submitOrder(good({ deadline: '2099-02-31' })), /指定日期/);
  assert.throws(() => gas.submitOrder(good({ wish: '半夜' })), /到貨時間/);
});

test('試算表缺少新欄位時自動補在最右邊，原欄位不動', () => {
  const { sheet, gas } = setup();
  gas.submitOrder(good());
  assert.deepEqual(sheet.data[0], [...HEADERS, '訂單歸屬', '希望到貨', '指定日期前到', '預定出貨日', '出貨規格', '匯款末五碼']);
  gas.submitOrder(good());
  assert.equal(sheet.data[0].length, HEADERS.length + 6);
});

test('專屬連結：只接受已知的歸屬代碼', () => {
  const { gas } = setup();
  assert.equal(gas.doGet({ parameter: { from: 'dad' } }).vars.owner, 'dad');
  assert.equal(gas.doGet({ parameter: { from: '"><script>' } }).vars.owner, '');
  assert.equal(gas.doGet({}).vars.owner, '');
});

test('代客下單可補登較早的訂購日；客人自己送單不行', () => {
  const { sheet, gas } = setup();
  const past = taipei(new Date(Date.now() - 3 * 864e5), 'yyyy-MM-dd');
  assert.equal(call(gas, { action: 'addOrder', order: good({ orderedOn: past }) }).ok, true);
  assert.equal(taipei(sheet.data[1][1], 'yyyy-MM-dd HH:mm'), past + ' 12:00');
  assert.match(call(gas, { action: 'addOrder', order: good({ orderedOn: '2099-01-01' }) }).error, /不能晚於今天/);
  gas.submitOrder(good({ orderedOn: past }));
  assert.equal(taipei(sheet.data[2][1], 'yyyy/MM/dd'), TODAY);
});

/* ===== 價格 ===== */
test('年度：9 月起算下一年度', () => {
  const { gas } = setup();
  assert.equal(gas.seasonOf_('2026/12/23 10:00:00'), '2027');
  assert.equal(gas.seasonOf_('2027/05/01'), '2027');
  assert.equal(gas.seasonOf_('2027/08/31'), '2027');
});

test('價格未公布仍可接單，公布後補算金額；顆數不拘的等出貨才算', () => {
  const { sheet, mails, gas } = setup([], null);
  const labels = () => gas.doGet({}).vars.catalog;
  assert.match(labels().k12, /價格待公布/);
  gas.submitOrder(good());
  gas.submitOrder(good({ product: 'any' }));
  assert.equal(cell(sheet, 1, '應收金額'), '');
  assert.match(mails[0].body, /待定價/);
  const r = call(gas, { action: 'setPrices', prices: { ...PRICES, k12: '' } });
  assert.equal(r.updated, 1);
  assert.equal(cell(sheet, 1, '應收金額'), 2600);
  assert.equal(cell(sheet, 2, '應收金額'), '');
  assert.match(labels().k12, /價格待公布/);
  assert.match(labels().k15, /NT\$1,300/);
});

test('改價：預設不動已有金額；勾選重算時只改未付款的', () => {
  const { sheet, gas } = setup();
  const a = gas.submitOrder(good()).id;
  gas.submitOrder(good());
  call(gas, { action: 'updateOrder', id: a, fields: { paymentStatus: '已付款' } });
  assert.equal(call(gas, { action: 'setPrices', prices: { ...PRICES, k15: 1000 } }).updated, 0);
  assert.equal(call(gas, { action: 'setPrices', prices: { ...PRICES, k15: 1000 }, recalc: true }).updated, 1);
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '應收金額')), [2600, 2000]);
  assert.equal(call(gas, { action: 'setPrices', prices: { k12: 'abc' } }).ok, false);
});

/* ===== 出貨名單 ===== */
test('確認名單：寫入出貨日與規格，顆數不拘的補上金額', () => {
  const { sheet, gas } = setup();
  const a = gas.submitOrder(good()).id, b = gas.submitOrder(good({ product: 'any', quantity: '1' })).id;
  const r = call(gas, { action: 'planShipment', planDate: '2027-05-20', nonce: nonce(), items: [{ id: a, kind: 'k15', qty: 2 }, { id: b, kind: 'k18', qty: 1 }] });
  assert.deepEqual([r.ok, r.count], [true, 2]);
  assert.equal(cell(sheet, 1, '預定出貨日'), '2027/05/20');
  assert.equal(cell(sheet, 1, '訂單狀態'), '已確認／待出貨');
  assert.equal(cell(sheet, 2, '出貨規格'), '愛文芒果｜10斤裝 18顆');
  assert.equal(cell(sheet, 2, '應收金額'), 1200);
  // 移出名單 → 回到不拘、金額清空
  assert.equal(call(gas, { action: 'updateOrder', id: b, fields: { planDate: '' } }).ok, true);
  assert.deepEqual(['預定出貨日', '出貨規格', '應收金額'].map(n => cell(sheet, 2, n)), ['', '', '']);
  assert.equal(cell(sheet, 1, '應收金額'), 2600);
});

test('分批出貨：拆成兩列、金額相加不變、重送不會重複拆', () => {
  const { sheet, gas } = setup();
  const id = gas.submitOrder(good({ quantity: '5', owner: 'dad', notes: '=1+1' })).id;
  call(gas, { action: 'updateOrder', id, fields: { amount: 6001 } }); // 手動議價
  const body = { action: 'planShipment', planDate: '2027-05-20', nonce: nonce(), items: [{ id, kind: 'k15', qty: 2 }] };
  assert.equal(call(gas, body).count, 1);
  assert.equal(call(gas, body).count, 0);
  assert.equal(sheet.data.length, 3);
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '數量')), [3, 2]);
  assert.equal(cell(sheet, 1, '應收金額') + cell(sheet, 2, '應收金額'), 6001);
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '預定出貨日')), ['', '2027/05/20']);
  assert.ok(cell(sheet, 2, '訂單編號').startsWith(id + '-'));
  assert.equal(cell(sheet, 2, '訂單歸屬'), '爸爸');
  assert.equal(+cell(sheet, 2, '訂購日期'), +cell(sheet, 1, '訂購日期'));
  assert.equal(cell(sheet, 2, '電話'), '0912345678');
});

test('確認名單：有一筆不合格就整份不寫入', () => {
  const { sheet, gas } = setup();
  const a = gas.submitOrder(good()).id, b = gas.submitOrder(good()).id;
  const plan = (items, planDate = '2027-05-20') => call(gas, { action: 'planShipment', planDate, nonce: nonce(), items });
  call(gas, { action: 'updateOrder', id: b, fields: { status: '已取消' } });
  assert.match(plan([{ id: a, kind: 'k15', qty: 2 }, { id: b, kind: 'k15', qty: 2 }]).error, /已取消/);
  assert.equal(cell(sheet, 1, '預定出貨日'), '');
  assert.match(plan([{ id: a, kind: 'any', qty: 2 }]).error, /顆數/);
  assert.match(plan([{ id: a, kind: 'k15', qty: 3 }]).error, /箱數/);
  assert.equal(plan([{ id: a, kind: 'k15', qty: 2 }]).ok, true);
  assert.match(plan([{ id: a, kind: 'k15', qty: 2 }], '2027-05-21').error, /已經排在/);
});

test('整批出貨；按錯改回來會清掉出貨日與收款日', () => {
  const { sheet, gas } = setup();
  const ids = [gas.submitOrder(good()).id, gas.submitOrder(good()).id];
  assert.equal(call(gas, { action: 'updateOrders', ids, fields: { status: '已出貨' } }).count, 2);
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '出貨日期')), [TODAY, TODAY]);
  call(gas, { action: 'updateOrder', id: ids[0], fields: { status: '已確認／待出貨' } });
  assert.equal(cell(sheet, 1, '出貨日期'), '');
  call(gas, { action: 'updateOrder', id: ids[1], fields: { paymentStatus: '已付款' } });
  assert.equal(cell(sheet, 2, '收款日期'), TODAY);
  call(gas, { action: 'updateOrder', id: ids[1], fields: { paymentStatus: '未付款' } });
  assert.equal(cell(sheet, 2, '收款日期'), '');
  assert.match(call(gas, { action: 'updateOrders', ids: [ids[0], 'X'], fields: { status: '已出貨' } }).error, /找不到/);
  assert.equal(cell(sheet, 1, '訂單狀態'), '已確認／待出貨');
});

test('改實際出貨顆數會重算金額；同時手動填金額則以手動為準', () => {
  const { sheet, gas } = setup();
  const id = gas.submitOrder(good()).id;
  call(gas, { action: 'updateOrder', id, fields: { shipKind: 'k12' } });
  assert.equal(cell(sheet, 1, '應收金額'), 3000);
  call(gas, { action: 'updateOrder', id, fields: { shipKind: 'k18', amount: 2222 } });
  assert.equal(cell(sheet, 1, '應收金額'), 2222);
});

test('修改訂單內容：姓名、電話、地址、備註，錯誤資料不寫入', () => {
  const { sheet, gas } = setup();
  const id = gas.submitOrder(good()).id;
  const r = call(gas, { action: 'updateOrder', id, fields: { name: '王大明', phone: '0987-654-321', address: '台南市東區裕農路200號', notes: '=1+1' } });
  assert.equal(r.ok, true);
  assert.deepEqual(['姓名', '電話', '地址', '備註', '應收金額'].map(n => cell(sheet, 1, n)), ['王大明', '0987654321', '台南市東區裕農路200號', "'=1+1", 2600]);
  for (const [fields, msg] of [[{ phone: '123' }, /電話/], [{ address: '高雄' }, /地址/], [{ quantity: 0 }, /1 至 99/], [{ product: '5jin' }, /規格/], [{ name: '' }, /姓名/], [{ payRef: '12a' }, /末五碼/]]) {
    assert.match(call(gas, { action: 'updateOrder', id, fields: { notes: '不該寫入', ...fields } }).error, msg);
  }
  assert.equal(cell(sheet, 1, '備註'), "'=1+1");
});

test('修改箱數沿用原單價；修改顆數用當年度價格；手動金額優先', () => {
  const { sheet, gas } = setup();
  const id = gas.submitOrder(good()).id;
  const amount = () => cell(sheet, 1, '應收金額');
  call(gas, { action: 'updateOrder', id, fields: { amount: 2400 } });
  call(gas, { action: 'updateOrder', id, fields: { quantity: '3' } });
  assert.deepEqual([cell(sheet, 1, '數量'), amount()], [3, 3600]);
  call(gas, { action: 'updateOrder', id, fields: { product: 'k12' } });
  assert.deepEqual([cell(sheet, 1, '訂購產品形式'), amount()], ['愛文芒果｜10斤裝 12顆', 4500]);
  call(gas, { action: 'updateOrder', id, fields: { product: 'k18', quantity: 1, amount: 999 } });
  assert.equal(amount(), 999);
  call(gas, { action: 'updateOrder', id, fields: { product: 'any' } });
  assert.equal(amount(), '');
});

test('已排定的訂單改訂購顆數：出貨規格跟著改；店家換過的不動', () => {
  const { sheet, gas } = setup();
  const [a, b] = [gas.submitOrder(good()).id, gas.submitOrder(good()).id];
  assert.equal(call(gas, { action: 'planShipment', planDate: '2027-05-20', nonce: nonce(), items: [{ id: a, kind: 'k15', qty: 2 }, { id: b, kind: 'k18', qty: 2 }] }).ok, true);
  call(gas, { action: 'updateOrders', ids: [a, b], fields: { product: 'k12' } });
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '出貨規格')), ['愛文芒果｜10斤裝 12顆', '愛文芒果｜10斤裝 18顆']);
  assert.deepEqual([1, 2].map(r => cell(sheet, r, '應收金額')), [3000, 2400]);
});

test('收款帳號與末五碼：存取需密碼、保留開頭的 0、欄位自動補上', () => {
  const { sheet, gas } = setup();
  const id = gas.submitOrder(good()).id;
  assert.equal(post(gas, { action: 'setPayInfo', token: 'bad', payInfo: { dad: 'x' } }).ok, false);
  assert.equal(call(gas, { action: 'setPayInfo', payInfo: { dad: ' 測試銀行 000-111 ' } }).ok, true);
  assert.match(call(gas, { action: 'setPayInfo', payInfo: { mom: 'x'.repeat(201) } }).error, /媽媽.*200/);
  call(gas, { action: 'updateOrder', id, fields: { paymentStatus: '已付款', payRef: '01234' } });
  assert.equal(cell(sheet, 1, '匯款末五碼'), '01234');
  const r = call(gas, { action: 'orders' });
  assert.deepEqual(r.payInfo, { dad: '測試銀行 000-111', mom: '', jiaren: '' });
  assert.equal(r.orders[0].payRef, '01234');
});
