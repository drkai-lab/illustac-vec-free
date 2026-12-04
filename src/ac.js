// AC (イラストAC) client.
// Pure fetch based so the same code runs on Node 18+ and Cloudflare Workers.

export const UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const ACCOUNTS = 'https://accounts.ac-illust.com';
const MAIN = 'https://www.ac-illust.com';
const CDN_HOST = 'd20tvjw7jj0u2g.cloudfront.net';
const MAILTM = 'https://api.mail.tm';
const MAIL_DOMAIN = 'euploading.com';

// ---------------------------------------------------------------------------
// Cookie jar (small, dependency free, works with manual redirects)
// ---------------------------------------------------------------------------
export class Jar {
  constructor(cookies = []) {
    this.cookies = cookies; // [{name,value,domain,path,expires,secure}]
  }

  toJSON() {
    return this.cookies;
  }

  static from(obj) {
    if (!obj) return new Jar();
    if (Array.isArray(obj)) return new Jar(obj);
    return new Jar(obj.cookies || []);
  }

  setFromResponse(res, requestHost) {
    const raw = readSetCookies(res);
    for (const line of raw) {
      const parts = line.split(';');
      const first = parts.shift();
      const eq = first.indexOf('=');
      if (eq < 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (!name) continue;
      const cookie = {
        name,
        value,
        domain: requestHost,
        path: '/',
        expires: null,
        secure: false,
      };
      for (const attr of parts) {
        const [k, ...v] = attr.split('=');
        const key = k.trim().toLowerCase();
        const val = v.join('=').trim();
        if (key === 'domain' && val) cookie.domain = val.toLowerCase();
        else if (key === 'path' && val) cookie.path = val;
        else if (key === 'max-age' && /^-?\d+$/.test(val))
          cookie.expires = Date.now() + Number(val) * 1000;
        else if (key === 'expires') {
          const t = Date.parse(val);
          if (!Number.isNaN(t)) cookie.expires = t;
        } else if (key === 'secure') cookie.secure = true;
      }
      // Replace same name+domain+path
      const idx = this.cookies.findIndex(
        (c) => c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path,
      );
      if (cookie.expires !== null && cookie.expires <= Date.now()) {
        if (idx >= 0) this.cookies.splice(idx, 1);
        continue;
      }
      if (idx >= 0) this.cookies[idx] = cookie;
      else this.cookies.push(cookie);
    }
  }

  header(host) {
    const now = Date.now();
    return this.cookies
      .filter((c) => (!c.expires || c.expires > now) && domainMatch(host, c.domain) && pathMatch('/', c.path))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  has(name) {
    return this.cookies.some((c) => c.name === name && (!c.expires || c.expires > Date.now()));
  }

  get(name) {
    const c = this.cookies.find((c) => c.name === name && (!c.expires || c.expires > Date.now()));
    return c ? c.value : null;
  }
}

function readSetCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') {
    const list = res.headers.getSetCookie();
    if (list && list.length) return list;
  }
  const raw = res.headers.get('set-cookie');
  if (!raw) return [];
  // Split on commas that start a new cookie pair (avoids commas in Expires dates).
  return raw.split(/,(?=\s*[^;,=\s]+=)/).map((s) => s.trim()).filter(Boolean);
}

function domainMatch(host, domain) {
  if (!domain) return true;
  const d = domain.replace(/^\./, '').toLowerCase();
  const h = host.toLowerCase();
  return h === d || h.endsWith('.' + d);
}
function pathMatch(reqPath, cookiePath) {
  return reqPath.startsWith(cookiePath || '/');
}

// ---------------------------------------------------------------------------
// Low level fetch helpers
// ---------------------------------------------------------------------------
async function request(url, opts = {}, attempt = 0) {
  const { jar, method = 'GET', headers = {}, body, redirect = 'manual', timeout = 30000 } = opts;
  const h = new Headers(headers);
  h.set('user-agent', UA);
  h.set('accept-language', 'ja,en-US;q=0.8,en;q=0.6');
  if (!h.has('accept')) h.set('accept', 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8');
  if (jar) {
    const cookie = jar.header(new URL(url).host);
    if (cookie) h.set('cookie', cookie);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { method, headers: h, body, redirect, signal: ctrl.signal });
    if (jar) jar.setFromResponse(res, new URL(url).host);
    if ([502, 503, 504].includes(res.status) && attempt < 2) {
      clearTimeout(timer);
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      return request(url, opts, attempt + 1);
    }
    return res;
  } catch (e) {
    if (attempt < 2) {
      clearTimeout(timer);
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      return request(url, opts, attempt + 1);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function follow(url, { jar, headers = {}, max = 6, timeout = 30000 } = {}) {
  let current = url;
  for (let i = 0; i < max; i++) {
    const res = await request(current, { jar, headers, redirect: 'manual', timeout });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('too many redirects');
}

async function bodyText(res) {
  return await res.text();
}

// ---------------------------------------------------------------------------
// Login / register
// ---------------------------------------------------------------------------
export async function login(email, password, existingJar) {
  const jar = Jar.from(existingJar);
  const serviceURL = `${MAIN}/main/detail.php?id=2560732`;
  const loginUrl = `${ACCOUNTS}/login?serviceURL=${encodeURIComponent(serviceURL)}`;

  // Prime the SSO session so the POST is accepted.
  await request(loginUrl, { jar, redirect: 'manual' }).catch(() => {});

  const body = new URLSearchParams({ email, password, remember_me: 'on' });
  const res = await request(loginUrl, {
    jar,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
      origin: ACCOUNTS,
      referer: loginUrl,
    },
    body: body.toString(),
  });
  const text = await bodyText(res);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('login: invalid response');
  }
  if (data.error) throw new Error('login failed: ' + (data.message || JSON.stringify(data.errors || {})));
  if (!data.redirect_to) throw new Error('login: no redirect_to');

  const back = await follow(data.redirect_to, { jar, headers: { referer: loginUrl } });
  if (back.status !== 200) throw new Error('login: backURL status ' + back.status);
  if (!jar.has('user_id')) throw new Error('login: user_id cookie missing');
  return jar;
}

function randomString(len, alphabet = 'abcdefghijkmnpqrstuvwxyz23456789') {
  let s = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

async function mailtm(path, { method = 'GET', token, body } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/plain, */*',
    'accept-language': 'en-US,en;q=0.9',
    'user-agent': UA,
    origin: 'https://mail.tm',
    referer: 'https://mail.tm/',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let lastText = '';
  let lastStatus = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(MAILTM + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.ok) {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    }
    lastText = text;
    lastStatus = res.status;
    // 429 = throttled, 5xx = transient. Back off and retry.
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get('retry-after') || 0) * 1000;
      await new Promise((r) => setTimeout(r, retryAfter || 1200 * (attempt + 1)));
      continue;
    }
    break;
  }
  throw new Error(`mail.tm ${path} ${lastStatus}: ${lastText.slice(0, 160)}`);
}

// ---------------------------------------------------------------------------
// Disposable mailboxes
// mail.tm works well from Node but returns 403 from Cloudflare Workers.
// Guerrilla Mail works from both, so it is used as a fallback.
// ---------------------------------------------------------------------------
const GUERRILLA = 'https://api.guerrillamail.com/ajax.php';

async function guerrilla(params) {
  const q = new URLSearchParams(params).toString();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${GUERRILLA}?${q}`, {
      headers: { accept: 'application/json, text/plain, */*', 'user-agent': UA },
    });
    const text = await res.text();
    if (res.ok) {
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('guerrillamail: invalid json');
      }
    }
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw new Error('guerrillamail: request failed');
}

async function createMailtmMailbox(log) {
  const email = `ac${randomString(10)}@${MAIL_DOMAIN}`;
  const password = randomString(14);
  await mailtm('/accounts', { method: 'POST', body: { address: email, password } });
  const tokenRes = await mailtm('/token', { method: 'POST', body: { address: email, password } });
  log('register: mailbox mail.tm', email);
  return {
    email,
    provider: 'mail.tm',
    waitForLink: () => waitForVerifyLinkMailtm(tokenRes.token, email, log),
  };
}

export async function createGuerrillaMailbox(log = () => {}) {
  const session = await guerrilla({ f: 'get_email_address', lang: 'en' });
  let email = session.email_addr;
  try {
    const set = await guerrilla({ f: 'set_email_user', email_user: `ac${randomString(8)}`, sid_token: session.sid_token });
    if (set.email_addr) email = set.email_addr;
  } catch {}
  log('register: mailbox guerrillamail', email);
  return {
    email,
    provider: 'guerrillamail',
    waitForLink: () => waitForVerifyLinkGuerrilla(session.sid_token, log),
  };
}

function mailProvider() {
  try {
    if (typeof process !== 'undefined' && process.env && process.env.MAIL_PROVIDER) return process.env.MAIL_PROVIDER;
  } catch {}
  return 'auto';
}

async function createMailbox(log) {
  const provider = mailProvider();
  if (provider === 'guerrilla' || provider === 'guerrillamail') return await createGuerrillaMailbox(log);
  if (provider === 'mailtm' || provider === 'mail.tm') return await createMailtmMailbox(log);
  try {
    return await createMailtmMailbox(log);
  } catch (e) {
    log('register: mail.tm unavailable (' + e.message + '), using guerrillamail');
  }
  return await createGuerrillaMailbox(log);
}

/**
 * Register a brand new free AC account using a disposable mailbox.
 * Returns {email, password, jar}.
 */
export async function registerAccount({ log = () => {}, mailbox: providedMailbox = null } = {}) {
  const password = `Ac${randomString(8)}!x9`;
  const mailbox = providedMailbox || (await createMailbox(log));
  const email = mailbox.email;

  const jar = new Jar();
  const signupUrl = `${ACCOUNTS}/signup?serviceURL=${encodeURIComponent(`${MAIN}/main/detail.php?id=2560732`)}&lang=jp`;
  await request(signupUrl, { jar }).catch(() => {});
  const res = await request(signupUrl, {
    jar,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
      origin: ACCOUNTS,
      referer: signupUrl,
    },
    body: new URLSearchParams({ email }).toString(),
  });
  const signupText = await bodyText(res);
  let signup;
  try {
    signup = JSON.parse(signupText);
  } catch {
    throw new Error('signup: invalid response');
  }
  if (signup.error) throw new Error('signup failed: ' + (signup.message || JSON.stringify(signup.errors || {})));

  log('register: waiting for mail');
  const link = await mailbox.waitForLink();
  log('register: verify link');
  const verifyRes = await request(link, { jar, redirect: 'manual' });
  let verifyUrl = null;
  if (verifyRes.status >= 300 && verifyRes.status < 400) {
    verifyUrl = new URL(verifyRes.headers.get('location'), link).toString();
  } else {
    verifyUrl = link;
  }
  // The redirect target is the password setting page.
  const page = await request(verifyUrl, { jar });
  const pageHtml = await bodyText(page);
  if (!/passwordSettingForm/.test(pageHtml)) throw new Error('register: password page not found');

  const setRes = await request(verifyUrl, {
    jar,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
      origin: ACCOUNTS,
      referer: verifyUrl,
    },
    body: new URLSearchParams({ password, confirm_password: password }).toString(),
  });
  const setText = await bodyText(setRes);
  let setData;
  try {
    setData = JSON.parse(setText);
  } catch {
    throw new Error('register: invalid set-password response');
  }
  if (setData.error) throw new Error('register: set password failed');

  // backURL logs us into www.ac-illust.com and gives a usable session.
  if (setData.backURL) {
    const back = await follow(setData.backURL, { jar });
    if (back.status !== 200) throw new Error('register: backURL status ' + back.status);
  }
  if (!jar.has('user_id')) {
    // Fallback to a normal login.
    return { email, password, jar: await login(email, password, jar) };
  }
  return { email, password, jar };
}

function extractVerifyLink(html) {
  const links = [...html.matchAll(/https?:\/\/[^\s"'<>\\)\]]+/g)].map((m) => m[0].replace(/&amp;/g, '&'));
  // Prefer the "本登録する" anchor (works with SendGrid click tracking).
  const anchors = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const a of anchors) {
    const label = a[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (label.includes('本登録')) return a[1].replace(/&amp;/g, '&');
  }
  const sg = links.find((u) => u.includes('sendgrid.net') && u.includes('/ls/click'));
  if (sg) return sg;
  const direct = links.find((u) => /accounts\.ac-illust\.com.*(token|password)/.test(u));
  return direct || null;
}

async function waitForVerifyLinkMailtm(token, email, log) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    let list = null;
    try {
      list = await mailtm('/messages?page=1', { token });
    } catch (e) {
      log('register: mailbox busy, retry');
    }
    const msgs = (list && list['hydra:member']) || [];
    const msg = msgs.find((m) => (m.to || []).some((t) => t.address === email));
    if (msg) {
      let full;
      try {
        full = await mailtm('/messages/' + msg.id, { token });
      } catch (e) {
        log('register: mail fetch failed, retry');
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }
      const html = (full.html || []).join('\n') + '\n' + (full.text || '');
      const link = extractVerifyLink(html);
      if (link) return link;
    }
    log('register: mail not yet, retry');
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('register: verification mail timeout');
}

async function waitForVerifyLinkGuerrilla(sid, log) {
  const deadline = Date.now() + 120000;
  const seen = new Set();
  while (Date.now() < deadline) {
    let list = [];
    try {
      const res = await guerrilla({ f: 'check_email', seq: 0, sid_token: sid });
      list = res.list || [];
    } catch (e) {
      log('register: mailbox busy, retry');
    }
    for (const msg of list) {
      if (seen.has(msg.mail_id)) continue;
      seen.add(msg.mail_id);
      let full;
      try {
        full = await guerrilla({ f: 'fetch_email', email_id: msg.mail_id, sid_token: sid });
      } catch {
        continue;
      }
      const link = extractVerifyLink(String(full.mail_body || ''));
      if (link) return link;
    }
    log('register: mail not yet, retry');
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('register: verification mail timeout');
}

// ---------------------------------------------------------------------------
// Search (guest, so the 4 searches/day free-member limit is not consumed)
// ---------------------------------------------------------------------------
export async function search(keyword, page = 1) {
  const url =
    `${MAIN}/main/search_result.php?word=${encodeURIComponent(keyword)}&format=vector` +
    (page > 1 ? `&page=${page}` : '');
  const res = await request(url, { redirect: 'follow' });
  const html = await bodyText(res);
  const items = extractSchemaItems(html);
  const totalMatch = html.match(/全\s*([\d,]+)\s*件/);
  return {
    items,
    total: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null,
    page,
    perPage: 20,
  };
}

function extractSchemaItems(html) {
  const marker = '[{"@context":"https://schema.org/"';
  const start = html.indexOf(marker);
  if (start < 0) return [];
  let depth = 0;
  let end = start;
  for (; end < html.length; end++) {
    const ch = html[end];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) break;
    }
  }
  let arr;
  try {
    arr = JSON.parse(html.slice(start, end + 1));
  } catch {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const m = String(raw.acquireLicensePage || '').match(/[?&]id=(\d+)/);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: raw.name || '',
      thumb: raw.contentUrl || '',
      creator: raw.creator && raw.creator.name ? raw.creator.name : '',
      tags: raw.caption || '',
      detailUrl: raw.acquireLicensePage,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vector availability + signed download URL
// ---------------------------------------------------------------------------
export async function getVectorInfo(id, jar) {
  const detailUrl = `${MAIN}/main/detail.php?id=${id}`;
  const res = await request(detailUrl, { jar, headers: { referer: MAIN + '/' } });
  const html = await bodyText(res);
  if (res.status !== 200 || !/detail_type|dl\.php/.test(html)) {
    return null;
  }
  const found = {};
  // Plain links (jpg/png) and percent-encoded vector links (ai/eps).
  const patterns = [
    /dl\.php\?qu_d=(\d+)&qu_n=(\d+)&qu_t=(ai|eps)/g,
    /dl\.php%3Fqu_d%3D(\d+)%26qu_n%3D(\d+)%26qu_t%3D(ai|eps)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html))) {
      found[m[3]] = { qu_d: m[1], qu_n: m[2], type: m[3] };
    }
  }
  if (!found.ai && !found.eps) return null;
  return { ai: found.ai || null, eps: found.eps || null, detailUrl };
}

/**
 * Ask AC for the signed CloudFront URL.
 * Returns {url, type, expires} | {limit:true} | {missing:true} | {error:string}
 */
export async function getDownloadUrl(info, jar, preferred) {
  const type = preferred && info[preferred] ? preferred : info.ai ? 'ai' : 'eps';
  const v = info[type];
  if (!v) return { missing: true };
  const url = `${MAIN}/main/dl.php?qu_d=${v.qu_d}&qu_n=${v.qu_n}&qu_t=${v.type}`;
  const res = await request(url, {
    jar,
    headers: { referer: `${MAIN}/main/detail.php?id=${v.qu_n}` },
  });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc && loc.includes(CDN_HOST)) {
      let expires = 0;
      try {
        expires = Number(new URL(loc).searchParams.get('Expires') || 0) * 1000;
      } catch {}
      return { url: loc, type, expires };
    }
    return { error: 'unexpected redirect: ' + loc };
  }
  const text = await bodyText(res);
  if (text.includes('上限を超えて')) return { limit: true };
  if (text.includes('非公開')) return { missing: true };
  return { error: 'download failed: ' + text.slice(0, 120) };
}

export { MAIN, ACCOUNTS, CDN_HOST };
