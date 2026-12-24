'use strict';
/* Printable traceability document of one lot (the browser's print window can save it as a PDF). */
(async () => {
  let lang = 'fr';
  try { lang = localStorage.getItem('lang') || 'fr'; } catch { /* private window: keep French */ }
  const t = (k, ...a) => (TEXT[lang][k] ?? k).replace(/\{(\d)\}/g, (_, i) => a[i]);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null)); return n; };
  const num = (n, d = 2) => Number(n).toLocaleString(lang, { maximumFractionDigits: d });
  const day = s => new Date(`${s}T12:00:00`).toLocaleDateString(lang, { dateStyle: 'long' });
  const when = s => new Date(s).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'long' });
  const country = c => new Intl.DisplayNames([lang], { type: 'region' }).of(c);
  const table = (head, rows, numeric = []) => el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h, i) => el('th', { textContent: h, className: numeric.includes(i) ? 'num' : '' })))),
    el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map((c, i) => el('td', { textContent: c ?? '–', className: numeric.includes(i) ? 'num' : '' }))))));
  const facts = rows => el('table', { className: 'facts' }, el('tbody', {}, ...rows.filter(r => r[1]).map(([k, v]) => el('tr', {}, el('th', { textContent: t(k).replace(/ ?\(.*/, '') }), el('td', { textContent: v })))));
  const doc = document.getElementById('doc'), print = document.getElementById('print');
  document.documentElement.lang = lang;
  print.textContent = t('print'); print.onclick = () => window.print();

  const r = await fetch(`/api/lots/${encodeURIComponent(new URLSearchParams(location.search).get('id') || '')}`), lot = await r.json();
  if (r.status === 401) { location.replace('login.html'); return; }
  if (!r.ok) { doc.textContent = TEXT[lang][lot.code] || lot.message; return; }
  document.title = `${lot.code} – ${t('docTitle')}`;
  const check = [...lot.events].reverse().find(e => e.data.findings)?.data;
  const exported = lot.events.find(e => e.status === 'exported'), seen = new Map((check?.plots || []).map(p => [p.plotCode, p]));
  doc.append(...[
    el('h1', { textContent: `${t('docTitle')} ${lot.code}` }), el('p', { textContent: `${t('status')} : ${t(`s_${lot.status}`)}` }),
    lot.integrity.valid ? null : el('p', { className: 'warn', textContent: t('integrity_failed') }),
    check?.demo ? el('p', { className: 'warn', textContent: t('demoLot') }) : null,
    ['validated', 'exported'].includes(lot.status) ? null : el('p', { className: 'warn', textContent: t('notValidated') }),
    el('h2', { textContent: t('goods') }),
    facts([['fileRef', lot.fileRef], ['description', lot.description], ['hsCode', lot.hsCode], ['quantity', `${num(lot.quantityKg)} kg`], ['origin', country(lot.origin)], ['destination', country(lot.destination)], ['exporter', lot.exporter], ['buyer', lot.buyer],
      ['harvest', `${day(lot.harvestFrom)} – ${day(lot.harvestTo)}`], ['legalRef', lot.legalRef]]),
    exported ? el('h2', { textContent: t('st_exported') }) : null,
    exported ? facts([['exportDate', day(exported.data.exportDate)], ['exitPoint', exported.data.exitPoint], ['transportRef', exported.data.transportRef], ['statementRef', exported.data.statementRef]]) : null,
    el('h2', { textContent: t('steps') }),
    table([t('step'), t('person'), t('date'), t('note')], lot.events.map(e => [t(e.step === 'checked' ? `ev_${e.status}` : `ev_${e.step}`) + (e.step !== 'checked' && e.status === 'blocked' ? ` · ${t('s_blocked')}` : ''), e.actor, when(e.at), e.note])),
    check ? el('h2', { textContent: t('findings') }) : null,
    check ? (check.findings.length ? table([t('level'), t('finding'), t('plots')], check.findings.map(f => [t(f.level), t(f.code), f.plots.join(', ')])) : el('p', { textContent: t('allClear', check.plots.length) })) : null,
    el('h2', { textContent: `${t('lotPlots')} (${lot.plots.length})` }),
    table([t('plotCode'), 'ha', 'kg', t('result'), t('decision')], lot.plots.map(p => { const s = seen.get(p.plotCode); return [p.plotCode, num(p.areaHa), num(p.quantityKg), s?.risk ? t(s.risk) : null, s?.decision ? `${t(s.decision)} (${s.interpreter})` : null]; }), [1, 2]),
    el('h2', { textContent: t('fingerprint') }), el('p', {}, el('code', { textContent: lot.integrity.fingerprint })),
    el('p', { className: 'small', textContent: t('fingerprintHelp') }), el('p', { className: 'small', textContent: t('docLimits') })
  ].filter(Boolean));
})();
