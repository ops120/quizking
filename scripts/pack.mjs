#!/usr/bin/env node
// QuizKing Ultimate — 打包脚本（零依赖，跨平台）。
// 产出 dist/quizking-ultimate-<version>.zip，zip 根目录即 manifest.json（Chrome 可直接加载）。
// 用法：npm run pack
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

// ---- 最小 ZIP 写入器（deflate + CRC32，无第三方依赖）----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const data = fs.readFileSync(e.full);
    const crc = crc32(data);
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = comp.length < data.length;
    const body = useDeflate ? comp : data;
    const method = useDeflate ? 8 : 0;
    const nameBuf = Buffer.from(e.rel, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0x0800, 6);      // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);          // time
    local.writeUInt16LE(0x0021, 12);     // date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), centralBuf, eocd]);
}

// ---- 主流程 ----
const manifestPath = path.join(SRC, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('[pack] 找不到 src/manifest.json');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const version = manifest.version || '0.0.0';

// 从 manifest 出发做依赖闭包：只打包扩展真正引用的文件（src 下混入的临时文件不会进包）
function collectManifestFiles(m) {
  const out = new Set(['manifest.json']);
  const add = (f) => {
    if (!f) return;
    const clean = String(f).trim().replace(/^\.?\//, '');
    if (clean && !/^[a-z]+:/i.test(clean) && !clean.startsWith('#')) out.add(clean);
  };
  add(m.background && m.background.service_worker);
  for (const cs of m.content_scripts || []) {
    for (const f of cs.js || []) add(f);
    for (const f of cs.css || []) add(f);
  }
  add(m.action && m.action.default_popup);
  add(m.options_ui && m.options_ui.page);
  add(m.options_page);
  for (const f of Object.values(m.icons || {})) add(f);
  for (const war of m.web_accessible_resources || []) {
    for (const r of war.resources || []) if (r && !String(r).includes('*')) add(r);
  }
  return out;
}

function readTextSafe(full) {
  try {
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) return '';
    return buf.toString('utf8');
  } catch (e) { return ''; }
}

function collectDependencies(initial) {
  const files = new Set(initial);
  const queue = Array.from(initial);
  while (queue.length) {
    const rel = queue.shift();
    const full = path.join(SRC, rel);
    if (!fs.existsSync(full)) continue;
    const text = readTextSafe(full);
    if (!text) continue;
    const refs = [];
    if (/\.html?$/i.test(rel)) {
      for (const m of text.matchAll(/(?:src|href)\s*=\s*["']([^"'#]+)["']/gi)) refs.push(m[1]);
    } else if (/\.m?js$/i.test(rel)) {
      for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*)["']\.\/([^"']+)["']/g)) refs.push(m[1]);
    } else if (/\.css$/i.test(rel)) {
      for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) refs.push(m[1]);
    }
    for (const raw of refs) {
      const clean = String(raw).trim().replace(/^\.\//, '').split('?')[0];
      if (!clean || /^[a-z]+:/i.test(clean) || clean.startsWith('#') || clean.startsWith('/')) continue;
      const dep = path.posix.normalize(path.posix.join(path.posix.dirname(rel), clean));
      if (dep.startsWith('..')) continue;
      if (!files.has(dep)) { files.add(dep); queue.push(dep); }
    }
  }
  return files;
}

const manifestFiles = collectManifestFiles(manifest);
const closure = collectDependencies(manifestFiles);
const entries = Array.from(closure).sort().map(rel => ({ rel, full: path.join(SRC, rel) }));
const missing = entries.filter(e => !fs.existsSync(e.full)).map(e => e.rel);
if (missing.length) {
  console.error('[pack] 缺少必要文件: ' + missing.join(', '));
  process.exit(1);
}

// 打包前密钥扫描：防止开发调试时把真实 key 留在 LLM_DEFAULTS 等位置随包发布
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{20,}/g,
];
for (const e of entries) {
  if (!/\.(js|json|html|css|md|txt)$/i.test(e.rel)) continue;
  const text = readTextSafe(e.full);
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) {
      console.error('[pack] 疑似密钥泄露于 ' + e.rel + ': ' + m[0].slice(0, 10) + '…');
      process.exit(1);
    }
  }
}

const zipName = 'quizking-ultimate-' + version + '.zip';
fs.mkdirSync(DIST, { recursive: true });
const zipPath = path.join(DIST, zipName);
const zipBuf = buildZip(entries);
fs.writeFileSync(zipPath, zipBuf);
// 清掉旧版本产物，避免 dist/ 里堆积过期 zip
for (const name of fs.readdirSync(DIST)) {
  if (/^quizking-ultimate-.*\.zip$/.test(name) && name !== zipName) {
    try { fs.unlinkSync(path.join(DIST, name)); } catch (e) { void e; }
  }
}
const kb = Math.round(zipBuf.length / 102.4) / 10;
console.log('[pack] OK -> ' + path.relative(ROOT, zipPath));
console.log('[pack] 文件数: ' + entries.length + ' / 体积: ' + kb + ' KB / 版本: ' + version);
console.log('[pack] 文件: ' + entries.map(e => e.rel).join(', '));
