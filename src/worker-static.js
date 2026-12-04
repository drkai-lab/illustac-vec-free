// Serves embedded static assets, then delegates /api/* to the real worker.
import worker from './worker.js';
import { ASSETS } from './generated-assets.js';

const TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

function decode(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function assetResponse(path) {
  const b64 = ASSETS[path];
  if (!b64) return null;
  const ext = path.split('.').pop().toLowerCase();
  const headers = {
    'content-type': TYPES[ext] || 'application/octet-stream',
    'cache-control': /^\/(icon-|manifest)/.test(path) ? 'public, max-age=604800' : 'no-cache',
  };
  if (path === '/sw.js') headers['service-worker-allowed'] = '/';
  return new Response(decode(b64), { headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const res = assetResponse(path);
      if (res) return request.method === 'HEAD' ? new Response(null, { headers: res.headers }) : res;
      const accept = request.headers.get('accept') || '';
      if (accept.includes('text/html')) {
        const fallback = assetResponse('/index.html');
        if (fallback) return fallback;
      }
    }
    return worker.fetch(request, env, ctx);
  },
};
