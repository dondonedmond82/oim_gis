'use strict';
/*
 * Reads a lot file: CSV, one line per plot. The lot's own details are needed on the first line only.
 * Written for files saved by Excel, so it accepts ; , or tab, French or English numbers, and dates as
 * 2026-10-01 or 01/10/2026 (day first). Anything that could be read two ways is refused, never guessed.
 */
const LOT_COLUMNS = ['description', 'hs_code', 'origin', 'destination', 'exporter', 'buyer', 'harvest_from', 'harvest_to', 'legal_ref', 'plot_code', 'quantity_kg'];
const LOT_FIELDS = { description: 'description', hs_code: 'hsCode', origin: 'origin', destination: 'destination', exporter: 'exporter', buyer: 'buyer', harvest_from: 'harvestFrom', harvest_to: 'harvestTo', legal_ref: 'legalRef' };

function csvRows(text, separator) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(x => x.trim()));
}

/** Returns a number, or null when the text is not one or could mean two things (1,234 = 1.234 or 1234?). */
function readKg(raw) {
  let s = raw.replace(/[\s\u00a0\u202f]/g, '').replace(/kg$/i, '');
  if (/^[1-9]\d{0,2}([.,])\d{3}$/.test(s)) return null;
  const last = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  if (last >= 0) s = s.slice(0, last).replace(/[.,]/g, '') + '.' + s.slice(last + 1);
  return /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Number(s) : null;
}

function readDate(raw) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw), dmy = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(raw);
  const [y, m, d] = iso ? iso.slice(1) : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!y) return null;
  const text = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

/**
 * @param plotIds  Map of plot code to plot id, for the open project
 * @param country  function turning a code or a name into a country code, or null
 * @returns {lot, errors}: errors are [message key, ...arguments]; lot is only complete when there are none
 */
function readLotFile(text, plotIds, country) {
  const clean = text.replace(/^\uFEFF/, '').replace(/^sep=.\r?\n/i, '');
  const first = clean.split(/\r?\n/, 1)[0];
  const separator = [';', ',', '\t'].reduce((a, b) => first.split(b).length > first.split(a).length ? b : a);
  const [head = [], ...lines] = csvRows(clean, separator).filter(r => r.some(Boolean));
  const names = head.map(h => h.toLowerCase());
  const missing = LOT_COLUMNS.filter(c => !names.includes(c) && c !== 'hs_code' && c !== 'legal_ref');
  if (missing.length) return { errors: [['lf_columns', missing.join(', ')]] };
  if (!lines.length) return { errors: [['no_lot_plots']] };

  const errors = [], lot = { plots: [] }, seen = new Set(), unknown = [];
  const cell = (row, name) => row[names.indexOf(name)] ?? '';
  for (const [name, key] of Object.entries(LOT_FIELDS)) {
    const values = [...new Set(lines.map(r => cell(r, name)).filter(Boolean))];
    if (values.length > 1) errors.push(['lf_several', name]); // two lots in one file
    let value = values[0] ?? '';
    if (!value && !['hs_code', 'legal_ref'].includes(name)) errors.push(['lf_empty', name]);
    else if (value && name.startsWith('harvest')) { value = readDate(value); if (!value) errors.push(['lf_date', name, values[0]]); }
    else if (value && (name === 'origin' || name === 'destination')) { value = country(value); if (!value) errors.push(['lf_country', name, values[0]]); }
    lot[key] = value;
  }
  lines.forEach((row, i) => {
    const code = cell(row, 'plot_code'), quantityKg = readKg(cell(row, 'quantity_kg'));
    if (!code) return errors.push(['lf_noplot', i + 1]);
    if (seen.has(code)) return errors.push(['lf_twice', code]);
    seen.add(code);
    if (quantityKg === null) errors.push(['lf_kg', code, cell(row, 'quantity_kg') || '–']);
    if (!plotIds.has(code)) unknown.push(code);
    else lot.plots.push({ plotId: plotIds.get(code), quantityKg });
  });
  if (unknown.length) errors.push(['lf_unknown', unknown.length, unknown.slice(0, 10).join(', ') + (unknown.length > 10 ? '…' : '')]);
  return { lot, errors };
}

const MAX_LOTS = 2000;
/**
 * A file with a lot_ref column holds many lots: the lines with the same reference make one lot, and its details
 * are needed on the first of them. Returns null when there is no such column (one lot, see readLotFile).
 * errors are {ref, error}; ref is empty for problems of the whole file.
 */
function readLotsFile(text, plotIds, country) {
  const clean = text.replace(/^\uFEFF/, '').replace(/^sep=.\r?\n/i, ''), first = clean.split(/\r?\n/, 1)[0];
  const separator = [';', ',', '\t'].reduce((a, b) => first.split(b).length > first.split(a).length ? b : a);
  const [head = [], ...lines] = csvRows(clean, separator).filter(r => r.some(Boolean)), column = head.findIndex(h => h.toLowerCase() === 'lot_ref');
  if (column < 0) return null;
  const groups = new Map(), errors = [], quote = v => `"${v.replace(/"/g, '""')}"`;
  lines.forEach((row, i) => {
    const ref = row[column] ?? '';
    if (!ref) errors.push({ ref: '', error: ['lf_noref', i + 1] });
    else if (ref.length > 60) errors.push({ ref: '', error: ['lf_longref', i + 1] });
    else groups.set(ref, [...(groups.get(ref) ?? []), row]);
  });
  if (!lines.length) errors.push({ ref: '', error: ['no_lot_plots'] });
  if (groups.size > MAX_LOTS) errors.push({ ref: '', error: ['lf_toomany', groups.size, MAX_LOTS] });
  if (errors.length) return { lots: [], errors };
  const lots = [];
  for (const [ref, rows] of groups) {
    const one = readLotFile([head, ...rows].map(r => r.map(quote).join(',')).join('\n'), plotIds, country);
    if (one.errors[0]?.[0] === 'lf_columns') return { lots: [], errors: [{ ref: '', error: one.errors[0] }] }; // same for every lot
    one.errors.forEach(error => errors.push({ ref, error }));
    lots.push({ fileRef: ref, ...one.lot });
  }
  return { lots, errors };
}

/** A file to fill in, with the project's plots already listed. Change the reference to split them into several lots. */
function lotTemplate(plots) {
  const quote = v => /[";\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const example = ['', '1801', 'GH', 'FR', '', '', '2026-10-01', '2026-11-30', ''];
  return ['sep=;', ['lot_ref', ...LOT_COLUMNS].join(';'), ...plots.map((p, i) => ['LOT-A', ...(i ? example.map(() => '') : example), p.code, p.kg ?? ''].map(quote).join(';'))].join('\r\n') + '\r\n';
}

if (typeof module !== 'undefined') module.exports = { readLotFile, readLotsFile, readKg, readDate, lotTemplate };
