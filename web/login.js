'use strict';
(() => {
  const $ = id => document.getElementById(id);
  let lang = 'fr';
  try { lang = localStorage.getItem('lang') || 'fr'; } catch { /* private window */ }
  const t = k => TEXT[lang][k] ?? k;
  const draw = () => {
    document.documentElement.lang = lang;
    for (const [id, key] of [['about', 'loginAbout'], ['l-user', 'username'], ['l-pass', 'password'], ['enter', 'signIn'], ['notice', 'notOfficial']]) $(id).textContent = t(key);
    $('lang').textContent = lang === 'fr' ? 'English' : 'Français';
    $('error').textContent = '';
  };
  $('lang').onclick = () => { lang = lang === 'fr' ? 'en' : 'fr'; try { localStorage.setItem('lang', lang); } catch { /* not kept */ } draw(); };
  $('form').onsubmit = async e => {
    e.preventDefault();
    $('enter').disabled = true; $('error').textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData($('form')))) });
      if (r.ok) { location.replace('/'); return; }
      const data = await r.json();
      $('error').textContent = TEXT[lang][data.code] || data.message;
      $('form').elements.password.select();
    } catch { $('error').textContent = t('offline'); }
    $('enter').disabled = false;
  };
  draw();
})();
