'use strict';
/* 訂單管理中心（admin.html）與爸爸的簡易頁（simple.html）共用。
 * 品項、歸屬、狀態名稱需與 apps-script/Code.gs 一致（tests 會檢查）。價格不寫在這裡，由後端提供。 */
const ORDER_FORM_URL = 'https://script.google.com/macros/s/AKfycbyp8sG9etS5oy-baDBXj05ofviBLqYmUPisxm6tkOHzouKqhp2ckcQfGk3uPUnUqBqR/exec';
const PRODUCTS = [
  { key: 'k12', name: '愛文芒果｜10斤裝 12顆', short: '12顆' },
  { key: 'k15', name: '愛文芒果｜10斤裝 15顆', short: '15顆' },
  { key: 'k18', name: '愛文芒果｜10斤裝 18顆', short: '18顆' },
  { key: 'k20', name: '愛文芒果｜10斤裝 20~24顆', short: '20~24顆' },
  { key: 'any', name: '愛文芒果｜10斤裝 顆數都可以', short: '顆數都可以' }
];
const KINDS = PRODUCTS.filter(p => p.key !== 'any');
const OWNERS = { dad: '爸爸', mom: '媽媽', jiaren: 'Jiaren' };
const WISHES = ['不指定', '平日', '假日'];
const RUSH_DAYS = 7; // 指定日期前要到的訂單，到期前幾天開始排到最前面

// 與舊版頁面共用的 localStorage key，保留既有本機訂單與同步設定
const STORAGE_KEY = 'tsaiPapaAiwen_orders_v1';
const SYNC_KEY = 'tsaiPapaAiwen_sheetSync_v1';

const STATUS = {
  pending:   { label: '待確認', sheet: '待確認' },
  confirmed: { label: '已確認／待出貨', sheet: '已確認／待出貨' },
  shipped:   { label: '已出貨', sheet: '已出貨' },
  completed: { label: '已送達', sheet: '已送達' },
  cancelled: { label: '已取消', sheet: '已取消' }
};
// STATUS 的 sheet 值與 PAYMENTS 必須與試算表下拉選單一致（tests 會檢查）
const PAYMENTS = ['未付款', '已付款', '貨到付款', '已退款'];
const OPEN_STATUSES = ['pending', 'confirmed'];

/* ===== 工具 ===== */
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function money(n) { return 'NT$' + Number(n || 0).toLocaleString('zh-TW'); }
function today() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }); }
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const a = crypto.getRandomValues(new Uint8Array(16)); a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
  const x = Array.from(a, n => n.toString(16).padStart(2, '0')).join('');
  return x.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/* ===== 日期（一律用 yyyy-mm-dd 文字，避免時區誤差） ===== */
function ymd(text) {
  const m = String(text || '').match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}
function addDays(date, n) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(from, to) { return Math.round((Date.parse(to) - Date.parse(from)) / 86400000); }
function weekday(date) { return new Date(date + 'T00:00:00Z').getUTCDay(); }
function isWeekend(date) { return [0, 6].includes(weekday(date)); }
function niceDate(date) { const d = ymd(date); return d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${'日一二三四五六'[weekday(d)]}）` : ''; }

function sheetDateISO(text) {
  const m = String(text || '').match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return text || '';
  const p = v => String(v || 0).padStart(2, '0');
  return `${m[1]}-${p(m[2])}-${p(m[3])}T${p(m[4])}:${p(m[5])}:${p(m[6])}+08:00`;
}

/* ===== 同步設定與 API ===== */
// 是否從手機主畫面的圖示開啟（網頁 App），而不是在瀏覽器裡
function isHomeApp() { return typeof window !== 'undefined' && (window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches); }
function getSync() { try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch { return {}; } }
function setSync(patch) { localStorage.setItem(SYNC_KEY, JSON.stringify({ ...getSync(), ...patch })); }

async function api(payload) {
  const cfg = getSync();
  if (!cfg.url || !cfg.token) throw new Error('尚未完成同步設定（請先填同步密碼）');
  // text/plain 避免 CORS 預檢；Apps Script doPost 解析 JSON
  const res = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...payload, token: cfg.token }), redirect: 'follow' });
  if (!res.ok) throw new Error('連線失敗（HTTP ' + res.status + '）');
  let data;
  try { data = await res.json(); } catch { throw new Error('回應不是 JSON：請確認 Apps Script 已更新為最新版並重新部署'); }
  if (!data.ok) throw new Error(data.error || '未知錯誤');
  return data;
}

function sheetStatusKey(text = '') {
  const t = String(text);
  if (/取消/.test(t)) return 'cancelled';
  if (/送達|完成|結案/.test(t)) return 'completed';
  if (/已確認|待出貨/.test(t)) return 'confirmed';
  if (/出貨|寄出|配送/.test(t)) return 'shipped';
  return 'pending';
}
function kindByName(name) { return PRODUCTS.find(p => p.name === String(name || '').trim())?.key || ''; }
function kindShort(key) { return PRODUCTS.find(p => p.key === key)?.short || ''; }

function fromSheet(row) {
  const name = String(row.product || '').trim();
  const qty = Number(row.quantity) || 1;
  return {
    id: String(row.id), source: 'sheet', createdAt: sheetDateISO(row.orderDate),
    customerName: row.name || '', phone: String(row.phone || ''), address: row.address || '',
    items: [{ name: name || '愛文芒果', quantity: qty, unit: '箱', price: 0 }],
    kind: kindByName(name), shipKind: kindByName(row.shipKind), quantity: qty,
    amount: Number(String(row.amount || '').replace(/[^\d.]/g, '')) || 0,
    status: sheetStatusKey(row.status), sheetStatus: row.status || '',
    paymentStatus: row.paymentStatus || '未付款', shipDate: ymd(row.shipDate), paidDate: ymd(row.paidDate),
    trackingNo: row.trackingNo || '', notes: row.notes || '', followUpNotes: row.followUpNotes || '',
    owner: row.owner || '', wish: WISHES.includes(row.wish) ? row.wish : '不指定', deadline: ymd(row.deadline), planDate: ymd(row.planDate),
    payRef: row.payRef || ''
  };
}
function fromApi(data) { return (data.orders || []).filter(r => r.id && !/測試/.test(r.status || '')).map(fromSheet); }

/* ===== 排隊 ===== */
const isOpen = o => o.source === 'sheet' && OPEN_STATUSES.includes(o.status);
const isWaiting = o => isOpen(o) && !o.planDate;
const isPlanned = o => isOpen(o) && Boolean(o.planDate);
// 一律先出貨再收款：出貨後還沒收到錢才算未收款
const isUnpaid = o => o.source === 'sheet' && ['shipped', 'completed'].includes(o.status) && ['未付款', '貨到付款'].includes(o.paymentStatus);
// 指定日期要「已確認」才插隊，避免客人自己填日期就跑到最前面
const isRush = (o, date) => o.status === 'confirmed' && Boolean(o.deadline) && daysBetween(date, o.deadline) <= RUSH_DAYS;

// 先訂先出；指定日期快到的排最前面（日期早的先）
function buildQueue(orders, date) {
  // 同一時間（例如補登同一天的訂單）維持試算表的先後順序
  const byOrder = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));
  return orders.filter(isWaiting).sort((a, b) => {
    const ra = isRush(a, date), rb = isRush(b, date);
    if (ra !== rb) return ra ? -1 : 1;
    return (ra && a.deadline.localeCompare(b.deadline)) || byOrder(a, b);
  });
}

// stock: { k12: 10, … }；回傳每筆排隊訂單 { order, kind, qty, checked, reason }
function suggestShipment(orders, stock, shipDate, arriveDate) {
  const left = {};
  KINDS.forEach(k => { left[k.key] = Number(stock[k.key]) || 0; });
  const queue = buildQueue(orders, shipDate);
  const fitsDay = o => o.wish === '不指定' || (o.wish === '假日') === isWeekend(arriveDate);
  const taken = new Set();
  return queue.map(order => {
    const row = { order, kind: order.kind === 'any' ? '' : order.kind, qty: order.quantity, checked: false, reason: '' };
    if (!order.kind) { row.reason = '沒有指定顆數（舊規格），請自行選擇'; return row; }
    if (!fitsDay(order)) { row.reason = `要${order.wish}到貨，這天不適合`; return row; }
    if (order.kind === 'any') {
      // 選「扣掉其他還沒排到、指定要這種的訂單後，剩最多」的規格，減少搶到別人指定的
      // （前面因箱數不夠而跳過的大單也算，留著讓店家可以分批出）
      const spare = k => left[k] - queue.filter(o => o.kind === k && !taken.has(o.id) && fitsDay(o)).reduce((s, o) => s + o.quantity, 0);
      row.kind = KINDS.map(k => k.key).filter(k => left[k] >= order.quantity).sort((a, b) => spare(b) - spare(a))[0] || '';
      if (!row.kind) { row.reason = '這批箱數不夠'; return row; }
    } else if (left[order.kind] < order.quantity) {
      row.reason = left[order.kind] > 0 ? `要 ${order.quantity} 箱，只剩 ${left[order.kind]} 箱` : '這批沒有這種顆數了';
      return row;
    }
    left[row.kind] -= order.quantity;
    taken.add(order.id);
    row.checked = true;
    return row;
  });
}

// 貼到家裡 LINE 群組的名單；不放電話與地址
function shipmentText(date, orders) {
  const kindOf = o => o.shipKind || o.kind;
  const lines = [`🥭 ${niceDate(date)} 出貨名單`];
  const total = orders.reduce((s, o) => s + o.quantity, 0);
  KINDS.forEach(k => {
    const list = orders.filter(o => kindOf(o) === k.key);
    if (!list.length) return;
    lines.push('', `【${k.short}】共 ${list.reduce((s, o) => s + o.quantity, 0)} 箱`);
    list.forEach(o => lines.push(`・${o.customerName} ${o.quantity} 箱（${o.owner || '未指定'}）${o.deadline ? ` ※${niceDate(o.deadline)}前要到` : ''}`));
  });
  lines.push('', `合計 ${total} 箱、${orders.length} 筆`);
  return lines.join('\n');
}

/* ===== 可能重複的訂單 ===== */
const digits = v => String(v || '').replace(/\D/g, '');
const plainText = v => String(v || '').normalize('NFKC').replace(/\s/g, '').replaceAll('臺', '台');
// 分批出貨拆出來的訂單，編號只多了 -XXXX，算同一筆
const rootId = id => String(id || '').split('-').slice(0, 2).join('-');
const DUP_DAYS = 7;

// 同電話，而且姓名或地址也相同（同一人幫不同收件人訂的不算）；只比對待出貨或 7 天內訂的
function similarOrders(orders, order) {
  const phone = digits(order.phone);
  if (!phone) return [];
  const date = ymd(order.createdAt) || today();
  return orders.filter(o => o.source === 'sheet' && o.status !== 'cancelled' && digits(o.phone) === phone
    && (!order.id || rootId(o.id) !== rootId(order.id))
    && (plainText(o.customerName) === plainText(order.customerName) || plainText(o.address) === plainText(order.address))
    && (OPEN_STATUSES.includes(o.status) || Math.abs(daysBetween(ymd(o.createdAt), date)) <= DUP_DAYS));
}
const orderBrief = o => `${niceDate(o.createdAt)}訂 ${kindShort(o.shipKind || o.kind) || o.items[0].name} ${o.quantity} 箱`;
// 新增前的提醒文字；沒有類似訂單時是空字串
function duplicateWarning(orders, order) {
  const same = similarOrders(orders, order);
  return same.length ? `${order.customerName} 已經有訂單：\n${same.map(o => `・${orderBrief(o)}（${STATUS[o.status].label}）`).join('\n')}\n\n確定要再新增一筆嗎？` : '';
}

/* ===== 收款訊息 ===== */
function ownerKey(name) { return Object.keys(OWNERS).find(k => OWNERS[k] === name) || ''; }
// 傳給客人的收款訊息；資料不夠時回傳 { error }
function paymentMessage(o, payInfo) {
  const account = (payInfo || {})[ownerKey(o.owner)] || '';
  if (!o.owner) return { error: '這筆還沒指定是誰的客人，不知道要給哪個帳號' };
  if (!account) return { error: `還沒填${o.owner}的收款帳號，請到管理中心「設定」填` };
  if (!o.amount) return { error: '這筆還沒有金額' };
  return { text: [
    `您好，寄給「${o.customerName}」的愛文芒果 ${kindShort(o.shipKind || o.kind) || '10斤裝'} ${o.quantity} 箱，${o.shipDate ? niceDate(o.shipDate) : ''}已經寄出了🥭`,
    ...(o.trackingNo ? [`物流單號：${o.trackingNo}`] : []),
    `金額：${money(o.amount)}（含運）`, '', '匯款帳號：', account, '', '匯款後請告訴我帳號末五碼，方便核對，謝謝您！'
  ].join('\n') };
}
// 這台手機複製過誰的收款訊息（只當提醒，不寫進試算表）
const ASKED_KEY = 'tsaiPapaAiwen_asked_v1';
function getAsked() { try { return JSON.parse(localStorage.getItem(ASKED_KEY)) || {}; } catch { return {}; } }
function markAsked(id) { localStorage.setItem(ASKED_KEY, JSON.stringify({ ...getAsked(), [id]: today() })); }

// 重畫清單時，保留正在輸入的末五碼
function keepInputs(root, draw) {
  const typed = Object.fromEntries([...root.querySelectorAll('[data-ref]')].map(i => [i.dataset.ref, i.value]));
  const focus = document.activeElement?.dataset?.ref;
  draw();
  root.querySelectorAll('[data-ref]').forEach(i => { if (typed[i.dataset.ref]) i.value = typed[i.dataset.ref]; if (i.dataset.ref === focus) i.focus(); });
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 改用舊方法 */ }
  const t = Object.assign(document.createElement('textarea'), { value: text });
  t.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* 無法複製 */ }
  t.remove();
  return ok;
}

/* ===== 從客人訊息帶入欄位 ===== */
const CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function cnNum(t) {
  if (/^\d+$/.test(t)) return Number(t);
  if (t.includes('十')) { const [a, b] = t.split('十'); return (a ? CN[a] || 1 : 1) * 10 + (b ? CN[b] || 0 : 0); }
  return CN[t] || 1;
}
function parseMessage(raw) {
  const out = {};
  const phone = raw.match(/(?:\+?886[-\s]?)?0?9\d{2}[-\s]?\d{3}[-\s]?\d{3}|0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}/);
  if (phone) out.phone = phone[0].replace(/[\s-]/g, '').replace(/^\+?886/, '0');
  if (phone) {
    const before = raw.slice(0, phone.index).trim().split(/[\s,，、\n]+/).filter(Boolean);
    out.name = [...before].reverse().find(t => /^[一-鿿]{2,4}$/.test(t));
  }
  out.name ||= raw.match(/(?:姓名|收件人)[:：\s]*([一-鿿]{2,4})/)?.[1] || raw.match(/^([一-鿿]{2,4})(?=[\s,，])/)?.[1];
  const addr = raw.match(/(?:(?:台|臺)北市|新北市|桃園市|(?:台|臺)中市|(?:台|臺)南市|高雄市|基隆市|新竹市|嘉義市|新竹縣|苗栗縣|彰化縣|南投縣|雲林縣|嘉義縣|屏東縣|宜蘭縣|花蓮縣|(?:台|臺)東縣|澎湖縣|金門縣|連江縣)[^\s,，\n]+/);
  if (addr) out.address = addr[0];
  let rest = raw;
  [phone?.[0], out.name, out.address].filter(Boolean).forEach(s => { rest = rest.replace(s, ' '); });
  const size = rest.match(/(20\s*[~～\-到至]\s*24|12|15|18|20|24)\s*[顆粒]裝?(?:的)?/);
  if (size) {
    out.product = /^2/.test(size[1]) ? 'k20' : 'k' + size[1];
    rest = rest.replace(size[0], ' ');
  } else {
    const any = rest.match(/顆數(?:都可以|不拘|隨意)|(?:大小)?都可以|不拘/);
    if (any) { out.product = 'any'; rest = rest.replace(any[0], ' '); }
  }
  const qty = rest.match(/(\d+|[一二兩三四五六七八九十]+)\s*箱/);
  if (qty) { out.quantity = cnNum(qty[1]); rest = rest.replace(qty[0], ' '); }
  rest = rest.replace(/(?:愛文)?(?:芒果)?\s*(?:10|十)\s*斤裝?(?:的)?/, ' ');
  const wish = rest.match(/(平日|假日|週末|周末)(?:到貨|送達|到|送)?/);
  if (wish) { out.wish = wish[1] === '平日' ? '平日' : '假日'; rest = rest.replace(wish[0], ' '); }
  out.notes = rest.replace(/[\s,，、]+/g, ' ').trim();
  return out;
}

if (typeof module !== 'undefined') {
  module.exports = { PRODUCTS, KINDS, OWNERS, WISHES, STATUS, PAYMENTS, ORDER_FORM_URL, fromSheet, buildQueue, suggestShipment, shipmentText, similarOrders, duplicateWarning, paymentMessage, parseMessage, isUnpaid, isWaiting, isPlanned, ymd, addDays, daysBetween, niceDate };
}
