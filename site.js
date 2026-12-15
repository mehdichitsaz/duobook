// Every page: sections rise in, the bar follows light and dark, and a link to a question opens it.
(() => {
  const root = document.documentElement;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || (navigator.connection && navigator.connection.saveData);
  if (calm) root.classList.add('calm');

  // Sections rise in.
  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !calm) {
    const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); }
    }), { rootMargin: '0px 0px -8% 0px' });
    reveals.forEach((el) => seen.observe(el));
  } else reveals.forEach((el) => el.classList.add('in'));

  // The bar follows what's under it.
  const bar = document.querySelector('.bar');
  const lights = [...document.querySelectorAll('.light, .paper')];
  function tint() {
    bar.classList.toggle('on-light', lights.some((el) => { const r = el.getBoundingClientRect(); return r.top < 38 && r.bottom > 38; }));
  }
  addEventListener('scroll', tint, { passive: true });
  addEventListener('resize', tint);
  tint();

  // A link to a question (support, router) opens it.
  function reveal() {
    const el = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (el && el.tagName === 'DETAILS') { el.open = true; el.scrollIntoView(); }
  }
  addEventListener('hashchange', reveal);
  reveal();
})();
