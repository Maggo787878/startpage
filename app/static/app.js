'use strict';
/* Startpage – Frontend (ohne Build-Schritt) */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON_CDN = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';
const SEARCH_ENGINES = [
  ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
  ['Google', 'https://www.google.com/search?q=%s'],
  ['Bing', 'https://www.bing.com/search?q=%s'],
  ['Ecosia', 'https://www.ecosia.org/search?q=%s'],
  ['Startpage', 'https://www.startpage.com/do/search?q=%s'],
];

const TABS = ['admin', 'selfhosted', 'fav', 'all'];
const state = { user: null, data: null, editing: false, status: {}, tab: (() => { try { return localStorage.getItem('sp-tab') || ''; } catch (e) { return ''; } })() };

/* ---------------------------------------------------------------- API */
async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Nicht angemeldet'); }
  let data = null;
  try { data = await r.json(); } catch (e) { /* leer */ }
  if (!r.ok) throw new Error((data && (typeof data.detail === 'string' ? data.detail : data.detail?.[0]?.msg)) || `Fehler ${r.status}`);
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('err', err); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600);
}
const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

/* ---------------------------------------------------------------- Icons */
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function letterHTML(title) {
  const h = hue(title);
  const ch = (String(title).trim()[0] || '?').toUpperCase();
  return `<div class="letter" style="background:linear-gradient(135deg,hsl(${h} 80% 62%),hsl(${(h + 35) % 360} 75% 48%))">${esc(ch)}</div>`;
}
const isEmoji = s => s && [...s].length <= 3 && /\p{Extended_Pictographic}/u.test(s);

function iconSources(icon, url) {
  const list = [];
  icon = (icon || '').trim();
  if (icon && !isEmoji(icon)) {
    if (/^(https?:|data:|\/)/i.test(icon)) list.push(icon);
    else {
      const name = icon.toLowerCase().replace(/\s+/g, '-');
      const m = name.match(/^(.+)\.(svg|png|webp)$/);
      if (m) list.push(`${ICON_CDN}/${m[2]}/${m[1]}.${m[2]}`);
      else list.push(`${ICON_CDN}/png/${name}.png`, `${ICON_CDN}/svg/${name}.svg`);
    }
  }
  if (url && /^https?:/i.test(url)) list.push('/api/icon?url=' + encodeURIComponent(url));
  return list;
}
function iconHTML(icon, url, title) {
  if (isEmoji(icon)) return `<span class="emoji">${esc(icon)}</span>`;
  const src = iconSources(icon, url);
  if (!src.length) return letterHTML(title);
  return `<img src="${esc(src[0])}" data-fb="${esc(JSON.stringify(src.slice(1)))}" data-title="${esc(title)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
}
// Fallback-Kette: nächste Quelle, zuletzt Buchstabe
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.fb) return;
  const fb = JSON.parse(img.dataset.fb);
  if (fb.length) { img.dataset.fb = JSON.stringify(fb.slice(1)); img.src = fb[0]; }
  else img.outerHTML = letterHTML(img.dataset.title || '?');
}, true);

function host(url) { try { const u = new URL(url); return u.host; } catch (e) { return url; } }

/* ---------------------------------------------------------------- Theme */
const THEME_ICON = { auto: 'i-auto', light: 'i-sun', dark: 'i-moon' };
const THEME_NAME = { auto: 'Automatisch', light: 'Hell', dark: 'Dunkel' };
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('sp-theme', t); } catch (e) { /* egal */ }
  $('#btn-theme use').setAttribute('href', '#' + THEME_ICON[t]);
  $('#btn-theme').title = 'Erscheinungsbild: ' + THEME_NAME[t];
}
function applyWallpaper(url) {
  document.body.classList.toggle('has-wallpaper', !!url);
  $('.wallpaper').style.backgroundImage = url ? `url("${url.replace(/"/g, '%22')}")` : '';
}
$('#btn-theme').addEventListener('click', safe(async () => {
  const order = ['auto', 'light', 'dark'];
  const next = order[(order.indexOf(state.user.theme) + 1) % 3];
  state.user.theme = next; applyTheme(next); toast('Erscheinungsbild: ' + THEME_NAME[next]);
  await api('PUT', '/api/me', { theme: next });
}));

/* ---------------------------------------------------------------- Login */
function showLogin() {
  $('#app-view').hidden = true; $('#login-view').hidden = false; closeModal();
  setTimeout(() => $('#login-form [name=username]').focus(), 50);
}
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, err = $('#login-error');
  err.textContent = '';
  try {
    await api('POST', '/api/login', { username: f.username.value, password: f.password.value });
    f.reset(); await boot();
  } catch (ex) { err.textContent = ex.message; f.password.select(); }
});

/* ---------------------------------------------------------------- Uhr */
function tick() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
  $('#date').textContent = d.toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long' });
  const h = d.getHours();
  const g = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 14 ? 'Mahlzeit' : h < 18 ? 'Guten Tag' : h < 22 ? 'Guten Abend' : 'Gute Nacht';
  if (state.user) $('#greeting').textContent = `${g}, ${state.user.display_name || state.user.username}`;
}
setInterval(tick, 1000);

/* ---------------------------------------------------------------- Laden & Rendern */
async function boot() {
  let me;
  try { me = await api('GET', '/api/me'); } catch (e) { return; }
  state.user = me;
  applyTheme(me.theme); applyWallpaper(me.wallpaper); applyAppearance(me.appearance || {});
  document.body.classList.toggle('is-admin', !!me.is_admin);
  $('#login-view').hidden = true; $('#app-view').hidden = false;
  $('#btn-user').textContent = (me.display_name || me.username)[0].toUpperCase();
  $('#menu-name').textContent = me.display_name || me.username;
  $('#menu-role').textContent = (me.is_admin ? 'Administrator · ' : '') + '@' + me.username;
  restoreCollapsed();
  tick();
  await load();
}

async function load() {
  const d = await api('GET', '/api/dashboard');
  state.data = d; state.status = d.status || {}; state.user = d.user;
  render();
}

function render() {
  const d = state.data;
  $('#sec-admin').hidden = !d.admin;
  if (d.admin) renderTiles('admin', d.admin);
  renderTiles('selfhosted', d.selfhosted);
  renderCategories(d.categories);
  renderTabs();
  renderFrequent(d.frequent || []);
  applySearch();
  refreshMonitor();
}

/* ---------------------------------------------------------------- Tabs */
const TAB_NAME = { admin: 'Administration', selfhosted: 'Selbst gehostet', fav: 'Favoriten', all: 'Alle' };
function availableTabs() { return TABS.filter(t => t !== 'admin' || state.data?.admin); }
function renderTabs() {
  const d = state.data, tabs = availableTabs();
  if (!tabs.includes(state.tab)) state.tab = 'fav';   // Standard: Favoriten
  const count = { admin: d.admin?.length || 0, selfhosted: d.selfhosted.length, fav: d.categories.reduce((n, c) => n + c.links.length, 0) };
  const nav = $('#main-tabs');
  nav.innerHTML = tabs.map(t =>
    `<button type="button" data-tab="${t}" class="${t === state.tab ? 'on' : ''}">${TAB_NAME[t]}${count[t] ? ` <span class="n">${count[t]}</span>` : ''}</button>`).join('');
}
$('#main-tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  state.tab = b.dataset.tab;
  try { localStorage.setItem('sp-tab', state.tab); } catch (err) { /* egal */ }
  $$('#main-tabs button').forEach(x => x.classList.toggle('on', x === b));
  applySearch();
  window.scrollTo({ top: 0 });
});
function applyTab(searching) {
  const single = state.tab !== 'all' && !searching;
  document.body.classList.toggle('tab-single', single);
  document.body.classList.toggle('searching', searching);
  $$('.panel').forEach(p => p.classList.toggle('tab-hidden', single && p.dataset.section !== state.tab));
}

/* ---------------------------------------------------------------- Häufig genutzt */
function renderFrequent(list) {
  const box = $('#frequent');
  box.hidden = !list.length;
  $('#frequent-list').innerHTML = list.map(l => `
    <a class="fq" href="${esc(l.url)}" ${l.new_tab ? 'target="_blank" rel="noopener"' : ''} data-id="${l.id}" title="${esc(l.title + ' · ' + l.url)}">
      <span class="fq-icon">${iconHTML(l.icon, l.url, l.title)}</span>
      <span class="fq-title">${esc(l.title)}</span>
    </a>`).join('');
}
function trackClick(id) {
  if (!id) return;
  try { fetch(`/api/links/${id}/click`, { method: 'POST', keepalive: true, credentials: 'same-origin' }); } catch (e) { /* egal */ }
}
function onLinkClick(e) {
  if (state.editing || e.target.closest('.edit-tools')) return;
  const a = e.target.closest('a.tile, a.row, a.fq');
  if (a) trackClick(+a.dataset.id);
}
document.addEventListener('click', onLinkClick);
document.addEventListener('auxclick', e => { if (e.button === 1) onLinkClick(e); });
document.addEventListener('visibilitychange', safe(async () => {
  if (document.hidden || !state.user || state.editing || !$('#modal').hidden) return;
  renderFrequent(await api('GET', '/api/frequent'));
  refreshMonitor();
}));
$('#freq-reset').addEventListener('click', safe(async () => {
  if (!confirm('Zähler für „Häufig genutzt“ zurücksetzen?')) return;
  await api('DELETE', '/api/frequent'); renderFrequent([]); toast('Zurückgesetzt');
}));

function editTools() {
  return `<div class="edit-tools"><button data-act="edit" title="Bearbeiten"><svg class="i"><use href="#i-edit"/></svg></button>` +
    `<button data-act="del" class="del" title="Löschen"><svg class="i"><use href="#i-trash"/></svg></button></div>`;
}

function statusClass(l) {
  if (!l.check_status) return null;
  const s = state.status[l.id];
  return !s ? '' : s.online ? 'on' : 'off';
}
function statusTitle(l) {
  const s = state.status[l.id];
  if (!s) return 'Status wird geprüft …';
  return s.online ? `Online · ${s.ms} ms · HTTP ${s.code}` : `Offline${s.error ? ' · ' + s.error : ''}`;
}

function renderTiles(section, links) {
  const box = $(`[data-container="${section}"]`);
  const canEdit = section !== 'admin' && section !== 'selfhosted' ? true : !!state.user.is_admin;
  $(`#sec-${section} .count`).textContent = links.length || '';
  if (!links.length) {
    box.innerHTML = `<div class="empty">${canEdit ? 'Noch keine Einträge – im Bearbeitungsmodus mit <b>+ Link</b> hinzufügen.' : 'Noch keine Einträge.'}</div>`;
    return;
  }
  box.innerHTML = links.map(l => {
    const sc = statusClass(l);
    return `<a class="tile" href="${esc(l.url)}" ${l.new_tab ? 'target="_blank" rel="noopener"' : ''} data-id="${l.id}" data-kind="tile"
      data-search="${esc((l.title + ' ' + l.url + ' ' + l.description).toLowerCase())}" title="${esc(l.description || l.url)}">
      ${sc !== null ? `<span class="status-dot ${sc}" data-status="${l.id}" title="${esc(statusTitle(l))}"></span>` : ''}
      ${canEdit ? editTools() : ''}
      <div class="tile-icon">${iconHTML(l.icon, l.url, l.title)}</div>
      <div class="tile-title">${esc(l.title)}</div>
      <div class="tile-sub">${esc(l.description || host(l.url))}</div>
    </a>`;
  }).join('');
}

function renderCategories(cats) {
  const box = $('#categories');
  const total = cats.reduce((n, c) => n + c.links.length, 0);
  $('#sec-fav .count').textContent = total || '';
  if (!cats.length) {
    box.innerHTML = `<div class="empty">Lege mit <b>+ Kategorie</b> deine erste Favoriten-Gruppe an (z.&nbsp;B. „Arbeit“, „News“, „Tools“) –
      oder importiere deine Browser-Lesezeichen über das Konto-Menü.</div>`;
    return;
  }
  box.innerHTML = cats.map(c => `
    <div class="cat" data-cid="${c.id}" data-kind="cat">
      <div class="cat-head">
        <span class="cat-ic">${c.icon ? (isEmoji(c.icon) ? esc(c.icon) : iconHTML(c.icon, '', c.name)) : '<svg class="i"><use href="#i-folder"/></svg>'}</span>
        <h3>${esc(c.name)}</h3><span class="n">${c.links.length || ''}</span>
        ${editTools()}
      </div>
      <div class="cat-links" data-cat="${c.id}">
        ${c.links.map(l => `
          <a class="row" href="${esc(l.url)}" ${l.new_tab ? 'target="_blank" rel="noopener"' : ''} data-id="${l.id}" data-kind="row"
             data-search="${esc((l.title + ' ' + l.url + ' ' + l.description + ' ' + c.name).toLowerCase())}" title="${esc(l.url)}">
            <span class="row-icon">${iconHTML(l.icon, l.url, l.title)}</span>
            <span class="row-text"><span class="row-title">${esc(l.title)}</span><span class="row-sub">${esc(l.description || host(l.url))}</span></span>
            ${editTools()}
          </a>`).join('') || '<div class="empty-row">Leer</div>'}
      </div>
      <button class="cat-add" data-add-link="${c.id}"><svg class="i"><use href="#i-plus"/></svg>Link hinzufügen</button>
    </div>`).join('');
}

function updateStatusDots() {
  $$('[data-status]').forEach(el => {
    const l = findLink(+el.dataset.status);
    if (!l) return;
    el.className = 'status-dot ' + (statusClass(l) || '');
    el.title = statusTitle(l);
  });
}
setInterval(safe(async () => {
  if (!state.user || document.hidden) return;
  state.status = await api('GET', '/api/status');
  updateStatusDots();
}), 30000);

function findLink(id) {
  const d = state.data; if (!d) return null;
  for (const l of [...(d.admin || []), ...d.selfhosted]) if (l.id === id) return l;
  for (const c of d.categories) for (const l of c.links) if (l.id === id) return l;
  return null;
}
const findCat = id => state.data.categories.find(c => c.id === id);

/* ---------------------------------------------------------------- Einklappen */
// Pro Bereich einstellbar: 'open' = immer geöffnet, 'collapsed' = immer zugeklappt, 'remember' = letzter Zustand
function sectionMode(sec) { return (state.user?.appearance?.sections || {})[sec] || 'remember'; }
function restoreCollapsed() {
  let s = {}; try { s = JSON.parse(localStorage.getItem('sp-collapsed') || '{}'); } catch (e) { /* egal */ }
  $$('.panel').forEach(p => {
    const mode = sectionMode(p.dataset.section);
    // Im Tab-Modus (ein Bereich sichtbar) wird nie eingeklappt
    p.classList.toggle('collapsed', state.tab === 'all' && (mode === 'collapsed' || (mode === 'remember' && !!s[p.dataset.section])));
  });
}
// Klick auf den ganzen Balken klappt auf/zu (außer auf Schaltflächen wie „+ Link“)
$$('.panel-head').forEach(h => h.addEventListener('click', e => {
  if (e.target.closest('button:not(.collapse), a, input') || state.tab !== 'all') return;
  const p = h.closest('.panel'); p.classList.toggle('collapsed');
  const s = {}; $$('.panel').forEach(x => (s[x.dataset.section] = x.classList.contains('collapsed')));
  try { localStorage.setItem('sp-collapsed', JSON.stringify(s)); } catch (e) { /* egal */ }
}));

/* ---------------------------------------------------------------- Monitoring */
const fmtBytes = b => {
  const gb = b / 1073741824;
  if (gb >= 1024) return (gb / 1024).toLocaleString('de-AT', { maximumFractionDigits: 1 }) + ' TB';
  return gb.toLocaleString('de-AT', { maximumFractionDigits: gb >= 100 ? 0 : 1 }) + ' GB';
};
const pct = (a, b) => (b > 0 ? Math.min(100, Math.max(0, (a / b) * 100)) : 0);
const barCls = p => (p >= 90 ? 'crit' : p >= 75 ? 'warn' : '');
function bar(label, right, p) {
  return `<div class="bar-row"><div class="bar-label"><span>${label}</span><span>${right}</span></div>
    <div class="bar"><i class="${barCls(p)}" style="width:${p.toFixed(1)}%"></i></div></div>`;
}
function uptimeText(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  return d ? `${d} d ${h} h` : `${h} h ${Math.floor((s % 3600) / 60)} min`;
}
function renderMonitor(m) {
  const box = $('#monitor'), body = $('#monitor-body'), chip = $('#mon-chip');
  const sv = m.services, pv = m.pve;
  if (!sv.total && !pv) { box.hidden = true; return; }
  box.hidden = false;
  let problems = sv.offline.length;
  const cards = [];

  if (sv.total) {
    const allOk = !sv.offline.length;
    cards.push(`<div class="mon-card"><h3><span class="mon-dot ${allOk ? '' : 'off'}"></span>Dienste<span class="sub">Selbst gehostet</span></h3>
      <div class="mon-big">${sv.online}<small> / ${sv.total} online</small></div>
      ${sv.offline.length ? `<div class="mon-list">${sv.offline.map(n => `<span class="mon-tag bad">${esc(n)}</span>`).join('')}</div>`
        : `<div class="mon-msg">${sv.checked < sv.total ? 'Prüfung läuft …' : 'Alle Dienste sind erreichbar.'}</div>`}</div>`);
  }

  if (pv) {
    if (!pv.ok) {
      problems++;
      cards.push(`<div class="mon-card"><h3><span class="mon-dot off"></span>Proxmox</h3>
        <div class="mon-msg">Keine Verbindung: ${esc(pv.error || 'unbekannter Fehler')}</div></div>`);
    } else {
      for (const n of pv.nodes) {
        if (!n.online) problems++;
        const cpu = n.cpu * 100;
        cards.push(`<div class="mon-card"><h3><span class="mon-dot ${n.online ? '' : 'off'}"></span>${esc(n.name)}<span class="sub">${n.online ? 'läuft seit ' + uptimeText(n.uptime) : 'offline'}</span></h3>
          ${bar('CPU', `<b>${cpu.toFixed(0)} %</b> · ${n.maxcpu} Kerne`, cpu)}
          ${bar('RAM', `<b>${fmtBytes(n.mem)}</b> / ${fmtBytes(n.maxmem)} · frei ${fmtBytes(n.maxmem - n.mem)}`, pct(n.mem, n.maxmem))}
          ${bar('Festplatte', `<b>${fmtBytes(n.disk)}</b> / ${fmtBytes(n.maxdisk)} · frei ${fmtBytes(n.maxdisk - n.disk)}`, pct(n.disk, n.maxdisk))}</div>`);
      }
      const run = pv.guests.filter(g => g.running), stopped = pv.guests.filter(g => !g.running);
      cards.push(`<div class="mon-card"><h3><span class="mon-dot"></span>VMs &amp; Container<span class="sub">Proxmox</span></h3>
        <div class="mon-big">${run.length}<small> von ${pv.guests.length} laufen</small></div>
        ${stopped.length ? `<div class="mon-msg">Gestoppt:</div><div class="mon-list">${stopped.map(g => `<span class="mon-tag">${esc(g.name)}</span>`).join('')}</div>`
          : '<div class="mon-msg">Alle laufen.</div>'}</div>`);
      if (pv.storage.length) {
        cards.push(`<div class="mon-card"><h3>Speicher<span class="sub">Proxmox-Storages</span></h3>
          ${pv.storage.map(s => bar(esc(s.name) + (pv.nodes.length > 1 && !s.shared ? ` <small>(${esc(s.node)})</small>` : ''),
            `<b>${fmtBytes(s.disk)}</b> / ${fmtBytes(s.maxdisk)} · frei ${fmtBytes(s.maxdisk - s.disk)}`, pct(s.disk, s.maxdisk))).join('')}</div>`);
      }
    }
  }

  chip.className = 'mon-chip ' + (problems ? 'bad' : 'ok');
  chip.textContent = problems ? `${problems} ${problems === 1 ? 'Problem' : 'Probleme'}` : 'Alles läuft';
  body.innerHTML = cards.join('');
}
async function refreshMonitor() {
  if (!state.user || document.hidden || $('#app-view').hidden) return;
  try { renderMonitor(await api('GET', '/api/monitor')); } catch (e) { /* nächste Runde */ }
}
setInterval(refreshMonitor, 10000);
$('#monitor-head').addEventListener('click', () => {
  const m = $('#monitor'); m.classList.toggle('collapsed');
  try { localStorage.setItem('sp-mon-collapsed', m.classList.contains('collapsed') ? '1' : ''); } catch (e) { /* egal */ }
});
try { $('#monitor').classList.toggle('collapsed', !!localStorage.getItem('sp-mon-collapsed')); } catch (e) { /* egal */ }

/* ---------------------------------------------------------------- Suche */
const searchEl = $('#search');
function applySearch() {
  const q = searchEl.value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  let any = false;
  applyTab(!!words.length);
  $$('.tile, .row').forEach(el => {
    const hit = !words.length || words.every(w => el.dataset.search.includes(w));
    el.classList.toggle('hide-search', !hit);
    el.classList.remove('first-hit');
    if (hit) any = true;
  });
  $$('.cat').forEach(c => c.classList.toggle('hide-search', !!words.length && !$('.row:not(.hide-search)', c)));
  $$('.panel').forEach(p => {
    if (p.id === 'sec-admin' && !state.data?.admin) return;
    p.classList.toggle('hide-search', !!words.length && !$('.tile:not(.hide-search), .row:not(.hide-search)', p));
  });
  $$('.empty, .empty-row').forEach(e => e.classList.toggle('hide-search', !!words.length));
  if (words.length) { $$('.panel').forEach(p => p.classList.remove('collapsed')); }
  else restoreCollapsed();
  $('#no-results').hidden = !words.length || any;
  const first = words.length && $('.tile:not(.hide-search), .row:not(.hide-search)');
  if (first) first.classList.add('first-hit');
}
searchEl.addEventListener('input', applySearch);
searchEl.addEventListener('keydown', e => {
  if (e.key === 'Escape') { searchEl.value = ''; applySearch(); searchEl.blur(); return; }
  if (e.key !== 'Enter') return;
  const q = searchEl.value.trim();
  if (!q) return;
  const first = $('.first-hit');
  if (first && !e.shiftKey) { trackClick(+first.dataset.id); window.open(first.href, first.target || '_self'); return; }
  if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i.test(q) && !q.includes(' ')) {
    window.open(/^https?:/i.test(q) ? q : 'https://' + q, '_blank'); return;
  }
  window.open(state.user.search_engine.replace('%s', encodeURIComponent(q)), '_blank');
});
document.addEventListener('keydown', e => {
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && $('#modal').hidden && !$('#app-view').hidden) {
    e.preventDefault(); searchEl.focus();
  }
  if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
});

/* ---------------------------------------------------------------- Bearbeitungsmodus */
function setEditing(on) {
  state.editing = on;
  document.body.classList.toggle('editing', on);
  $('#btn-edit').classList.toggle('active', on);
  $('#edit-banner').hidden = !on;
  $$('.tile, .row, .cat').forEach(el => (el.draggable = on));
}
$('#btn-edit').addEventListener('click', () => setEditing(!state.editing));
$('#btn-edit-done').addEventListener('click', () => setEditing(false));
new MutationObserver(() => { if (state.editing) $$('.tile, .row, .cat').forEach(el => (el.draggable = true)); })
  .observe($('.sections'), { childList: true, subtree: true });

// Klicks in Kacheln/Zeilen/Kategorien
$('.sections').addEventListener('click', e => {
  const addBtn = e.target.closest('[data-add]');
  if (addBtn) { e.preventDefault(); return addBtn.dataset.add === 'category' ? categoryForm() : linkForm({ section: addBtn.dataset.add }); }
  const addLink = e.target.closest('[data-add-link]');
  if (addLink) { e.preventDefault(); return linkForm({ section: 'fav', category_id: +addLink.dataset.addLink }); }
  const act = e.target.closest('.edit-tools button')?.dataset.act;
  const item = e.target.closest('.tile, .row');
  const cat = e.target.closest('.cat');
  if (act) {
    e.preventDefault(); e.stopPropagation();
    if (item) return act === 'edit' ? linkForm(findLink(+item.dataset.id)) : deleteLink(findLink(+item.dataset.id));
    if (cat) return act === 'edit' ? categoryForm(findCat(+cat.dataset.cid)) : deleteCategory(findCat(+cat.dataset.cid));
  }
  if (state.editing && item) {
    e.preventDefault();
    const l = findLink(+item.dataset.id);
    if (l.section === 'fav' || state.user.is_admin) linkForm(l);
  }
});

const deleteLink = safe(async l => {
  if (!confirm(`„${l.title}“ löschen?`)) return;
  await api('DELETE', `/api/links/${l.id}`); toast('Gelöscht'); await load();
});
const deleteCategory = safe(async c => {
  const n = c.links.length;
  if (!confirm(`Kategorie „${c.name}“${n ? ` mit ${n} Link${n > 1 ? 's' : ''}` : ''} löschen?`)) return;
  await api('DELETE', `/api/categories/${c.id}`); toast('Kategorie gelöscht'); await load();
});

/* ---------------------------------------------------------------- Drag & Drop */
let drag = null;
function placeAt(container, el, x, y, selector, vertical) {
  const items = $$(`:scope > ${selector}:not(.dragging)`, container);
  if (!items.length) { container.appendChild(el); return; }
  let best = null, bd = Infinity;
  for (const it of items) {
    const r = it.getBoundingClientRect();
    const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    if (d < bd) { bd = d; best = it; }
  }
  const r = best.getBoundingClientRect();
  const before = vertical ? y < r.top + r.height / 2 : (y < r.top || (y <= r.bottom && x < r.left + r.width / 2));
  const ref = before ? best : best.nextSibling;
  if (ref !== el && el.nextSibling !== ref) container.insertBefore(el, ref);
}
document.addEventListener('dragstart', e => {
  if (!state.editing) return;
  const el = e.target.closest?.('[data-kind]');
  if (!el) return;
  const kind = el.dataset.kind;
  if (kind === 'tile' && !state.user.is_admin) { e.preventDefault(); return; }
  drag = { el, kind, from: el.parentElement };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', '');
  requestAnimationFrame(() => el.classList.add('dragging'));
});
document.addEventListener('dragover', e => {
  if (!drag) return;
  let box = null;
  if (drag.kind === 'tile') box = e.target.closest('[data-container]') === drag.from ? drag.from : null;
  else if (drag.kind === 'row') box = e.target.closest('.cat')?.querySelector('.cat-links');
  else if (drag.kind === 'cat') box = e.target.closest('#categories');
  if (!box) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const sel = { tile: '.tile', row: '.row', cat: '.cat' }[drag.kind];
  placeAt(box, drag.el, e.clientX, e.clientY, sel, drag.kind === 'row');
  if (drag.kind === 'row') $('.empty-row', box)?.remove();
});
document.addEventListener('drop', e => { if (drag) e.preventDefault(); });
document.addEventListener('dragend', safe(async () => {
  if (!drag) return;
  const { el, kind, from } = drag; drag = null;
  el.classList.remove('dragging');
  const ids = (box, sel) => $$(`:scope > ${sel}`, box).map(x => +(x.dataset.id || x.dataset.cid));
  if (kind === 'tile') {
    await api('POST', '/api/reorder/links', { section: from.dataset.container, ids: ids(from, '.tile') });
  } else if (kind === 'row') {
    const to = el.parentElement;
    await api('POST', '/api/reorder/links', { category_id: +to.dataset.cat, ids: ids(to, '.row') });
    if (to !== from) await api('POST', '/api/reorder/links', { category_id: +from.dataset.cat, ids: ids(from, '.row') });
  } else if (kind === 'cat') {
    await api('POST', '/api/reorder/categories', { ids: ids($('#categories'), '.cat') });
  }
  await load();
}));

/* ---------------------------------------------------------------- Modal */
function openModal(title, html, wide = false) {
  onModalClose = null;
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('.modal').classList.toggle('wide', wide);
  $('#modal').hidden = false;
  setTimeout(() => $('#modal-body input:not([type=checkbox]), #modal-body select')?.focus(), 30);
  return $('#modal-body');
}
let onModalClose = null;
function closeModal() {
  const fn = onModalClose; onModalClose = null; if (fn) fn();
  $('#modal').hidden = true; $('#modal-body').innerHTML = '';
}
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });
$('[data-close]').addEventListener('click', closeModal);

const toggleHTML = (name, checked) =>
  `<span class="toggle"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}><span></span></span>`;

/* Link-Formular */
function linkForm(link) {
  const isNew = !link.id;
  const section = link.section;
  const global = section !== 'fav';
  const sectionName = { admin: 'Administration', selfhosted: 'Selbst gehostet', fav: 'Favoriten' }[section];
  const cats = state.data.categories;
  const body = openModal(isNew ? `Neuer Link · ${sectionName}` : 'Link bearbeiten', `
    <form class="form" id="link-form">
      <label>URL<input class="field" name="url" value="${esc(link.url || '')}" placeholder="https://proxmox.local:8006" required></label>
      <label>Titel<input class="field" name="title" value="${esc(link.title || '')}" placeholder="Proxmox" required></label>
      <label>Beschreibung <span class="hint">optional – wird unter dem Titel angezeigt</span>
        <input class="field" name="description" value="${esc(link.description || '')}" placeholder="z. B. Virtualisierung"></label>
      <label>Icon <span class="hint">leer = automatisch (Favicon) · Name aus <a href="https://dashboardicons.com" target="_blank" rel="noopener"><u>dashboardicons.com</u></a> (z. B. <i>proxmox</i>) · Bild-URL · Emoji</span>
        <div class="icon-input"><div class="preview" id="icon-preview"></div><input class="field" name="icon" value="${esc(link.icon || '')}" placeholder="automatisch"></div></label>
      ${!global ? `<label>Kategorie<select class="field" name="category_id">${cats.map(c =>
        `<option value="${c.id}" ${c.id === link.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      ${global ? `<label class="switch">Online-Status prüfen ${toggleHTML('check_status', link.check_status ?? true)}</label>` : ''}
      <label class="switch">In neuem Tab öffnen ${toggleHTML('new_tab', link.new_tab ?? true)}</label>
      <div class="form-error" id="link-error"></div>
      <div class="buttons">
        ${!isNew ? '<button type="button" class="btn danger left" id="link-del">Löschen</button>' : ''}
        <button type="button" class="btn" data-cancel>Abbrechen</button>
        <button class="btn primary" type="submit">${isNew ? 'Hinzufügen' : 'Speichern'}</button>
      </div>
    </form>`);
  const f = $('#link-form', body);
  let titleTouched = !!link.title;
  const preview = () => { $('#icon-preview').innerHTML = iconHTML(f.icon.value, f.url.value.includes('.') ? normUrl(f.url.value) : '', f.title.value || '?'); };
  let pt; const debounced = () => { clearTimeout(pt); pt = setTimeout(preview, 450); };
  f.title.addEventListener('input', () => { titleTouched = true; });
  f.url.addEventListener('input', () => {
    if (!titleTouched) {
      try { const h = new URL(normUrl(f.url.value)).hostname.replace(/^www\./, '').split('.')[0]; f.title.value = h ? h[0].toUpperCase() + h.slice(1) : ''; } catch (e) { /* egal */ }
    }
    debounced();
  });
  f.icon.addEventListener('input', debounced);
  preview();
  $('[data-cancel]', body).addEventListener('click', closeModal);
  $('#link-del', body)?.addEventListener('click', async () => { closeModal(); await deleteLink(link); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const data = {
      section, title: f.title.value, url: f.url.value, icon: f.icon.value, description: f.description.value,
      new_tab: f.new_tab.checked,
    };
    if (global) data.check_status = f.check_status.checked;
    else data.category_id = +f.category_id.value;
    try {
      if (isNew) await api('POST', '/api/links', data);
      else await api('PUT', `/api/links/${link.id}`, data);
      closeModal(); toast(isNew ? 'Link hinzugefügt' : 'Gespeichert'); await load();
      if (global && data.check_status) setTimeout(safe(async () => { state.status = await api('GET', '/api/status'); updateStatusDots(); }), 4000);
    } catch (ex) { $('#link-error').textContent = ex.message; }
  });
}
function normUrl(u) { u = u.trim(); return /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u; }

/* Kategorie-Formular */
function categoryForm(cat = {}) {
  const isNew = !cat.id;
  const body = openModal(isNew ? 'Neue Kategorie' : 'Kategorie bearbeiten', `
    <form class="form" id="cat-form">
      <label>Name<input class="field" name="name" value="${esc(cat.name || '')}" placeholder="z. B. Arbeit, News, Tools" required></label>
      <label>Icon <span class="hint">optional – Emoji (z. B. 📰) oder Name aus dashboardicons.com</span>
        <input class="field" name="icon" value="${esc(cat.icon || '')}" placeholder="📁"></label>
      <div class="form-error" id="cat-error"></div>
      <div class="buttons">
        ${!isNew ? '<button type="button" class="btn danger left" id="cat-del">Löschen</button>' : ''}
        <button type="button" class="btn" data-cancel>Abbrechen</button>
        <button class="btn primary" type="submit">${isNew ? 'Anlegen' : 'Speichern'}</button>
      </div>
    </form>`);
  $('[data-cancel]', body).addEventListener('click', closeModal);
  $('#cat-del', body)?.addEventListener('click', async () => { closeModal(); await deleteCategory(cat); });
  $('#cat-form', body).addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, data = { name: f.name.value, icon: f.icon.value };
    try {
      if (isNew) await api('POST', '/api/categories', data);
      else await api('PUT', `/api/categories/${cat.id}`, data);
      closeModal(); await load();
      if (isNew && !state.editing) setEditing(true);
    } catch (ex) { $('#cat-error').textContent = ex.message; }
  });
}

/* ---------------------------------------------------------------- Konto-Menü */
$('#btn-user').addEventListener('click', e => { e.stopPropagation(); $('#user-menu').hidden = !$('#user-menu').hidden; });
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) $('#user-menu').hidden = true; });
$('#user-menu').addEventListener('click', safe(async e => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act) return;
  $('#user-menu').hidden = true;
  if (act === 'logout') { await api('POST', '/api/logout'); state.user = null; showLogin(); }
  if (act === 'settings') settingsForm();
  if (act === 'users') usersView();
  if (act === 'import') importView();
}));

/* ---------------------------------------------------------------- Farben */
const PRESETS = [
  ['standard', 'Standard', ['#ff6fa8', '#4aa8ff', '#8a6bff', '#3fd6a0']],
  ['ozean', 'Ozean', ['#00c6ff', '#0072ff', '#36d1dc', '#5b86e5']],
  ['sonnenuntergang', 'Sonnenuntergang', ['#ff5e62', '#ff9966', '#f9d423', '#e1306c']],
  ['wald', 'Wald', ['#56ab2f', '#a8e063', '#11998e', '#38ef7d']],
  ['aurora', 'Aurora', ['#00f5a0', '#00d9f5', '#7f00ff', '#e100ff']],
  ['lavendel', 'Lavendel', ['#b993d6', '#8ca6db', '#e0c3fc', '#f5a3c7']],
  ['pfirsich', 'Pfirsich', ['#ffb199', '#ff0844', '#ffd194', '#f6d365']],
  ['graphit', 'Graphit', ['#8e9eab', '#5c6b7a', '#a0a9b8', '#3e4a59']],
];
const ACCENTS = ['#007aff', '#5e5ce6', '#af52de', '#ff2d55', '#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#30b0c7', '#8e8e93'];
const DEFAULT_LOOK = { preset: 'standard', colors: PRESETS[0][2], accent: '', intensity: 50, animate: true };
const lookOf = u => ({ ...DEFAULT_LOOK, ...(u.appearance || {}) });

function applyAppearance(a) {
  a = { ...DEFAULT_LOOK, ...a };
  const r = document.documentElement.style;
  a.colors.forEach((c, i) => r.setProperty(`--c${i + 1}`, c));
  r.setProperty('--mix', (20 + a.intensity * 0.6) + '%');   // 0 → 20 %, 50 → 50 %, 100 → 80 %
  if (a.accent) r.setProperty('--user-accent', a.accent); else r.removeProperty('--user-accent');
  document.body.classList.toggle('no-anim', !a.animate);
  try { localStorage.setItem('sp-look', JSON.stringify(a)); } catch (e) { /* egal */ }
}
const gradientCSS = cols => `radial-gradient(circle at 15% 20%, ${cols[0]}, transparent 60%), radial-gradient(circle at 85% 15%, ${cols[1]}, transparent 60%),
  radial-gradient(circle at 35% 95%, ${cols[2]}, transparent 60%), radial-gradient(circle at 90% 90%, ${cols[3]}, transparent 60%), #888`;

/* ---------------------------------------------------------------- Einstellungen */
function settingsForm() {
  const u = state.user;
  const known = SEARCH_ENGINES.some(([, v]) => v === u.search_engine);
  const look = lookOf(u);
  const body = openModal('Einstellungen', `
    <div class="segment tabs" id="set-tabs">
      <button type="button" data-tab="general" class="on">Allgemein</button>
      <button type="button" data-tab="colors">Farben</button>
      <button type="button" data-tab="sections">Bereiche</button>
      <button type="button" data-tab="password">Passwort</button>
    </div>
    <form class="form" id="set-form">
      <div class="tabpane form" data-pane="general">
        <label>Anzeigename<input class="field" name="display_name" value="${esc(u.display_name)}"></label>
        <div class="lbl">Erscheinungsbild
          <div class="segment" id="theme-seg">${['auto', 'light', 'dark'].map(t =>
            `<button type="button" data-t="${t}" class="${u.theme === t ? 'on' : ''}"><svg class="i"><use href="#${THEME_ICON[t]}"/></svg>${THEME_NAME[t]}</button>`).join('')}</div></div>
        <label>Suchmaschine
          <select class="field" name="engine">${SEARCH_ENGINES.map(([n, v]) => `<option value="${esc(v)}" ${v === u.search_engine ? 'selected' : ''}>${n}</option>`).join('')}
            <option value="custom" ${!known ? 'selected' : ''}>Eigene …</option></select></label>
        <label id="custom-engine" ${known ? 'hidden' : ''}>Eigene Such-URL <span class="hint">%s = Suchbegriff</span>
          <input class="field" name="search_engine" value="${esc(u.search_engine)}"></label>
      </div>

      <div class="tabpane form" data-pane="colors" hidden>
        <div class="lbl">Farbverlauf
          <div class="presets" id="presets">${PRESETS.map(([id, name, cols]) =>
            `<button type="button" class="preset ${look.preset === id ? 'on' : ''}" data-preset="${id}"><span class="sw" style="background:${gradientCSS(cols)}"></span>${name}</button>`).join('')}
            <button type="button" class="preset ${look.preset === 'custom' ? 'on' : ''}" data-preset="custom"><span class="sw" id="custom-sw"></span>Eigene</button>
          </div></div>
        <div class="lbl">Eigene Farben <span class="hint">ändern = Verlauf „Eigene“</span>
          <div class="colors" id="colors">${look.colors.map((c, i) =>
            `<span class="color-in"><input type="color" value="${c}" data-i="${i}">${['Oben links', 'Oben rechts', 'Unten links', 'Unten rechts'][i]}</span>`).join('')}</div></div>
        <label>Intensität <span class="hint">links = zart, rechts = kräftig</span>
          <input type="range" min="0" max="100" step="5" name="intensity" value="${look.intensity}"></label>
        <div class="lbl">Akzentfarbe <span class="hint">Schaltflächen, Markierungen, Fokus</span>
          <div class="accents" id="accents">
            <button type="button" class="accent-dot ${!look.accent ? 'on' : ''}" data-accent="" title="Standard (Systemblau)" style="background:linear-gradient(135deg,#007aff 50%,#0a84ff 50%)"></button>
            ${ACCENTS.slice(1).map(c => `<button type="button" class="accent-dot ${look.accent === c ? 'on' : ''}" data-accent="${c}" style="background:${c}"></button>`).join('')}
            <label class="accent-custom" title="Eigene Farbe"><input type="color" id="accent-custom" value="${look.accent || '#007aff'}"></label>
          </div></div>
        <label class="switch">Hintergrund animieren ${toggleHTML('animate', look.animate)}</label>
        <label>Hintergrundbild <span class="hint">optional – Bild-URL, ersetzt den Farbverlauf</span>
          <input class="field" name="wallpaper" value="${esc(u.wallpaper)}" placeholder="https://…/bild.jpg"></label>
        <div><button type="button" class="btn small" id="look-reset">Auf Standard zurücksetzen</button></div>
      </div>

      <div class="tabpane form" data-pane="sections" hidden>
        <p class="muted" style="margin:0">Legt fest, wie die Bereiche beim Öffnen der Startseite angezeigt werden.
          Ein Klick auf den Balken eines Bereichs klappt ihn jederzeit auf oder zu.</p>
        ${[['admin', 'Administration'], ['selfhosted', 'Selbst gehostet'], ['fav', 'Favoriten']]
          .filter(([k]) => k !== 'admin' || u.is_admin).map(([k, name]) => `
          <div class="lbl">${name}
            <div class="segment sec-seg" data-sec="${k}">${[['open', 'Geöffnet'], ['collapsed', 'Zugeklappt'], ['remember', 'Letzten Zustand merken']].map(([v, t]) =>
              `<button type="button" data-v="${v}" class="${(look.sections?.[k] || 'remember') === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>`).join('')}
      </div>

      <div class="tabpane form" data-pane="password" hidden>
        <input class="field" type="password" name="current_password" placeholder="Aktuelles Passwort" autocomplete="off">
        <input class="field" type="password" name="new_password" placeholder="Neues Passwort (min. 6 Zeichen)" autocomplete="new-password">
        <input class="field" type="password" name="new_password2" placeholder="Neues Passwort wiederholen" autocomplete="new-password">
      </div>

      <div class="form-error" id="set-error"></div>
      <div class="buttons"><button type="button" class="btn" data-cancel>Abbrechen</button><button class="btn primary">Speichern</button></div>
    </form>`, true);
  const f = $('#set-form', body);
  let theme = u.theme;
  const cur = { ...look, colors: [...look.colors], sections: { ...(look.sections || {}) } };

  const revert = () => { applyTheme(state.user.theme); applyAppearance(lookOf(state.user)); applyWallpaper(state.user.wallpaper); };
  onModalClose = revert;

  // Reiter
  $('#set-tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    $$('#set-tabs button').forEach(x => x.classList.toggle('on', x === b));
    $$('.tabpane', body).forEach(p => (p.hidden = p.dataset.pane !== b.dataset.tab));
  });
  $('#theme-seg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    theme = b.dataset.t; $$('#theme-seg button').forEach(x => x.classList.toggle('on', x === b)); applyTheme(theme);
  });
  f.engine.addEventListener('change', () => { $('#custom-engine').hidden = f.engine.value !== 'custom'; });
  $$('.sec-seg', body).forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    cur.sections[seg.dataset.sec] = b.dataset.v;
    $$('button', seg).forEach(x => x.classList.toggle('on', x === b));
  }));

  // Farben – Live-Vorschau
  const syncColors = () => {
    $$('#colors input').forEach((inp, i) => (inp.value = cur.colors[i]));
    $('#custom-sw').style.background = gradientCSS(cur.colors);
    $$('#presets .preset').forEach(p => p.classList.toggle('on', p.dataset.preset === cur.preset));
    $$('#accents .accent-dot').forEach(d => d.classList.toggle('on', d.dataset.accent === cur.accent));
    f.intensity.value = cur.intensity; f.animate.checked = cur.animate;
    applyAppearance(cur);
  };
  $('#presets').addEventListener('click', e => {
    const b = e.target.closest('.preset'); if (!b) return;
    cur.preset = b.dataset.preset;
    const p = PRESETS.find(x => x[0] === cur.preset);
    if (p) cur.colors = [...p[2]];
    syncColors();
  });
  $('#colors').addEventListener('input', e => { cur.colors[+e.target.dataset.i] = e.target.value; cur.preset = 'custom'; syncColors(); });
  f.intensity.addEventListener('input', () => { cur.intensity = +f.intensity.value; applyAppearance(cur); });
  f.animate.addEventListener('change', () => { cur.animate = f.animate.checked; applyAppearance(cur); });
  $('#accents').addEventListener('click', e => { const d = e.target.closest('.accent-dot'); if (!d) return; cur.accent = d.dataset.accent; syncColors(); });
  $('#accent-custom').addEventListener('input', e => { cur.accent = e.target.value; syncColors(); });
  f.wallpaper.addEventListener('change', () => applyWallpaper(f.wallpaper.value.trim()));
  $('#look-reset').addEventListener('click', () => { Object.assign(cur, DEFAULT_LOOK, { colors: [...DEFAULT_LOOK.colors] }); f.wallpaper.value = ''; applyWallpaper(''); syncColors(); });
  syncColors();

  $('[data-cancel]', body).addEventListener('click', closeModal);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const data = {
      display_name: f.display_name.value, theme, wallpaper: f.wallpaper.value,
      search_engine: f.engine.value === 'custom' ? f.search_engine.value : f.engine.value,
      appearance: cur,
    };
    if (f.new_password.value || f.new_password2.value) {
      if (f.new_password.value !== f.new_password2.value) { $('#set-error').textContent = 'Die neuen Passwörter stimmen nicht überein'; return; }
      data.new_password = f.new_password.value; data.current_password = f.current_password.value;
    }
    const pwChanged = !!data.new_password;
    try {
      state.user = await api('PUT', '/api/me', data);
      onModalClose = null;
      closeModal(); toast(pwChanged ? 'Passwort geändert – beim nächsten Login das neue verwenden' : 'Gespeichert'); await boot();
    } catch (ex) { $('#set-error').textContent = ex.message; }
  });
}

async function usersView() {
  const users = await api('GET', '/api/users');
  const body = openModal('Benutzerverwaltung', `
    <div class="ulist">${users.map(u => `
      <div class="urow" data-uid="${u.id}">
        <span class="avatar">${esc((u.display_name || u.username)[0].toUpperCase())}</span>
        <div class="meta"><strong>${esc(u.display_name || u.username)}</strong><small>@${esc(u.username)}</small></div>
        ${u.is_admin ? '<span class="badge">Admin</span>' : ''}
        <button class="btn small" data-uact="edit">Bearbeiten</button>
        ${u.id !== state.user.id ? '<button class="icon-btn" data-uact="del" title="Löschen"><svg class="i"><use href="#i-trash"/></svg></button>' : ''}
      </div>`).join('')}</div>
    <div class="section-title">Neuer Benutzer</div>
    <form class="form" id="user-form">
      <div class="row2">
        <input class="field" name="username" placeholder="Benutzername" required autocomplete="off">
        <input class="field" name="display_name" placeholder="Anzeigename (optional)" autocomplete="off">
      </div>
      <input class="field" name="password" type="password" placeholder="Passwort (min. 6 Zeichen)" required autocomplete="new-password">
      <label class="switch">Administrator ${toggleHTML('is_admin', false)}</label>
      <div class="form-error" id="user-error"></div>
      <div class="buttons"><button class="btn primary">Benutzer anlegen</button></div>
    </form>`, true);
  $('#user-form', body).addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('POST', '/api/users', { username: f.username.value, display_name: f.display_name.value, password: f.password.value, is_admin: f.is_admin.checked });
      toast('Benutzer angelegt'); usersView();
    } catch (ex) { $('#user-error').textContent = ex.message; }
  });
  $('.ulist', body).addEventListener('click', safe(async e => {
    const act = e.target.closest('[data-uact]')?.dataset.uact;
    if (!act) return;
    const u = users.find(x => x.id === +e.target.closest('.urow').dataset.uid);
    if (act === 'del') {
      if (!confirm(`Benutzer „${u.username}“ inkl. aller Favoriten löschen?`)) return;
      await api('DELETE', `/api/users/${u.id}`); toast('Benutzer gelöscht'); usersView();
    } else editUserForm(u);
  }));
}

function editUserForm(u) {
  const body = openModal(`Benutzer @${u.username}`, `
    <form class="form" id="eu-form">
      <label>Anzeigename<input class="field" name="display_name" value="${esc(u.display_name)}"></label>
      <label>Neues Passwort <span class="hint">leer lassen = unverändert</span><input class="field" type="password" name="password" autocomplete="new-password"></label>
      <label class="switch">Administrator ${toggleHTML('is_admin', u.is_admin)}</label>
      <div class="form-error" id="eu-error"></div>
      <div class="buttons"><button type="button" class="btn" data-back>Zurück</button><button class="btn primary">Speichern</button></div>
    </form>`);
  $('[data-back]', body).addEventListener('click', usersView);
  $('#eu-form', body).addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('PUT', `/api/users/${u.id}`, { display_name: f.display_name.value, password: f.password.value || null, is_admin: f.is_admin.checked });
      toast('Gespeichert');
      if (u.id === state.user.id) await boot();
      usersView();
    } catch (ex) { $('#eu-error').textContent = ex.message; }
  });
}

function importView() {
  const body = openModal('Import / Export', `
    <div class="form">
      <div class="section-title" style="margin-top:0">Export</div>
      <p class="muted" style="margin:0">Sichert deine Favoriten${state.user.is_admin ? ' sowie die Bereiche Administration und Selbst gehostet' : ''} als JSON-Datei.</p>
      <div><a class="btn" href="/api/export" download><svg class="i"><use href="#i-download"/></svg>Export herunterladen</a></div>
      <div class="section-title">Import</div>
      <p class="muted" style="margin:0">JSON-Export dieser Startpage oder Lesezeichen-Datei (HTML) aus Firefox, Chrome, Edge oder Safari.
        Ordner werden zu Kategorien, doppelte Links übersprungen.</p>
      <label class="drop" id="drop"><input type="file" accept=".json,.html,.htm" hidden>
        <svg class="i" style="width:28px;height:28px"><use href="#i-upload"/></svg><br>Datei hierher ziehen oder klicken</label>
      <div class="form-error" id="imp-error"></div>
    </div>`);
  const drop = $('#drop', body), input = $('input', drop);
  const upload = async file => {
    const fd = new FormData(); fd.append('file', file);
    try {
      const r = await api('POST', '/api/import', fd);
      closeModal();
      toast(`Importiert: ${r.favorites} Favoriten${r.admin || r.selfhosted ? `, ${r.admin} Admin, ${r.selfhosted} selbst gehostet` : ''}`);
      await load();
    } catch (ex) { $('#imp-error').textContent = ex.message; }
  };
  input.addEventListener('change', () => input.files[0] && upload(input.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); e.dataTransfer.files[0] && upload(e.dataTransfer.files[0]); });
}

/* ---------------------------------------------------------------- Start */
boot();
