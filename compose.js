// Composición de MDFX: el modelo (capas de Markdown sobre un lienzo), su validación, el dibujo en
// el DOM y la salida para la fuente Markdown de OBS.
//
// La composición se guarda como JSON dentro de la configuración de la propia fuente de OBS
// (clave "mdfx_composition"), así viaja con la colección de escenas sin archivos aparte.
// Lo que OBS dibuja es otra clave ("text"): el HTML ya armado por este archivo.
(function () {
  'use strict';
  const { md, fx } = window.MDFX;

  const SCHEMA = 1;
  const LIMITS = { layers: 128, sourceBytes: 256 * 1024, canvas: 8192 };

  let idSeq = 0;
  function newId(prefix) {
    idSeq++;
    return `${prefix}-${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  }

  function defaultStyle() {
    return {
      font: { family: 'Segoe UI', size: 48, weight: 700, italic: false },
      foreground: '#FFFFFFFF',
      lineHeight: 1.2,
      align: 'left',
    };
  }

  function newLayer(name, markdown, rect, style) {
    return {
      id: newId('layer'),
      kind: 'markdown',
      name,
      content: { mode: 'embedded', markdown },
      rect: { ...rect },
      style: Object.assign(defaultStyle(), style || {}),
      opacity: 1,
      visible: true,
      locked: false,
      groupId: null,
    };
  }

  function emptyComposition(width, height) {
    return { schemaVersion: SCHEMA, canvas: { width, height, background: '#00000000' }, layers: [], groups: [] };
  }

  // Composición a partir de una fuente Markdown que nunca se editó con MDFX: su texto pasa a ser
  // una sola capa a lienzo completo. No se toca el texto original.
  function fromPlainSource(text, width, height) {
    const c = emptyComposition(width, height);
    if (text && text.trim()) {
      c.layers.push(newLayer('Texto', text, { x: 0, y: 0, width, height }, { font: { family: 'Segoe UI', size: 32, weight: 400, italic: false } }));
    }
    return c;
  }

  const clampNum = (v, lo, hi, def) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : def);
  const HEX = /^#[0-9a-fA-F]{8}$/;

  // Valida y normaliza. Devuelve { comp, errors }. Con errores fatales (JSON roto, versión
  // desconocida) comp es null y el editor conserva lo que tenía.
  function validate(raw) {
    const errors = [];
    let c = raw;
    if (typeof raw === 'string') {
      try { c = JSON.parse(raw); } catch { return { comp: null, errors: ['La composición guardada no es JSON válido.'] }; }
    }
    if (!c || typeof c !== 'object') return { comp: null, errors: ['Composición vacía o inválida.'] };
    if (c.schemaVersion !== SCHEMA) return { comp: null, errors: [`Versión de esquema no soportada: ${c.schemaVersion}`] };
    const W = clampNum(c.canvas && c.canvas.width, 1, LIMITS.canvas, 1920);
    const H = clampNum(c.canvas && c.canvas.height, 1, LIMITS.canvas, 1080);
    const out = emptyComposition(W, H);
    if (c.canvas && HEX.test(c.canvas.background)) out.canvas.background = c.canvas.background;
    const ids = new Set();
    let bytes = 0;
    for (const g of Array.isArray(c.groups) ? c.groups : []) {
      if (!g || typeof g.id !== 'string' || ids.has(g.id)) continue;
      ids.add(g.id);
      out.groups.push({ id: g.id, name: String(g.name || 'Grupo'), visible: g.visible !== false, locked: !!g.locked });
    }
    for (const l of Array.isArray(c.layers) ? c.layers : []) {
      if (!l || l.kind !== 'markdown') { errors.push('Se omitió una capa de tipo desconocido.'); continue; }
      if (out.layers.length >= LIMITS.layers) { errors.push(`Máximo ${LIMITS.layers} capas.`); break; }
      let id = typeof l.id === 'string' && l.id ? l.id : newId('layer');
      if (ids.has(id)) id = newId('layer');
      ids.add(id);
      const mdText = String((l.content && l.content.markdown) || '');
      bytes += new TextEncoder().encode(mdText).length;
      const st = Object.assign(defaultStyle(), l.style || {});
      st.font = Object.assign(defaultStyle().font, (l.style && l.style.font) || {});
      if (!HEX.test(st.foreground)) st.foreground = '#FFFFFFFF';
      out.layers.push({
        id, kind: 'markdown', name: String(l.name || 'Capa'),
        content: { mode: 'embedded', markdown: mdText },
        rect: {
          x: clampNum(l.rect && l.rect.x, -LIMITS.canvas, LIMITS.canvas, 0),
          y: clampNum(l.rect && l.rect.y, -LIMITS.canvas, LIMITS.canvas, 0),
          width: clampNum(l.rect && l.rect.width, 1, LIMITS.canvas, 400),
          height: clampNum(l.rect && l.rect.height, 1, LIMITS.canvas, 100),
        },
        style: st,
        opacity: clampNum(l.opacity, 0, 1, 1),
        visible: l.visible !== false,
        locked: !!l.locked,
        groupId: out.groups.some((g) => g.id === l.groupId) ? l.groupId : null,
      });
    }
    if (bytes > LIMITS.sourceBytes) return { comp: null, errors: [`El texto suma ${bytes} bytes; el máximo es ${LIMITS.sourceBytes}.`] };
    return { comp: out, errors };
  }

  // #RRGGBBAA → rgba() de CSS
  function cssColor(hex) {
    const n = (i) => parseInt(hex.slice(i, i + 2), 16);
    return `rgba(${n(1)},${n(3)},${n(5)},${+(n(7) / 255).toFixed(3)})`;
  }

  function groupOf(comp, layer) { return layer.groupId ? comp.groups.find((g) => g.id === layer.groupId) : null; }
  function effectiveVisible(comp, layer) { const g = groupOf(comp, layer); return layer.visible && (!g || g.visible); }
  function effectiveLocked(comp, layer) { const g = groupOf(comp, layer); return layer.locked || (!!g && g.locked); }

  // Dibuja la composición dentro de root (un div vacío ya insertado en la página, sin escala),
  // aplica los efectos y devuelve los avisos por capa. root queda listo para serializar.
  function renderInto(root, comp) {
    root.replaceChildren();
    root.className = 'mdfx-root';
    root.style.cssText = `position:relative;overflow:hidden;width:${comp.canvas.width}px;height:${comp.canvas.height}px;background:${cssColor(comp.canvas.background)}`;
    const report = {};
    for (const l of comp.layers) {
      if (!effectiveVisible(comp, l)) continue;
      const r = md.render(l.content.markdown);
      const div = document.createElement('div');
      div.className = 'mdfx-layer';
      div.dataset.layer = l.id;
      const f = l.style.font;
      div.style.cssText = [
        `left:${l.rect.x}px`, `top:${l.rect.y}px`, `width:${l.rect.width}px`, `height:${l.rect.height}px`,
        `font-family:${JSON.stringify(f.family)}`, `font-size:${f.size}px`, `font-weight:${f.weight}`,
        `font-style:${f.italic ? 'italic' : 'normal'}`, `color:${cssColor(l.style.foreground)}`,
        `line-height:${l.style.lineHeight}`, `text-align:${l.style.align}`, `opacity:${l.opacity}`,
      ].join(';');
      div.innerHTML = r.html;
      root.appendChild(div);
      const diags = r.diags.map((d) => ({ ...d, msg: DIAG_TEXT[d.msg] || d.msg }));
      for (const h of r.headings) {
        if (!h.fx) continue;
        const v = fx.validate(h.fx.attrs);
        for (const d of v.diags) diags.push({ line: h.line + 1, ...d });
        for (const b of h.fx.bad) diags.push({ line: h.line + 1, level: 'warn', msg: `No entiendo "${b}" en la anotación` });
        const el = div.querySelector(`[data-h="${h.id}"]`);
        if (el) fx.apply(el, v.chain, v.params);
      }
      report[l.id] = { diags, headings: r.headings };
    }
    return report;
  }

  const DIAG_TEXT = {
    code_fence_open: 'Bloque de código sin cerrar',
    raw_html_literal: 'El HTML se muestra como texto (no se interpreta)',
  };

  // Google Fonts más comunes. Solo se descargan las que usa alguna capa.
  const GOOGLE_FONTS = [
    'Roboto', 'Open Sans', 'Montserrat', 'Lato', 'Poppins', 'Inter', 'Oswald', 'Raleway', 'Nunito',
    'Noto Sans', 'Source Sans 3', 'Ubuntu', 'Rubik', 'Work Sans', 'Fira Sans', 'DM Sans', 'Barlow',
    'Kanit', 'Quicksand', 'Space Grotesk', 'Outfit', 'Lexend', 'Manrope', 'Archivo',
    'Playfair Display', 'Merriweather', 'Lora', 'PT Serif', 'Roboto Slab', 'Bitter',
    'Bebas Neue', 'Anton', 'Archivo Black', 'Russo One', 'Righteous', 'Bangers', 'Black Ops One',
    'Orbitron', 'Audiowide', 'Press Start 2P', 'VT323', 'Silkscreen', 'Monoton', 'Abril Fatface',
    'Lobster', 'Pacifico', 'Dancing Script', 'Caveat', 'Permanent Marker', 'Satisfy', 'Great Vibes',
    'JetBrains Mono', 'Fira Code', 'Roboto Mono', 'Space Mono', 'Source Code Pro',
  ];
  const GF = new Map(GOOGLE_FONTS.map((n) => [n.toLowerCase(), n]));

  // URL de la API v1 de Google Fonts con las familias que usa la composición (o '' si ninguna).
  // La v1 ignora los grosores que la familia no tiene, así que se piden todos.
  function googleFontsUrl(comp) {
    const used = new Set();
    for (const l of comp.layers) {
      const n = GF.get(String((l.style && l.style.font && l.style.font.family) || '').trim().toLowerCase());
      if (n) used.add(n);
    }
    if (!used.size) return '';
    const w = '300,400,500,600,700,800,900';
    const styles = w + ',' + w.split(',').map((x) => x + 'italic').join(',');
    return 'https://fonts.googleapis.com/css?family=' +
      [...used].sort().map((n) => n.replace(/ /g, '+') + ':' + styles).join('|') + '&display=block';
  }

  // CSS base para la página de la fuente de OBS
  function outputCss(comp) {
    const gf = googleFontsUrl(comp);
    return [
      ...(gf ? [`@import url("${gf}");`] : []),
      `html,body{margin:0;padding:0;background:transparent;overflow:hidden;width:${comp.canvas.width}px;height:${comp.canvas.height}px}`,
      PAGE_CSS,
      fx.CSS,
    ].join('\n');
  }

  // Estilos de los elementos de Markdown; los mismos en la vista previa y en OBS.
  const PAGE_CSS = [
    '.mdfx-root{color:#fff}',
    '.mdfx-layer{position:absolute;box-sizing:border-box;overflow:visible}',
    '.mdfx-layer>:first-child{margin-top:0}',
    '.mdfx-layer>:last-child{margin-bottom:0}',
    '.mdfx-layer h1{font-size:2em;margin:.3em 0}',
    '.mdfx-layer h2{font-size:1.5em;margin:.35em 0}',
    '.mdfx-layer h3{font-size:1.25em;margin:.4em 0}',
    '.mdfx-layer h4,.mdfx-layer h5,.mdfx-layer h6{font-size:1em;margin:.5em 0}',
    '.mdfx-layer p{margin:.5em 0}',
    '.mdfx-layer ul,.mdfx-layer ol{margin:.4em 0;padding-left:1.4em}',
    '.mdfx-layer li.task{list-style:none;margin-left:-1.2em}',
    '.mdfx-layer li.task input{margin:0 .4em 0 0;vertical-align:middle}',
    '.mdfx-layer blockquote{margin:.5em 0;padding-left:.8em;border-left:.2em solid currentColor;opacity:.85}',
    '.mdfx-layer code{font-family:"Cascadia Code",Consolas,monospace;font-size:.9em;background:rgba(255,255,255,.12);padding:.05em .3em;border-radius:.25em}',
    '.mdfx-layer pre{margin:.5em 0;padding:.6em .8em;background:rgba(0,0,0,.35);border-radius:.4em;white-space:pre-wrap}',
    '.mdfx-layer pre code{background:none;padding:0}',
    '.mdfx-layer table{border-collapse:collapse;margin:.5em 0}',
    '.mdfx-layer th,.mdfx-layer td{padding:.25em .7em;border-bottom:1px solid rgba(255,255,255,.35)}',
    '.mdfx-layer th{text-align:left}',
    '.mdfx-layer hr{border:0;border-top:1px solid currentColor;opacity:.5;margin:.8em 0}',
    '.mdfx-layer .md-link{text-decoration:underline}',
  ].join('\n');

  // HTML para el campo "text" de la fuente de Exeldro. md4c deja pasar un bloque HTML tal cual
  // mientras no tenga líneas en blanco, así que todo va en una sola línea: los saltos de línea
  // (solo importan dentro de <pre>) se escriben como &#10;.
  function outputHtml(root) {
    return root.outerHTML.replace(/\r?\n/g, '&#10;');
  }

  // Reemplaza solo la anotación de un título (o la agrega al final) sin tocar el resto del
  // Markdown. Si la línea ya no coincide con lo esperado, no cambia nada y avisa.
  function patchHeadingFx(markdown, heading, chain, params) {
    const lines = markdown.split('\n');
    const line = lines[heading.line];
    if (line === undefined || !/^\s{0,3}#{1,6}(\s|$)/.test(line)) return { markdown, error: 'El título cambió; vuelve a seleccionarlo.' };
    const cr = line.endsWith('\r') ? '\r' : '';
    const body = cr ? line.slice(0, -1) : line;
    const annot = fx.format(chain, params);
    let next;
    if (heading.fx && heading.fx.span) {
      const s = heading.fx.span;
      if (s.end - (cr ? 1 : 0) > body.length) return { markdown, error: 'El título cambió; vuelve a seleccionarlo.' };
      next = body.slice(0, s.start).replace(/\s+$/, '') + (annot ? ' ' + annot : '');
    } else {
      next = body.replace(/\s+$/, '') + (annot ? ' ' + annot : '');
    }
    lines[heading.line] = next + cr;
    return { markdown: lines.join('\n') };
  }

  // ---------------------------------------------------------------- plantillas

  function templates(W, H) {
    const s = W / 1920;
    const R = (x, y, w, h) => ({ x: Math.round(x * s), y: Math.round(y * s), width: Math.round(w * s), height: Math.round(h * s) });
    return [
      {
        id: 'title', name: 'Título animado',
        layers: [newLayer('Título', '# Bienvenidos al directo {fx=wavy+rainbow+glow amplitude=12 speed=0.5 glow=0.3}',
          R(160, 420, 1600, 240), { font: { family: 'Segoe UI', size: Math.round(56 * s), weight: 800, italic: false }, align: 'center' })],
      },
      {
        id: 'lower', name: 'Tercio inferior',
        layers: [
          newLayer('Nombre', '## Tu nombre {fx=aurora speed=0.2}', R(120, 820, 1100, 110),
            { font: { family: 'Segoe UI', size: Math.round(40 * s), weight: 800, italic: false } }),
          newLayer('Cargo', 'Cloud Ops · **en vivo**', R(124, 920, 1100, 70),
            { font: { family: 'Segoe UI', size: Math.round(32 * s), weight: 400, italic: false }, foreground: '#E6E6E6FF' }),
        ],
      },
      {
        id: 'status', name: 'Tabla de estado',
        layers: [newLayer('Estado', '## Infraestructura {fx=pulse+glow speed=0.4 glow=0.2}\n\n| Servicio | Estado |\n|---|---|\n| AWS | **EN LÍNEA** |\n| Base de datos | **EN LÍNEA** |\n| Respaldo | ~~pendiente~~ listo |',
          R(1240, 120, 560, 520), { font: { family: 'Segoe UI', size: Math.round(30 * s), weight: 400, italic: false } })],
      },
    ];
  }

  window.MDFX.compose = {
    SCHEMA, LIMITS, newId, newLayer, defaultStyle, emptyComposition, fromPlainSource, validate,
    renderInto, outputCss, outputHtml, googleFontsUrl, GOOGLE_FONTS, patchHeadingFx, templates, cssColor, effectiveVisible, effectiveLocked, PAGE_CSS,
  };
})();
