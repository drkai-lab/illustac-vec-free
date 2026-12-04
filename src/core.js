import {
  Jar,
  login,
  registerAccount,
  search,
  getVectorInfo,
  getDownloadUrl,
} from './ac.js';

const POOL_KEY = 'pool';
const REGISTER_LOCK = 'lock:register';

function env(key, fallback) {
  try {
    // eslint-disable-next-line no-undef
    if (typeof process !== 'undefined' && process.env && process.env[key]) return process.env[key];
  } catch {}
  return fallback;
}

export function todayJst() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// Very small in-process mutex so concurrent requests don't stampede accounts.
const locks = new Map();
export async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  locks.set(
    key,
    prev.then(() => next),
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === next) locks.delete(key);
  }
}

export async function loadPool(store) {
  return (await store.get(POOL_KEY)) || { accounts: [], updatedAt: 0 };
}

export async function savePool(store, pool) {
  pool.updatedAt = Date.now();
  await store.set(POOL_KEY, pool);
}

export function publicPool(pool) {
  const day = todayJst();
  const accounts = pool.accounts.map((a, i) => ({
    index: i,
    name: a.name || maskEmail(a.email),
    exhausted: a.exhaustedDay === day,
    uses: a.uses || 0,
    addedAt: a.addedAt || null,
    lastLogin: a.lastLogin || null,
  }));
  return {
    day,
    total: accounts.length,
    available: accounts.filter((a) => !a.exhausted).length,
    accounts,
  };
}

function maskEmail(email) {
  if (!email) return 'account';
  const [n, d] = email.split('@');
  return `${n.slice(0, 2)}***@${d || ''}`;
}

export async function addAccount(store, email, password, { name, verify = true } = {}) {
  const pool = await loadPool(store);
  if (pool.accounts.some((a) => a.email === email)) {
    throw new Error('already registered: ' + email);
  }
  let jar = null;
  if (verify) jar = await login(email, password);
  const account = {
    email,
    password,
    name: name || null,
    jar: jar ? jar.toJSON() : null,
    addedAt: Date.now(),
    lastLogin: jar ? Date.now() : null,
    exhaustedDay: null,
    uses: 0,
    source: 'manual',
  };
  pool.accounts.push(account);
  await savePool(store, pool);
  return account;
}

export async function registerNewAccount(store, log = () => {}) {
  const max = Number(env('MAX_ACCOUNTS', '100'));
  // env() is defined below for Node/Worker compatibility
  return withLock('register', async () => {
    const pool = await loadPool(store);
    if (pool.accounts.length >= max) throw new Error('account pool is full');
    log('auto-register: start');
    const { email, password, jar } = await registerAccount({ log });
    const account = {
      email,
      password,
      jar: jar ? jar.toJSON() : null,
      addedAt: Date.now(),
      lastLogin: Date.now(),
      exhaustedDay: null,
      uses: 0,
      source: 'auto',
    };
    pool.accounts.push(account);
    await savePool(store, pool);
    log('auto-register: done', email);
    return account;
  });
}

export async function ensureJar(store, account) {
  const pool = await loadPool(store);
  const jar = Jar.from(account.jar);
  const stale = !account.jar || !jar.has('user_id') || Date.now() - (account.lastLogin || 0) > 20 * 3600 * 1000;
  if (!stale) return jar;
  const fresh = await login(account.email, account.password, jar);
  account.jar = fresh.toJSON();
  account.lastLogin = Date.now();
  await savePool(store, pool);
  return fresh;
}

function isExhausted(account, day) {
  return account.exhaustedDay === day;
}

export async function ensurePool(store, { autoRegister = true, min = 1, log = () => {} } = {}) {
  const pool = await loadPool(store);
  const day = todayJst();
  const available = pool.accounts.filter((a) => !isExhausted(a, day));
  if (available.length >= min) return pool;
  if (!autoRegister) return pool;
  try {
    await registerNewAccount(store, log);
  } catch (e) {
    log('auto-register failed: ' + e.message);
  }
  return await loadPool(store);
}

async function pickAccount(store, { autoRegister, log }) {
  const pool = await loadPool(store);
  const day = todayJst();
  let account = pool.accounts.find((a) => !isExhausted(a, day));
  if (!account) {
    if (!autoRegister) return null;
    await registerNewAccount(store, log).catch((e) => log('auto-register failed: ' + e.message));
    const pool2 = await loadPool(store);
    account = pool2.accounts.find((a) => !isExhausted(a, day));
    if (!account) return null;
    return { account, pool: pool2 };
  }
  return { account, pool };
}

/**
 * Resolve a signed download URL for an asset, creating/logging in accounts and
 * rotating through the daily free quota as needed.
 */
export async function resolveDownload(store, id, { preferred = null, autoRegister = true, log = () => {} } = {}) {
  const day = todayJst();

  // Cached signed URL?
  const cachedKey = `url:${id}`;
  const cached = await store.get(cachedKey);
  if (cached && cached.expires > Date.now() + 60_000) {
    if (!preferred || cached.type === preferred) {
      return { ...cached, cached: true, account: null };
    }
  }

  let info = await store.get(`vinfo:${id}`);
  if (info && info.none) return { error: 'no_vector' };
  if (info) {
    const type = preferred && info[preferred] ? preferred : info.ai ? 'ai' : info.eps ? 'eps' : null;
    if (!type) return { error: 'no_vector' };
    const c2 = await store.get(`url:${id}:${type}`);
    if (c2 && c2.expires > Date.now() + 60_000) {
      return { ...c2, cached: true, account: null };
    }
  }

  const maxAttempts = 6;
  let lastError = 'no account available';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const picked = await pickAccount(store, { autoRegister, log });
    if (!picked) {
      lastError = 'no account available (auto registration failed?)';
      break;
    }
    const { account, pool } = picked;
    try {
      const jar = await ensureJar(store, account);
      if (!info) {
        info = await getVectorInfo(id, jar);
        if (!info) {
          await store.set(`vinfo:${id}`, { none: true }, 7 * 24 * 3600);
          return { error: 'no_vector' };
        }
        await store.set(`vinfo:${id}`, info, 30 * 24 * 3600);
      }
      const type = preferred && info[preferred] ? preferred : info.ai ? 'ai' : info.eps ? 'eps' : null;
      if (!type) return { error: 'no_vector' };

      const res = await getDownloadUrl(info, jar, type);
      if (res.url) {
        account.uses = (account.uses || 0) + 1;
        account.lastUsedAt = Date.now();
        await savePool(store, pool);
        const entry = { url: res.url, type, expires: res.expires || Date.now() + 6 * 24 * 3600 * 1000 };
        await store.set(cachedKey, entry, Math.max(60, Math.floor((entry.expires - Date.now()) / 1000)));
        await store.set(`url:${id}:${type}`, entry, Math.max(60, Math.floor((entry.expires - Date.now()) / 1000)));
        return { ...entry, cached: false, account: maskEmail(account.email) };
      }
      if (res.limit) {
        account.exhaustedDay = day;
        await savePool(store, pool);
        log(`account ${maskEmail(account.email)} exhausted for ${day}`);
        continue;
      }
      if (res.missing) {
        return { error: 'missing' };
      }
      lastError = res.error || 'download failed';
    } catch (e) {
      lastError = e.message || String(e);
      // Session might be broken; force a fresh login next time.
      if (/login|cookie|user_id/.test(lastError)) {
        account.jar = null;
        account.lastLogin = 0;
        await savePool(store, pool);
      }
      log('attempt failed: ' + lastError);
    }
  }
  return { error: lastError };
}

export async function metaFor(store, ids, { log = () => {} } = {}) {
  const out = {};
  const pool = await loadPool(store);
  const day = todayJst();
  const account = pool.accounts.find((a) => !isExhausted(a, day)) || pool.accounts[0];
  let jar = null;
  if (account) {
    try {
      jar = await ensureJar(store, account);
    } catch (e) {
      log('meta login failed: ' + e.message);
    }
  }
  const queue = [];
  for (const id of ids) {
    queue.push(async () => {
      const cached = await store.get(`vinfo:${id}`);
      if (cached) {
        out[id] = cached.none ? null : { ai: !!cached.ai, eps: !!cached.eps };
        return;
      }
      if (!jar) {
        out[id] = null;
        return;
      }
      try {
        const info = await getVectorInfo(id, jar);
        if (info) {
          await store.set(`vinfo:${id}`, info, 30 * 24 * 3600);
          out[id] = { ai: !!info.ai, eps: !!info.eps };
        } else {
          await store.set(`vinfo:${id}`, { none: true }, 7 * 24 * 3600);
          out[id] = null;
        }
      } catch (e) {
        out[id] = null;
      }
    });
  }
  // Small concurrency pool so one search does not take 20x serial latency.
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const job = queue[cursor++];
      await job();
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker));
  return out;
}

export { search };
