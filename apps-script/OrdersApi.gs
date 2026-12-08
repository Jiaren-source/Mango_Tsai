/**
 * 枋寮蔡爸爸｜訂單管理中心同步 API
 *
 * 貼到「訂購表單」的同一個 Apps Script 專案（新增一個指令碼檔案，名稱例如 OrdersApi）。
 * 讓 historical-orders.html（訂單管理中心）可以：
 *   - 讀取「訂單明細」工作表的訂單（action=orders）
 *   - 把訂單狀態寫回試算表（action=setStatus）
 *
 * 設定步驟（只需做一次）：
 *   1. 專案設定 → 指令碼屬性 → 新增 ORDERS_API_TOKEN，值填一組自己設定的長密碼。
 *   2. 若這個 Apps Script 不是從試算表「擴充功能 → Apps Script」建立的，
 *      再新增屬性 ORDER_SHEET_ID，值為試算表網址 /d/ 和 /edit 中間那段。
 *   3. 在原本的 doGet(e) 第一行加上：
 *        if (e && e.parameter && e.parameter.action) return handleOrdersApi_(e);
 *   4. 部署 → 管理部署作業 → 編輯（鉛筆）→ 版本選「新版本」→ 部署。
 *      （用「編輯」才會保留原本的 /exec 網址，不要按「新增部署作業」。）
 */

var ORDERS_SHEET_NAME = '訂單明細';

// 試算表標題 → API 欄位名稱
var ORDERS_COLUMN_MAP = {
  '訂單編號': 'id',
  '訂購日期': 'orderDate',
  '姓名': 'name',
  '電話': 'phone',
  '地址': 'address',
  '訂購產品形式': 'product',
  '數量': 'quantity',
  '備註': 'notes',
  '訂單狀態': 'status',
  '付款狀態': 'paymentStatus',
  '出貨日期': 'shipDate',
  '物流單號': 'trackingNo',
  '追蹤備註': 'followUpNotes',
  '應收金額': 'amount',
  '收款日期': 'paidDate',
  '下次追蹤日期': 'nextFollowUp'
};

var ALLOWED_STATUSES = ['待確認', '已出貨', '已完成'];

function handleOrdersApi_(e) {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('ORDERS_API_TOKEN');
    if (!token) return ordersJson_({ ok: false, error: '尚未設定 ORDERS_API_TOKEN' });
    if (e.parameter.token !== token) return ordersJson_({ ok: false, error: '同步密碼錯誤' });

    if (e.parameter.action === 'orders') return ordersJson_({ ok: true, orders: readOrders_() });
    if (e.parameter.action === 'setStatus') return ordersJson_(setOrderStatus_(e.parameter.id, e.parameter.status));
    return ordersJson_({ ok: false, error: '未知的 action' });
  } catch (err) {
    return ordersJson_({ ok: false, error: String(err && err.message || err) });
  }
}

function getOrdersSheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('ORDER_SHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(ORDERS_SHEET_NAME);
  if (!sheet) throw new Error('找不到工作表：' + ORDERS_SHEET_NAME);
  return sheet;
}

function readOrders_() {
  var values = getOrdersSheet_().getDataRange().getDisplayValues();
  if (values.length < 2) return [];
  var headers = values[0];
  var orders = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var order = {};
    for (var c = 0; c < headers.length; c++) {
      var key = ORDERS_COLUMN_MAP[String(headers[c]).trim()];
      if (key) order[key] = row[c];
    }
    if (order.id) orders.push(order);
  }
  return orders;
}

function setOrderStatus_(id, status) {
  if (!id) return { ok: false, error: '缺少訂單編號' };
  if (ALLOWED_STATUSES.indexOf(status) < 0) return { ok: false, error: '不支援的狀態：' + status };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getOrdersSheet_();
    var values = sheet.getDataRange().getDisplayValues();
    var headers = values[0].map(function (h) { return String(h).trim(); });
    var idCol = headers.indexOf('訂單編號');
    var statusCol = headers.indexOf('訂單狀態');
    var shipCol = headers.indexOf('出貨日期');
    if (idCol < 0 || statusCol < 0) return { ok: false, error: '試算表缺少「訂單編號」或「訂單狀態」欄' };

    for (var r = 1; r < values.length; r++) {
      if (values[r][idCol] === id) {
        sheet.getRange(r + 1, statusCol + 1).setValue(status);
        if (status === '已出貨' && shipCol >= 0 && !values[r][shipCol]) {
          sheet.getRange(r + 1, shipCol + 1).setValue(
            Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd'));
        }
        return { ok: true, id: id, status: status };
      }
    }
    return { ok: false, error: '找不到訂單：' + id };
  } finally {
    lock.releaseLock();
  }
}

function ordersJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
