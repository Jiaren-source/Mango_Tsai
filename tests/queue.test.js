// 排隊與排貨建議（shared.js）
const test = require('node:test');
const assert = require('node:assert');
const { suggestShipment, buildQueue, shipmentText, similarOrders, duplicateWarning, paymentMessage, parseMessage, isUnpaid } = require('../shared.js');

let n = 0;
const order = over => ({ id: 'MT-' + String(++n).padStart(3, '0'), source: 'sheet', customerName: '客人' + n, createdAt: `2027-05-01T10:00:${String(n % 60).padStart(2, '0')}+08:00`,
  kind: 'k15', shipKind: '', quantity: 1, status: 'confirmed', paymentStatus: '未付款', wish: '不指定', deadline: '', planDate: '', owner: '爸爸', items: [{ name: 'x' }], ...over });
const FRI = '2027-05-21', SAT = '2027-05-22', THU = '2027-05-20';
const picked = rows => rows.filter(r => r.checked).map(r => r.order.id);

test('先訂先出，箱數用完就停', () => {
  const o = [order({ createdAt: '2027-05-03' }), order({ createdAt: '2027-05-01' }), order({ createdAt: '2027-05-02' })];
  assert.deepEqual(picked(suggestShipment(o, { k15: 2 }, THU, FRI)), [o[1].id, o[2].id]);
});

test('前面的大單不夠出時，先出後面排得下的，並說明原因', () => {
  const o = [order({ quantity: 5 }), order({ quantity: 2 })];
  const rows = suggestShipment(o, { k15: 3 }, THU, FRI);
  assert.deepEqual(picked(rows), [o[1].id]);
  assert.match(rows[0].reason, /要 5 箱，只剩 3 箱/);
});

test('指定日期 7 天內且已確認才插隊；日期早的先', () => {
  const o = [order(), order({ deadline: '2027-05-26' }), order({ deadline: '2027-05-24' }), order({ deadline: '2027-06-30' }), order({ deadline: '2027-05-22', status: 'pending' })];
  assert.deepEqual(buildQueue(o, THU).map(x => x.id), [o[2].id, o[1].id, o[0].id, o[3].id, o[4].id]);
});

test('平日／假日到貨不符的不排入', () => {
  const o = [order({ wish: '平日' }), order({ wish: '假日' }), order()];
  assert.deepEqual(picked(suggestShipment(o, { k15: 9 }, FRI, SAT)), [o[1].id, o[2].id]);
  assert.deepEqual(picked(suggestShipment(o, { k15: 9 }, THU, FRI)), [o[0].id, o[2].id]);
});

test('顆數都可以：不搶後面有人指定的顆數', () => {
  const o = [order({ kind: 'any' }), order({ kind: 'k12', quantity: 3 })];
  const rows = suggestShipment(o, { k12: 3, k18: 1 }, THU, FRI);
  assert.equal(rows[0].kind, 'k18');
  assert.equal(picked(rows).length, 2);
});

test('已排定、已出貨、取消、本機舊單不在隊伍裡；舊規格要手動選', () => {
  const o = [order({ planDate: THU }), order({ status: 'shipped' }), order({ status: 'cancelled' }), order({ source: 'local' }), order({ kind: '' })];
  const rows = suggestShipment(o, { k15: 9 }, THU, FRI);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].checked, false);
  assert.match(rows[0].reason, /自行選擇/);
});

test('未收款只算已出貨的', () => {
  assert.equal(isUnpaid(order()), false);
  assert.equal(isUnpaid(order({ status: 'shipped' })), true);
  assert.equal(isUnpaid(order({ status: 'completed', paymentStatus: '已付款' })), false);
});

test('LINE 名單：依顆數分組、有合計、不含電話地址', () => {
  const text = shipmentText(THU, [order({ customerName: '王小明', quantity: 2, phone: '0912345678', address: '高雄市' }), order({ customerName: '林小美', kind: 'any', shipKind: 'k12', owner: '' })]);
  assert.match(text, /5\/20（四）/);
  assert.match(text, /【12顆】共 1 箱\n・林小美 1 箱（未指定）/);
  assert.match(text, /合計 3 箱、2 筆/);
  assert.doesNotMatch(text, /0912|高雄/);
});

test('訊息自動帶入', () => {
  const a = parseMessage('王小明 0912-345-678 高雄市三民區建工路10號 兩箱15顆 假日到貨 管理室代收');
  assert.deepEqual([a.name, a.phone, a.address, a.product, a.quantity, a.wish, a.notes], ['王小明', '0912345678', '高雄市三民區建工路10號', 'k15', 2, '假日', '管理室代收']);
  assert.deepEqual((({ product, quantity }) => [product, quantity])(parseMessage('10斤裝20~24顆的3箱')), ['k20', 3]);
  assert.equal(parseMessage('大小都可以 一箱').product, 'any');
  assert.equal(parseMessage('10斤裝兩箱').product, undefined);
  assert.equal(parseMessage('屏東縣枋寮鄉中山路12號 1箱').product, undefined);
});

test('補登在同一天的訂單，照登記的先後排', () => {
  const same = { createdAt: '2027-05-01T12:00:00+08:00' };
  const o = [order({ ...same, id: 'MT-Z' }), order({ ...same, id: 'MT-A' })];
  assert.deepEqual(buildQueue(o, THU).map(x => x.id), ['MT-Z', 'MT-A']);
});

test('顆數都可以：也不搶前面因箱數不夠而跳過的大單', () => {
  const o = [order({ quantity: 5 }), order({ kind: 'any' })];
  assert.equal(suggestShipment(o, { k15: 2, k18: 1 }, THU, FRI)[1].kind, 'k18');
});

test('可能重複：同電話且同姓名或地址；取消、分批、隔很久已出貨的不算', () => {
  const who = { customerName: '王小明', phone: '0912-345-678', address: '台南市東區 裕農路1號', items: [{ name: 'x' }] };
  const a = order({ ...who, id: 'MT-AAA' });
  const ids = o => similarOrders([a, ...o], a).map(x => x.id);
  assert.deepEqual(ids([order({ ...who, id: 'MT-B', phone: '0912345678', customerName: '王先生', address: '臺南市東區裕農路1號' })]), ['MT-B']);
  assert.deepEqual(ids([order({ ...who, customerName: '陳小姐', address: '高雄市' })]), []);
  assert.deepEqual(ids([order({ ...who, status: 'cancelled' }), order({ ...who, id: 'MT-AAA-12CD' }), order({ ...who, phone: '0900' })]), []);
  assert.deepEqual(ids([order({ ...who, id: 'MT-OLD', status: 'shipped', createdAt: '2027-04-01T10:00:00+08:00' })]), []);
  assert.deepEqual(ids([order({ ...who, id: 'MT-NEW', status: 'shipped' })]), ['MT-NEW']);
  assert.match(duplicateWarning([a], { ...who, createdAt: '' }), /王小明 已經有訂單[\s\S]*15顆 1 箱（已確認／待出貨）/);
  assert.equal(duplicateWarning([], who), '');
});

test('收款訊息：帶金額與歸屬人的帳號；缺資料時說明原因', () => {
  const o = order({ customerName: '王小明', quantity: 2, amount: 2600, shipDate: THU, trackingNo: '黑貓 99', status: 'shipped' });
  const { text } = paymentMessage(o, { dad: '測試銀行 000', mom: '媽媽帳號' });
  for (const t of ['王小明', '15顆 2 箱', '5/20（四）', '黑貓 99', '2,600', '測試銀行 000', '末五碼']) assert.ok(text.includes(t), t);
  assert.ok(!text.includes('媽媽帳號'));
  assert.match(paymentMessage(o, {}).error, /收款帳號/);
  assert.match(paymentMessage({ ...o, owner: '' }, { dad: 'x' }).error, /誰的客人/);
  assert.match(paymentMessage({ ...o, amount: 0 }, { dad: 'x' }).error, /金額/);
});
