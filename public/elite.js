// WD0021 ELITE look — animated wallpaper slideshow (anime / Marvel / DC),
// neon particle canvas, cursor spotlight and Electron window controls.
// Loaded after app.js; does not touch any of its state or ids.
(function () {
  'use strict';

  const WALLPAPERS = [
    'anime10_1.jpg', 'anime10_2.jpg', 'anime1_1.jpg', 'anime1_2.jpg', 'anime3_1.jpg', 'anime3_2.jpg',
    'anime4_1.jpg', 'anime4_2.jpg', 'anime5_1.jpg', 'anime5_2.jpg', 'anime6_1.jpg', 'anime6_2.jpg',
    'dc1_1.jpg', 'dc1_2.jpg', 'dc3_1.jpg', 'dc3_2.jpg',
    'marvel1_1.jpg', 'marvel1_2.jpg', 'marvel2_1.jpg', 'marvel2_2.jpg', 'marvel4_1.jpg', 'marvel4_2.jpg',
    'marvel6_1.jpg', 'marvel6_2.jpg', 'venom_1.jpg', 'venom_2.jpg',
  ];

  const reduced = (() => {
    try {
      return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  })();

  /* ---------------------------------------------------- wallpaper slideshow */
  const bgA = document.getElementById('bgA');
  const bgB = document.getElementById('bgB');

  function shuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  if (bgA && bgB) {
    const order = shuffle(WALLPAPERS);
    let idx = 0;
    let front = 'A';

    const nextBg = () => {
      if (!order.length) return;
      const file = order[idx % order.length];
      idx += 1;
      const nextEl = front === 'A' ? bgB : bgA;
      const curEl = front === 'A' ? bgA : bgB;
      nextEl.style.backgroundImage = `url("assets/bg/${file}")`;
      nextEl.classList.add('on');
      curEl.classList.remove('on');
      front = front === 'A' ? 'B' : 'A';
    };

    bgA.style.backgroundImage = `url("assets/bg/${order[0]}")`;
    bgA.classList.add('on');
    idx = 1;

    if (order.length > 1) {
      setInterval(nextBg, reduced ? 25000 : 11000);
      const btn = document.getElementById('btnBg');
      if (btn) btn.addEventListener('click', nextBg);
    }
  }

  /* ---------------------------------------------------- cursor spotlight */
  const stage = document.getElementById('bgStage');
  if (stage && !reduced) {
    let pending = false;
    let mx = 50;
    let my = 38;
    window.addEventListener('pointermove', (e) => {
      mx = ((e.clientX / Math.max(1, window.innerWidth)) * 100).toFixed(1);
      my = ((e.clientY / Math.max(1, window.innerHeight)) * 100).toFixed(1);
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        stage.style.setProperty('--mx', `${mx}%`);
        stage.style.setProperty('--my', `${my}%`);
      });
    }, { passive: true });
  }

  /* ---------------------------------------------------- neon particles */
  const fx = document.getElementById('bgFx');
  if (fx && !reduced && fx.getContext) {
    const ctx = fx.getContext('2d');
    const COLORS = ['255,45,149', '0,229,255', '140,91,255', '255,209,102'];
    let W = 0;
    let H = 0;
    let dots = [];
    let raf = null;

    const size = () => {
      W = fx.width = Math.max(1, Math.floor(window.innerWidth * Math.min(window.devicePixelRatio || 1, 1.5)));
      H = fx.height = Math.max(1, Math.floor(window.innerHeight * Math.min(window.devicePixelRatio || 1, 1.5)));
      const count = Math.max(18, Math.min(46, Math.floor((W * H) / 60000)));
      dots = Array.from({ length: count }, () => ({
        x: Math.random() * W,
        y: Math.random() * H,
        r: 0.6 + Math.random() * 1.8,
        vx: (Math.random() - 0.5) * 0.22,
        vy: -0.08 - Math.random() * 0.22,
        a: 0.25 + Math.random() * 0.5,
        c: COLORS[Math.floor(Math.random() * COLORS.length)],
      }));
    };

    const tick = () => {
      ctx.clearRect(0, 0, W, H);
      for (const d of dots) {
        d.x += d.vx;
        d.y += d.vy;
        if (d.y < -10) {
          d.y = H + 10;
          d.x = Math.random() * W;
        }
        if (d.x < -10) d.x = W + 10;
        if (d.x > W + 10) d.x = -10;
        ctx.beginPath();
        ctx.fillStyle = `rgba(${d.c},${d.a})`;
        ctx.shadowColor = `rgba(${d.c},0.9)`;
        ctx.shadowBlur = 8;
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };

    size();
    tick();
    window.addEventListener('resize', size);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = null;
      } else if (!raf) {
        tick();
      }
    });
  }

  /* ---------------------------------------------------- electron shell bits */
  const bridge = window.wdElectron;
  if (bridge && typeof bridge.minimize === 'function') {
    document.body.classList.add('is-electron');
    const bar = document.getElementById('winControls');
    if (bar) {
      const mk = (cls, label, title, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', fn);
        bar.appendChild(b);
      };
      mk('wc-min', '—', 'Minimize', () => bridge.minimize());
      mk('wc-max', '▢', 'Maximize', () => bridge.toggleMaximize());
      mk('wc-close', '✕', 'Close', () => bridge.close());
    }
  }
})();
