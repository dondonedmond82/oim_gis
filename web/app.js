'use strict';
const $ = id => document.getElementById(id);
const RISKS = ['high', 'more_info_needed', 'low', 'not_analysed'];
const COLOURS = { high: 'var(--high)', more_info_needed: 'var(--info)', low: 'var(--low)', not_analysed: 'var(--none)' };
const DASHES = { high: null, more_info_needed: '7 5', low: null, not_analysed: '2 5' }; // not by colour alone

const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
const state = { lang: remember('lang') || 'fr', project: null, plots: [], runs: [], summary: null, selected: null, polling: null, groups: null };

const t = (key, ...args) => (TEXT[state.lang][key] ?? key).replace(/\{(\d)\}/g, (_, i) => args[i]);
const number = (n, digits = 1) => Number(n).toLocaleString(state.lang, { maximumFractionDigits: digits });
const riskOf = f => f.properties.risk || 'not_analysed';

/** Builds elements from plain text only, so nothing typed by a user can become markup. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null));
  return node;
}
const coloured = (node, risk) => { node.style.setProperty('--c', COLOURS[risk]); return node; };

async function api(path, body) {
  const r = await fetch('/api' + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(TEXT[state.lang][data.code] || data.message);
  return data;
}
function say(text, bad = false) { $('message').textContent = text; $('message').className = bad ? 'bad' : ''; }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { say(e.message, true); } };

// ---- map
const map = L.map('map').setView([6.6, 20.9], 6);
const esri = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 19, attribution: 'Imagery: Esri, Maxar, Earthstar Geographics' }).addTo(map);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' });
let layerControl, plotLayer;

function style(f) {
  const chosen = f.id === state.selected;
  if (state.groups) return { color: groupLook(state.groups.assignments[f.id] ?? 0).color, weight: chosen ? 6 : 3, dashArray: null, fillOpacity: .45 };
  return { color: getComputedStyle(document.documentElement).getPropertyValue(COLOURS[riskOf(f)].slice(4, -1)).trim(),
    weight: chosen ? 6 : 3, dashArray: DASHES[riskOf(f)], fillOpacity: .3 };
}
function drawMap(fit) {
  plotLayer?.remove();
  plotLayer = L.geoJSON(state.plots, {
    style, pointToLayer: (f, at) => L.circleMarker(at, { radius: 8 }),
    onEachFeature: (f, l) => l.bindTooltip(document.createTextNode(`${f.properties.plotCode} · ${state.groups ? groupName(state.groups.assignments[f.id] ?? 0) : t(riskOf(f))}`).textContent.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)).on('click', () => select(f.id))
  }).addTo(map);
  if (fit && state.plots.length) map.fitBounds(plotLayer.getBounds(), { padding: [30, 30], maxZoom: 16 });
}

/** Colours the map by the groups found on the Analysis page; null goes back to risk. */
function showGroups(groups) {
  state.groups = groups;
  $('groups-bar').hidden = !groups;
  if (!groups) return;
  $('groups-bar').replaceChildren(el('b', { textContent: t('groupsShown') }), ...groups.groups.slice(0, 7).map(g => {
    const key = el('span', { className: 'key' });
    key.style.setProperty('--c', groupLook(g.group).color);
    return el('span', {}, key, `${groupName(g.group)} (${g.plots})`);
  }), el('button', { textContent: t('backToRisk'), onclick: () => { showGroups(null); drawMap(); } }));
}

// ---- panels
function drawText() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll('[data-t]').forEach(n => { n.textContent = t(n.dataset.t); });
  $('lang').textContent = state.lang === 'fr' ? 'English' : 'Français';
  $('commodity').replaceChildren(...['coffee', 'cocoa', 'oil_palm', 'rubber', 'timber', 'soy'].map(c => el('option', { value: c, textContent: t(c) })));
  layerControl?.remove();
  layerControl = L.control.layers({ [t('satellite')]: esri, [t('streets')]: osm }).addTo(map);
}

function drawPanels() {
  const p = state.project, s = state.summary;
  $('empty').hidden = !!p; $('actions').hidden = !p;
  $('summary').hidden = $('list-section').hidden = !(p && state.plots.length);
  if (!p || !s) return;
  $('risks').replaceChildren(...RISKS.filter(r => s.risks[r]).map(r => el('tr', {},
    el('td', {}, coloured(el('span', { className: 'key' }), r), t(r)),
    el('td', { textContent: number(s.risks[r].plots, 0) }), el('td', { textContent: number(s.risks[r].areaHa) }))));
  const line = (key, a) => a.checked ? t(key, a.agreed, a.checked, t('ci', ...a.ci95.map(x => Math.round(x * 100)))) : null;
  const lines = [line('agreeHigh', s.agreement.high), line('agreeLow', s.agreement.low)].filter(Boolean);
  $('agreement').textContent = lines.length ? [t('agree'), ...lines].join('\n') : '';
  $('csv').href = `/api/projects/${p.id}/export.csv`; $('geojson').href = `/api/projects/${p.id}/export.geojson`;

  const todo = state.plots.filter(f => f.properties.priority > 0)
    .sort((a, b) => a.properties.priority - b.properties.priority || b.properties.areaHa - a.properties.areaHa);
  $('list-title').textContent = todo.length ? `${t('toReview')} (${todo.length})` : t('nothing');
  $('list').replaceChildren(...todo.slice(0, 200).map(f => el('li', {}, el('button', { onclick: () => select(f.id, true) },
    f.properties.plotCode, coloured(el('small', { textContent: t(riskOf(f)) }), riskOf(f))))));
}

function drawDetail() {
  const f = state.plots.find(x => x.id === state.selected), box = $('detail');
  box.hidden = !f;
  if (!f) return;
  const p = f.properties, risk = riskOf(f), facts = [[t('area'), `${number(p.areaHa, 2)} ha`]];
  if (p.change !== 'none') facts.push([t('cycle'), t(p.change)]);
  for (const k of ['Ind_01_treecover', 'Ind_02_commodities', 'Ind_03_disturbance_before_2020', 'Ind_04_disturbance_after_2020'])
    if (p.indicators?.[k]) facts.push([t(k), t(p.indicators[k])]);

  const c = L.geoJSON(f).getBounds().getCenter();
  const view = JSON.stringify({ center: { lat: +c.lat.toFixed(5), lng: +c.lng.toFixed(5) }, zoom: 16, mapType: 'satellite' });
  const layers = JSON.stringify({ JRCForestMask: { opacity: .6 } });
  const link = `https://whisp.earthmap.org/?layers=${encodeURIComponent(layers)}&map=${encodeURIComponent(view)}`;

  box.replaceChildren(...[
    el('button', { className: 'close', textContent: '×', ariaLabel: t('close'), onclick: () => select(null) }),
    el('h2', { textContent: p.plotCode }), coloured(el('p', { className: 'risk', textContent: t(risk) }), risk),
    p.issues.length ? el('ul', { className: 'issues' }, ...p.issues.map(i => el('li', { textContent: t(i.code, i.other) }))) : null,
    el('dl', {}, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])),
    el('p', {}, el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', textContent: t('earthmap') }))].filter(Boolean));
  if (!p.risk) return;
  if (p.decision) box.append(el('p', { textContent: t('lastReview', t(p.decision), p.interpreter) + (p.note ? ` — ${p.note}` : '') }));
  const form = el('form', {}, el('h2', { textContent: t('review') }),
    ...['forest_loss', 'no_forest_loss', 'unclear'].map(d => {
      const label = el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'decision', value: d, required: true }), t(d));
      return label;
    }),
    el('label', {}, t('interpreter'), el('input', { name: 'interpreter', required: true, maxLength: 120, value: remember('interpreter') || '' })),
    el('label', {}, t('note'), el('textarea', { name: 'note', maxLength: 2000, rows: 2 })),
    el('button', { className: 'primary', textContent: t('save') }));
  form.onsubmit = guard(async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    await api(`/plots/${f.id}/reviews`, data);
    remember('interpreter', data.interpreter);
    await refresh();
  });
  box.append(form);
}

function select(id, zoom) {
  state.selected = id;
  plotLayer?.setStyle(style);
  drawDetail();
  map.invalidateSize();
  const f = state.plots.find(x => x.id === id);
  if (f && zoom) map.fitBounds(L.geoJSON(f).getBounds(), { padding: [60, 60], maxZoom: 16 });
}

// ---- data
async function refresh(fit = false) {
  const p = state.project;
  if (p) {
    const [plots, runs, summary] = await Promise.all(['plots', 'runs', 'summary'].map(x => api(`/projects/${p.id}/${x}`)));
    if (state.project !== p) return; // the user moved on meanwhile
    Object.assign(state, { plots: plots.features, runs, summary });
    const active = ['submitting', 'running'].includes(runs[0]?.status);
    const shownDemo = state.plots.some(f => f.properties.source === 'demo');
    $('demo').hidden = !(state.mode === 'demo' || shownDemo);
    $('analyse').disabled = active || !state.plots.length;
    clearTimeout(state.polling);
    if (active) { say(t('running')); state.polling = setTimeout(guard(watch), 3000); }
  }
  showGroups(null); drawMap(fit); drawPanels(); drawDetail(); analysisChanged(true); traceChanged(false);
}
async function watch() {
  const p = state.project, runs = await api(`/projects/${p.id}/runs`);
  if (state.project !== p) return;
  const r = runs[0];
  if (['submitting', 'running'].includes(r.status)) { state.polling = setTimeout(guard(watch), 3000); return; }
  await refresh();
  if (r.status === 'failed') say(t('failed', r.cycle, r.message), true);
  else say(t('done', r.cycle) + (r.message ? ` ${r.message}` : ''));
}
async function open(project) {
  Object.assign(state, { project, selected: null, plots: [], summary: null });
  if (project) { remember('project', project.id); $('project').value = project.id; }
  say(''); await refresh(true);
}
async function loadProjects(id) {
  const all = await api('/projects');
  $('project').hidden = !all.length;
  $('project').replaceChildren(...all.map(p => el('option', { value: p.id, textContent: p.name })));
  $('project').onchange = guard(() => open(all.find(p => p.id === $('project').value)));
  await open(all.find(p => p.id === (id || remember('project'))) || all[0] || null);
}

$('lang').onclick = () => { state.lang = state.lang === 'fr' ? 'en' : 'fr'; remember('lang', state.lang); say(''); drawText(); showGroups(state.groups); drawMap(); drawPanels(); drawDetail(); analysisChanged(false); traceChanged(true); };
$('new-project').onclick = () => { $('name').value = ''; $('project-dialog').returnValue = ''; $('project-dialog').showModal(); };
$('project-dialog').onclose = guard(async () => {
  if ($('project-dialog').returnValue !== 'ok') return;
  await loadProjects((await api('/projects', { name: $('name').value, commodity: $('commodity').value })).id);
});
$('file').onchange = guard(async () => {
  const file = $('file').files[0];
  if (!file) return;
  let json;
  try { json = JSON.parse(await file.text()); } catch { throw new Error(t('badFile')); } finally { $('file').value = ''; }
  const r = await api(`/projects/${state.project.id}/plots`, json);
  await refresh(true);
  say([t('imported', r.added, r.alreadyPresent, r.rejected.length),
    ...r.rejected.slice(0, 10).map(x => `${x.plotCode} : ${x.issues.filter(i => i.level === 'error').map(i => t(i.code)).join(', ')}`)].join('\n'));
});
$('analyse').onclick = guard(async () => {
  $('analyse').disabled = true;
  try { await api(`/projects/${state.project.id}/runs`, {}); } finally { await refresh(); }
});

window.addEventListener('DOMContentLoaded', () => {
  drawText();
  guard(async () => {
  state.mode = await api('/status').then(s => s.mode, () => null);
  $('demo').hidden = state.mode !== 'demo';
  await loadProjects();
})();
});
