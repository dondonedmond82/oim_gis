const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { INSIGHTS: I, quantile } = require('../web/insights.js');
const round = v => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;
const f = new Proxy({}, { get: () => round });
const plots = (...risks) => risks.map((risk, i) => ({ risk, plotCode: `P${i}`, areaHa: i + 1 }));

test('quantiles match numpy', () => {
  assert.equal(quantile([1, 2, 3, 4], .25), 1.75);
  assert.equal(quantile([7], .5), 7);
});
test('risk shares', () => {
  assert.deepEqual(I.pie(plots('low', 'low', 'high', 'not_analysed'), f), [['i_pie_top', 'low', 2, 4, 50], ['i_pie_look', 1, 25], ['i_pie_left', 1]]);
  assert.deepEqual(I.pie(plots('not_analysed'), f), [['i_pie_none', 1]]);
});
test('box plot: compares medians and warns about small groups', () => {
  const box = (n, m, out = []) => ({ n, box: [0, 1, m, 9, 10], outliers: out });
  assert.deepEqual(I.box({ high: box(3, 8), low: box(20, 4, [99]) }, f), [['i_box_gap', 'high', 8, 'low', 4], ['i_box_few', 'high', 5], ['i_box_out', 1]]);
});
test('correlations: ignores the diagonal, and says when there is nothing', () => {
  assert.deepEqual(I.heat(['a', 'b', 'c'], [[1, .8, -.5], [.8, 1, null], [-.5, null, 1]], f), [['i_heat_up', 'a', 'b', .8], ['i_heat_down', 'a', 'c', -.5], ['i_heat_same']]);
  assert.deepEqual(I.heat(['a', 'b'], [[1, .1], [.1, 1]], f), [['i_heat_none']]);
});
test('cycles', () => {
  const h = [{ cycle: 1, risk: 'high', plots: 2, areaHa: 5 }, { cycle: 3, risk: 'high', plots: 4, areaHa: 10 }, { cycle: 3, risk: 'low', plots: 1, areaHa: 30 }];
  assert.deepEqual(I.line(h, f), [['i_line_up', 1, 2, 3, 4]]);
  assert.deepEqual(I.area(h, f), [['i_area_now', 3, 40, 10, 25], ['i_area_before', 1, 5]]);
  assert.deepEqual(I.line([], f), [['i_no_cycle']]);
});
test('regression: no relationship is claimed without evidence', () => {
  assert.deepEqual(I.scatter({ p: .2, slope: 3, r2: .4 }, 'x', 'y', f), [['i_reg_none', 'x', 'y']]);
  assert.deepEqual(I.scatter({ p: .01, slope: -3, r2: .4 }, 'x', 'y', f)[0], ['i_reg_down', 'x', 'y', 3]);
});
test('lots', () => {
  const lots = [{ id: 1, status: 'blocked', kg: 60, destination: 'FR', findings: [{ code: 'high_unreviewed', level: 'blocking', plots: 3 }, { code: 'demo_results', level: 'warning', plots: 9 }] },
    { id: 2, status: 'exported', kg: 40, destination: 'JP', findings: [] }, { id: 3, status: 'rejected', kg: 500, destination: 'JP', findings: [] }];
  assert.deepEqual(I.tpie(lots, f), [['i_tpie_all', 3, 1], ['i_tpie_blocked', 1]]);
  assert.deepEqual(I.theat(lots, f), [['i_theat_block', 'high_unreviewed', 3, 1]]);
  assert.deepEqual(I.ttable(lots, f), [['i_ttab_all', 3, 100, 2], ['i_ttab_top', 'FR', 60, 60]]);
  const s = [{ lotId: 1, plotId: 'a', plotCode: 'A', kg: 5 }, { lotId: 2, plotId: 'a', plotCode: 'A', kg: 7 }];
  assert.deepEqual(I.tmap(lots, s, 10, '', f), [['i_tmap_used', 1, 10, 10], ['i_tmap_stuck', 1]]);
});
test('empty data never fails', () => {
  assert.deepEqual([I.bar([], f), I.hist([], 'x', f), I.barh([], 'x', [], f), I.scatter(null, 'x', 'y', f), I.thist([], f), I.tbox([], f), I.tscatter([], f), I.ttable([], f)], Array(8).fill([]));
});
test('every sentence exists in both languages, with the same blanks', () => {
  const TEXT = new Function(`${fs.readFileSync(path.join(__dirname, '../web/i18n.js'), 'utf8')}; return TEXT;`)();
  const used = new Set(fs.readFileSync(path.join(__dirname, '../web/insights.js'), 'utf8').match(/i_[a-z0-9_]+/g));
  const blanks = s => [...new Set(s.match(/\{\d\}/g))].sort().join();
  assert.ok(used.size > 40);
  for (const k of used) { assert.ok(TEXT.fr[k] && TEXT.en[k], k); assert.equal(blanks(TEXT.fr[k]), blanks(TEXT.en[k]), k); }
});
