import {
  resolveDownload,
  metaFor,
  search,
  loadPool,
  publicPool,
  addAccount,
  registerNewAccount,
} from './core.js';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-access-key',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function envBool(v, def) {
  if (v === undefined || v === null || v === '') return def;
  return /^(1|true|yes|on)$/i.test(String(v));
}

export async function handleApi(request, ctx) {
  const { store, accessKey = '', autoRegister = true, log = () => {} } = ctx;
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: JSON_HEADERS });

  // Health/auth probe is always public so the UI can show the PIN screen.
  if (path === '/api/health') {
    return json({ ok: true, authRequired: !!accessKey, today: new Date().toISOString() });
  }

  if (accessKey) {
    const provided = request.headers.get('x-access-key') || url.searchParams.get('key') || '';
    if (provided !== accessKey) return json({ error: 'unauthorized', authRequired: true }, 401);
  }

  try {
    if (path === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return json({ error: 'q is required' }, 400);
      const page = Math.max(1, Number(url.searchParams.get('page') || 1));
      const result = await search(q, page);
      return json(result);
    }

    if (path === '/api/meta' && method === 'GET') {
      const ids = (url.searchParams.get('ids') || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))
        .slice(0, 30);
      if (!ids.length) return json({ error: 'ids is required' }, 400);
      const map = await metaFor(store, ids, { log });
      return json({ items: map });
    }

    if (path === '/api/download' && method === 'GET') {
      const id = (url.searchParams.get('id') || '').trim();
      if (!/^\d+$/.test(id)) return json({ error: 'invalid id' }, 400);
      const preferred = url.searchParams.get('type');
      if (preferred && !['ai', 'eps'].includes(preferred)) return json({ error: 'invalid type' }, 400);
      const res = await resolveDownload(store, id, {
        preferred: preferred || null,
        autoRegister,
        log,
      });
      if (res.error) return json(res, res.error === 'no_vector' ? 404 : 503);
      return json(res);
    }

    if (path === '/api/debug' && method === 'GET') {
      const targets = [
        'https://www.1secmail.com/api/v1/?action=getDomainList',
        'https://api.tempmail.lol/v2/domains',
        'https://inboxes.com/api/v2/domains',
        'https://api.guerrillamail.com/ajax.php?f=get_email_address',
        'https://api.mail.cx/api/v1/domains',
        'https://dropmail.me/api/graphql/web-test-2026',
      ];
      const out = {};
      for (const t of targets) {
        try {
          const r = await fetch(t, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' } });
          const text = await r.text();
          out[t] = { status: r.status, body: text.slice(0, 160) };
        } catch (e) {
          out[t] = { error: e.message };
        }
      }
      return json(out);
    }

    if (path === '/api/status' && method === 'GET') {
      const pool = await loadPool(store);
      return json({ ok: true, autoRegister, pool: publicPool(pool) });
    }

    if (path === '/api/accounts' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const { email, password, name } = body || {};
      if (!email || !password) return json({ error: 'email and password are required' }, 400);
      const account = await addAccount(store, String(email).trim(), String(password), { name });
      return json({ ok: true, account: { name: account.name || account.email, addedAt: account.addedAt } });
    }

    if (path === '/api/accounts' && method === 'DELETE') {
      const index = Number(url.searchParams.get('index'));
      const pool = await loadPool(store);
      if (!Number.isInteger(index) || index < 0 || index >= pool.accounts.length) {
        return json({ error: 'invalid index' }, 400);
      }
      const removed = pool.accounts.splice(index, 1)[0];
      await store.set('pool', pool);
      return json({ ok: true, removed: removed.email });
    }

    if (path === '/api/register' && method === 'POST') {
      const account = await registerNewAccount(store, log);
      return json({ ok: true, account: { email: account.email } });
    }

    if (path === '/api/warm' && method === 'POST') {
      const pool = await loadPool(store);
      if (!autoRegister || publicPool(pool).available >= 2) {
        return json({ ok: true, added: false, pool: publicPool(pool) });
      }
      await registerNewAccount(store, log);
      return json({ ok: true, added: true, pool: publicPool(await loadPool(store)) });
    }

    return json({ error: 'not found' }, 404);
  } catch (e) {
    log('api error: ' + (e && e.stack ? e.stack : e));
    return json({ error: e.message || String(e) }, 500);
  }
}

export { envBool };
