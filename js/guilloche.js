/* Guilloche seal — the engraved rosette used on security paper, drawn as SVG. */
(function (global) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function trochoid({ R, r, d, outer, turns, rot = 0, steps = 1400 }) {
    let p = '';
    const k = outer ? (R + r) / r : (R - r) / r;
    const end = Math.PI * 2 * turns;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * end;
      let x, y;
      if (outer) {
        x = (R + r) * Math.cos(t) - d * Math.cos(k * t);
        y = (R + r) * Math.sin(t) - d * Math.sin(k * t);
      } else {
        x = (R - r) * Math.cos(t) + d * Math.cos(k * t);
        y = (R - r) * Math.sin(t) - d * Math.sin(k * t);
      }
      const c = Math.cos(rot), s = Math.sin(rot);
      p += (i ? 'L' : 'M') + (x * c - y * s).toFixed(2) + ' ' + (x * s + y * c).toFixed(2);
    }
    return p;
  }

  const LAYERS = [
    { R: 180, r: 6, d: 11, outer: true, turns: 1, steps: 2400, cls: 'g-edge' },
    { R: 168, r: 4, d: 7, outer: true, turns: 1, steps: 2400, cls: 'g-edge thin' },
    { R: 140, r: 35, d: 96, outer: false, turns: 7, steps: 2800, cls: 'g-mid' },
    { R: 140, r: 35, d: 96, outer: false, turns: 7, steps: 2800, rot: Math.PI / 28, cls: 'g-mid thin' },
    { R: 70, r: 14, d: 40, outer: false, turns: 1, steps: 900, cls: 'g-core' },
    { R: 70, r: 14, d: 40, outer: false, turns: 1, steps: 900, rot: Math.PI / 10, cls: 'g-core' },
  ];

  function seal(host, { label = 'ACRI', animate = false } = {}) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-205 -205 410 410');
    svg.setAttribute('class', 'seal' + (animate ? ' draw' : ''));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'ACRI security seal');
    LAYERS.forEach((L, i) => {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', trochoid(L));
      path.setAttribute('class', L.cls);
      path.style.setProperty('--i', i);
      svg.append(path);
    });
    const disc = document.createElementNS(NS, 'circle');
    disc.setAttribute('r', '30');
    disc.setAttribute('class', 'g-disc');
    svg.append(disc);
    const text = document.createElementNS(NS, 'text');
    text.setAttribute('class', 'g-label');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.textContent = label;
    svg.append(text);
    host.append(svg);
    if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      svg.querySelectorAll('path').forEach((p) => {
        const len = p.getTotalLength();
        p.style.strokeDasharray = len;
        p.style.strokeDashoffset = len;
      });
      requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.add('go')));
    }
    return svg;
  }

  global.SEFSeal = seal;
  document.querySelectorAll('[data-seal]').forEach((n) => seal(n, { animate: n.dataset.seal === 'draw' }));
})(window);
