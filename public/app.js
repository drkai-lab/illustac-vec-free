const state = {
  key: localStorage.getItem('ac_key') || '',
  q: '',
  page: 1,
  items: [],
  total: null,
  perPage: 20,
  meta: {},
  busy: false,
  installEvent: null,
  warming: false,
  warmTries: 0,
};

const $ = (sel) => document.querySelector(sel);
const el = {
  pin: $('#pin'),
  pinForm: $('#pin-form'),
  pinInput: $('#pin-input'),
  pinError: $('#pin-error'),
  form: $('#search-form'),
  q: $('#q'),
  tags: $('#tags'),
  status: $('#status-line'),
  results: $('#results'),
  empty: $('#empty'),
  pager: $('#pager'),
  prev: $('#prev'),
  next: $('#next'),
  pageLabel: $('#page-label'),
  pool: $('#pool'),
  toast: $('#toast'),
  install: $('#install'),
  tpl: $('#card-tpl'),
};

function toast(msg, isError = false) {
  el.toast.textContent = msg;
  el.toast.classList.toggle('error', isError);
  el.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.toast.classList.remove('show'), 3200);
}

async function api(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (state.key) headers.set('x-access-key', state.key);
  if (opts.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    showPin(true);
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showPin(show) {
  el.pin.classList.toggle('hidden', !show);
  if (show) setTimeout(() => el.pinInput.focus(), 50);
}

el.pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = el.pinInput.value.trim();
  if (!v) return;
  state.key = v;
  try {
    await api('/api/status');
    localStorage.setItem('ac_key', v);
    el.pinError.textContent = '';
    showPin(false);
    init();
  } catch (err) {
    el.pinError.textContent = 'キーが違います';
  }
});

function setStatus(html, spinner = false) {
  el.status.innerHTML = '';
  if (spinner) {
    const s = document.createElement('span');
    s.className = 'spinner';
    el.status.appendChild(s);
  }
  const span = document.createElement('span');
  span.innerHTML = html;
  el.status.appendChild(span);
}

function badgeFor(id, m) {
  if (m === undefined) return { text: 'AI/EPS', cls: 'checking' };
  if (!m) return { text: 'ベクターなし', cls: 'none' };
  if (m.ai && m.eps) return { text: 'AI + EPS', cls: '' };
  if (m.eps) return { text: 'EPS', cls: 'eps' };
  return { text: 'AI', cls: '' };
}

function render() {
  el.results.innerHTML = '';
  el.empty.classList.toggle('hidden', state.items.length > 0);
  const frag = document.createDocumentFragment();

  for (const item of state.items) {
    const node = el.tpl.content.firstElementChild.cloneNode(true);
    node.dataset.id = item.id;
    const a = node.querySelector('.thumb');
    a.href = item.detailUrl;
    const img = node.querySelector('img');
    img.src = item.thumb;
    img.alt = item.title;
    node.querySelector('.meta h2').textContent = item.title;
    node.querySelector('.creator').textContent = item.creator ? `by ${item.creator}` : '';
    node.querySelector('.src').href = item.detailUrl;
    const badge = node.querySelector('.badge');
    const b = badgeFor(item.id, state.meta[item.id]);
    badge.textContent = b.text;
    badge.className = 'badge ' + b.cls;
    if (b.cls === 'none') node.querySelector('.dl').disabled = true;
    node.querySelector('.dl').addEventListener('click', () => downloadOne(item.id, node, false));
    frag.appendChild(node);
  }
  el.results.appendChild(frag);

  const pages = state.total ? Math.max(1, Math.ceil(state.total / (state.perPage || 20))) : null;
  el.pageLabel.textContent = pages ? `${state.page} / ${pages}` : String(state.page);
  el.pager.classList.toggle('hidden', state.items.length === 0);
  el.prev.disabled = state.page <= 1;
  el.next.disabled = pages ? state.page >= pages : state.items.length < (state.perPage || 20);
}

async function loadMeta() {
  const ids = state.items
    .map((i) => i.id)
    .filter((id) => state.meta[id] === undefined);
  for (let i = 0; i < ids.length; i += 24) {
    const chunk = ids.slice(i, i + 24);
    try {
      const res = await api('/api/meta?ids=' + chunk.join(','));
      Object.assign(state.meta, res.items || {});
      updateBadges();
    } catch (e) {
      // If the pool is empty meta fails; badges just stay unknown.
    }
  }
}

function updateBadges() {
  for (const node of el.results.children) {
    const id = node.dataset.id;
    if (state.meta[id] === undefined) continue;
    const badge = node.querySelector('.badge');
    const b = badgeFor(id, state.meta[id]);
    badge.textContent = b.text;
    badge.className = 'badge ' + b.cls;
    const dl = node.querySelector('.dl');
    if (b.cls === 'none') dl.disabled = true;
  }
}

async function doSearch(q, page = 1) {
  if (state.busy) return;
  state.busy = true;
  state.q = q;
  state.page = page;
  state.meta = {};
  setStatus('検索中…', true);
  try {
    const res = await api(`/api/search?q=${encodeURIComponent(q)}&page=${page}`);
    state.items = res.items || [];
    state.total = res.total;
    state.perPage = res.perPage || 20;
    render();
    setStatus(
      state.items.length
        ? `「${escapeHtml(q)}」のベクター素材 ${state.total ? `<b>${state.total}</b> 件` : ''}`
        : `「${escapeHtml(q)}」に一致するベクター素材が見つかりませんでした`,
    );
    history.replaceState(null, '', `?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`);
    if (state.items.length) loadMeta();
  } catch (e) {
    setStatus('検索に失敗しました: ' + escapeHtml(e.message));
    toast(e.message, true);
  } finally {
    state.busy = false;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function triggerDownload(url, id, type) {
  const a = document.createElement('a');
  a.href = url;
  a.download = `illustac-${id}.${type || 'ai'}`;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 2000);
}

async function downloadOne(id, node, silent = false) {
  const btn = node.querySelector('.dl');
  if (btn.disabled && btn.dataset.locked === '1') return false;
  const meta = state.meta[id];
  const type = meta && !meta.ai && meta.eps ? 'eps' : '';
  btn.dataset.locked = '1';
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '取得中…';
  try {
    const res = await api(`/api/download?id=${id}${type ? `&type=${type}` : ''}`);
    triggerDownload(res.url, id, res.type);
    btn.textContent = '保存しました';
    btn.classList.add('done');
    if (!silent) toast(`${res.type.toUpperCase()} を保存しました${res.cached ? '（キャッシュ）' : ''}`, false);
    return true;
  } catch (e) {
    btn.disabled = false;
    btn.textContent = old;
    btn.dataset.locked = '0';
    if (e.message.includes('no_vector')) {
      const badge = node.querySelector('.badge');
      badge.textContent = 'ベクターなし';
      badge.className = 'badge none';
      if (!silent) toast('この素材にはAI/EPSがありません', true);
    } else if (!silent) {
      toast('取得できませんでした: ' + e.message, true);
    }
    return false;
  } finally {
    refreshStatus();
  }
}

async function downloadPage() {
  if (state.busy) return;
  const nodes = [...el.results.children];
  if (!nodes.length) return;
  if (!confirm(`${nodes.length} 件を順番に保存します。アカウントが自動で追加されるため時間がかかります。開始しますか？`)) return;
  state.busy = true;
  let ok = 0;
  let fail = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.querySelector('.dl').classList.contains('done')) {
      ok++;
      continue;
    }
    setStatus(`まとめて保存中… ${i + 1} / ${nodes.length}（成功 ${ok}）`, true);
    const res = await downloadOne(node.dataset.id, node, true);
    if (res) ok++;
    else fail++;
    await new Promise((r) => setTimeout(r, 1200));
  }
  setStatus(`まとめて保存完了: 成功 ${ok} 件 / 失敗 ${fail} 件`);
  state.busy = false;
  refreshStatus();
}

async function refreshStatus() {
  try {
    const res = await api('/api/status');
    const p = res.pool || {};
    const items = [];
    items.push(`<span class="pill">本日 ${p.day || ''}</span>`);
    items.push(`<span class="pill">アカウント ${p.available ?? 0} / ${p.total ?? 0} 利用可能</span>`);
    items.push(`<span class="pill">自動追加 ${res.autoRegister ? 'ON' : 'OFF'}</span>`);
    if (state.items.length) {
      items.push(`<button class="ghost" id="batch">このページをまとめて保存</button>`);
    }
    el.pool.innerHTML = items.join('');
    if (p.available < 2 && res.autoRegister && !state.warming && state.warmTries < 5) {
      state.warmTries++;
      state.warming = true;
      api('/api/warm', { method: 'POST' }).finally(() => {
        state.warming = false;
        setTimeout(refreshStatus, 800);
      });
    }
    const b = $('#batch');
    if (b) b.addEventListener('click', downloadPage);
  } catch (e) {
    el.pool.textContent = 'ステータスを取得できません';
  }
}

el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = el.q.value.trim();
  if (q) doSearch(q, 1);
});
el.tags.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-q]');
  if (!btn) return;
  el.q.value = btn.dataset.q;
  doSearch(btn.dataset.q, 1);
});
el.prev.addEventListener('click', () => state.page > 1 && doSearch(state.q, state.page - 1));
el.next.addEventListener('click', () => doSearch(state.q, state.page + 1));

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.installEvent = e;
  el.install.classList.remove('hidden');
});
el.install.addEventListener('click', async () => {
  if (!state.installEvent) return;
  state.installEvent.prompt();
  await state.installEvent.userChoice;
  state.installEvent = null;
  el.install.classList.add('hidden');
});
window.addEventListener('appinstalled', () => el.install.classList.add('hidden'));

async function init() {
  try {
    const health = await api('/api/health');
    if (health.authRequired && !state.key) {
      showPin(true);
      return;
    }
  } catch (e) {
    // continue; status call will show the problem
  }
  await refreshStatus();
  const params = new URLSearchParams(location.search);
  const q = params.get('q');
  const page = Math.max(1, Number(params.get('page')) || 1);
  if (q) {
    el.q.value = q;
    doSearch(q, page);
  } else {
    setStatus('キーワードを入力するか、下のタグから検索してください。');
  }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

init();
