// 比對 Apps Script 專案（clasp pull 下來的資料夾）與 GitHub 的 apps-script/ 資料夾。
// clasp push 會讓 Apps Script 專案變成和 GitHub 完全一樣：GitHub 沒有的檔案會被刪掉。
// 為避免誤刪，發現這種檔案時預設中止部署，除非加上 --allow-remove。
const fs = require('fs');
const path = require('path');
const [liveDir, repoDir, flag] = process.argv.slice(2);
const names = dir => fs.readdirSync(dir).filter(f => /\.(gs|js|html|json)$/.test(f) && f !== '.clasp.json')
  .map(f => f.replace(/\.js$/, '.gs'));
const live = names(liveDir);
const repo = new Set(names(repoDir));
const extra = live.filter(f => !repo.has(f));
console.log('Apps Script 專案現有檔案：', live.join(', ') || '（無）');
console.log('GitHub apps-script/ 檔案：', [...repo].join(', '));
if (extra.length && flag !== '--allow-remove') {
  console.log(`::error::Apps Script 專案有 GitHub 沒有的檔案：${extra.join(', ')}。部署會刪掉它們，所以已中止。請先把這些檔案加進 apps-script/，或確認可刪除後，到 Actions 手動執行並勾選「允許刪除」。`);
  process.exit(1);
}
if (extra.length) console.log('已允許刪除：', extra.join(', '));
console.log('檔案比對通過');
