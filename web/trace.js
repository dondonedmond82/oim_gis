'use strict';
/* Traceability page: a lot goes through initiation, checking, validation and export. The rules live in the Java API. */

const STEPS = ['initiated', 'checked', 'validated', 'exported'];
const DONE = { draft: 1, blocked: 1, rejected: 1, checked: 2, validated: 3, exported: 4 }; // steps completed per status
const trace = { project: null, lots: [], lot: null, countries: null, editing: null };
const kg = n => `${number(n, 2)} kg`;
const when = iso => new Date(iso).toLocaleString(state.lang, { dateStyle: 'medium', timeStyle: 'short' });
const day = iso => new Date(`${iso}T12:00:00`).toLocaleDateString(state.lang, { dateStyle: 'medium' });
const countryName = code => new Intl.DisplayNames([state.lang], { type: 'region' }).of(code);
const traceSay = (text, bad = true) => { $('trace-message').textContent = text; $('trace-message').className = bad ? 'bad' : ''; };
const traced = fn => async (...a) => { try { traceSay(''); await fn(...a); } catch (e) { traceSay(e.message); } };

const field = (name, input) => el('label', {}, t(name), Object.assign(input, { name }));
const text = (name, value = '', required = true, max = 200) => field(name, el('input', { value, required, maxLength: max }));
const lastCheck = lot => [...lot.events].reverse().find(e => e.data.findings)?.data;

const importable = yes => { for (const id of ['new-lot', 'lot-file', 'lot-template']) $(id).disabled = !yes; $('import-lot').classList.toggle('off', !yes); };

function drawLots() {
  importable(state.plots.length > 0);
  const drafts = trace.lots.filter(l => l.status === 'draft').length, find = $('lots-find').value.trim().toLowerCase();
  $('check-all').hidden = drafts < 2 || !can('prepare_lots');
  $('check-all').textContent = t('checkAll', drafts);
  $('lots-find').hidden = trace.lots.length <= 10;
  $('lots-find').placeholder = $('lots-find').ariaLabel = t('findLot');
  const shownLots = trace.lots.filter(l => [l.code, l.fileRef, l.buyer, countryName(l.destination), t(`s_${l.status}`)].join(' ').toLowerCase().includes(find));
  $('lots-more').hidden = shownLots.length <= 200;
  $('lots-more').textContent = t('lotsMore', number(shownLots.length, 0));
  $('lots').replaceChildren(...shownLots.slice(0, 200).map(l => el('li', {}, el('button', { onclick: () => traced(openLot)(l.id), ariaCurrent: String(trace.lot?.id === l.id) },
    el('span', {}, el('b', { textContent: l.code }), el('br'), `${l.fileRef ? `${l.fileRef} · ` : ''}${kg(l.quantityKg)} → ${countryName(l.destination)}`),
    el('span', { className: `status s-${l.status}`, textContent: t(`s_${l.status}`) })))));
  $('no-lots').hidden = trace.lots.length > 0 || !!trace.editing;
}

// ---- preparing a lot
/** lot has an id when it is being corrected, a file name when it comes from an import, and is null when typed in. */
function lotForm(lot) {
  const v = lot || { origin: 'CF', destination: 'FR', plots: [] };
  const known = new Map(v.plots.map(p => [p.plotId, p.quantityKg]));
  const countries = chosen => el('select', {}, ...trace.countries.map(c => [countryName(c), c]).sort((a, b) => a[0].localeCompare(b[0], state.lang))
    .map(([n, c]) => el('option', { value: c, textContent: n, selected: c === chosen })));
  const date = (name, value) => field(name, el('input', { type: 'date', required: true, value: value || '' }));
  const total = el('b');
  const rows = [...state.plots].sort((a, b) => known.has(b.id) - known.has(a.id)).map(f => { // the lot's own plots first
    const p = f.properties;
    const box = el('input', { type: 'checkbox', checked: known.has(f.id), ariaLabel: p.plotCode });
    const qty = el('input', { type: 'number', min: '0.01', step: '0.01', max: '100000000', value: known.get(f.id) ?? '', disabled: !box.checked, required: true, ariaLabel: `${p.plotCode}, kg` });
    box.onchange = () => { qty.disabled = !box.checked; if (box.checked && !qty.value && p.harvestKg > 0) qty.value = p.harvestKg; count(); };
    qty.oninput = () => count();
    return { id: f.id, code: p.plotCode, box, qty, row: el('tr', {}, el('td', {}, box), el('td', { textContent: p.plotCode }), el('td', { textContent: number(p.areaHa, 2) }),
      el('td', {}, coloured(el('span', { className: 'key' }), riskOf(f)), t(riskOf(f)), p.decision ? ` · ${t(p.decision)}` : ''), el('td', {}, qty)) };
  });
  const count = () => {
    const on = rows.filter(r => r.box.checked);
    total.textContent = t('lotTotal', on.length, kg(on.reduce((s, r) => s + Number(r.qty.value || 0), 0)));
  };
  const setAll = on => { rows.forEach(r => { if (!r.row.hidden && r.box.checked !== on) { r.box.checked = on; r.box.onchange(); } }); };
  const filter = el('input', { type: 'search', placeholder: t('filterPlots'), ariaLabel: t('filterPlots'), oninput: e => rows.forEach(r => { r.row.hidden = !r.code.toLowerCase().includes(e.target.value.trim().toLowerCase()); }) });
  count();

  const form = el('form', { className: 'lot-form' },
    el('h2', { textContent: lot?.id ? t('reviseLot', lot.code) : t('newLot') }),
    lot?.file ? el('p', { className: 'ok', textContent: t('importedLot', lot.file) }) : null,
    el('div', { className: 'fields' },
      text('description', v.description || '', true, 300), field('hsCode', el('input', { value: v.hsCode || '', pattern: '\\d{4,10}', title: t('hsHelp'), maxLength: 10 })),
      field('origin', countries(v.origin)), field('destination', countries(v.destination)),
      text('exporter', v.exporter), text('buyer', v.buyer), date('harvestFrom', v.harvestFrom), date('harvestTo', v.harvestTo),
      text('legalRef', v.legalRef, false, 500)),
    el('h3', { textContent: t('lotPlots') }), el('p', { className: 'note', textContent: t('lotPlotsHelp') }),
    el('div', { className: 'controls' }, filter, el('button', { type: 'button', textContent: t('selectAll'), onclick: () => setAll(true) }), el('button', { type: 'button', textContent: t('selectNone'), onclick: () => setAll(false) }), total),
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...['', t('plotCode'), 'ha', t('result'), 'kg'].map(h => el('th', { textContent: h })))), el('tbody', {}, ...rows.map(r => r.row)))),
    el('div', { className: 'row' }, el('button', { className: 'primary', textContent: t('saveLot') }), el('button', { type: 'button', textContent: t('cancel'), onclick: () => { trace.editing = null; drawTrace(); } })));
  form.onsubmit = traced(async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    if (lot?.file) body.note = t('fromFile', lot.file, lot.fileHash);
    body.plots = rows.filter(r => r.box.checked).map(r => ({ plotId: r.id, quantityKg: Number(r.qty.value) }));
    if (!body.plots.length) throw new Error(t('no_lot_plots'));
    const saved = await api(lot?.id ? `/lots/${lot.id}/revise` : `/projects/${state.project.id}/lots`, body);
    trace.editing = null;
    await loadLots(saved);
    toast(t('lotSaved', saved.code));
  });
  return form;
}

/** What an imported file holds, before anything is saved. */
function bulkForm(file) {
  const total = list => list.reduce((a, b) => a + b, 0), weight = l => total(l.plots.map(p => p.quantityKg));
  const save = el('button', { className: 'primary', textContent: t('importAll', file.lots.length) });
  save.onclick = traced(async () => {
    save.disabled = true;
    try {
      const { saved } = await api(`/projects/${state.project.id}/lots/import`, { lots: file.lots, note: t('fromFile', file.file, file.fileHash) });
      trace.editing = null; trace.lot = null;
      await loadLots();
      toast(t('importedAll', saved));
    } finally { save.disabled = false; }
  });
  return el('div', { className: 'lot-form' }, el('h2', { textContent: t('bulkTitle', file.lots.length) }), el('p', { className: 'note', textContent: t('bulkHelp', file.file) }),
    el('p', { className: 'ok', textContent: t('bulkSum', file.lots.length, kg(total(file.lots.map(weight))), new Set(file.lots.flatMap(l => l.plots.map(p => p.plotId))).size, new Set(file.lots.map(l => l.destination)).size) }),
    el('div', { className: 'row' }, save, el('button', { textContent: t('cancel'), onclick: () => { trace.editing = null; drawTrace(); } })),
    el('div', { className: 'scroll tall' }, el('table', { className: 'bulk' }, el('thead', {}, el('tr', {}, ...['fileRef', 'description', 'destination', 'buyer', 'harvest', 'plots', 'quantity'].map(k => el('th', { textContent: t(k) })))),
      el('tbody', {}, ...file.lots.map(l => el('tr', {}, ...[l.fileRef, l.description, countryName(l.destination), l.buyer, `${day(l.harvestFrom)} – ${day(l.harvestTo)}`, number(l.plots.length, 0), kg(weight(l))].map(v => el('td', { textContent: v }))))))));
}

// ---- one lot
function stepper(lot) {
  const done = DONE[lot.status];
  return el('ol', { className: 'steps' }, ...STEPS.map((s, i) => {
    const event = i < done ? [...lot.events].reverse().find(e => e.step === s || (s === 'initiated' && e.step === 'revised')) : null;
    const node = el('li', { className: i < done ? 'done' : i === done ? 'now' : '' }, el('b', { textContent: `${i + 1}. ${t(`st_${s}`)}` }),
      el('small', { textContent: event ? `${event.actor}, ${when(event.at)}` : i === done ? t('nextStep') : '' }));
    return node;
  }));
}

function findings(check) {
  if (!check) return null;
  if (!check.findings.length) return el('p', { className: 'ok', textContent: t('allClear', check.plots.length) });
  return el('ul', { className: 'findings' }, ...[...check.findings].sort((a, b) => (a.level > b.level) - (a.level < b.level)).map(f => el('li', { className: f.level },
    el('b', { textContent: `${t(f.level)} : ` }), t(f.code), f.plots.length ? el('small', { textContent: ` (${f.plots.length}) ${f.plots.slice(0, 12).join(', ')}${f.plots.length > 12 ? '…' : ''}` }) : null)));
}

/** The form for whatever can happen next, or nothing when the lot is closed. */
function nextAction(lot) {
  const send = (step, form) => traced(async e => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const body = Object.fromEntries(new FormData(form));
    await api(`/lots/${lot.id}/${step}`, body);
    await loadLots(lot);
  });
  const form = el('form', { className: 'lot-form' }), who = el('p', { className: 'muted', textContent: t('signedAs', state.me.fullName) });
  const right = { checked: 'validate_lots', validated: 'export_lots', exported: null }[lot.status] ?? 'prepare_lots';
  if (lot.status !== 'exported' && !can(right)) return el('p', { className: 'waiting', textContent: t(`wait_${right}`) });
  const note = field('note', el('textarea', { rows: 2, maxLength: 2000 }));
  const main = (label, step) => { const b = el('button', { className: 'primary', textContent: t(label) }); form.onsubmit = send(step, form); return b; };
  if (['draft', 'blocked', 'rejected'].includes(lot.status)) {
    form.append(el('h3', { textContent: t('st_checked') }), el('p', { className: 'note', textContent: t(lot.status === 'draft' ? 'checkHelp' : 'fixHelp') }), el('div', { className: 'fields' }, who, note),
      el('div', { className: 'row' }, main('runCheck', 'check'), el('button', { type: 'button', textContent: t('editLot'), onclick: () => { trace.editing = lot; drawTrace(); } })));
  } else if (lot.status === 'checked') {
    const refuse = el('button', { type: 'button', textContent: t('reject') });
    refuse.onclick = e => { const n = note.querySelector('textarea'); n.required = true; send('reject', form)(e).finally(() => { n.required = false; }); };
    form.append(el('h3', { textContent: t('st_validated') }), el('p', { className: 'note', textContent: t('validateHelp') }), el('div', { className: 'fields' }, who, note),
      el('div', { className: 'row' }, main('validate', 'validate'), refuse));
  } else if (lot.status === 'validated') {
    form.append(el('h3', { textContent: t('st_exported') }), el('p', { className: 'note', textContent: t('exportHelp') }),
      el('div', { className: 'fields' }, field('exportDate', el('input', { type: 'date', required: true })), text('exitPoint'), text('transportRef'), text('statementRef', '', false), who, note),
      el('div', { className: 'row' }, main('recordExport', 'export')));
  } else return null;
  return form;
}

function drawLot() {
  const lot = trace.lot, check = lastCheck(lot);
  const facts = [['fileRef', lot.fileRef], ['description', lot.description], ['hsCode', lot.hsCode], ['origin', countryName(lot.origin)], ['destination', countryName(lot.destination)], ['exporter', lot.exporter], ['buyer', lot.buyer],
    ['harvest', `${day(lot.harvestFrom)} – ${day(lot.harvestTo)}`], ['legalRef', lot.legalRef], ['quantity', kg(lot.quantityKg)], ['plots', number(lot.plots.length, 0)]];
  $('lot').replaceChildren(...[
    el('h2', {}, lot.code, ' ', el('span', { className: `status s-${lot.status}`, textContent: t(`s_${lot.status}`) })),
    lot.integrity.valid ? null : el('p', { className: 'alarm', textContent: t('integrity_failed') }),
    check?.demo ? el('p', { className: 'alarm', textContent: t('demoLot') }) : null,
    stepper(lot),
    ['draft'].includes(lot.status) ? null : findings(check), nextAction(lot),
    el('dl', {}, ...facts.filter(f => f[1]).flatMap(([k, v]) => [el('dt', { textContent: t(k) }), el('dd', { textContent: v })])),
    el('p', { className: 'links' }, el('a', { href: `lot.html?id=${lot.id}`, target: '_blank', textContent: t('document') }), el('a', { href: `/api/lots/${lot.id}/plots.geojson`, textContent: t('lotGeojson') })),
    el('h3', { textContent: t('history') }),
    el('ol', { className: 'history' }, ...lot.events.map(e => el('li', {}, el('b', { textContent: t(e.step === 'checked' ? `ev_${e.status}` : `ev_${e.step}`) }), ` · ${e.actor} · ${when(e.at)}`,
      e.step !== 'checked' && e.status === 'blocked' ? ` · ${t('s_blocked')}` : '', e.note ? el('div', { textContent: e.note }) : null, el('small', { textContent: `${t('fingerprint')} ${e.hash.slice(0, 16)}…` })))
    )].filter(Boolean));
}

function drawTrace() {
  if (!state.project) { $('no-lots').hidden = false; $('lots').replaceChildren(); $('lot').replaceChildren(); importable(false); $('dash').hidden = false; $('dash-empty').hidden = false; $('dash-cards').hidden = true; $('lot').hidden = true; return; }
  drawLots();
  const board = !trace.editing && !trace.lot;
  $('dash').hidden = !board; $('lot').hidden = board;
  $('to-dash').setAttribute('aria-current', String(board));
  if (board) { traced(loadDash)(); return; }
  if (trace.editing?.lots) $('lot').replaceChildren(bulkForm(trace.editing));
  else if (trace.editing) $('lot').replaceChildren(lotForm(trace.editing === 'new' ? null : trace.editing));
  else drawLot();
}

async function openLot(id) {
  trace.lot = await api(`/lots/${id}`);
  trace.editing = null;
  drawTrace();
}
async function loadLots(open) {
  const project = state.project;
  if (trace.project !== project?.id) Object.assign(trace, { project: project?.id, lot: null, editing: null, lots: [] });
  if (project) {
    trace.countries ??= await api('/countries');
    const lots = await api(`/projects/${project.id}/lots`);
    if (state.project !== project) return;
    trace.lots = lots;
    const id = open?.id ?? trace.lot?.id;
    if (id) trace.lot = await api(`/lots/${id}`);
  }
  drawTrace();
}
/** Called by app.js when the project, its plots or the language change. A form being filled in is left alone. */
function traceChanged(languageOnly) {
  if ($('trace').hidden) return;
  if (languageOnly) drawTrace(); else if (!trace.editing || trace.project !== state.project?.id) traced(loadLots)();
}

// ---- importing a lot file
/** Accepts FR, France or french names in either language of the interface. */
function countryCode(text) {
  const wanted = text.trim().toLowerCase();
  return trace.countries.find(c => c.toLowerCase() === wanted || ['fr', 'en'].some(l => new Intl.DisplayNames([l], { type: 'region' }).of(c).toLowerCase() === wanted)) ?? null;
}
/** Excel in French often saves CSV in Windows-1252 rather than UTF-8. */
function decode(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}
$('lot-file').onchange = traced(async () => {
  const file = $('lot-file').files[0];
  if (!file) return;
  $('lot-file').value = '';
  if (!file.name.toLowerCase().endsWith('.csv')) throw new Error(t('lf_type'));
  if (file.size > 5e6) throw new Error(t('file_too_large'));
  const bytes = await file.arrayBuffer();
  const content = decode(bytes), plotIds = new Map(state.plots.map(f => [f.properties.plotCode, f.id]));
  const many = readLotsFile(content, plotIds, countryCode), { lot, errors } = many ? { errors: [] } : readLotFile(content, plotIds, countryCode);
  const refuse = lines => { throw new Error([t('lf_failed', file.name), ...lines.slice(0, 15).map(l => `• ${l}`), ...(lines.length > 15 ? [t('lf_more', lines.length - 15)] : [])].join('\n')); };
  if (many?.errors.length) refuse(many.errors.map(({ ref, error: [k, ...a] }) => `${ref ? `${ref} – ` : ''}${t(k, ...a)}`));
  if (errors.length) refuse(errors.map(([k, ...a]) => t(k, ...a)));
  const before = many ? many.lots.filter(l => trace.lots.some(x => x.fileRef === l.fileRef)).map(l => l.fileRef) : [];
  if (before.length) refuse([t('lf_before', before.length, before.slice(0, 10).join(', ') + (before.length > 10 ? '…' : ''))]);
  // The fingerprint lets anyone prove later which file the lot came from.
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  trace.editing = { ...(many ? { lots: many.lots } : lot), file: file.name.slice(0, 200), fileHash: digest };
  drawTrace();
  if (!many) $('lot').querySelector('.primary').scrollIntoView({ block: 'nearest' });
});
$('lot-template').onclick = () => {
  const blob = new Blob([lotTemplate(state.plots.map(f => ({ code: f.properties.plotCode, kg: f.properties.harvestKg })))], { type: 'text/csv' });
  const a = el('a', { href: URL.createObjectURL(blob), download: 'lot_template.csv' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('check-all').onclick = traced(async () => {
  $('check-all').disabled = true;
  try {
    // In steps, so that progress shows and a cut connection loses nothing.
    const project = state.project, total = trace.lots.filter(l => l.status === 'draft').length, sum = { passed: 0, blocked: 0, failed: [] };
    let after = '';
    while (after !== undefined && state.project === project) {
      $('check-all').textContent = t('checking', sum.passed + sum.blocked + sum.failed.length, total);
      const r = await api(`/projects/${project.id}/lots/check`, { after });
      sum.passed += r.passed; sum.blocked += r.blocked; sum.failed.push(...r.failed);
      after = r.after;
    }
    await loadLots();
    toast(t('checkedAll', sum.passed, sum.blocked));
    if (sum.failed.length) traceSay(t('checkFailed', sum.failed.join(', ')));
  } finally { $('check-all').disabled = false; drawLots(); }
});
$('lots-find').oninput = drawLots;
$('to-dash').onclick = () => { traceSay(''); trace.lot = null; trace.editing = null; drawTrace(); };
$('new-lot').onclick = () => { traceSay(''); trace.editing = 'new'; drawTrace(); $('lot').querySelector('input').focus(); };
