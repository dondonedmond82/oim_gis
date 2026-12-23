'use strict';
/*
 * What each chart says, worked out from the same data as the chart. Every function returns lines as
 * [text key, ...values]; `f` turns values into words and numbers of the current language.
 * They describe the data and never claim a cause, and say so when there is too little to conclude from.
 */
const FEW = 5; // below this many plots a comparison between groups means little

const sum = list => list.reduce((a, b) => a + b, 0);
/** Same definition as numpy's default, so the text agrees with the box plots. */
function quantile(list, q) {
  const s = [...list].sort((a, b) => a - b), at = (s.length - 1) * q, low = Math.floor(at);
  return s[low] + (s[Math.min(low + 1, s.length - 1)] - s[low]) * (at - low);
}
const share = (part, whole) => whole ? 100 * part / whole : 0;
const most = (list, value) => list.reduce((a, b) => value(b) > value(a) ? b : a);

const INSIGHTS = {
  // ---- Analysis page
  pie(records, f) {
    const count = r => records.filter(x => x.risk === r).length, n = records.length, none = count('not_analysed');
    if (none === n) return [['i_pie_none', f.n(n)]];
    const first = most(['high', 'more_info_needed', 'low'], count), look = count('high') + count('more_info_needed');
    return [['i_pie_top', f.word(first), f.n(count(first)), f.n(n), f.pct(share(count(first), n))],
      look ? ['i_pie_look', f.n(look), f.pct(share(look, n))] : ['i_pie_clear'], ...(none ? [['i_pie_left', f.n(none)]] : [])];
  },
  bar(rows, f) {
    const total = sum(rows.map(r => r[1]));
    if (!rows.length || !total) return [];
    const first = most(rows, r => r[1]), last = most(rows, r => -r[1]);
    return [['i_bar_top', f.word(first[0]), f.n(first[1]), f.pct(share(first[1], total))], ...(rows.length > 1 ? [['i_bar_last', f.word(last[0]), f.n(last[1])]] : [])];
  },
  hist(values, name, f) {
    if (!values.length) return [];
    return [['i_hist_mid', f.word(name), f.n(quantile(values, .5))], ['i_hist_half', f.n(quantile(values, .25)), f.n(quantile(values, .75))], ['i_hist_range', f.n(Math.min(...values)), f.n(Math.max(...values)), f.n(values.length)]];
  },
  box(boxes, f) {
    const risks = Object.keys(boxes), out = sum(risks.map(r => boxes[r].outliers.length)), lines = [];
    if (risks.length > 1) {
      const hi = most(risks, r => boxes[r].box[2]), lo = most(risks, r => -boxes[r].box[2]);
      lines.push(boxes[hi].box[2] === boxes[lo].box[2] ? ['i_box_same'] : ['i_box_gap', f.word(hi), f.n(boxes[hi].box[2]), f.word(lo), f.n(boxes[lo].box[2])]);
      const small = risks.filter(r => boxes[r].n < FEW);
      if (small.length) lines.push(['i_box_few', small.map(f.word).join(', '), FEW]);
    } else if (risks.length) lines.push(['i_box_one', f.word(risks[0]), f.n(boxes[risks[0]].box[2])]);
    return [...lines, out ? ['i_box_out', f.n(out)] : ['i_box_noout']];
  },
  barh(rows, key, all, f) {
    if (!rows.length) return [];
    const middle = quantile(all, .5), first = rows[0], high = rows.filter(r => r.risk === 'high').length;
    return [['i_barh_top', first.plotCode, f.n(first[key])], ...(middle > 0 && first[key] > 0 ? [['i_barh_times', f.n(first[key] / middle)]] : []), ['i_barh_high', f.n(high), f.n(rows.length)]];
  },
  heat(variables, values, f) {
    const pairs = [];
    values.forEach((row, i) => row.forEach((v, j) => { if (j > i && v !== null) pairs.push([variables[i], variables[j], v]); }));
    if (!pairs.length) return [];
    const up = most(pairs, p => p[2]), down = most(pairs, p => -p[2]), lines = [];
    if (up[2] >= .3) lines.push(['i_heat_up', f.word(up[0]), f.word(up[1]), f.n(up[2])]);
    if (down[2] <= -.3) lines.push(['i_heat_down', f.word(down[0]), f.word(down[1]), f.n(down[2])]);
    return lines.length ? [...lines, ['i_heat_same']] : [['i_heat_none']];
  },
  line(history, f) {
    const cycles = [...new Set(history.map(h => h.cycle))];
    if (!cycles.length) return [['i_no_cycle']];
    const high = c => history.find(h => h.cycle === c && h.risk === 'high')?.plots ?? 0, a = cycles[0], b = cycles.at(-1), change = high(b) - high(a);
    if (cycles.length === 1) return [['i_line_one', a, f.n(high(a))]];
    return [[change > 0 ? 'i_line_up' : change < 0 ? 'i_line_down' : 'i_line_same', a, f.n(high(a)), b, f.n(high(b))]];
  },
  area(history, f) {
    const cycles = [...new Set(history.map(h => h.cycle))];
    if (!cycles.length) return [['i_no_cycle']];
    const ha = (c, risk) => sum(history.filter(h => h.cycle === c && (!risk || h.risk === risk)).map(h => h.areaHa)), b = cycles.at(-1);
    const lines = [['i_area_now', b, f.n(ha(b)), f.n(ha(b, 'high')), f.pct(share(ha(b, 'high'), ha(b)))]];
    if (cycles.length > 1) lines.push(['i_area_before', cycles[0], f.n(ha(cycles[0], 'high'))]);
    return lines;
  },
  scatter(fit, x, y, f) {
    if (!fit) return [];
    if (fit.p >= .05) return [['i_reg_none', f.word(x), f.word(y)]];
    return [[fit.slope > 0 ? 'i_reg_up' : 'i_reg_down', f.word(x), f.word(y), f.n(Math.abs(fit.slope))], ['i_reg_r2', f.word(x), f.pct(100 * fit.r2), f.word(y)]];
  },
  cluster(c, f) {
    const real = c.groups.filter(g => g.group > 0), alone = c.groups.find(g => g.group === 0)?.plots ?? 0;
    if (!real.length) return [['i_clu_no']];
    const lines = [['i_clu_n', f.n(real.length), f.n(real[0].plots)]];
    if (c.method === 'spatial') return alone ? [...lines, ['i_clu_alone', f.n(alone)]] : lines;
    if (c.silhouette !== null) lines.push([c.silhouette >= .5 ? 'i_clu_clear' : c.silhouette >= .25 ? 'i_clu_fair' : 'i_clu_weak']);
    const v = c.variables[0], hi = most(real, g => g.means[v]), lo = most(real, g => -g.means[v]);
    if (real.length > 1) lines.push(['i_clu_diff', f.word(v), f.group(hi.group), f.n(hi.means[v]), f.group(lo.group), f.n(lo.means[v])]);
    return lines;
  },
  // ---- Traceability page
  tpie(lots, f) {
    const count = s => lots.filter(l => l.status === s).length, out = count('exported'), blocked = count('blocked');
    return [['i_tpie_all', f.n(lots.length), f.n(out)], blocked ? ['i_tpie_blocked', f.n(blocked)] : ['i_tpie_free'], ...(count('checked') ? [['i_tpie_wait', f.n(count('checked'))]] : [])];
  },
  tline(time, f) {
    return time.dates.length ? [['i_tline_sum', f.n(sum(time.initiated)), f.n(sum(time.validated)), f.n(sum(time.exported))], ['i_tline_days', f.day(time.dates[0]), f.day(time.dates.at(-1))]] : [];
  },
  tarea(time, f) {
    if (!time.dates.length) return [];
    const out = time.kgExported.at(-1), wait = time.kgWaiting.at(-1);
    return [['i_tarea_out', f.kg(out), f.kg(out + wait), f.pct(share(out, out + wait))], ['i_tarea_wait', f.kg(wait)]];
  },
  theat(lots, f) {
    const found = new Map();
    for (const l of lots) for (const x of l.findings) { const e = found.get(x.code) ?? { code: x.code, level: x.level, lots: 0, plots: 0 }; e.lots++; e.plots += x.plots; found.set(x.code, e); }
    const blocking = [...found.values()].filter(x => x.level === 'blocking'), notes = [...found.values()].filter(x => x.level !== 'blocking' && x.code !== 'demo_results');
    const lines = [blocking.length ? ['i_theat_block', f.word(most(blocking, x => x.plots).code), f.n(most(blocking, x => x.plots).plots), f.n(most(blocking, x => x.plots).lots)] : ['i_theat_free']];
    if (notes.length) { const n = most(notes, x => x.lots); lines.push(['i_theat_note', f.word(n.code), f.n(n.lots)]); }
    return lines;
  },
  thist(supplies, f) {
    if (!supplies.length) return [];
    const w = supplies.map(s => s.kg), big = most(supplies, s => s.kg);
    return [['i_thist_mid', f.kg(quantile(w, .5))], ['i_thist_half', f.kg(quantile(w, .25)), f.kg(quantile(w, .75))], ['i_thist_big', big.plotCode, f.kg(big.kg)]];
  },
  tbox(boxes, f) {
    if (!boxes.length) return [];
    const hi = most(boxes, b => b.box[2]), lo = most(boxes, b => -b.box[2]), odd = boxes.filter(b => b.outliers.length);
    return [...(boxes.length > 1 ? [['i_tbox_gap', hi.code, f.n(hi.box[2]), lo.code, f.n(lo.box[2])]] : [['i_tbox_one', hi.code, f.n(hi.box[2])]]),
      odd.length ? ['i_tbox_odd', f.n(sum(odd.map(b => b.outliers.length))), odd.map(b => b.code).join(', ')] : ['i_box_noout']];
  },
  tscatter(plots, f) {
    const known = plots.filter(p => p.areaHa > 0), rate = p => p.kg / p.areaHa;
    if (!known.length) return [];
    const big = most(known, rate), many = known.filter(p => p.lots.length > 1).length;
    return [['i_tsc_big', big.plotCode, f.n(rate(big)), f.n(quantile(known.map(rate), .5))], many ? ['i_tsc_many', f.n(many)] : ['i_tsc_once']];
  },
  tmap(lots, supplies, total, only, f) {
    const kept = supplies.filter(s => !only || s.lotId === only), used = new Set(kept.map(s => s.plotId)).size;
    const blocked = new Set(lots.filter(l => l.status === 'blocked').map(l => l.id)), stuck = new Set(kept.filter(s => blocked.has(s.lotId)).map(s => s.plotId)).size;
    return [['i_tmap_used', f.n(used), f.n(total), f.pct(share(used, total))], stuck ? ['i_tmap_stuck', f.n(stuck)] : ['i_tmap_free']];
  },
  ttable(lots, f) {
    const kept = lots.filter(l => l.status !== 'rejected');
    if (!kept.length) return [];
    const by = new Map();
    for (const l of kept) by.set(l.destination, (by.get(l.destination) ?? 0) + l.kg);
    const first = most([...by], d => d[1]), all = sum([...by.values()]);
    return [['i_ttab_all', f.n(lots.length), f.kg(all), f.n(by.size)], ['i_ttab_top', f.country(first[0]), f.kg(first[1]), f.pct(share(first[1], all))]];
  }
};

if (typeof module !== 'undefined') module.exports = { INSIGHTS, quantile };
