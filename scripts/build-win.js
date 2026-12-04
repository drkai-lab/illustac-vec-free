// Windows 用ポータブル配布物を作る。
//   node scripts/build-win.js [--node <node.exe のパス>]
//
// node.exe は次の順で探す:
//   1. --node オプション
//   2. 環境変数 NODE_EXE
//   3. ./node.exe / ../node.exe（手動で置いた場合）
//   4. https://nodejs.org/dist から win-x64 zip をダウンロード（要ネット）
//
// 出力: dist/illustac-vec-free-win64/ と dist/illustac-vec-free-win64.zip
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'illustac-vec-free-win64');
const NODE_VERSION = process.env.NODE_WIN_VERSION || 'v26.14.0';

const START_BAT = `@echo off
chcp 65001 >nul
title illustac-vec-free
cd /d "%~dp0"

rem ブラウザを先に開く（サーバー起動を待たせない）
start "" http://localhost:8787/

echo ============================================
echo  illustac-vec-free - Windows portable
echo  http://localhost:8787/   (終了は Ctrl+C)
echo ============================================
echo.

"%~dp0node.exe" "%~dp0src\\server.js"

echo.
echo サーバーが終了しました。
pause
`;

const README_TXT = `illustac-vec-free - Windows ポータブル版
=====================================

■ 使い方
  1. このフォルダを好きな場所に置く（インストール不要）
  2. start.bat をダブルクリック
  3. ブラウザが開く（http://localhost:8787/）
  4. 終了は黒いウィンドウで Ctrl+C、またはウィンドウを閉じる

■ 同梱物
  node.exe         Node.js ${NODE_VERSION} (win-x64) 同梱。Node のインストールは不要
  src/ public/     アプリ本体
  .env             設定ファイル（PORT / ACCESS_KEY / AUTO_REGISTER）
  start.bat        起動用

■ 設定 (.env)
  PORT=8787        待受ポート。別アプリと衝突する場合は変更してください
  ACCESS_KEY=      PIN。空なら認証なし（自分しか使わないPCなら空でOK）
  AUTO_REGISTER=1  アカウント上限時に自動で追加登録する
  MAX_ACCOUNTS=100 保持するアカウント数の上限

■ うまくいかないとき
  * 「Windows によって PC が保護されました」→ 詳細情報 → 実行
  * ポートが使用中 → .env の PORT を 8788 などに変更
  * 社内/学校ネットワークで画像が出ない → 別の回線で試す
`;

async function downloadNodeExe() {
  const zipName = `node-${NODE_VERSION}-win-x64.zip`;
  const url = `https://nodejs.org/dist/${NODE_VERSION}/${zipName}`;
  console.log(`downloading ${url} ...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  console.log(`  ${(buf.length / 1048576).toFixed(1)} MB`);
  const target = `node-${NODE_VERSION}-win-x64/node.exe`;
  const data = readZipEntry(buf, target);
  if (!data) throw new Error(`${target} not found in zip`);
  return data;
}

/** 最小限の ZIP リーダ（無圧縮 / deflate のみ） */
function readZipEntry(buf, name) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const entryName = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (entryName === name) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const raw = buf.slice(start, start + compSize);
      return method === 8 ? zlib.inflateRawSync(raw) : raw;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function copyDir(from, to, filter = () => true) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, ent.name);
    const dst = path.join(to, ent.name);
    if (!filter(ent.name)) continue;
    if (ent.isDirectory()) copyDir(src, dst, filter);
    else if (ent.isFile()) fs.copyFileSync(src, dst);
  }
}

async function main() {
  const argIdx = process.argv.indexOf('--node');
  let nodePath = argIdx > 0 ? process.argv[argIdx + 1] : process.env.NODE_EXE;
  if (!nodePath) {
    for (const cand of [path.join(ROOT, 'node.exe'), path.join(ROOT, '..', 'node.exe')]) {
      if (fs.existsSync(cand)) {
        nodePath = cand;
        break;
      }
    }
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  copyDir(path.join(ROOT, 'src'), path.join(OUT, 'src'));
  copyDir(path.join(ROOT, 'public'), path.join(OUT, 'public'), (n) => !n.startsWith('.'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(OUT, 'package.json'));
  fs.writeFileSync(path.join(OUT, 'start.bat'), START_BAT.replace(/\n/g, '\r\n'), 'utf8');
  fs.writeFileSync(path.join(OUT, 'README.txt'), README_TXT.replace(/\n/g, '\r\n'), 'utf8');
  fs.writeFileSync(
    path.join(OUT, '.env'),
    ['# PORT=8787', 'PORT=8787', 'ACCESS_KEY=', 'AUTO_REGISTER=1', 'MAX_ACCOUNTS=100', ''].join('\r\n'),
    'utf8',
  );

  if (nodePath) {
    console.log(`node.exe <- ${nodePath}`);
    fs.copyFileSync(nodePath, path.join(OUT, 'node.exe'));
  } else {
    const data = await downloadNodeExe();
    fs.writeFileSync(path.join(OUT, 'node.exe'), data);
    console.log('node.exe downloaded');
  }

  const { makeZip } = await import('./make-zip.js');
  const zipPath = path.join(DIST, 'illustac-vec-free-win64.zip');
  fs.mkdirSync(DIST, { recursive: true });
  const r = makeZip(zipPath, OUT);
  console.log(`\n✅ ${zipPath}  (${r.files} files, ${(r.size / 1048576).toFixed(1)} MB)`);
  console.log(`   folder: ${OUT}`);
}

main().catch((e) => {
  console.error(String(e?.message || e));
  process.exit(1);
});
