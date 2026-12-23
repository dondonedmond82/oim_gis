const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8');
const html = read('index.html');
const TABS = new Function(`${read('tabs.js').split('/** Shows one tab')[0]}; return CHART_TABS;`)();
const TEXT = new Function(`${read('i18n.js')}; return TEXT;`)();

test('every chart is in exactly one tab, in the listed order', () => {
  const listed = Object.values(TABS).flatMap(tabs => tabs.flatMap(tab => tab[1]));
  assert.deepEqual([...html.matchAll(/<article[^>]*id="card-(\w+)"/g)].map(m => m[1]), listed);
  assert.equal(new Set(listed).size, listed.length);
});
test('charts come in pairs; only the table of lots has a row to itself', () => {
  for (const tab of Object.values(TABS).flat()) assert.ok(tab[1].length % 2 === 0 || tab[0] === 'lots', tab[0]);
});
test('every tab has its button, its panel and a name in both languages', () => {
  for (const [board, tabs] of Object.entries(TABS)) for (const [name] of tabs) {
    assert.ok(html.includes(`id="${board}-tab-${name}"`) && html.includes(`id="${board}-panel-${name}"`), name);
    for (const lang of ['fr', 'en']) assert.ok(TEXT[lang][`tab_${board}_${name}`], `${lang} ${name}`);
  }
});
