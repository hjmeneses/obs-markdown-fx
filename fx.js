// Efectos de MDFX (versión HTML): registro, validación de anotaciones y aplicación al DOM.
//
// Todo se hace con CSS que corre solo dentro de la fuente de OBS: el plugin de Exeldro no deja
// ejecutar JavaScript, solo inyectar CSS. Por eso el editor mide aquí (en su propia vista previa,
// con las mismas fuentes y el mismo Chromium que OBS) la posición de cada letra y la deja escrita
// en el HTML como variables CSS. OBS solo tiene que animar.
(function () {
  'use strict';

  // Parámetros comunes, con rango y valor por defecto (los de la especificación R3).
  const PARAMS = {
    speed:     { min: 0, max: 10, def: 0.33, step: 0.01, label: 'Velocidad (ciclos/s)' },
    glow:      { min: 0, max: 1,  def: 0.25, step: 0.01, label: 'Resplandor' },
    amplitude: { min: 0, max: 64, def: 8,    step: 1,    label: 'Amplitud (px)' },
    frequency: { min: 0, max: 4,  def: 2,    step: 0.1,  label: 'Frecuencia (ondas por ancho)' },
    phase:     { min: 0, max: 1,  def: 0,    step: 0.01, label: 'Fase (vueltas)' },
  };

  // Orden en la cadena: primero mueve la geometría, luego pinta, luego pulsa y al final brilla.
  // Así el color se toma de la posición original en x y el resplandor sigue a las letras movidas.
  const EFFECTS = {
    wavy:    { rank: 0, group: 'geometry', label: 'Ola',      params: ['amplitude', 'frequency', 'speed', 'phase'] },
    rainbow: { rank: 1, group: 'color',    label: 'Arcoíris', params: ['speed'] },
    aurora:  { rank: 1, group: 'color',    label: 'Aurora',   params: ['speed'] },
    pulse:   { rank: 2, group: 'pulse',    label: 'Pulso',    params: ['speed'] },
    glow:    { rank: 3, group: 'glow',     label: 'Brillo',   params: ['glow'] },
  };
  const MAX_PASSES = 4;

  const PALETTES = {
    rainbow: ['#ff1f4b', '#ff8a00', '#ffe600', '#38f000', '#00e1ff', '#2f6bff', '#b400ff', '#ff1f4b'],
    aurora:  ['#00ffa3', '#00d5ff', '#6c63ff', '#ff5ad8', '#00ffa3'],
  };

  // Lee una anotación ya separada en attrs. Devuelve la cadena válida, los parámetros con sus
  // valores (por defecto si faltan o son inválidos) y los avisos.
  function validate(attrs) {
    const diags = [];
    const chain = [];
    const names = String(attrs.fx || '').split('+').map((s) => s.trim()).filter(Boolean);
    const groups = new Set();
    let lastRank = -1;
    for (const n of names) {
      const e = EFFECTS[n];
      if (!e) { diags.push({ level: 'warn', msg: `Efecto desconocido: ${n}` }); continue; }
      if (groups.has(e.group)) { diags.push({ level: 'warn', msg: `${n}: ya hay un efecto de ${e.group} en la cadena` }); continue; }
      if (e.rank < lastRank) { diags.push({ level: 'warn', msg: `${n}: orden no soportado (va antes en la cadena)` }); continue; }
      if (chain.length >= MAX_PASSES) { diags.push({ level: 'warn', msg: `Máximo ${MAX_PASSES} efectos` }); break; }
      chain.push(n); groups.add(e.group); lastRank = e.rank;
    }
    const params = {};
    for (const [k, p] of Object.entries(PARAMS)) {
      if (attrs[k] === undefined) { params[k] = p.def; continue; }
      const v = Number(attrs[k]);
      if (!Number.isFinite(v) || v < p.min || v > p.max) {
        diags.push({ level: 'warn', msg: `${k}=${attrs[k]} fuera de rango (${p.min}–${p.max}); uso ${p.def}` });
        params[k] = p.def;
      } else params[k] = v;
    }
    for (const k of Object.keys(attrs)) {
      if (k !== 'fx' && !PARAMS[k]) diags.push({ level: 'warn', msg: `Parámetro desconocido: ${k}` });
    }
    return { chain, params, diags };
  }

  // Escribe una anotación a partir de la cadena y los parámetros; omite los que valen lo de
  // por defecto para que el Markdown quede corto.
  function format(chain, params) {
    if (!chain.length) return '';
    const used = new Set();
    for (const n of chain) for (const p of EFFECTS[n].params) used.add(p);
    let s = '{fx=' + chain.join('+');
    for (const k of Object.keys(PARAMS)) {
      if (!used.has(k)) continue;
      const v = params[k];
      if (v === undefined || Math.abs(v - PARAMS[k].def) < 1e-9) continue;
      s += ` ${k}=${+v.toFixed(3)}`;
    }
    return s + '}';
  }

  // ---------------------------------------------------------------- CSS estático

  // Keyframes de la ola: 24 tramos lineales de -sin(2πτ). Error máximo ~0.9 % de la amplitud
  // (0.07 px con 8 px), dentro de la tolerancia de 0.25 px de la especificación.
  function waveKeyframes() {
    let k = '@keyframes mdfx-wave{';
    for (let i = 0; i <= 24; i++) {
      const g = -Math.sin((2 * Math.PI * i) / 24);
      k += `${((i * 100) / 24).toFixed(4)}%{transform:translateY(calc(var(--a) * ${g.toFixed(5)}))}`;
    }
    return k + '}';
  }

  const CSS = [
    waveKeyframes(),
    // El degradado mide W (ancho del bloque) y se recorre una vez por ciclo hacia la derecha
    '@keyframes mdfx-shift{from{background-position-x:calc(var(--x) * -1)}to{background-position-x:calc(var(--w) - var(--x))}}',
    '@keyframes mdfx-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.6;transform:scale(1.03)}}',
    '[data-h]{position:relative}',
    '.fx-c{display:inline-block}',
    '.fx-w{white-space:nowrap}',
    '.fx-paint{background-repeat:repeat-x;background-size:var(--w) 100%;-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent}',
    '.fx-paint *{color:transparent;-webkit-text-fill-color:transparent}',
  ].join('\n');

  // ---------------------------------------------------------------- aplicar al DOM

  // Divide en grupos de grafemas (una letra con sus acentos es un solo grupo) los nodos de texto
  // del título. Los espacios se quedan como texto para que el ajuste de línea siga igual.
  function wrapClusters(el) {
    const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const spans = [];
    for (const tn of nodes) {
      const text = tn.nodeValue;
      const parts = seg ? Array.from(seg.segment(text), (s) => s.segment) : Array.from(text);
      // Cada palabra va en un contenedor sin cortes: entre dos inline-block el navegador podría
      // partir la palabra a media línea.
      const frag = document.createDocumentFragment();
      let word = null;
      for (const p of parts) {
        if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(p)); word = null; continue; }
        if (!word) { word = document.createElement('span'); word.className = 'fx-w'; frag.appendChild(word); }
        const s = document.createElement('span');
        s.className = 'fx-c';
        s.textContent = p;
        word.appendChild(s);
        spans.push(s);
      }
      tn.parentNode.replaceChild(frag, tn);
    }
    return spans;
  }

  // x de cada grupo respecto a la orilla izquierda del título, en px de layout (sin zoom).
  function offsetIn(span, root) {
    let x = 0;
    let n = span;
    while (n && n !== root) {
      x += n.offsetLeft;
      n = n.offsetParent;
      if (n && !root.contains(n)) break;
    }
    return x;
  }

  const r3 = (v) => Math.round(v * 1000) / 1000;
  const frac = (v) => v - Math.floor(v);

  // Aplica la cadena de efectos a un título ya colocado en el DOM (en su tamaño real).
  function apply(h, chain, p) {
    if (!chain.length) return;
    const has = (n) => chain.includes(n);
    const W = Math.max(h.clientWidth, 1);
    const color = has('rainbow') ? 'rainbow' : has('aurora') ? 'aurora' : null;
    const speed = p.speed;
    const dur = speed > 0 ? r3(1 / speed) + 's' : null;

    const paint = (el, x) => {
      el.classList.add('fx-paint');
      el.style.setProperty('--x', r3(x) + 'px');
      el.style.setProperty('--w', r3(W) + 'px');
      el.style.backgroundImage = `linear-gradient(90deg,${PALETTES[color].join(',')})`;
      el.style.backgroundPositionX = r3(-x) + 'px';
    };

    if (has('wavy')) {
      const spans = wrapClusters(h);
      for (const s of spans) {
        const x = offsetIn(s, h);
        const anims = [];
        const c = (p.frequency * x) / W + p.phase;          // fase espacial del grupo
        s.style.setProperty('--a', r3(p.amplitude) + 'px');
        if (speed > 0 && p.amplitude > 0) {
          // dy(t) = A·sin(2π(c − s·t)); los keyframes dan −A·sin(2πτ), así que τ debe arrancar en
          // frac(−c): un retraso negativo de frac(−c)/s segundos.
          anims.push(`mdfx-wave ${dur} linear ${r3(-frac(-c) / speed)}s infinite`);
        } else if (p.amplitude > 0) {
          s.style.transform = `translateY(${r3(p.amplitude * Math.sin(2 * Math.PI * c))}px)`;
        }
        if (color) {
          paint(s, x);
          if (speed > 0) anims.push(`mdfx-shift ${dur} linear infinite`);
        }
        if (anims.length) s.style.animation = anims.join(',');
      }
    } else if (color) {
      // Sin ola el título entero es un solo bloque pintado
      const inner = document.createElement('span');
      inner.className = 'fx-c';
      while (h.firstChild) inner.appendChild(h.firstChild);
      h.appendChild(inner);
      paint(inner, offsetIn(inner, h));
      if (speed > 0) inner.style.animation = `mdfx-shift ${dur} linear infinite`;
    }

    const hAnims = [];
    if (has('pulse') && speed > 0) {
      h.style.transformOrigin = 'center';
      hAnims.push(`mdfx-pulse ${dur} ease-in-out infinite`);
    }
    if (hAnims.length) h.style.animation = hAnims.join(',');
    if (has('glow') && p.glow > 0) {
      const g = p.glow;
      h.style.filter = `drop-shadow(0 0 ${r3(4 + g * 10)}px rgba(255,255,255,${r3(Math.min(1, g * 1.4))})) ` +
                       `drop-shadow(0 0 ${r3(10 + g * 30)}px rgba(255,255,255,${r3(Math.min(1, g * 0.9))}))`;
    }
  }

  window.MDFX = window.MDFX || {};
  window.MDFX.fx = { PARAMS, EFFECTS, PALETTES, CSS, validate, format, apply, MAX_PASSES };
})();
