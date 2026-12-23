'use strict';
/* The frame around the pages: who is signed in, which pages they see, home, account and administration. */

/** Pages in menu order, with the right each one needs (null: everyone). The API enforces the same rights. */
const PAGES = [['home', null], ['map', 'view_map'], ['analysis', 'view_analysis'], ['trace', 'view_trace'], ['admin', 'manage_users']];
const SECTIONS = { home: 'home', map: 'map-view', analysis: 'analysis', trace: 'trace', admin: 'admin' };
const RIGHTS = [['tabMap', ['view_map', 'manage_data', 'review_plots']], ['tabAnalysis', ['view_analysis']], ['tabTrace', ['view_trace', 'prepare_lots', 'validate_lots', 'export_lots']], ['tabAdmin', ['manage_users']]];
const NEEDS = { manage_data: 'view_map', review_plots: 'view_map', prepare_lots: 'view_trace', validate_lots: 'view_trace', export_lots: 'view_trace' };
/** Ready-made sets of rights. An account stores its rights, not the name of the set. */
const ROLES = {
  r_admin: RIGHTS.flatMap(g => g[1]), r_gis: ['view_map', 'manage_data', 'review_plots', 'view_analysis'], r_preparer: ['view_map', 'view_trace', 'prepare_lots'],
  r_validator: ['view_map', 'review_plots', 'view_analysis', 'view_trace', 'validate_lots'], r_exporter: ['view_trace', 'export_lots'], r_reader: ['view_map', 'view_analysis', 'view_trace']
};
const sameRights = (a, b) => a.length === b.length && a.every(x => b.includes(x));
const roleOf = rights => Object.keys(ROLES).find(r => sameRights(ROLES[r], rights)) ?? 'r_custom';
let page = 'home', users = [], activity = [];

function toast(text) {
  const node = el('p', { className: 'toast', textContent: text });
  $('toasts').append(node);
  setTimeout(() => node.remove(), 5000);
}

function showTab(name) {
  const allowed = PAGES.filter(([, right]) => !right || can(right)).map(p => p[0]);
  page = allowed.includes(name) ? name : 'home';
  for (const [key, id] of Object.entries(SECTIONS)) $(id).hidden = key !== page;
  for (const [key] of PAGES) { $(`tab-${key}`).hidden = !allowed.includes(key); $(`tab-${key}`).setAttribute('aria-pressed', String(key === page)); }
  if (location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  if (page === 'home') homed(drawHome)();
  else if (page === 'analysis') onPage(loadAnalysis)();
  else if (page === 'trace') traced(loadLots)();
  else if (page === 'admin') adminTry(loadAdmin)();
  else { map.invalidateSize(); if (state.needFit) drawMap(true); }
}
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

function applyRights() {
  document.querySelectorAll('[data-right]').forEach(n => { n.hidden = !can(n.dataset.right); });
  $('who').textContent = state.me.fullName;
}

// ---- home
const homed = fn => async () => { try { await fn(); } catch (e) { $('home-body').replaceChildren(el('p', { className: 'bad', textContent: e.message })); } };
async function drawHome() {
  const p = state.project, s = state.summary, lots = p && can('view_trace') ? await api(`/projects/${p.id}/lots`) : [];
  if (state.project !== p || page !== 'home') return;
  const tile = (label, value, note, to) => el(to ? 'button' : 'div', { className: 'tile', onclick: to ? () => showTab(to) : null }, el('span', { textContent: label }), el('b', { textContent: value }), note ? el('small', { textContent: note }) : null);
  const tiles = [];
  if (p && (can('view_map') || can('view_trace'))) tiles.push(tile(t('plots'), number(state.plots.length, 0), `${number(state.plots.reduce((a, f) => a + f.properties.areaHa, 0))} ha`, can('view_map') ? 'map' : null));
  if (s) {
    tiles.push(tile(t('kpiHigh'), number(s.risks.high?.plots ?? 0, 0), `${number(s.risks.high?.areaHa ?? 0)} ha`, 'map'), tile(t('kpiReview'), number(s.toReview, 0), t('kpiReviewed', s.reviewed), 'map'));
  }
  if (p && can('view_trace')) {
    const open = lots.filter(l => !['exported', 'rejected'].includes(l.status)), out = lots.filter(l => l.status === 'exported');
    tiles.push(tile(t('kpiLots'), number(open.length, 0), kg(open.reduce((a, l) => a + l.quantityKg, 0)), 'trace'), tile(t('kpiExported'), number(out.length, 0), kg(out.reduce((a, l) => a + l.quantityKg, 0)), 'trace'));
  }
  // What this person can act on now.
  const count = st => lots.filter(l => l.status === st).length, todo = [];
  if (!p && can('manage_data')) todo.push([t('todoProject'), () => { showTab('map'); $('new-project').click(); }]);
  if (p && can('manage_data') && !state.plots.length) todo.push([t('todoPlots'), () => showTab('map')]);
  if (p && can('manage_data') && state.plots.some(f => !f.properties.risk)) todo.push([t('todoAnalyse', state.plots.filter(f => !f.properties.risk).length), () => showTab('map')]);
  if (s?.toReview && can('review_plots')) todo.push([t('todoReview', s.toReview), () => showTab('map')]);
  for (const [status, right, key] of [['draft', 'prepare_lots', 'todoCheck'], ['blocked', 'prepare_lots', 'todoFix'], ['rejected', 'prepare_lots', 'todoRejected'], ['checked', 'validate_lots', 'todoValidate'], ['validated', 'export_lots', 'todoExport']])
    if (count(status) && can(right)) todo.push([t(key, count(status)), () => { trace.lot = null; showTab('trace'); }]);
  $('home-body').replaceChildren(
    el('h2', { className: 'hello', textContent: t('hello', state.me.fullName) }), el('p', { className: 'muted', textContent: p ? t('homeProject', p.name, t(p.commodity)) : t('homeNone') }),
    el('div', { className: 'tiles' }, ...tiles),
    el('div', { className: 'columns' },
      el('section', { className: 'panel' }, el('h3', { textContent: t('todo') }), todo.length ? el('ul', { className: 'todo' }, ...todo.map(([text, go]) => el('li', {}, el('button', { textContent: text, onclick: go })))) : el('p', { className: 'muted', textContent: t('todoNone') })),
      can('view_trace') ? el('section', { className: 'panel' }, el('h3', { textContent: t('recentLots') }), lots.length ? el('ul', { className: 'todo' }, ...lots.slice(0, 6).map(l => el('li', {}, el('button', { onclick: () => { Object.assign(trace, { project: p.id, lot: { id: l.id }, editing: null }); showTab('trace'); } },
        el('span', { textContent: `${l.code} · ${kg(l.quantityKg)} → ${countryName(l.destination)}` }), el('span', { className: `status s-${l.status}`, textContent: t(`s_${l.status}`) }))))) : el('p', { className: 'muted', textContent: t('noLotsYet') })) : null));
}

// ---- account
function passwordDialog(forced) {
  const box = $('password-dialog'), form = $('password-form');
  form.reset(); form.elements.username.value = state.me.username; $('password-error').textContent = '';
  $('password-why').textContent = forced ? t('mustChange') : ''; $('password-cancel').hidden = forced;
  box.oncancel = e => { if (forced) e.preventDefault(); };
  form.onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    if (d.next !== d.again) { $('password-error').textContent = t('notSame'); return; }
    try {
      await api('/me/password', { current: d.current, next: d.next });
      form.reset(); box.close(); toast(t('passwordSaved'));
      if (forced) await start();
    } catch (err) { $('password-error').textContent = err.message; }
  };
  $('password-cancel').onclick = () => box.close();
  if (!box.open) box.showModal();
}
$('change-password').onclick = () => { $('user-menu').open = false; passwordDialog(false); };
$('logout').onclick = async () => { await api('/logout', {}).catch(() => {}); location.replace('login.html'); };
document.addEventListener('click', e => { if (!$('user-menu').contains(e.target)) $('user-menu').open = false; });

// ---- administration
const adminTry = fn => async (...a) => { try { $('admin-message').textContent = ''; await fn(...a); } catch (e) { $('admin-message').textContent = e.message; } };
async function loadAdmin() {
  [users, activity] = await Promise.all([api('/users'), api('/activity')]);
  drawAdmin();
}
function drawAdmin() {
  $('users').replaceChildren(el('thead', {}, el('tr', {}, ...['fullName', 'username', 'role', 'state', 'lastLogin', ''].map(k => el('th', { textContent: k && t(k) })))),
    el('tbody', {}, ...users.map(u => el('tr', { className: u.active ? '' : 'off' }, el('td', { textContent: u.fullName }), el('td', { textContent: u.username }), el('td', { textContent: t(roleOf(u.permissions)) }),
      el('td', {}, el('span', { className: `status ${u.active ? 's-validated' : ''}`, textContent: t(u.active ? 'active' : 'inactive') })), el('td', { textContent: u.lastLogin ? when(u.lastLogin) : t('never') }), el('td', {}, el('button', { textContent: t('edit'), onclick: () => userDialog(u) }))))));
  const find = $('activity-find').value.trim().toLowerCase();
  const rows = activity.map(a => [when(a.at), a.username, t(`a_${a.action}`), a.detail.replace(/: (\w+)$/, (m, k) => TEXT[state.lang][`s_${k}`] || TEXT[state.lang][k] ? ` : ${TEXT[state.lang][`s_${k}`] ?? t(k)}` : m)]).filter(r => r.join(' ').toLowerCase().includes(find));
  $('activity').replaceChildren(el('thead', {}, el('tr', {}, ...['date', 'username', 'action', 'detail'].map(k => el('th', { textContent: t(k) })))), el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', { textContent: c }))))));
}
$('activity-find').oninput = drawAdmin;

/** 16 characters, without the ones people confuse (0/O, 1/l). */
function randomPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789', out = [];
  while (out.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 216 && out.length < 16) out.push(letters[b % 54]);
  return out.join('').replace(/(.{4})(?=.)/g, '$1-');
}
function userDialog(user) {
  const box = $('user-dialog'), rights = new Set(user?.permissions ?? ROLES.r_reader), error = el('p', { className: 'bad', role: 'alert' });
  const role = el('select', {}, ...[...Object.keys(ROLES), 'r_custom'].map(r => el('option', { value: r, textContent: t(r), disabled: r === 'r_custom' })));
  const boxes = Object.fromEntries(RIGHTS.flatMap(g => g[1]).map(r => [r, el('input', { type: 'checkbox', onchange: e => {
    if (e.target.checked) { rights.add(r); if (NEEDS[r]) rights.add(NEEDS[r]); } else { rights.delete(r); for (const [k, need] of Object.entries(NEEDS)) if (need === r) rights.delete(k); }
    sync();
  } })]));
  const sync = () => { for (const [r, b] of Object.entries(boxes)) b.checked = rights.has(r); role.value = roleOf([...rights]); };
  role.onchange = () => { rights.clear(); ROLES[role.value].forEach(r => rights.add(r)); sync(); };
  const name = el('input', { required: true, maxLength: 80, value: user?.fullName ?? '' }), login = el('input', { required: true, pattern: '[a-z0-9][a-z0-9._\\-]{2,39}', title: t('invalid_username'), value: user?.username ?? '', disabled: !!user, autocapitalize: 'none', autocomplete: 'off' });
  const password = el('input', { required: !user, minLength: 10, maxLength: 200, autocomplete: 'off', spellcheck: false }), active = el('input', { type: 'checkbox', checked: user?.active ?? true });
  const form = el('form', {}, el('h2', { textContent: user ? t('editUser', user.fullName) : t('newUser') }),
    el('label', {}, t('fullName'), name), el('label', {}, t('username'), login),
    el('label', {}, t(user ? 'resetPassword' : 'firstPassword'), el('span', { className: 'row' }, password, el('button', { type: 'button', textContent: t('generate'), onclick: () => { password.value = randomPassword(); password.select(); } }))), el('p', { className: 'muted', textContent: t('passwordNote') }),
    el('label', {}, t('role'), role),
    ...RIGHTS.map(([place, list]) => el('fieldset', {}, el('legend', { textContent: t(place) }), ...list.map(r => el('label', { className: 'choice' }, boxes[r], t(`p_${r}`))))),
    user ? el('label', { className: 'choice' }, active, t('accountActive')) : null, error,
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: t('save') }), el('button', { type: 'button', textContent: t('cancel'), onclick: () => box.close() })));
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      const body = { fullName: name.value, username: login.value, password: password.value, permissions: [...rights], active: active.checked };
      users = await api(user ? `/users/${user.id}` : '/users', body);
      box.close(); toast(t('userSaved'));
      if (user?.username === state.me.username) location.reload(); // our own rights may have changed
      else await loadAdmin();
    } catch (err) { error.textContent = err.message; }
  };
  sync();
  box.replaceChildren(form);
  box.showModal();
}
$('new-user').onclick = () => userDialog(null);

// ---- pictures of the charts
/** Adds a "download picture" button to every chart. The picture is made in the browser. */
function pictureButtons() {
  document.querySelectorAll('article[id^="card-"]').forEach(card => {
    if (!card.querySelector('.chart')) return;
    const button = el('button', { className: 'link picture' });
    button.dataset.t = 'picture';
    button.onclick = () => {
      const chart = analysis.charts[card.id.slice(5)];
      if (!chart || card.querySelector('.chart').hidden) return;
      // Read from the page: the library's own export breaks on font names that contain quotes.
      const svg = new XMLSerializer().serializeToString(card.querySelector('.chart svg'));
      const image = new Image(), w = chart.getWidth(), h = chart.getHeight();
      image.onload = () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: w * 2, height: (h + 40) * 2 }), c = canvas.getContext('2d');
        c.scale(2, 2); c.fillStyle = '#fff'; c.fillRect(0, 0, w, h + 40);
        c.fillStyle = '#1d2a26'; c.font = '600 15px sans-serif'; c.fillText(`${card.querySelector('h3').textContent}${$('demo').hidden ? '' : ` (${t('demoShort')})`}`, 12, 24);
        c.drawImage(image, 0, 40, w, h);
        el('a', { href: canvas.toDataURL('image/png'), download: `${card.id.slice(5)}.png` }).click();
      };
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    };
    card.prepend(button);
  });
}

// ---- start
for (const [key] of PAGES) $(`tab-${key}`).onclick = () => { if (key === 'trace') { trace.lot = null; trace.editing = null; } showTab(key); };
async function start() {
  state.me = await api('/me');
  drawText();
  if (state.me.mustChange) { passwordDialog(true); return; }
  applyRights();
  state.mode = await api('/status').then(s => s.mode, () => null);
  $('demo').hidden = state.mode !== 'demo';
  await loadProjects();
  showTab(location.hash.slice(1) || 'home');
}
window.addEventListener('DOMContentLoaded', () => { pictureButtons(); start().catch(e => toast(e.message)); });

/** Called by app.js when the project, its data or the language change. */
function shellChanged(languageOnly) {
  if (page === 'home') homed(drawHome)(); else if (page === 'admin' && languageOnly) drawAdmin();
}
