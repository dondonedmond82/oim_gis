const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readLotFile, readLotsFile, readKg, readDate, lotTemplate } = require('../web/lotfile.js');

const HEAD = 'description;hs_code;origin;destination;exporter;buyer;harvest_from;harvest_to;legal_ref;plot_code;quantity_kg';
const FIRST = 'Cocoa;1801;GH;FR;Exp;Buy;2026-10-01;2026-11-30;REF;A;100';
const plots = new Map([['A', 'id-a'], ['B', 'id-b']]);
const country = c => ({ gh: 'GH', ghana: 'GH', fr: 'FR' })[c.toLowerCase()] ?? null;
const read = text => readLotFile(text, plots, country);
const keys = text => read(text).errors.map(e => e[0]);

test('a complete file, details on the first line only', () => {
  const { lot, errors } = read(`sep=;\r\n${HEAD}\r\n${FIRST}\r\n;;;;;;;;;B;50,5\r\n`);
  assert.deepEqual(errors, []);
  assert.deepEqual(lot.plots, [{ plotId: 'id-a', quantityKg: 100 }, { plotId: 'id-b', quantityKg: 50.5 }]);
  assert.equal(lot.harvestFrom, '2026-10-01');
});

test('as saved again by Excel: BOM, commas, quotes, day-first dates, empty lines', () => {
  const { lot, errors } = read(`\uFEFF${HEAD.replace(/;/g, ',')}\n"Beans, dried ""A""",1801,Ghana,fr,Exp,Buy,01/10/2026,30/11/2026,,A,100\n,,,,,,,,,,\n`);
  assert.deepEqual(errors, []);
  assert.equal(lot.description, 'Beans, dried "A"');
  assert.deepEqual([lot.origin, lot.harvestTo], ['GH', '2026-11-30']);
});

test('numbers that can be read two ways are refused', () => {
  assert.deepEqual(['1,234', '1.234', '', '-5', '0', 'abc'].map(readKg), Array(6).fill(null));
  assert.deepEqual(['1 234,5', '1,234.50', '1.234,5', '0,125', '12kg', '2017'].map(readKg), [1234.5, 1234.5, 1234.5, 0.125, 12, 2017]);
});

test('dates must exist', () => {
  assert.deepEqual(['31/02/2026', '11/30/2026', '2026-13-01', 'soon'].map(readDate), Array(4).fill(null));
  assert.equal(readDate('1/2/2026'), '2026-02-01');
});

test('every problem is reported', () => {
  assert.deepEqual(keys('plot_code;quantity_kg\nA;1'), ['lf_columns']);
  assert.deepEqual(keys(HEAD), ['no_lot_plots']);
  assert.deepEqual(keys(`${HEAD}\n${FIRST}\n;;;;;;;;;A;5\n;;;;;;;;;Z;5\n;;;;;;;;;B;x\n;;;;;;;;;;7`), ['lf_twice', 'lf_kg', 'lf_noplot', 'lf_unknown']);
  assert.deepEqual(keys(`${HEAD}\n${FIRST}\n${FIRST.replace('Buy', 'Other').replace(';A;', ';B;')}`), ['lf_several']);
  assert.deepEqual(keys(`${HEAD}\n${FIRST.replace('GH', 'Wakanda').replace('Exp', '')}`), ['lf_country', 'lf_empty']);
});

test('the template can be read back', () => {
  const { errors, lots } = readLotsFile(lotTemplate([{ code: 'A', kg: 5 }, { code: 'B', kg: 6 }]), plots, country);
  assert.deepEqual(errors.map(e => e.error), [['lf_empty', 'description'], ['lf_empty', 'exporter'], ['lf_empty', 'buyer']]);
  assert.equal(lots[0].plots.length, 2);
});

test('the four Ghana files match the Ghana plots', () => {
  const root = path.join(__dirname, '..');
  const codes = JSON.parse(fs.readFileSync(path.join(root, 'geojson-file/ghana_cocoa_sample_plots.geojson'))).features.map(f => f.properties.plot_code);
  const files = fs.readdirSync(path.join(root, 'lot-files')).filter(f => /^ghana_lot_\d.*\.csv$/.test(f));
  assert.equal(files.length, 4);
  for (const f of files) {
    const { errors, lot } = readLotFile(fs.readFileSync(path.join(root, 'lot-files', f), 'utf8'), new Map(codes.map(c => [c, c])), c => c);
    assert.deepEqual(errors, [], f);
    assert.ok(lot.plots.length > 0);
  }
});

const many = rows => readLotsFile([`lot_ref;${HEAD}`, ...rows].join('\n'), plots, country);
test('many lots in one file, lines in any order', () => {
  const { lots, errors } = many([`X;${FIRST}`, `Y;${FIRST.replace('Buy', 'Other')}`, 'X;;;;;;;;;;B;"7,5"']);
  assert.deepEqual(errors, []);
  assert.deepEqual(lots.map(l => [l.fileRef, l.buyer, l.plots.length]), [['X', 'Buy', 2], ['Y', 'Other', 1]]);
  assert.equal(lots[0].plots[1].quantityKg, 7.5);
});
test('problems name their lot', () => {
  assert.deepEqual(many([`X;${FIRST}`, 'Y;;;;;;;;;;A;5']).errors.map(e => e.ref), Array(7).fill('Y'));
  assert.deepEqual(many([`X;${FIRST}`, ';;;;;;;;;;B;5']).errors, [{ ref: '', error: ['lf_noref', 2] }]);
  assert.equal(many(Array.from({ length: 2001 }, (_, i) => `R${i};${FIRST}`)).errors[0].error[0], 'lf_toomany');
  assert.equal(readLotsFile(`${HEAD}\n${FIRST}`, plots, country), null);
});
for (const [count, lotFile, plotFile] of [[100, 'ghana_100_lots', 'ghana_cocoa_sample_plots'], [1000, 'ghana_1000_lots', 'ghana_cocoa_2000_plots']]) test(`${lotFile}: ${count} lots, no plot used twice in the same period`, () => {
  const root = path.join(__dirname, '..');
  const codes = JSON.parse(fs.readFileSync(path.join(root, `geojson-file/${plotFile}.geojson`))).features.map(f => f.properties.plot_code);
  const { lots, errors } = readLotsFile(fs.readFileSync(path.join(root, `lot-files/${lotFile}.csv`), 'utf8'), new Map(codes.map(c => [c, c])), c => c);
  assert.deepEqual(errors, []);
  assert.equal(lots.length, count);
  const seen = new Set();
  for (const l of lots) for (const p of l.plots) { const key = `${p.plotId} ${l.harvestFrom}`; assert.ok(!seen.has(key), key); seen.add(key); }
});
