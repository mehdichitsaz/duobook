// The home page's motion: the lid that opens as you scroll, words that light up, and the look picker.
(() => {
  const base = new URL('.', document.currentScript.src).href;   // the site's root, from any language's folder
  const calm = document.documentElement.classList.contains('calm');   // site.js sets it

  // The statement, word by word.
  const lit = document.querySelector('.lit');
  // Japanese and Chinese have no spaces: the browser finds the words.
  const text = lit.textContent;
  const spaced = text.includes(' ') && !/^(ja|zh)/.test(document.documentElement.lang);
  const pieces = spaced ? text.split(' ') : window.Intl && Intl.Segmenter ? [...new Intl.Segmenter(document.documentElement.lang, { granularity: 'word' }).segment(text)].map((s) => s.segment) : [text];
  const words = pieces.map((w) => Object.assign(document.createElement('span'), { textContent: w }));
  lit.replaceChildren(...words.flatMap((w, i) => (i && spaced ? [' ', w] : [w])));
  if (calm) words.forEach((w) => w.classList.add('on'));

  // The opening lid.
  const open = document.getElementById('open');
  const canvas = open.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const hero = open.querySelector('.hero');
  const after = open.querySelector('.after');
  const COUNT = 60;
  const frames = [];
  let drawn = '';
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const ease = (x) => x * x * (3 - 2 * x);
  const load = (i) => new Promise((done) => {
    const img = new Image();
    img.onload = () => { frames[i] = img; drawn = ''; update(); done(); };
    img.onerror = done;
    img.src = `${base}assets/home/open/${String(i).padStart(2, '0')}.webp`;
  });
  const nearest = (i) => {
    for (let d = 0; d < COUNT; d++) { if (frames[i - d]) return frames[i - d]; if (frames[i + d]) return frames[i + d]; }
    return null;
  };

  function update() {
    if (calm) return;
    const w = innerWidth, h = canvas.clientHeight;
    const p = clamp(-open.getBoundingClientRect().top / (open.offsetHeight - h));
    // First the words leave, then the lid opens, then it rests on the open Mac for a moment.
    const away = clamp(p / 0.16);
    hero.style.opacity = 1 - away;
    hero.style.transform = `translateY(${-60 * ease(away)}px)`;
    hero.style.visibility = away === 1 ? 'hidden' : 'visible';
    const turn = clamp((p - 0.04) / 0.72);
    const come = ease(clamp((p - 0.66) / 0.14));
    after.style.opacity = come;
    after.style.transform = `translateY(${30 * (1 - come)}px)`;
    const i = Math.round(turn * (COUNT - 1));
    const img = nearest(i);
    if (!img) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const key = [img.src, w, h, dpr, p.toFixed(4)].join();
    if (key === drawn) return;
    drawn = key;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    // The device is about half the picture's width; the picture's edges are black, like the page.
    const m = ease(turn);
    const room = h - (hero.offsetTop + hero.offsetHeight);
    const start = Math.min(w * 1.45, room * 2.9, 1700), end = Math.min(w * 1.72, h * 1.42, 2000);
    const dw = start + (end - start) * m, dh = dw * img.naturalHeight / img.naturalWidth;
    const startY = hero.offsetTop + hero.offsetHeight + room * 0.5, endY = h * 0.60;
    const y = startY + (endY - startY) * ease(clamp(p / 0.4));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighten';
    ctx.drawImage(img, (w - dw) / 2, y - dh / 2, dw, dh);
    ctx.globalCompositeOperation = 'source-over';
  }

  function read() {
    if (calm) return;
    const r = lit.getBoundingClientRect();
    const n = clamp((innerHeight * 0.82 - r.top) / (r.height + innerHeight * 0.28)) * words.length;
    words.forEach((w, i) => w.classList.toggle('on', i < n));
  }

  if (!calm) {
    let waiting = false;
    const tick = () => { if (!waiting) { waiting = true; requestAnimationFrame(() => { waiting = false; update(); read(); }); } };
    addEventListener('scroll', tick, { passive: true });
    addEventListener('resize', tick);
    read();
    // The first picture, then every eighth, then the rest, so scrolling early still works.
    (async () => {
      await load(0);
      const order = [];
      for (const step of [8, 4, 2, 1]) for (let i = 0; i < COUNT; i += step) if (!order.includes(i)) order.push(i);
      order.splice(order.indexOf(COUNT - 1), 1);
      order.splice(1, 0, COUNT - 1);
      for (let i = 1; i < order.length; i += 6) await Promise.all(order.slice(i, i + 6).map(load));
    })();
  }

  // The look picker.
  const machine = document.querySelector('.machine');
  const name = document.querySelector('.name');
  const chips = [...document.querySelectorAll('.chips button')];
  let picked = 0;
  chips.forEach((chip) => chip.addEventListener('click', () => {
    if (chip.getAttribute('aria-pressed') === 'true') return;
    chips.forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    const turn = ++picked;
    const next = new Image(1000, 1000);
    next.alt = `DuoBook: ${chip.textContent}`;
    next.className = 'out';
    next.onload = () => {
      if (turn !== picked) return;
      const old = [...machine.children];
      machine.append(next);
      next.getBoundingClientRect();
      next.classList.remove('out');
      old.forEach((o) => { o.classList.add('out'); setTimeout(() => o.remove(), 400); });
      name.querySelector('b').textContent = chip.textContent;
      name.querySelector('span').textContent = chip.dataset.year;
    };
    next.src = `${base}assets/home/look-${chip.dataset.look}.webp`;
  }));
})();
