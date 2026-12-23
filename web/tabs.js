'use strict';
/* Tabs inside the Analysis page and the dashboard. Each one holds rows of two charts, and every chart keeps its description. */

const CHART_TABS = {
  analysis: [['overview', ['pie', 'bar']], ['cycles', ['line', 'area']], ['variables', ['hist', 'box', 'barh', 'heat']], ['links', ['scatter', 'cluster']]],
  dash: [['status', ['tpie', 'theat']], ['time', ['tline', 'tarea']], ['weight', ['thist', 'tbox']], ['places', ['tscatter', 'tmap']], ['lots', ['ttable']]]
};

/** Shows one tab of a board, keeps it for the next visit, and draws what was waiting for room. */
function openChartTab(board, name) {
  const names = CHART_TABS[board].map(c => c[0]), chosen = names.includes(name) ? name : names[0];
  for (const n of names) {
    const tab = $(`${board}-tab-${n}`);
    tab.setAttribute('aria-selected', String(n === chosen));
    tab.tabIndex = n === chosen ? 0 : -1; // one stop with the Tab key, then the arrows
    $(`${board}-panel-${n}`).hidden = n !== chosen;
  }
  remember(`tab-${board}`, chosen);
  refit();
}

for (const [board, tabs] of Object.entries(CHART_TABS)) {
  const names = tabs.map(c => c[0]);
  names.forEach((name, i) => {
    const tab = $(`${board}-tab-${name}`);
    tab.onclick = () => openChartTab(board, name);
    tab.onkeydown = e => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: names.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      const next = names[(to + names.length) % names.length];
      openChartTab(board, next);
      $(`${board}-tab-${next}`).focus();
    };
  });
  openChartTab(board, remember(`tab-${board}`));
}
