'use strict';
/* Dashboard of the Traceability page. Figures come from geo-service/app/lots.py. */

const STATUSES = ['draft', 'blocked', 'checked', 'rejected', 'validated', 'exported'];
const STATUS_LOOK = {
  draft: { color: '#8a9590', dash: '2 5' }, blocked: { color: '#c2331f', dash: null }, checked: { color: '#257de0', dash: '8 4' },
  rejected: { color: '#8e5bb5', dash: '3 6' }, validated: { color: '#d99a1c', dash: '10 4 2 4' }, exported: { color: '#2f7d4f', dash: null }
};
const dash = { data: null, sort: ['code', -1], map: null, layer: null, dots: null, only: '', needFit: false };
const shortDay = iso => iso ? new Date(iso).toLocaleDateString(state.lang, { dateStyle: 'medium' }) : '–';

async function loadDash() {
  const project = state.project;
  const data = await api(`/projects/${project.id}/lots/dashboard`);
  if (state.project !== project || trace.lot || trace.editing) return;
  dash.data = data;
  drawDash();
}

function drawDash() {
  const { lots, charts } = dash.data, none = !lots.length;
  $('dash-empty').hidden = !none; $('dash-cards').hidden = none;
  if (none) return;
  dashPie(lots); dashTime(charts.timeline); dashHist(charts.histogram); dashBox(charts.boxes); dashScatter(charts.plots); dashHeat(charts.heat);
  dashTable(); dashMap(true);
}

function dashPie(lots) {
  const rows = STATUSES.map(s => [s, lots.filter(l => l.status === s)]).filter(r => r[1].length);
  draw('tpie', frame({
    tooltip: { confine: true, formatter: p => tip(p.name, `${p.value} ${t('lotsWord')}`, `${number(p.percent)} %`) },
    series: [{ type: 'pie', radius: ['40%', '68%'], itemStyle: { borderColor: '#fff', borderWidth: 2 }, label: { color: INK, formatter: p => `${p.name}\n${p.value}` },
      data: rows.map(([s, l]) => ({ name: t(`s_${s}`), value: l.length, itemStyle: { color: STATUS_LOOK[s].color } })) }]
  }), [t('status'), t('lotsWord'), 'kg'], rows.map(([s, l]) => [t(`s_${s}`), l.length, l.reduce((a, x) => a + x.kg, 0)]));
  explain('tpie', INSIGHTS.tpie(lots, wording));
}

function dashTime(time) {
  const dates = time.dates.map(d => new Date(`${d}T12:00:00`).toLocaleDateString(state.lang, time.unit === 'month' ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }));
  const axes = unit => ({ grid: { left: 78, right: 34, top: 34, bottom: 46 }, tooltip: { trigger: 'axis', confine: true, formatter: ps => tip(ps[0].axisValue, ...ps.map(p => `${p.seriesName} : ${short(p.value)}`)) },
    xAxis: xAxis(t(`per_${time.unit}`), { type: 'category', data: dates, boundaryGap: dates.length < 2, splitLine: { show: false } }), yAxis: yAxis(unit, { ...valueAxis, minInterval: 1, nameGap: 58 }) });
  const steps = [['initiated', '#257de0', 'circle'], ['validated', '#d99a1c', 'diamond'], ['exported', '#2f7d4f', 'triangle']], note = dates.length < 2 ? t('oneDay') : '';
  draw('tline', frame({ ...axes(t('lotsWord')), legend: { ...legend, data: steps.map(s => t(`st_${s[0]}`)) },
    series: steps.map(([k, color, symbol]) => ({ type: 'line', name: t(`st_${k}`), symbol, symbolSize: v => v || dates.length < 2 ? 9 : 0, lineStyle: { width: 2, color }, itemStyle: { color }, data: time[k] })) }),
  [t('date'), ...steps.map(s => t(`st_${s[0]}`))], dates.map((d, i) => [d, ...steps.map(s => time[s[0]][i])]), note);
  const areas = [['kgExported', '#2f7d4f', 'areaExported'], ['kgWaiting', '#d99a1c', 'areaWaiting']];
  draw('tarea', frame({ ...axes('kg'), legend: { ...legend, data: areas.map(a => t(a[2])) },
    series: areas.map(([k, color, name]) => ({ type: 'line', stack: 'kg', name: t(name), symbol: 'circle', symbolSize: 7, showSymbol: dates.length < 2, itemStyle: { color }, lineStyle: { color: '#fff', width: 2 }, areaStyle: { color, opacity: .85 }, data: time[k] })) }),
  [t('date'), ...areas.map(a => t(a[2]))], dates.map((d, i) => [d, time.kgExported[i], time.kgWaiting[i]]), note);
  explain('tline', INSIGHTS.tline(time, wording)); explain('tarea', INSIGHTS.tarea(time, wording));
}

function dashHist(h) {
  const rows = h ? h.counts.map((n, i) => [`${short(h.edges[i])} – ${short(h.edges[i + 1])}`, n]) : [];
  draw('thist', h && frame({
    tooltip: { confine: true, formatter: p => tip(`${p.name} kg`, `${p.value} ${t('deliveries')}`) },
    xAxis: xAxis(t('kgPerPlot'), { type: 'category', data: rows.map(r => r[0]), splitLine: { show: false }, axisLabel: { color: MUTED, hideOverlap: true, formatter: (_, i) => short(h.edges[i], 0) } }),
    yAxis: yAxis(t('deliveries'), { ...valueAxis, minInterval: 1 }), series: [{ type: 'bar', barCategoryGap: '4%', itemStyle: { color: BLUE, borderRadius: [4, 4, 0, 0] }, data: h.counts }]
  }), [t('kgPerPlot'), t('deliveries')], rows);
  const kept = new Set(dash.data.lots.filter(l => l.status !== 'rejected').map(l => l.id));
  explain('thist', INSIGHTS.thist(dash.data.supplies.filter(s => kept.has(s.lotId)), wording));
}

function dashBox(boxes) {
  draw('tbox', boxes.length ? width => frame({
    tooltip: { confine: true, formatter: p => p.seriesType === 'scatter' ? tip(p.name, `${t('outlier')} : ${short(p.value[1], 0)} kg/ha`) : tip(p.name, ...['max', 'q3', 'median', 'q1', 'min'].map((k, i) => `${t(k)} : ${short(boxes[p.dataIndex].box[4 - i], 0)} kg/ha`)) },
    grid: { left: 64, right: 18, top: 34, bottom: 92 }, xAxis: xAxis('', { type: 'category', data: boxes.map(b => b.code), splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, rotate: boxes.length > 10 ? 90 : (width - 82) / boxes.length < 100 ? 40 : 0 } }), yAxis: yAxis('kg/ha', valueAxis),
    series: [{ type: 'boxplot', boxWidth: [8, 40], itemStyle: { color: BLUE + '40', borderColor: BLUE, borderWidth: 2 }, data: boxes.map(b => b.box) }, { type: 'scatter', symbolSize: 9, itemStyle: { color: '#c2331f' }, data: boxes.flatMap((b, i) => b.outliers.map(v => [i, v])) }]
  }) : null, [t('lotWord'), t('plots'), ...['min', 'q1', 'median', 'q3', 'max'].map(k => t(k))], boxes.map(b => [b.code, b.n, ...b.box]), t('boxLotNote'));
  explain('tbox', INSIGHTS.tbox(boxes, { ...wording, n: v => number(v, 0) }));
}

function dashScatter(plots) {
  const known = plots.filter(p => p.areaHa > 0), many = p => p.lots.length > 1;
  const series = [[t('oneLot'), BLUE, 'circle', known.filter(p => !many(p))], [t('manyLots'), '#c2331f', 'triangle', known.filter(many)]].filter(s => s[3].length);
  draw('tscatter', series.length ? frame({ legend: { ...legend, data: series.map(s => s[0]) },
    tooltip: { confine: true, formatter: p => tip(p.data.name, `${short(p.value[0])} ha`, kg(p.value[1]), `${short(p.value[1] / p.value[0], 0)} kg/ha`, p.data.lots) },
    xAxis: xAxis(t('areaHa'), valueAxis), yAxis: yAxis('kg', valueAxis),
    series: series.map(([name, color, symbol, rows]) => ({ type: 'scatter', name, symbol, symbolSize: 11, itemStyle: { color, borderColor: '#fff', borderWidth: 1 }, data: rows.map(p => ({ name: p.plotCode, lots: p.lots.join(', '), value: [p.areaHa, p.kg] })) }))
  }) : null, [t('plotCode'), 'ha', 'kg', 'kg/ha', t('lotsWord')], known.map(p => [p.plotCode, p.areaHa, p.kg, p.kg / p.areaHa, p.lots.join(', ')]), t('scatterLotNote'));
  explain('tscatter', INSIGHTS.tscatter(plots, { ...wording, n: v => number(v, 0) }));
}

function dashHeat(h) {
  const top = Math.max(1, ...h.values.flat());
  draw('theat', h.findings.length ? frame({
    grid: { left: 196, right: 18, top: 10, bottom: 128 }, tooltip: { confine: true, formatter: p => tip(h.lots[p.value[0]], t(h.findings[p.value[1]]), h.findings[p.value[1]] === 'no_legal_ref' ? (p.value[2] ? t('yes') : t('no')) : `${p.value[2]} ${t('plots').toLowerCase()}`) },
    xAxis: axis('', { type: 'category', data: h.lots, splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, rotate: h.lots.length > 10 ? 90 : 40 } }),
    yAxis: axis('', { type: 'category', inverse: true, data: h.findings.map(f => t(f)), splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, width: 184, overflow: 'break', fontSize: 11 } }),
    visualMap: { min: 0, max: top, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 140, itemWidth: 12, calculable: false, text: [String(top), '0'], inRange: { color: ['#f3f5f4', '#cfe0f7', '#6fa8e8', '#184f95'] } },
    series: [{ type: 'heatmap', itemStyle: { borderColor: '#fff', borderWidth: 2 }, label: { show: true }, data: h.values.flatMap((row, x) => row.map((v, y) => ({ value: [x, y, v], label: { show: v > 0, fontSize: 10, color: v > top * .6 ? '#fff' : INK } }))) }]
  }) : null, [t('lotWord'), ...h.findings.map(f => t(f))], h.values.map((row, i) => [h.lots[i], ...row]), h.findings.length ? t('heatLotNote') : t('heatLotNone'));
  if (h.findings.length) explain('theat', INSIGHTS.theat(dash.data.lots, wording));
}

// ---- table
const COLUMNS = [['code', 'lotWord'], ['fileRef', 'fileRef'], ['status', 'status'], ['destination', 'destination'], ['exporter', 'exporter'], ['buyer', 'buyer'], ['plots', 'plots'], ['kg', 'kg'], ['initiatedAt', 'st_initiated'], ['validatedAt', 'st_validated'], ['exportedAt', 'st_exported']];
const shown = (l, k) => k === 'status' ? t(`s_${l.status}`) : k === 'destination' ? countryName(l.destination) : k.endsWith('At') ? shortDay(l[k]) : k === 'kg' || k === 'plots' ? number(l[k], 2) : l[k];
function tableRows() {
  const find = $('lot-find').value.trim().toLowerCase(), only = $('lot-status').value, [key, way] = dash.sort;
  const sortable = l => ['kg', 'plots'].includes(key) || key.endsWith('At') || key === 'code' ? l[key] ?? '' : shown(l, key);
  return dash.data.lots.filter(l => (!only || l.status === only) && COLUMNS.map(c => shown(l, c[0])).join(' ').toLowerCase().includes(find))
    .sort((a, b) => { const x = sortable(a), y = sortable(b); return way * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), state.lang)); });
}
function dashTable() {
  const chosen = $('lot-status').value;
  $('lot-status').replaceChildren(el('option', { value: '', textContent: t('allStatuses') }), ...STATUSES.map(s => el('option', { value: s, textContent: t(`s_${s}`) }))); $('lot-status').value = chosen;
  $('lot-find').placeholder = $('lot-find').ariaLabel = t('findLot');
  const rows = tableRows();
  $('lot-table').replaceChildren(el('thead', {}, el('tr', {}, ...COLUMNS.map(([k, name]) => el('th', { ariaSort: dash.sort[0] === k ? (dash.sort[1] > 0 ? 'ascending' : 'descending') : 'none' },
    el('button', { textContent: `${t(name)}${dash.sort[0] === k ? (dash.sort[1] > 0 ? ' ▲' : ' ▼') : ''}`, onclick: () => { dash.sort = [k, dash.sort[0] === k ? -dash.sort[1] : 1]; dashTable(); } }))))),
  el('tbody', {}, ...rows.map(l => el('tr', {}, ...COLUMNS.map(([k]) => el('td', {}, k === 'code' ? el('button', { className: 'link', textContent: l.code, onclick: () => traced(openLot)(l.id) })
    : k === 'status' ? el('span', { className: `status s-${l.status}`, textContent: t(`s_${l.status}`) }) : shown(l, k)))))));
  $('lot-count').textContent = t('lotCount', rows.length, dash.data.lots.length);
  explain('ttable', INSIGHTS.ttable(rows, wording)); // follows the search and the status filter
}
$('lot-find').oninput = dashTable; $('lot-status').onchange = dashTable;
$('lots-csv').onclick = () => {
  // A cell that starts like a formula is defused, because a spreadsheet would run it.
  const cell = v => { let s = String(v ?? ''); if (typeof v !== 'number' && /^[=+\-@\t]/.test(s)) s = `'${s}`; return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [COLUMNS.map(c => t(c[1])), ...tableRows().map(l => COLUMNS.map(([k]) => k === 'kg' || k === 'plots' ? l[k] : k.endsWith('At') ? (l[k] ?? '').slice(0, 10) : shown(l, k)))];
  if (!$('demo').hidden) rows.unshift([t('demoShort')]);
  const a = el('a', { href: URL.createObjectURL(new Blob(['\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })), download: 'lots.csv' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---- map
function dashMap(fit) {
  const { lots, supplies } = dash.data;
  if (!dash.map) {
    dash.map = L.map('trace-map').setView([6.6, 20.9], 6);
    L.tileLayer(esri._url, { maxZoom: 19, attribution: esri.options.attribution }).addTo(dash.map);
  }
  const chosen = lots.some(l => l.id === dash.only) ? dash.only : '';
  $('map-lot').replaceChildren(el('option', { value: '', textContent: t('allLots') }), ...lots.map(l => el('option', { value: l.id, textContent: l.code }))); $('map-lot').value = chosen;
  const byId = new Map(lots.map(l => [l.id, l])), latest = new Map(), names = new Map();
  for (const s of supplies) {
    if (chosen && s.lotId !== chosen) continue;
    const lot = byId.get(s.lotId), before = latest.get(s.plotId);
    if (!before || lot.initiatedAt > before.initiatedAt) latest.set(s.plotId, lot);
    names.set(s.plotId, [...(names.get(s.plotId) ?? []), `${lot.code} : ${t(`s_${lot.status}`)}, ${kg(s.kg)}`]);
  }
  const about = f => tip(f.properties.plotCode, ...(names.get(f.id) ?? [t('noLot')]));
  dash.layer?.remove();
  dash.layer = L.geoJSON(state.plots, {
    style: f => { const lot = latest.get(f.id), look = STATUS_LOOK[lot?.status]; return look ? { color: look.color, dashArray: look.dash, weight: 3, fillOpacity: .5 } : { color: '#fff', weight: 1, fillOpacity: .08 }; },
    pointToLayer: (f, at) => L.circleMarker(at, { radius: 8 }),
    onEachFeature: (f, l) => l.bindTooltip(about(f))
  }).addTo(dash.map);
  dash.dots?.remove();
  dash.dots = dots(dash.map, state.plots.filter(f => latest.has(f.id)), f => STATUS_LOOK[latest.get(f.id).status].color, about);
  const shownStates = STATUSES.filter(s => [...latest.values()].some(l => l.status === s));
  $('map-key').replaceChildren(...shownStates.map(s => { const k = el('span', { className: 'key' }); k.style.setProperty('--c', STATUS_LOOK[s].color); return el('span', {}, k, t(`s_${s}`)); }), el('span', { className: 'muted', textContent: t('whiteOutline') }));
  const used = state.plots.filter(f => latest.has(f.id));
  explain('tmap', INSIGHTS.tmap(lots, supplies, state.plots.length, chosen, wording));
  dash.used = used; dash.needFit ||= !!fit;
  refitMap();
}
/** A map in a closed tab has no size: it is framed when its tab opens. */
function refitMap() {
  if (!dash.map || !$('trace-map').clientWidth) return;
  dash.map.invalidateSize();
  if (dash.needFit && dash.used.length) dash.map.fitBounds(L.geoJSON(dash.used).getBounds(), { padding: [30, 30], maxZoom: 16 });
  dash.needFit = false;
}
$('map-lot').onchange = () => { dash.only = $('map-lot').value; dashMap(true); };
new ResizeObserver(() => { if (!$('dash').hidden && dash.data) refit(); }).observe($('dash'));
