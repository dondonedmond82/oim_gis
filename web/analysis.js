'use strict';
/* Analysis page. Numbers come from the Python service (geo-service/app/analytics.py); this file only draws them. */

// Shape and colour together, so nobody has to tell red from green.
const RISK_LOOK = {
  high: { color: '#c2331f', symbol: 'triangle' }, more_info_needed: { color: '#d99a1c', symbol: 'diamond' },
  low: { color: '#2f7d4f', symbol: 'circle' }, not_analysed: { color: '#8a9590', symbol: 'rect' }
};
const GROUP_LOOK = [
  { color: '#8a9590', symbol: 'emptyCircle' }, // 0: isolated, or beyond the sixth group
  { color: '#257de0', symbol: 'circle' }, { color: '#f47230', symbol: 'triangle' }, { color: '#00b894', symbol: 'diamond' },
  { color: '#f2a600', symbol: 'rect' }, { color: '#ee7fac', symbol: 'pin' }, { color: '#008a17', symbol: 'arrow' }
];
const groupLook = g => GROUP_LOOK[g] || GROUP_LOOK[0];
const groupName = g => g ? t('group', g) : t('isolated');
const INK = '#1d2a26', MUTED = '#5b6964', LINE = '#e3e8e5', BLUE = '#257de0';

const analysis = { data: null, project: null, charts: {}, options: {}, waiting: new Set(), regression: null, clusters: null, stale: true };
const pick = { variable: 'areaHa', category: 'risk', x: 'areaHa', y: null, method: 'kmeans', k: '', distance: 1, vars: [], ownY: false, ownVars: false };

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const label = key => TEXT[state.lang][key] ?? key.replace(/^(attr|whisp):/, '') + (key.startsWith('whisp:') ? ' (Whisp)' : '');
const value = key => TEXT[state.lang][key] ?? key;
const short = (n, d = 2) => Math.abs(n) >= 1e6 || (n !== 0 && Math.abs(n) < 0.001) ? Number(n).toExponential(2) : number(n, Math.abs(n) < 0.1 ? 4 : d);

// ---- drawing helpers
const axis = (name, extra = {}) => ({
  name, nameLocation: 'middle', nameTextStyle: { color: MUTED }, axisLabel: { color: MUTED, hideOverlap: true },
  axisLine: { lineStyle: { color: '#aab5b0' } }, axisTick: { show: false }, splitLine: { lineStyle: { color: LINE } }, ...extra
});
const xAxis = (name, extra) => axis(name, { nameGap: 28, ...extra });
const yAxis = (name, extra) => axis(name, { nameGap: 48, ...extra });
const valueAxis = { type: 'value', axisLabel: { color: MUTED, hideOverlap: true, formatter: v => short(v) } };
const frame = (extra = {}) => ({
  animation: false, textStyle: { fontFamily: getComputedStyle(document.body).fontFamily, color: INK },
  grid: { left: 64, right: 18, top: 34, bottom: 46 }, tooltip: { trigger: 'item', confine: true }, ...extra
});
const legend = { top: 0, left: 0, icon: undefined, itemWidth: 12, itemHeight: 12, textStyle: { color: INK } };
const tip = (title, ...lines) => `<b>${esc(title)}</b><br>${lines.map(esc).join('<br>')}`;

/** Puts a chart on the page. In a closed tab it has no size, so it waits until refit() finds room for it. */
function paint(id) {
  const box = $(`card-${id}`).querySelector('.chart'), option = analysis.options[id];
  if (!box.clientWidth) { analysis.waiting.add(id); return; }
  analysis.waiting.delete(id);
  analysis.charts[id] ??= echarts.init(box, null, { renderer: 'svg' });
  analysis.charts[id].resize();
  analysis.charts[id].setOption(typeof option === 'function' ? option(box.clientWidth) : option, true);
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', $(`card-${id}`).querySelector('h3').textContent);
}
/** After a tab opens or the page changes size: draws the charts that were waiting, adjusts the visible ones. */
function refit() {
  for (const id of Object.keys(analysis.options)) {
    if (!$(`card-${id}`).querySelector('.chart').clientWidth) continue;
    if (analysis.waiting.has(id) || typeof analysis.options[id] === 'function') paint(id); else analysis.charts[id].resize();
  }
  refitMap();
}

/** Draws one chart, and the same numbers as a table for anyone who cannot use the picture.
 *  An option can be a function of the chart's width, when labels have to follow it. */
function draw(id, option, head, rows, note = '') {
  const card = $(`card-${id}`), box = card.querySelector('.chart');
  card.querySelector('.note').textContent = note;
  explain(id, []); // the previous summary no longer applies
  box.hidden = !option;
  if (option) { analysis.options[id] = option; paint(id); } else { delete analysis.options[id]; analysis.waiting.delete(id); }
  card.querySelector('details:has(.data)').hidden = !rows.length;
  card.querySelector('.data').replaceChildren(
    el('thead', {}, el('tr', {}, ...head.map(h => el('th', { textContent: h })))),
    el('tbody', {}, ...rows.slice(0, 500).map(r => el('tr', {}, ...r.map(c => el('td', { textContent: typeof c === 'number' ? short(c) : c }))))));
}

/** How insights.js writes values: words, numbers, percentages, weights, dates. */
const wording = { word: k => RISKS.includes(k) ? t(k) : TEXT[state.lang][k] ?? label(k), n: v => short(v), pct: v => `${v > 0 && v < 1 ? t('under1') : number(v, 0)}${state.lang === 'fr' ? ' ' : ''}%`, kg: v => `${number(v, 0)} kg`, day: d => new Date(`${d}T12:00:00`).toLocaleDateString(state.lang, { dateStyle: 'medium' }),
  group: g => groupName(g), country: c => countryName(c) };
/** Writes the description of a chart. */
function explain(id, lines) {
  $(`card-${id}`).querySelector('.insight').replaceChildren(...lines.map(([key, ...args]) => el('p', { textContent: t(key, ...args).replace(/ (?=[»:%])|(?<=«) /g, '\u00a0') }))); // no line break inside « » or before %
}
/** Joins the description and the notes of every chart; style.css puts them beside the picture, or above it when there is less room. */
document.querySelectorAll('article[id^="card-"]').forEach(card => {
  const story = el('div', { className: 'story' }, el('div', { className: 'insight' }), card.querySelector('.note') ?? el('p', { className: 'note' }));
  const split = el('div', { className: 'split' }), picture = card.querySelector('.chart, .picture-area');
  picture.replaceWith(split);
  split.append(story, picture);
});

function options(select, keys, chosen, name = label) {
  select.replaceChildren(...keys.map(k => el('option', { value: k, textContent: name(k) })));
  select.value = chosen;
}
const has = (r, k) => typeof r[k] === 'number';

// ---- the nine charts
function drawPie(records) {
  const rows = RISKS.map(r => [r, records.filter(x => x.risk === r).length]).filter(r => r[1]);
  draw('pie', frame({
    tooltip: { confine: true, formatter: p => tip(p.name, `${p.value} ${t('plots').toLowerCase()}`, `${number(p.percent)} %`) },
    series: [{ type: 'pie', radius: '68%', center: ['50%', '52%'], itemStyle: { borderColor: '#fff', borderWidth: 2 },
      label: { color: INK, formatter: p => `${p.name}\n${p.value} (${number(p.percent, 0)} %)` },
      data: rows.map(([r, n]) => ({ name: t(r), value: n, itemStyle: { color: RISK_LOOK[r].color } })) }]
  }), [t('result'), t('plots')], rows.map(([r, n]) => [t(r), n]));
  explain('pie', INSIGHTS.pie(records, wording));
}

function drawBar(records) {
  const key = pick.category, sums = new Map();
  for (const r of records) if (r[key]) sums.set(r[key], (sums.get(r[key]) || 0) + (r.areaHa || 0));
  const rows = key === 'risk' ? RISKS.filter(r => sums.has(r)).map(r => [r, sums.get(r)]) : [...sums].sort((a, b) => b[1] - a[1]);
  draw('bar', width => frame({
    tooltip: { confine: true, formatter: p => tip(p.name, `${number(p.value)} ha`) },
    xAxis: xAxis('', { type: 'category', data: rows.map(r => value(r[0])), splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, width: Math.max(44, (width - 88) / rows.length - 6), overflow: 'break' } }),
    yAxis: yAxis('ha', valueAxis),
    series: [{ type: 'bar', barMaxWidth: 48, label: { show: true, position: 'top', color: INK, formatter: p => number(p.value) },
      data: rows.map(([k, v]) => ({ value: v, itemStyle: { color: key === 'risk' ? RISK_LOOK[k].color : BLUE, borderRadius: [4, 4, 0, 0] } })) }]
  }), [label(key), 'ha'], rows.map(([k, v]) => [value(k), v]));
  explain('bar', INSIGHTS.bar(rows, { ...wording, word: value }));
}

function drawBarh(records) {
  const key = pick.variable;
  const rows = records.filter(r => has(r, key)).sort((a, b) => b[key] - a[key]).slice(0, 15);
  draw('barh', frame({
    legend: { ...legend, data: RISKS.filter(r => rows.some(x => x.risk === r)).map(t) },
    grid: { left: 84, right: 24, top: 34, bottom: 46 },
    tooltip: { confine: true, formatter: p => tip(p.name, `${label(key)} : ${short(p.value)}`, p.seriesName) },
    xAxis: xAxis(label(key), valueAxis),
    yAxis: axis('', { type: 'category', inverse: true, data: rows.map(r => r.plotCode), splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, width: 74, overflow: 'truncate' } }),
    series: RISKS.filter(r => rows.some(x => x.risk === r)).map(risk => ({ type: 'bar', stack: 'one', name: t(risk), barMaxWidth: 14,
      itemStyle: { color: RISK_LOOK[risk].color, borderRadius: [0, 4, 4, 0] }, data: rows.map(r => r.risk === risk ? r[key] : null) }))
  }), [t('plotCode'), label(key), t('result')], rows.map(r => [r.plotCode, r[key], t(r.risk)]));
  explain('barh', INSIGHTS.barh(rows, key, records.filter(r => has(r, key)).map(r => r[key]), wording));
}

function drawHist() {
  const h = analysis.data.variables[pick.variable].histogram;
  const rows = h.counts.map((n, i) => [`${short(h.edges[i])} – ${short(h.edges[i + 1])}`, n]);
  draw('hist', frame({
    tooltip: { confine: true, formatter: p => tip(p.name, `${p.value} ${t('plots').toLowerCase()}`) },
    xAxis: xAxis(label(pick.variable), { type: 'category', data: rows.map(r => r[0]), splitLine: { show: false },
      axisLabel: { color: MUTED, hideOverlap: true, formatter: (_, i) => short(h.edges[i]) } }),
    yAxis: yAxis(t('plots'), { ...valueAxis, minInterval: 1 }),
    series: [{ type: 'bar', barCategoryGap: '4%', itemStyle: { color: BLUE, borderRadius: [4, 4, 0, 0] }, data: h.counts }]
  }), [label(pick.variable), t('plots')], rows);
  explain('hist', INSIGHTS.hist(analysis.data.records.filter(r => has(r, pick.variable)).map(r => r[pick.variable]), pick.variable, wording));
}

function drawBox() {
  const boxes = analysis.data.variables[pick.variable].boxes, risks = RISKS.filter(r => boxes[r]);
  draw('box', frame({
    tooltip: { confine: true, formatter: p => p.seriesType === 'scatter' ? tip(p.name, `${t('outlier')} : ${short(p.value[1])}`)
      : tip(p.name, ...['max', 'q3', 'median', 'q1', 'min'].map((k, i) => `${t(k)} : ${short(boxes[risks[p.dataIndex]].box[4 - i])}`)) },
    xAxis: xAxis('', { type: 'category', data: risks.map(t), splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, width: 90, overflow: 'break' } }),
    yAxis: yAxis(label(pick.variable), { ...valueAxis, scale: true }),
    series: [
      { type: 'boxplot', boxWidth: [12, 44], data: risks.map(r => ({ value: boxes[r].box, itemStyle: { color: RISK_LOOK[r].color + '40', borderColor: RISK_LOOK[r].color, borderWidth: 2 } })) },
      { type: 'scatter', symbolSize: 8, itemStyle: { color: INK }, data: risks.flatMap((r, i) => boxes[r].outliers.map(v => [i, v])) }]
  }), [t('result'), t('plots'), ...['min', 'q1', 'median', 'q3', 'max'].map(k => t(k))], risks.map(r => [t(r), boxes[r].n, ...boxes[r].box]),
  t('boxNote'));
  explain('box', INSIGHTS.box(boxes, wording));
}

function drawHistory() {
  const h = analysis.data.history, cycles = [...new Set(h.map(r => r.cycle))], risks = RISKS.filter(r => h.some(x => x.risk === r));
  const at = (c, r, k) => h.find(x => x.cycle === c && x.risk === r)?.[k] ?? 0;
  const note = cycles.length < 2 ? t('needCycles') : '';
  for (const [id, key, unit] of [['line', 'plots', t('plots')], ['area', 'areaHa', 'ha']]) {
    draw(id, cycles.length ? frame({
      legend: { ...legend, data: risks.map(t) }, grid: { left: 64, right: 40, top: 34, bottom: 46 },
      tooltip: { trigger: 'axis', confine: true, formatter: ps => tip(ps[0].axisValue, ...ps.map(p => `${p.seriesName} : ${short(p.value)}`)) },
      xAxis: xAxis('', { type: 'category', boundaryGap: cycles.length < 2, data: cycles.map(c => t('cycleN', c)), splitLine: { show: false } }),
      yAxis: yAxis(unit, valueAxis),
      series: risks.map(r => ({ type: 'line', name: t(r), symbol: RISK_LOOK[r].symbol, symbolSize: 9, lineStyle: { width: 2, color: id === 'area' ? '#fff' : RISK_LOOK[r].color },
        itemStyle: { color: RISK_LOOK[r].color }, ...(id === 'area' ? { stack: 'total', areaStyle: { color: RISK_LOOK[r].color, opacity: .85 } } : {}),
        data: cycles.map(c => at(c, r, key)) }))
    }) : null, [t('cycleWord'), ...risks.map(t)], cycles.map(c => [String(c), ...risks.map(r => at(c, r, key))]), note);
    explain(id, INSIGHTS[id](h, wording));
  }
}

function drawHeat() {
  const { variables, values } = analysis.data.correlation, names = variables.map(label);
  const two = v => number(Math.abs(v) < 0.005 ? 0 : v, 2);
  const cells = values.flatMap((row, y) => row.map((v, x) => ({ value: [x, y, v ?? '-'], label: { color: Math.abs(v) > .7 ? '#fff' : INK } })));
  draw('heat', variables.length > 1 ? frame({
    grid: { left: 150, right: 18, top: 10, bottom: 130 },
    tooltip: { confine: true, formatter: p => tip(`${names[p.value[0]]} × ${names[p.value[1]]}`, p.value[2] === '-' ? '–' : two(p.value[2])) },
    xAxis: axis('', { type: 'category', data: names, splitLine: { show: false }, axisLabel: { color: MUTED, rotate: 45, interval: 0, width: 110, overflow: 'truncate' } }),
    yAxis: axis('', { type: 'category', inverse: true, data: names, splitLine: { show: false }, axisLabel: { color: MUTED, interval: 0, width: 140, overflow: 'truncate' } }),
    visualMap: { min: -1, max: 1, precision: 1, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 140, itemWidth: 12, calculable: false, text: ['+1', '−1'],
      inRange: { color: ['#dc3c3d', '#efefef', '#2370cd'] } },
    series: [{ type: 'heatmap', data: cells, itemStyle: { borderColor: '#fff', borderWidth: 2 },
      label: { show: true, formatter: p => p.value[2] === '-' ? '' : two(p.value[2]), fontSize: 11 } }]
  }) : null, ['', ...names], values.map((row, i) => [names[i], ...row.map(v => v ?? '–')]), t('heatNote'));
  explain('heat', INSIGHTS.heat(variables, values, { ...wording, n: two }));
}

async function drawScatter() {
  const { x, y } = pick, project = state.project;
  if (!y) return draw('scatter', null, [], [], t('not_enough_data'));
  let fit = null, note;
  try {
    fit = await api(`/projects/${project.id}/analytics/regression`, { x, y });
    note = [t('regLine', short(fit.slope, 3), fit.intercept < 0 ? '−' : '+', short(Math.abs(fit.intercept), 3)),
      t('regFit', number(fit.r2, 2), fit.p < 0.001 ? '< 0.001'.replace('.', state.lang === 'fr' ? ',' : '.') : `= ${number(fit.p, 3)}`, fit.n),
      t('regSlope', short(fit.slopeCi95[0], 3), short(fit.slopeCi95[1], 3)),
      fit.n < 20 ? t('regFew') : null, fit.p >= 0.05 ? t('regWeak') : null, t('regCause')].filter(Boolean).join('\n');
  } catch (e) { note = e.message; }
  if (state.project !== project || pick.x !== x || pick.y !== y) return; // answered too late
  const used = analysis.data.records.filter(r => has(r, x) && has(r, y)), risks = RISKS.filter(k => used.some(r => r.risk === k));
  draw('scatter', frame({
    legend: { ...legend, data: [...risks.map(t), ...(fit ? [t('regression')] : [])] },
    tooltip: { confine: true, formatter: p => p.seriesType === 'line' ? esc(t('regression')) : tip(p.data.name, `${label(x)} : ${short(p.value[0])}`, `${label(y)} : ${short(p.value[1])}`, p.seriesName) },
    xAxis: xAxis(label(x), { ...valueAxis, scale: true }), yAxis: yAxis(label(y), { ...valueAxis, scale: true }),
    series: [...risks.map(k => ({ type: 'scatter', name: t(k), symbol: RISK_LOOK[k].symbol, symbolSize: 11, itemStyle: { color: RISK_LOOK[k].color, borderColor: '#fff', borderWidth: 1 },
      data: used.filter(r => r.risk === k).map(r => ({ name: r.plotCode, value: [r[x], r[y]] })) })),
    ...(fit ? [{ type: 'line', name: t('regression'), symbol: 'none', lineStyle: { color: INK, width: 2 }, itemStyle: { color: INK }, data: fit.line }] : [])]
  }), [t('plotCode'), label(x), label(y), t('result')], used.map(r => [r.plotCode, r[x], r[y], t(r.risk)]), note);
  explain('scatter', INSIGHTS.scatter(fit, x, y, wording));
}

// ---- clustering
async function runClusters() {
  const project = state.project, body = { method: pick.method, variables: pick.vars };
  if (pick.method === 'spatial') body.distanceKm = Number(pick.distance); else if (pick.k) body.k = Number(pick.k);
  let c;
  try { c = await api(`/projects/${project.id}/analytics/clusters`, body); } catch (e) {
    analysis.clusters = null; $('on-map').disabled = true; $('groups').replaceChildren();
    return draw('cluster', null, [], [], e.message);
  }
  if (state.project !== project) return;
  analysis.clusters = c;
  $('on-map').disabled = false;
  drawClusters();
}

function drawClusters() {
  const c = analysis.clusters;
  if (!c) return;
  const [x, y] = c.method === 'spatial' ? ['lon', 'lat'] : [c.variables[0], c.variables[1] ?? (c.variables[0] === 'areaHa' ? 'lat' : 'areaHa')];
  const used = analysis.data.records.filter(r => r.id in c.assignments && has(r, x) && has(r, y));
  const biggest = c.groups.filter(g => g.group > 0 && g.group <= 6).map(g => g.group), rest = r => !biggest.includes(c.assignments[r.id]);
  const series = biggest.map(g => [groupName(g), groupLook(g), used.filter(r => c.assignments[r.id] === g)]);
  if (used.some(rest)) series.push([t(c.groups.some(g => g.group > 6) ? 'otherGroups' : 'isolated'), groupLook(0), used.filter(rest)]);
  const note = [c.method === 'spatial' ? t('spatialNote', number(pick.distance, 2)) : t('silhouette', c.silhouette == null ? '–' : number(c.silhouette, 2)),
    c.ignored ? t('ignored', c.ignored) : null, c.variables.length > 2 ? t('twoShown') : null].filter(Boolean).join('\n');
  draw('cluster', frame({
    legend: { ...legend, data: series.map(s => s[0]) },
    tooltip: { confine: true, formatter: p => tip(p.data.name, p.seriesName, `${label(x)} : ${short(p.value[0])}`, `${label(y)} : ${short(p.value[1])}`) },
    xAxis: xAxis(label(x), { ...valueAxis, scale: true }), yAxis: yAxis(label(y), { ...valueAxis, scale: true }),
    series: series.map(([name, look, rs]) => ({ type: 'scatter', name, symbol: look.symbol, symbolSize: 12, itemStyle: { color: look.color, borderColor: '#fff', borderWidth: look.symbol === 'emptyCircle' ? 0 : 1 },
      data: rs.map(r => ({ name: r.plotCode, value: [r[x], r[y]] })) }))
  }), [t('plotCode'), t('groupWord'), label(x), label(y)], used.map(r => [r.plotCode, groupName(c.assignments[r.id]), r[x], r[y]]), note);
  explain('cluster', INSIGHTS.cluster(c, wording));
  $('groups').replaceChildren(
    el('thead', {}, el('tr', {}, ...[t('groupWord'), t('plots'), 'ha', t('high'), ...c.variables.map(v => t('mean', label(v)))].map(h => el('th', { textContent: h })))),
    el('tbody', {}, ...c.groups.map(g => {
      const key = el('span', { className: 'key' });
      key.style.setProperty('--c', groupLook(g.group).color);
      return el('tr', {}, el('td', {}, key, groupName(g.group)), ...[g.plots, g.areaHa, g.highRisk, ...c.variables.map(v => g.means[v])].map(n => el('td', { textContent: short(n) })));
    })));
}

function drawClusterControls() {
  const spatial = pick.method === 'spatial';
  $('k-field').hidden = $('vars-field').hidden = spatial; $('distance-field').hidden = !spatial;
  options($('method'), ['kmeans', 'hierarchical', 'spatial'], pick.method, t);
  options($('k'), ['', '2', '3', '4', '5', '6'], pick.k, k => k || t('auto'));
  $('vars').replaceChildren(...analysis.data.numeric.slice(0, 16).map(v => el('label', { className: 'choice' },
    el('input', { type: 'checkbox', value: v, checked: pick.vars.includes(v) }), label(v))));
}

// ---- page
function drawAnalysis() {
  const d = analysis.data, ready = d && d.numeric.length > 0;
  $('no-analysis').hidden = !!ready; $('cards').hidden = !ready;
  if (!ready) return;
  // Keep the user's choices when they still exist in this project.
  if (!d.numeric.includes(pick.variable)) pick.variable = d.numeric[0];
  if (!d.categories.includes(pick.category)) pick.category = 'risk';
  if (!d.numeric.includes(pick.x)) pick.x = d.numeric[0];
  if (!pick.ownY || !d.numeric.includes(pick.y) || pick.y === pick.x) pick.y = d.numeric.find(v => v.startsWith('whisp:') && v !== pick.x) ?? d.numeric.find(v => v !== pick.x) ?? null;
  pick.vars = pick.vars.filter(v => d.numeric.includes(v));
  if (!pick.ownVars || !pick.vars.length) pick.vars = [...new Set(['areaHa', d.numeric.find(v => v.startsWith('whisp:')) ?? 'compactness'])].filter(v => d.numeric.includes(v));
  options($('variable'), d.numeric, pick.variable); options($('category'), d.categories, pick.category);
  options($('x'), d.numeric, pick.x); options($('y'), d.numeric.filter(v => v !== pick.x), pick.y);
  drawPie(d.records); drawBar(d.records); drawBarh(d.records); drawHist(); drawBox(); drawHistory(); drawHeat();
  drawClusterControls();
  return Promise.all([drawScatter(), analysis.clusters ? drawClusters() : runClusters()]);
}

async function loadAnalysis() {
  const project = state.project;
  if (analysis.project !== project?.id) Object.assign(analysis, { project: project?.id, clusters: null, data: null });
  if (project && (analysis.stale || !analysis.data)) {
    const data = await api(`/projects/${project.id}/analytics`);
    if (state.project !== project) return;
    Object.assign(analysis, { data, stale: false, clusters: null });
  }
  await drawAnalysis();
}

const analysisError = e => { $('no-analysis').hidden = false; $('no-analysis').textContent = e.message; };
const onPage = fn => async (...a) => { try { await fn(...a); } catch (e) { analysisError(e); } };

/** Called by app.js whenever plots, results, project or language change. */
function analysisChanged(dataChanged) {
  if (dataChanged) analysis.stale = true;
  $('no-analysis').textContent = t('noAnalysis');
  if (!$('analysis').hidden) onPage(loadAnalysis)();
}

$('variable').onchange = e => { pick.variable = e.target.value; drawHist(); drawBox(); drawBarh(analysis.data.records); };
$('category').onchange = e => { pick.category = e.target.value; drawBar(analysis.data.records); };
$('x').onchange = e => { pick.x = e.target.value; if (pick.y === pick.x) pick.y = analysis.data.numeric.find(v => v !== pick.x);
  options($('y'), analysis.data.numeric.filter(v => v !== pick.x), pick.y); onPage(drawScatter)(); };
$('y').onchange = e => { pick.y = e.target.value; pick.ownY = true; onPage(drawScatter)(); };
$('method').onchange = e => { pick.method = e.target.value; drawClusterControls(); onPage(runClusters)(); };
$('k').onchange = e => { pick.k = e.target.value; onPage(runClusters)(); };
$('distance').onchange = e => { if (e.target.checkValidity() && e.target.value) { pick.distance = e.target.value; onPage(runClusters)(); } };
$('vars').onchange = e => {
  const chosen = [...$('vars').querySelectorAll(':checked')].map(i => i.value);
  if (!chosen.length || chosen.length > 10) { e.target.checked = !e.target.checked; return; }
  pick.vars = chosen; pick.ownVars = true; onPage(runClusters)();
};
$('on-map').onclick = () => { showGroups(analysis.clusters); showTab('map'); drawMap(true); };
new ResizeObserver(() => { if (!$('analysis').hidden) refit(); }).observe($('analysis'));
