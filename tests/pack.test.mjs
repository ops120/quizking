// 打包脚本单测：产物必须是 Chrome 可加载的 zip（manifest.json 在根目录、必要文件齐全）。
// 用最小 central directory 解析读回，不依赖第三方库。
// 用法：node tests/pack.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

// 运行打包脚本（若失败会抛错，这里显式断言）
let out = '';
try {
  out = execFileSync(process.execPath, ['scripts/pack.mjs'], { encoding: 'utf8' });
  ok(true, '打包脚本正常退出');
} catch (e) {
  ok(false, '打包脚本正常退出', e.stdout || e.message);
}

const manifest = JSON.parse(fs.readFileSync('src/manifest.json', 'utf8'));
const zipPath = path.join('dist', 'quizking-ultimate-' + manifest.version + '.zip');
ok(fs.existsSync(zipPath), '产物路径含版本号: ' + zipPath);
ok(/\[pack\] OK/.test(out), '脚本输出 OK 摘要', out.slice(0, 120));

// 读 zip 的 central directory
function listEntries(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('找不到 EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('central header 异常 @' + off);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.slice(off + 46, off + 46 + nameLen).toString('utf8'));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return { count, names };
}

let entries = { count: 0, names: [] };
try { entries = listEntries(zipPath); } catch (e) { ok(false, 'zip 可被解析', e.message); }
ok(entries.count > 0, 'zip 内含文件', entries.count);
// 必需文件从 manifest 动态推导：manifest 引用的每个脚本/样式/页面/图标都必须在 zip 里
const required = new Set(['manifest.json']);
const addReq = (f) => { if (f) required.add(String(f).replace(/^\.?\//, '')); };
addReq(manifest.background && manifest.background.service_worker);
for (const cs of manifest.content_scripts || []) {
  for (const f of cs.js || []) addReq(f);
  for (const f of cs.css || []) addReq(f);
}
addReq(manifest.action && manifest.action.default_popup);
addReq(manifest.options_ui && manifest.options_ui.page);
for (const f of Object.values(manifest.icons || {})) addReq(f);
for (const need of Array.from(required).sort()) {
  ok(entries.names.includes(need), 'zip 根目录含 manifest 引用文件 ' + need);
}
ok(entries.names.length === entries.count, 'central directory 条目数一致');
ok(!entries.names.some((n) => n.startsWith('src/') || n.startsWith('../')),
  'zip 内路径没有多套一层 src/', entries.names.slice(0, 3).join(','));
ok(entries.names.every((n) => !n.endsWith('.map') && !n.endsWith('.DS_Store')), '没有混入调试/系统文件');

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
