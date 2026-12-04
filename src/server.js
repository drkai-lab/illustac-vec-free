import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore } from './store-file.js';
import { handleApi } from './api.js';
import { ensurePool, addAccount } from './core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const STORE_FILE = process.env.STORE_FILE || path.join(ROOT, '.data', 'store.json');

// Tiny .env loader (no dependency).
async function loadDotEnv() {
  try {
    const raw = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      if (process.env[m[1]] !== undefined) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  } catch {}
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return undefined;
  return Buffer.concat(chunks);
}

async function serveStatic(url, req, res) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC, path.normalize(pathname));
  if (!filePath.startsWith(PUBLIC)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': data.length,
    };
    if (ext === '.png' || ext === '.jpg' || ext === '.svg') headers['cache-control'] = 'public, max-age=604800';
    else headers['cache-control'] = 'no-cache';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

async function main() {
  await loadDotEnv();
  const store = new FileStore(STORE_FILE);
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const accessKey = process.env.ACCESS_KEY || '';
  const autoRegister = !/^(0|false|no|off)$/i.test(process.env.AUTO_REGISTER || '1');

  // Preload accounts from env: AC_ACCOUNTS="a@b.com:pass,c@d.com:pass"
  if (process.env.AC_ACCOUNTS) {
    for (const pair of process.env.AC_ACCOUNTS.split(',')) {
      const idx = pair.indexOf(':');
      if (idx < 1) continue;
      const email = pair.slice(0, idx).trim();
      const password = pair.slice(idx + 1).trim();
      try {
        await addAccount(store, email, password);
        log('loaded account', email);
      } catch (e) {
        log('account load failed', email, e.message);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        const body = await readBody(req);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (Array.isArray(v)) headers.set(k, v.join(','));
          else if (v !== undefined) headers.set(k, v);
        }
        const request = new Request(url.toString(), { method: req.method, headers, body });
        const response = await handleApi(request, { store, accessKey, autoRegister, log });
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('method not allowed');
        return;
      }
      await serveStatic(url, req, res);
    } catch (e) {
      log('server error', e && e.stack ? e.stack : e);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal error' }));
    }
  });

  server.listen(port, host, async () => {
    log(`illustac-vector listening on http://${host}:${port}`);
    if (accessKey) log('ACCESS_KEY is enabled');
    // Warm one account in the background (does not block startup).
    ensurePool(store, { autoRegister, min: 1, log }).catch(() => {});
  });
}

main();
