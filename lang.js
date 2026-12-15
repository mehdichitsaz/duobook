// The visitor's language. The English pages go to the browser's own language when DuoBook speaks it, unless
// the visitor picked another one at the bottom of a page. Pages in other languages stay as they are.
(() => {
  const me = document.currentScript;
  const root = new URL('.', me.src);
  const folders = ['fr', 'fr-ca', 'es', 'de', 'it', 'pt-br', 'nl', 'sv', 'pl', 'tr', 'ru', 'ar', 'he', 'ja', 'ko', 'zh-hans', 'zh-hant'];
  const KEY = 'duobook.language';
  const match = (tag) => {
    const t = tag.toLowerCase(), first = t.split('-')[0];
    if (first === 'en') return 'en';
    if (first === 'zh') return /hant|-tw|-hk|-mo/.test(t) ? 'zh-hant' : 'zh-hans';
    if (first === 'pt') return 'pt-br';
    if (first === 'iw') return 'he';
    return folders.includes(t) ? t : folders.includes(first) ? first : null;
  };
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* not allowed here: use the browser's language */ }
  if (me.hasAttribute('data-choose')) {
    const wanted = saved || (navigator.languages || [navigator.language || 'en']).map(match).find(Boolean);
    if (folders.includes(wanted)) location.replace(new URL(`${wanted}/${me.dataset.page}`, root).href + location.search + location.hash);
  }
  document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('[data-language]');
    if (link) try { localStorage.setItem(KEY, link.dataset.language); } catch { /* the link still works */ }
  });
})();
