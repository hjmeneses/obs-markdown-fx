// Editor visual de MDFX (versión HTML). Corre como dock de navegador de OBS o en cualquier
// navegador, y manda el diseño a una fuente Markdown (plugin de Exeldro) por obs-websocket.
(function () {
  'use strict';
  const { md, fx, compose: C } = window.MDFX;
  const $ = (id) => document.getElementById(id);
  const ws = new ObsWs();

  // ---------------------------------------------------------------- almacenamiento local

  const STORE = 'mdfx.';
  const load = (k, d) => { try { const v = localStorage.getItem(STORE + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(STORE + k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };
  const drop = (k) => { try { localStorage.removeItem(STORE + k); } catch { /* sin almacenamiento */ } };

  $('content-css').textContent = C.PAGE_CSS + '\n' + fx.CSS;

  // ---------------------------------------------------------------- estado

  let comp = C.emptyComposition(1920, 1080);
  let sel = [];               // ids de capas seleccionadas
  let source = '';            // nombre de la fuente de OBS ('' = borrador local)
  let baseJson = '';          // composición tal como está en OBS (o el último Aplicar)
  let lastApplied = '';       // para reconocer el eco de nuestro propio Aplicar
  let report = {};
  let undo = [], redo = [];
  let coalesce = { key: null, t: 0 };
  let z = 1;
  let playing = true, scrubT = 0;
  let liveTimer = null, renderQueued = false;
  let pendingExternal = null; // composición que llegó de OBS mientras había cambios sin aplicar

  const json = () => JSON.stringify(comp);
  const byId = (id) => comp.layers.find((l) => l.id === id);
  const selLayers = () => sel.map(byId).filter(Boolean);
  const draftKey = () => 'draft.' + (source || '(local)');

  // ---------------------------------------------------------------- historial

  function pushUndo() {
    undo.push(json());
    if (undo.length > 100) undo.shift();
    redo = [];
  }

  // Cambio con deshacer. Con coalesceKey, los cambios seguidos del mismo control (un slider que
  // se arrastra, teclear en un campo) son una sola entrada.
  function mutate(fn, coalesceKey) {
    const now = performance.now();
    if (!(coalesceKey && coalesce.key === coalesceKey && now - coalesce.t < 1200)) pushUndo();
    coalesce = { key: coalesceKey || null, t: now };
    fn();
    changed();
  }

  function doUndo() {
    if (!undo.length) return;
    redo.push(json());
    comp = JSON.parse(undo.pop());
    coalesce = { key: null, t: 0 };
    fixSel(); changed();
  }
  function doRedo() {
    if (!redo.length) return;
    undo.push(json());
    comp = JSON.parse(redo.pop());
    coalesce = { key: null, t: 0 };
    fixSel(); changed();
  }
  function fixSel() { sel = sel.filter((id) => byId(id)); }

  // ---------------------------------------------------------------- dibujo

  function changed() {
    scheduleRender();
    save(draftKey(), { base: baseJson, json: json() });
    updateDirty();
    if ($('live').checked && source && ws.connected) {
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => apply(true), 300);
    }
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  // Google Fonts en la vista previa: las mismas que pide la fuente de OBS, para que los efectos
  // midan las letras con la fuente real. Al terminar de cargar se vuelve a dibujar.
  function syncGoogleFonts() {
    const url = C.googleFontsUrl(comp);
    let link = document.getElementById('gfonts');
    if (!url) { if (link) link.remove(); return; }
    if (!link) {
      link = document.createElement('link');
      link.id = 'gfonts';
      link.rel = 'stylesheet';
      document.head.appendChild(link);
    }
    if (link.getAttribute('href') !== url) {
      link.setAttribute('href', url);
      link.loaded = new Promise((ok) => {
        link.onload = link.onerror = ok;
        setTimeout(ok, 4000);                    // sin red: seguir con la fuente de respaldo
      });
    }
  }
  async function fontsReady() {
    syncGoogleFonts();
    const link = document.getElementById('gfonts');
    if (link && link.loaded) await link.loaded;
    render();                                    // usar las fuentes para que empiecen a bajar
    await document.fonts.ready;
  }
  document.fonts.addEventListener('loadingdone', () => scheduleRender());
  {
    const dl = $('fonts');
    for (const n of C.GOOGLE_FONTS) {
      const o = document.createElement('option');
      o.value = n;
      o.label = 'Google Fonts';
      dl.appendChild(o);
    }
  }

  function render() {
    syncGoogleFonts();
    report = C.renderInto($('stage'), comp);
    applyClock();
    layout();
    drawOverlay();
    renderLayers();
    renderInspector();
    renderMd();
  }

  // Tamaño del lienzo en pantalla
  function layout() {
    const W = comp.canvas.width, H = comp.canvas.height;
    const zsel = $('zoom').value;
    if (zsel === 'fit') {
      const vp = $('viewport');
      z = Math.max(0.05, Math.min((vp.clientWidth - 48) / W, (vp.clientHeight - 48) / H, 2));
    } else z = Number(zsel);
    const b = $('board');
    b.style.width = W * z + 'px';
    b.style.height = H * z + 'px';
    $('stage-wrap').style.transform = `scale(${z})`;
  }

  // Reloj de la vista previa: solo afecta al editor, nunca a la fuente al aire
  function stageAnims() { return $('stage').getAnimations({ subtree: true }); }
  function applyClock() {
    for (const a of stageAnims()) {
      if (playing) a.play();
      else { a.pause(); a.currentTime = scrubT * 1000; }
    }
    $('play').textContent = playing ? '⏸' : '▶';
    $('tlabel').textContent = playing ? '▶' : scrubT.toFixed(2) + ' s';
  }

  // ---------------------------------------------------------------- capa de selección

  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  function drawOverlay(guides) {
    const ov = $('overlay');
    ov.replaceChildren();
    for (const l of comp.layers) {
      if (!C.effectiveVisible(comp, l)) continue;
      const d = document.createElement('div');
      d.className = 'hit' + (sel.includes(l.id) ? ' sel' : '') + (C.effectiveLocked(comp, l) ? ' locked' : '');
      d.dataset.id = l.id;
      d.title = l.name;
      place(d, l.rect);
      ov.appendChild(d);
    }
    const one = selLayers();
    if (one.length === 1 && !C.effectiveLocked(comp, one[0]) && C.effectiveVisible(comp, one[0])) {
      const r = one[0].rect;
      for (const h of HANDLES) {
        const e = document.createElement('div');
        e.className = 'handle';
        e.dataset.handle = h;
        const hx = h.includes('w') ? r.x : h.includes('e') ? r.x + r.width : r.x + r.width / 2;
        const hy = h.includes('n') ? r.y : h.includes('s') ? r.y + r.height : r.y + r.height / 2;
        e.style.left = hx * z + 'px';
        e.style.top = hy * z + 'px';
        e.style.cursor = h + '-resize';
        ov.appendChild(e);
      }
    }
    for (const g of guides || []) {
      const e = document.createElement('div');
      e.className = 'guide ' + g.axis;
      if (g.axis === 'v') e.style.left = g.at * z + 'px'; else e.style.top = g.at * z + 'px';
      ov.appendChild(e);
    }
  }
  function place(el, r) {
    el.style.left = r.x * z + 'px';
    el.style.top = r.y * z + 'px';
    el.style.width = r.width * z + 'px';
    el.style.height = r.height * z + 'px';
  }

  // Ajuste a orillas y centros del lienzo y de las otras capas. Tolerancia en px de pantalla.
  function snap(edgesX, edgesY, exclude) {
    const tol = 6 / z;
    const W = comp.canvas.width, H = comp.canvas.height;
    const tx = [0, W / 2, W], ty = [0, H / 2, H];
    for (const l of comp.layers) {
      if (exclude.includes(l.id) || !C.effectiveVisible(comp, l)) continue;
      const r = l.rect;
      tx.push(r.x, r.x + r.width / 2, r.x + r.width);
      ty.push(r.y, r.y + r.height / 2, r.y + r.height);
    }
    const best = (edges, targets) => {
      let b = null;
      for (const v of edges) for (const t of targets) {
        const d = t - v;
        if (Math.abs(d) <= tol && (!b || Math.abs(d) < Math.abs(b.d))) b = { d, at: t };
      }
      return b;
    };
    return { x: best(edgesX, tx), y: best(edgesY, ty) };
  }

  function groupIds(id) {
    const l = byId(id);
    if (!l || !l.groupId) return [id];
    return comp.layers.filter((x) => x.groupId === l.groupId).map((x) => x.id);
  }

  let drag = null;
  $('overlay').addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const t = e.target;
    const additive = e.ctrlKey || e.shiftKey || e.metaKey;
    if (t.dataset.handle) {
      const l = selLayers()[0];
      drag = { kind: 'resize', handle: t.dataset.handle, sx: e.clientX, sy: e.clientY, start: { ...l.rect }, id: l.id, started: false };
    } else if (t.dataset.id) {
      const ids = groupIds(t.dataset.id);
      if (additive) {
        const on = ids.every((id) => sel.includes(id));
        sel = on ? sel.filter((id) => !ids.includes(id)) : [...new Set([...sel, ...ids])];
      } else if (!sel.includes(t.dataset.id)) sel = ids;
      refreshSelection();
      const movable = selLayers().filter((l) => !C.effectiveLocked(comp, l));
      if (movable.length && !additive) {
        drag = { kind: 'move', sx: e.clientX, sy: e.clientY, starts: movable.map((l) => ({ id: l.id, r: { ...l.rect } })), started: false };
      }
    } else {
      if (!additive) { sel = []; refreshSelection(); }
      return;
    }
    if (drag) $('overlay').setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  $('overlay').addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.sx) / z, dy = (e.clientY - drag.sy) / z;
    if (!drag.started) {
      if (Math.abs(dx) * z < 2 && Math.abs(dy) * z < 2) return;
      drag.started = true;
      pushUndo();
      coalesce = { key: null, t: 0 };
    }
    const guides = [];
    if (drag.kind === 'move') {
      const xs = drag.starts.map((s) => s.r);
      const bx = Math.min(...xs.map((r) => r.x)) + dx, by = Math.min(...xs.map((r) => r.y)) + dy;
      const bw = Math.max(...xs.map((r) => r.x + r.width)) - Math.min(...xs.map((r) => r.x));
      const bh = Math.max(...xs.map((r) => r.y + r.height)) - Math.min(...xs.map((r) => r.y));
      let ax = 0, ay = 0;
      if (!e.altKey) {
        const s = snap([bx, bx + bw / 2, bx + bw], [by, by + bh / 2, by + bh], drag.starts.map((s) => s.id));
        if (s.x) { ax = s.x.d; guides.push({ axis: 'v', at: s.x.at }); }
        if (s.y) { ay = s.y.d; guides.push({ axis: 'h', at: s.y.at }); }
      }
      for (const s of drag.starts) {
        const l = byId(s.id);
        l.rect.x = Math.round(s.r.x + dx + ax);
        l.rect.y = Math.round(s.r.y + dy + ay);
        const el = $('stage').querySelector(`[data-layer="${s.id}"]`);
        if (el) { el.style.left = l.rect.x + 'px'; el.style.top = l.rect.y + 'px'; }
      }
    } else {
      const l = byId(drag.id), s = drag.start, h = drag.handle;
      let x1 = s.x, y1 = s.y, x2 = s.x + s.width, y2 = s.y + s.height;
      if (h.includes('w')) x1 += dx; if (h.includes('e')) x2 += dx;
      if (h.includes('n')) y1 += dy; if (h.includes('s')) y2 += dy;
      if (!e.altKey) {
        const ex = h.includes('w') ? [x1] : h.includes('e') ? [x2] : [];
        const ey = h.includes('n') ? [y1] : h.includes('s') ? [y2] : [];
        const sn = snap(ex, ey, [l.id]);
        if (sn.x) { if (h.includes('w')) x1 += sn.x.d; else x2 += sn.x.d; guides.push({ axis: 'v', at: sn.x.at }); }
        if (sn.y) { if (h.includes('n')) y1 += sn.y.d; else y2 += sn.y.d; guides.push({ axis: 'h', at: sn.y.at }); }
      }
      const MIN = 10;
      if (x2 - x1 < MIN) { if (h.includes('w')) x1 = x2 - MIN; else x2 = x1 + MIN; }
      if (y2 - y1 < MIN) { if (h.includes('n')) y1 = y2 - MIN; else y2 = y1 + MIN; }
      l.rect = { x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1) };
      scheduleRenderStageOnly();
    }
    drawOverlay(guides);
    renderInspectorValues();
  });

  const endDrag = () => {
    if (!drag) return;
    const was = drag.started;
    drag = null;
    if (was) changed(); else drawOverlay();
  };
  $('overlay').addEventListener('pointerup', endDrag);
  $('overlay').addEventListener('pointercancel', endDrag);
  $('overlay').addEventListener('dblclick', (e) => {
    if (e.target.dataset.id) { setView('split'); setTimeout(() => $('md').focus(), 0); }
  });

  // Al redimensionar el texto se vuelve a acomodar: hay que redibujar el lienzo (sin el resto)
  let stageQueued = false;
  function scheduleRenderStageOnly() {
    if (stageQueued) return;
    stageQueued = true;
    requestAnimationFrame(() => { stageQueued = false; report = C.renderInto($('stage'), comp); applyClock(); });
  }

  function refreshSelection() { drawOverlay(); renderLayers(); renderInspector(); renderMd(); }

  // ---------------------------------------------------------------- lista de capas

  function renderLayers() {
    const ul = $('layers');
    ul.replaceChildren();
    for (let i = comp.layers.length - 1; i >= 0; i--) {
      const l = comp.layers[i];
      const li = document.createElement('li');
      if (sel.includes(l.id)) li.className = 'sel';
      li.dataset.id = l.id;
      const eye = btn(l.visible ? '👁' : '◌', l.visible ? 'Ocultar' : 'Mostrar', () => mutate(() => { l.visible = !l.visible; }));
      const nm = document.createElement('span');
      nm.className = 'nm' + (l.visible ? '' : ' off');
      nm.textContent = l.name;
      li.append(eye, nm);
      if (l.groupId) {
        const g = comp.groups.find((x) => x.id === l.groupId);
        const tag = document.createElement('span');
        tag.className = 'grp';
        tag.textContent = g ? g.name : '';
        li.append(tag);
      }
      li.append(btn(l.locked ? '🔒' : '🔓', l.locked ? 'Desbloquear' : 'Bloquear', () => mutate(() => { l.locked = !l.locked; })));
      li.addEventListener('click', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        const ids = groupIds(l.id);
        if (e.ctrlKey || e.shiftKey || e.metaKey) {
          const on = ids.every((id) => sel.includes(id));
          sel = on ? sel.filter((id) => !ids.includes(id)) : [...new Set([...sel, ...ids])];
        } else sel = ids;
        refreshSelection();
      });
      ul.appendChild(li);
    }
    const has = sel.length > 0;
    for (const id of ['l-up', 'l-down', 'l-dup', 'l-del']) $(id).disabled = !has;
    $('g-make').disabled = sel.length < 2;
    $('g-break').disabled = !selLayers().some((l) => l.groupId);
  }

  function btn(text, title, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }

  function addLayers(layers) {
    mutate(() => {
      for (const l of layers) comp.layers.push(l);
      sel = layers.map((l) => l.id);
    });
  }

  function centered(wFrac, hFrac) {
    const W = comp.canvas.width, H = comp.canvas.height;
    const w = Math.round(W * wFrac), h = Math.round(H * hFrac);
    const off = (comp.layers.length % 6) * Math.round(W / 64);
    return { x: Math.round((W - w) / 2) + off, y: Math.round((H - h) / 2) + off, width: w, height: h };
  }
  const fontPx = (px) => Math.max(8, Math.round((px * comp.canvas.width) / 1920));

  $('add-title').addEventListener('click', () => addLayers([C.newLayer('Título', '# Título nuevo {fx=rainbow+glow}', centered(0.7, 0.2),
    { font: { family: 'Segoe UI', size: fontPx(48), weight: 800, italic: false }, align: 'center' })]));
  $('add-text').addEventListener('click', () => addLayers([C.newLayer('Texto', 'Escribe aquí con **Markdown**: *cursiva*, `código`, listas…', centered(0.5, 0.15),
    { font: { family: 'Segoe UI', size: fontPx(32), weight: 400, italic: false } })]));
  $('add-table').addEventListener('click', () => addLayers([C.newLayer('Tabla', '| Servicio | Estado |\n|---|---|\n| Web | **en línea** |\n| API | **en línea** |', centered(0.35, 0.3),
    { font: { family: 'Segoe UI', size: fontPx(30), weight: 400, italic: false } })]));

  function renderTemplates() {
    const box = $('tpl');
    box.replaceChildren();
    for (const t of C.templates(comp.canvas.width, comp.canvas.height)) {
      box.appendChild(btn(t.name, 'Agrega una copia editable', () => addLayers(C.templates(comp.canvas.width, comp.canvas.height).find((x) => x.id === t.id).layers)));
    }
  }

  function moveSel(dir) {
    mutate(() => {
      const L = comp.layers;
      const idx = L.map((l, i) => (sel.includes(l.id) ? i : -1)).filter((i) => i >= 0);
      if (dir > 0) for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; if (i < L.length - 1 && !sel.includes(L[i + 1].id)) [L[i], L[i + 1]] = [L[i + 1], L[i]]; }
      else for (const i of idx) { if (i > 0 && !sel.includes(L[i - 1].id)) [L[i], L[i - 1]] = [L[i - 1], L[i]]; }
    });
  }
  function duplicateSel() {
    if (!sel.length) return;
    mutate(() => {
      const copies = selLayers().map((l) => {
        const c = structuredClone(l);
        c.id = C.newId('layer');
        c.name = l.name + ' copia';
        c.groupId = null;
        c.rect.x += 20; c.rect.y += 20;
        return c;
      });
      comp.layers.push(...copies);
      sel = copies.map((c) => c.id);
    });
  }
  function deleteSel() {
    if (!sel.length) return;
    mutate(() => {
      comp.layers = comp.layers.filter((l) => !sel.includes(l.id));
      const used = new Set(comp.layers.map((l) => l.groupId));
      comp.groups = comp.groups.filter((g) => used.has(g.id));
      sel = [];
    });
  }
  $('l-up').addEventListener('click', () => moveSel(1));
  $('l-down').addEventListener('click', () => moveSel(-1));
  $('l-dup').addEventListener('click', duplicateSel);
  $('l-del').addEventListener('click', deleteSel);
  $('g-make').addEventListener('click', () => mutate(() => {
    const g = { id: C.newId('group'), name: 'Grupo ' + (comp.groups.length + 1), visible: true, locked: false };
    comp.groups.push(g);
    for (const l of selLayers()) l.groupId = g.id;
  }));
  $('g-break').addEventListener('click', () => mutate(() => {
    const gs = new Set(selLayers().map((l) => l.groupId).filter(Boolean));
    for (const l of comp.layers) if (gs.has(l.groupId)) l.groupId = null;
    comp.groups = comp.groups.filter((g) => !gs.has(g.id));
  }));

  // ---------------------------------------------------------------- inspector

  const hexToRgbA = (hex) => ({ rgb: '#' + hex.slice(1, 7), a: parseInt(hex.slice(7, 9), 16) / 255 });
  const rgbAToHex = (rgb, a) => (rgb + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0')).toUpperCase();

  // El inspector se reconstruye en cada cambio; para no perder lo que el usuario está tecleando
  // se recuerda qué control tenía el foco (por id) y se le devuelve.
  function renderInspector() {
    const box = $('inspector');
    const act = document.activeElement;
    const focusId = act && box.contains(act) ? act.id : null;
    const caret = focusId && 'selectionStart' in act ? [act.selectionStart, act.selectionEnd] : null;
    box.replaceChildren();
    const L = selLayers();
    if (L.length === 0) inspectCanvas(box);
    else if (L.length === 1) inspectLayer(box, L[0]);
    else inspectMulti(box, L);
    if (focusId && $(focusId)) {
      const el = $(focusId);
      el.focus();
      if (caret) try { el.setSelectionRange(caret[0], caret[1]); } catch { /* no aplica a este control */ }
    }
  }

  // Solo actualiza los números de geometría (durante un arrastre)
  function renderInspectorValues() {
    const L = selLayers();
    if (L.length !== 1) return;
    for (const k of ['x', 'y', 'width', 'height']) {
      const el = $('i-' + k);
      if (el && document.activeElement !== el) el.value = L[0].rect[k];
    }
  }

  function h3(box, text) { const h = document.createElement('h3'); h.textContent = text; box.appendChild(h); }
  function rowOf(box, labelText, input) {
    const r = document.createElement('div');
    r.className = 'row';
    const lb = document.createElement('label');
    lb.textContent = labelText;
    if (input.id) lb.htmlFor = input.id;
    r.append(lb, input);
    box.appendChild(r);
    return r;
  }
  function input(type, id, value, onInput, attrs = {}) {
    const el = document.createElement('input');
    el.type = type; el.id = id;
    if (type === 'checkbox') el.checked = !!value; else el.value = value;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.addEventListener(type === 'checkbox' || type === 'color' ? 'change' : 'input', () => onInput(el));
    if (type === 'color') el.addEventListener('input', () => onInput(el));
    return el;
  }
  function select(id, options, value, onChange) {
    const el = document.createElement('select');
    el.id = id;
    for (const [v, t] of options) { const o = document.createElement('option'); o.value = v; o.textContent = t; el.appendChild(o); }
    el.value = String(value);
    el.addEventListener('change', () => onChange(el.value));
    return el;
  }
  function colorRow(box, label, id, hex, onChange) {
    const { rgb, a } = hexToRgbA(hex);
    const c = input('color', id, rgb, (el) => onChange(rgbAToHex(el.value, Number($(id + '-a').value))));
    const al = input('range', id + '-a', a, (el) => onChange(rgbAToHex($(id).value, Number(el.value))), { min: 0, max: 1, step: 0.01, title: 'Opacidad del color' });
    const wrap = document.createElement('div');
    wrap.style.display = 'flex'; wrap.style.gap = '6px'; wrap.style.alignItems = 'center';
    al.style.flex = '1';
    wrap.append(c, al);
    rowOf(box, label, wrap);
  }

  function inspectCanvas(box) {
    h3(box, 'Lienzo');
    const W = input('number', 'c-w', comp.canvas.width, (el) => { const v = Math.round(+el.value); if (v >= 16 && v <= C.LIMITS.canvas) mutate(() => { comp.canvas.width = v; }, 'c-w'); }, { min: 16, max: C.LIMITS.canvas });
    const H = input('number', 'c-h', comp.canvas.height, (el) => { const v = Math.round(+el.value); if (v >= 16 && v <= C.LIMITS.canvas) mutate(() => { comp.canvas.height = v; }, 'c-h'); }, { min: 16, max: C.LIMITS.canvas });
    rowOf(box, 'Ancho', W);
    rowOf(box, 'Alto', H);
    colorRow(box, 'Fondo', 'c-bg', comp.canvas.background, (hex) => mutate(() => { comp.canvas.background = hex; }, 'c-bg'));
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'El fondo transparente deja ver la escena detrás del overlay. Selecciona una capa para editarla; doble clic abre su Markdown.';
    box.appendChild(p);
  }

  function inspectMulti(box, L) {
    h3(box, `${L.length} capas`);
    alignButtons(box, L);
    const op = input('range', 'm-op', L[0].opacity, (el) => mutate(() => { for (const l of L) l.opacity = +el.value; }, 'm-op'), { min: 0, max: 1, step: 0.01 });
    rowOf(box, 'Opacidad', op);
  }

  // Alinea respecto al lienzo (una capa) o al recuadro de la selección (varias)
  function alignButtons(box, L) {
    h3(box, 'Alinear');
    const bounds = () => {
      if (L.length === 1) return { x: 0, y: 0, width: comp.canvas.width, height: comp.canvas.height };
      const x1 = Math.min(...L.map((l) => l.rect.x)), y1 = Math.min(...L.map((l) => l.rect.y));
      const x2 = Math.max(...L.map((l) => l.rect.x + l.rect.width)), y2 = Math.max(...L.map((l) => l.rect.y + l.rect.height));
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    };
    const ops = [
      ['⇤', 'Izquierda', (b, r) => { r.x = b.x; }], ['↔', 'Centro horizontal', (b, r) => { r.x = Math.round(b.x + (b.width - r.width) / 2); }],
      ['⇥', 'Derecha', (b, r) => { r.x = b.x + b.width - r.width; }], ['⤒', 'Arriba', (b, r) => { r.y = b.y; }],
      ['↕', 'Centro vertical', (b, r) => { r.y = Math.round(b.y + (b.height - r.height) / 2); }], ['⤓', 'Abajo', (b, r) => { r.y = b.y + b.height - r.height; }],
    ];
    const row = document.createElement('div');
    row.className = 'btns';
    for (const [t, title, f] of ops) {
      row.appendChild(btn(t, title, () => mutate(() => { const b = bounds(); for (const l of L) if (!C.effectiveLocked(comp, l)) f(b, l.rect); })));
    }
    box.appendChild(row);
  }

  function inspectLayer(box, l) {
    const locked = C.effectiveLocked(comp, l);
    h3(box, 'Capa');
    rowOf(box, 'Nombre', input('text', 'i-name', l.name, (el) => mutate(() => { l.name = el.value || 'Capa'; }, 'name-' + l.id)));
    if (locked) {
      const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Capa bloqueada: desbloquéala en la lista para moverla o editarla.';
      box.appendChild(p);
    }
    const g = document.createElement('div');
    g.className = 'grid2';
    for (const [k, t] of [['x', 'X'], ['y', 'Y'], ['width', 'Ancho'], ['height', 'Alto']]) {
      const wrap = document.createElement('div');
      const lb = document.createElement('label'); lb.textContent = t; lb.htmlFor = 'i-' + k;
      const inp = input('number', 'i-' + k, l.rect[k], (el) => {
        const v = Math.round(+el.value);
        if (!Number.isFinite(v) || ((k === 'width' || k === 'height') && v < 1)) return;
        mutate(() => { l.rect[k] = v; }, k + '-' + l.id);
      }, k === 'width' || k === 'height' ? { min: 1 } : {});
      inp.disabled = locked;
      wrap.append(lb, inp);
      g.appendChild(wrap);
    }
    box.appendChild(g);
    rowOf(box, 'Opacidad', input('range', 'i-op', l.opacity, (el) => mutate(() => { l.opacity = +el.value; }, 'op-' + l.id), { min: 0, max: 1, step: 0.01 }));
    alignButtons(box, [l]);

    h3(box, 'Texto');
    const f = l.style.font;
    rowOf(box, 'Fuente', input('text', 'i-font', f.family, (el) => mutate(() => { f.family = el.value || 'Segoe UI'; }, 'font-' + l.id), { list: 'fonts' }));
    rowOf(box, 'Tamaño', input('number', 'i-size', f.size, (el) => { const v = +el.value; if (v >= 4 && v <= 1000) mutate(() => { f.size = v; }, 'size-' + l.id); }, { min: 4, max: 1000 }));
    rowOf(box, 'Grosor', select('i-weight', [[300, 'Ligera'], [400, 'Normal'], [500, 'Media'], [600, 'Seminegrita'], [700, 'Negrita'], [800, 'Extra'], [900, 'Black']], f.weight,
      (v) => mutate(() => { f.weight = +v; })));
    rowOf(box, 'Cursiva', input('checkbox', 'i-italic', f.italic, (el) => mutate(() => { f.italic = el.checked; })));
    colorRow(box, 'Color', 'i-color', l.style.foreground, (hex) => mutate(() => { l.style.foreground = hex; }, 'color-' + l.id));
    rowOf(box, 'Interlineado', input('number', 'i-lh', l.style.lineHeight, (el) => { const v = +el.value; if (v > 0 && v <= 4) mutate(() => { l.style.lineHeight = v; }, 'lh-' + l.id); }, { min: 0.5, max: 4, step: 0.05 }));
    rowOf(box, 'Alineación', select('i-align', [['left', 'Izquierda'], ['center', 'Centro'], ['right', 'Derecha']], l.style.align, (v) => mutate(() => { l.style.align = v; })));

    fxSection(box, l);
  }

  // Efectos por título: edita la anotación {fx=...} de esa línea y nada más del Markdown
  function fxSection(box, l) {
    const { headings } = md.render(l.content.markdown);
    const lines = l.content.markdown.split('\n');
    const top = headings.filter((h) => /^\s{0,3}#{1,6}(\s|$)/.test(lines[h.line] || ''));
    h3(box, 'Efectos de los títulos');
    if (!top.length) {
      const p = document.createElement('p'); p.className = 'muted';
      p.textContent = 'Los efectos se aplican a títulos (# …). Agrega un título en el Markdown de la capa.';
      box.appendChild(p);
      return;
    }
    top.forEach((h, idx) => {
      const v = fx.validate(h.fx ? h.fx.attrs : {});
      const chain = v.chain, params = v.params;
      const fb = document.createElement('div');
      fb.className = 'fxbox';
      const ttl = document.createElement('div');
      ttl.className = 'ttl';
      ttl.textContent = '#'.repeat(h.level) + ' ' + h.text;
      fb.appendChild(ttl);

      const set = (nextChain, nextParams, key) => {
        const ordered = Object.keys(fx.EFFECTS).filter((n) => nextChain.includes(n)).sort((a, b) => fx.EFFECTS[a].rank - fx.EFFECTS[b].rank);
        const r = C.patchHeadingFx(l.content.markdown, h, ordered, nextParams);
        if (r.error) { showMsg(r.error, true); return; }
        mutate(() => { l.content.markdown = r.markdown; }, key);
      };
      const chips = document.createElement('div');
      chips.className = 'chips';
      const color = chain.includes('rainbow') ? 'rainbow' : chain.includes('aurora') ? 'aurora' : '';
      const toggle = (name, text) => {
        const lb = document.createElement('label');
        const cb = input('checkbox', `fx-${idx}-${name}`, chain.includes(name), (el) => {
          const c = chain.filter((n) => n !== name);
          if (el.checked) c.push(name);
          set(c, params);
        });
        lb.append(cb, document.createTextNode(text));
        chips.appendChild(lb);
      };
      toggle('wavy', 'Ola');
      toggle('pulse', 'Pulso');
      toggle('glow', 'Brillo');
      fb.appendChild(chips);
      fb.appendChild(rowOf(document.createElement('div'), 'Color', select(`fx-${idx}-color`, [['', 'Sin color animado'], ['rainbow', 'Arcoíris'], ['aurora', 'Aurora']], color, (val) => {
        const c = chain.filter((n) => n !== 'rainbow' && n !== 'aurora');
        if (val) c.push(val);
        set(c, params);
      })));
      const used = [...new Set(chain.flatMap((n) => fx.EFFECTS[n].params))];
      for (const k of Object.keys(fx.PARAMS).filter((k) => used.includes(k))) {
        const P = fx.PARAMS[k];
        const wrap = document.createElement('div');
        wrap.className = 'prm';
        const lb = document.createElement('label'); lb.textContent = P.label; lb.htmlFor = `fx-${idx}-${k}`;
        const num = input('number', `fx-${idx}-${k}-n`, params[k], (el) => {
          const val = +el.value;
          if (Number.isFinite(val) && val >= P.min && val <= P.max) set(chain, { ...params, [k]: val }, `fx-${l.id}-${h.line}-${k}`);
        }, { min: P.min, max: P.max, step: P.step });
        const rg = input('range', `fx-${idx}-${k}`, params[k], (el) => set(chain, { ...params, [k]: +el.value }, `fx-${l.id}-${h.line}-${k}`), { min: P.min, max: P.max, step: P.step });
        wrap.append(lb, rg, num);
        fb.appendChild(wrap);
      }
      for (const d of v.diags) { const p = document.createElement('div'); p.className = 'msg err'; p.textContent = d.msg; fb.appendChild(p); }
      box.appendChild(fb);
    });
  }

  // ---------------------------------------------------------------- Markdown

  function renderMd() {
    const ta = $('md');
    const L = selLayers();
    const l = L.length === 1 ? L[0] : null;
    $('md-hdr').textContent = l ? `Markdown de «${l.name}»` + (C.effectiveLocked(comp, l) ? ' (bloqueada)' : '') : (L.length ? 'Selecciona una sola capa' : 'Selecciona una capa');
    ta.disabled = !l || C.effectiveLocked(comp, l);
    if (!l) ta.value = '';
    else if (!(document.activeElement === ta && ta.dataset.layer === l.id)) ta.value = l.content.markdown;
    ta.dataset.layer = l ? l.id : '';
    const ul = $('diags');
    ul.replaceChildren();
    const diags = l ? ((report[l.id] && report[l.id].diags) || []) : [];
    for (const d of diags) {
      const li = document.createElement('li');
      li.className = d.level || 'info';
      li.textContent = (d.line ? `Línea ${d.line}: ` : '') + d.msg;
      ul.appendChild(li);
    }
  }
  $('md').addEventListener('input', () => {
    const l = byId($('md').dataset.layer);
    if (!l) return;
    const v = $('md').value;
    mutate(() => { l.content.markdown = v; }, 'md-' + l.id);
  });
  $('md').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = $('md'), s = ta.selectionStart;
      ta.setRangeText('  ', s, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    }
  });

  // ---------------------------------------------------------------- vistas, zoom, reloj

  function setView(v) {
    document.body.dataset.view = v;
    for (const k of ['visual', 'split', 'markdown']) $('v-' + k).setAttribute('aria-pressed', String(k === v));
    save('view', v);
    requestAnimationFrame(() => { layout(); drawOverlay(); });
  }
  for (const k of ['visual', 'split', 'markdown']) $('v-' + k).addEventListener('click', () => setView(k));
  $('zoom').addEventListener('change', () => { save('zoom', $('zoom').value); layout(); drawOverlay(); });
  new ResizeObserver(() => { if ($('zoom').value === 'fit') { layout(); drawOverlay(); } }).observe($('viewport'));

  $('play').addEventListener('click', () => { playing = !playing; applyClock(); });
  $('scrub').addEventListener('input', () => { playing = false; scrubT = +$('scrub').value; applyClock(); });

  $('btn-undo').addEventListener('click', doUndo);
  $('btn-redo').addEventListener('click', doRedo);

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); doRedo(); return; }
    if (mod && e.key === 'Enter') { e.preventDefault(); apply(false); return; }
    if (typing) return;
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSel(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSel(); return; }
    if (e.key === 'Escape') { sel = []; refreshSelection(); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && sel.length) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const [ax, ay] = arrows[e.key];
      mutate(() => { for (const l of selLayers()) if (!C.effectiveLocked(comp, l)) { l.rect.x += ax * step; l.rect.y += ay * step; } }, 'nudge');
    }
  });

  // ---------------------------------------------------------------- avisos

  let msgTimer = null;
  function showMsg(text, isErr) {
    const d = $('dirty');
    d.textContent = text;
    d.style.color = isErr ? 'var(--bad)' : 'var(--ok)';
    clearTimeout(msgTimer);
    msgTimer = setTimeout(updateDirty, 3500);
  }
  function updateDirty() {
    const d = $('dirty');
    d.style.color = '';
    const dirty = json() !== baseJson;
    d.textContent = dirty ? (source ? '● sin aplicar' : '● borrador local') : '';
    $('btn-apply').disabled = !(source && ws.connected);
    $('btn-cancel').disabled = !dirty;
    $('btn-undo').disabled = !undo.length;
    $('btn-redo').disabled = !redo.length;
  }

  function banner(text, a, b) {
    $('banner-text').textContent = text;
    const set = (el, opt) => {
      el.style.display = opt ? '' : 'none';
      if (opt) { el.textContent = opt[0]; el.onclick = () => { $('banner').classList.remove('show'); opt[1](); }; }
    };
    set($('banner-a'), a); set($('banner-b'), b);
    $('banner').classList.add('show');
  }
  const hideBanner = () => $('banner').classList.remove('show');

  // ---------------------------------------------------------------- OBS

  function setStatus(state, title) {
    const d = $('dot');
    d.className = 'dot' + (state === 'ok' ? ' ok' : state === 'wait' ? ' wait' : '');
    d.title = title;
    $('btn-new-source').disabled = state !== 'ok';
    $('btn-reload').disabled = state !== 'ok' || !source;
    updateDirty();
  }

  function connConfig() {
    const q = new URLSearchParams(location.search);
    const saved = load('conn', {});
    return {
      host: q.get('host') || saved.host || 'localhost',
      port: Number(q.get('port') || saved.port || 4455),
      password: q.get('password') ?? saved.password ?? '',
      remember: saved.remember !== false,
      known: !!(saved.host || q.get('port') || q.get('password')),
    };
  }

  let retryTimer = null;
  async function connect(conf, fromDialog) {
    clearTimeout(retryTimer);
    setStatus('wait', 'Conectando…');
    try {
      await ws.connect(`ws://${conf.host}:${conf.port}`, conf.password);
    } catch (err) {
      setStatus('off', 'Sin conexión');
      const text = { auth_failed: 'Contraseña incorrecta.', auth_required: 'OBS pide contraseña.', unreachable: 'No se pudo conectar. ¿Está activo el servidor WebSocket de OBS?' }[err.message] || err.message;
      if (fromDialog) { $('f-msg').textContent = text; $('f-msg').className = 'msg err'; $('conn').showModal(); }
      else if (err.message === 'unreachable') retryTimer = setTimeout(() => connect(conf, false), 5000);
      return;
    }
    if (conf.remember) save('conn', { host: conf.host, port: conf.port, password: conf.password, remember: true });
    else drop('conn');
    setStatus('ok', 'Conectado a OBS');
    await refreshSources();
    const want = load('source', '');
    if (want && [...$('source').options].some((o) => o.value === want)) await selectSource(want);
  }

  ws.addEventListener('closed', () => {
    setStatus('off', 'Se perdió la conexión');
    retryTimer = setTimeout(() => connect(connConfig(), false), 3000);
  });

  ws.addEventListener('obs-event', (e) => {
    const { eventType, eventData } = e.detail;
    if (eventType === 'InputCreated' || eventType === 'InputRemoved') refreshSources();
    if (eventType === 'InputNameChanged') {
      refreshSources();
      if (eventData.oldInputName === source) { source = eventData.inputName; save('source', source); }
    }
    if (eventType === 'InputRemoved' && eventData.inputName === source) {
      source = '';
      baseJson = '';
      banner('La fuente que editabas se borró en OBS. Tu diseño sigue aquí como borrador local.', null, null);
      updateDirty();
    }
    if (eventType === 'InputSettingsChanged' && eventData.inputName === source) externalChange(eventData.inputSettings || {});
  });

  async function refreshSources() {
    if (!ws.connected) return;
    let list = [];
    try { list = (await ws.call('GetInputList', { inputKind: 'markdown_source' })).inputs || []; } catch { list = []; }
    const s = $('source');
    s.replaceChildren();
    const o0 = document.createElement('option');
    o0.value = '';
    o0.textContent = list.length ? '— elige una fuente Markdown —' : '(no hay fuentes Markdown)';
    s.appendChild(o0);
    for (const i of list) {
      const o = document.createElement('option');
      o.value = o.textContent = i.inputName;
      s.appendChild(o);
    }
    s.value = source && list.some((i) => i.inputName === source) ? source : '';
  }

  let defaultsCache = null;
  async function sourceDefaults() {
    if (!defaultsCache) {
      try { defaultsCache = (await ws.call('GetInputDefaultSettings', { inputKind: 'markdown_source' })).defaultInputSettings || {}; }
      catch { defaultsCache = {}; }
    }
    return defaultsCache;
  }

  // Lee la composición guardada en la fuente; si nunca se editó con MDFX, convierte su texto
  function compFromSettings(s, defs) {
    const W = s.width || defs.width || 800, H = s.height || defs.height || 600;
    if (s.mdfx_composition) {
      const v = C.validate(s.mdfx_composition);
      if (v.comp) return { comp: v.comp, errors: v.errors };
      return { comp: C.fromPlainSource('', W, H), errors: v.errors, fatal: true };
    }
    return { comp: C.fromPlainSource(s.text || '', W, H), errors: [] };
  }

  async function selectSource(name) {
    hideBanner();
    if (!name) {
      source = ''; save('source', '');
      setStatus(ws.connected ? 'ok' : 'off', ws.connected ? 'Conectado a OBS' : 'Sin conexión');
      return;
    }
    let s;
    try { s = (await ws.call('GetInputSettings', { inputName: name })).inputSettings || {}; }
    catch (err) { showMsg('No pude leer la fuente: ' + err.message, true); return; }
    const r = compFromSettings(s, await sourceDefaults());
    source = name;
    save('source', name);
    $('source').value = name;
    comp = r.comp;
    baseJson = json();
    lastApplied = s.mdfx_composition || '';
    undo = []; redo = []; sel = [];
    if (r.fatal) banner('La composición guardada en la fuente no se pudo leer: ' + r.errors.join(' ') + ' Empiezo con un lienzo vacío; OBS no cambia hasta que apliques.', null, null);
    else if (r.errors.length) showMsg(r.errors.join(' '), true);
    // ¿Quedó un borrador sin aplicar de otra sesión?
    const d = load(draftKey(), null);
    if (d && d.json && d.json !== baseJson) {
      const useDraft = () => { const v = C.validate(d.json); if (v.comp) mutate(() => { comp = v.comp; }); };
      if (d.base === baseJson) banner('Tienes cambios sin aplicar de la sesión anterior.', ['Recuperarlos', useDraft], ['Descartarlos', () => drop(draftKey())]);
      else banner('Tu borrador anterior es de una versión que ya cambió en OBS.', ['Usar mi borrador', useDraft], ['Usar lo de OBS', () => drop(draftKey())]);
    }
    setStatus('ok', 'Conectado a OBS');
    renderTemplates();
    render();
  }

  $('source').addEventListener('change', () => selectSource($('source').value));
  $('btn-reload').addEventListener('click', () => { if (source) selectSource(source); });

  // Otra herramienta (o tú en las propiedades de la fuente) cambió la fuente mientras editabas
  async function externalChange(s) {
    const incoming = s.mdfx_composition || '';
    if (incoming && incoming === lastApplied) return;            // eco de nuestro Aplicar
    const r = compFromSettings(s, await sourceDefaults());
    const theirs = JSON.stringify(r.comp);
    if (theirs === baseJson) return;
    lastApplied = incoming;
    if (json() === baseJson) {
      comp = r.comp; baseJson = theirs; fixSel(); render(); updateDirty();
      showMsg('La fuente cambió en OBS; recargada.', false);
      return;
    }
    pendingExternal = { comp: r.comp, json: theirs };
    banner('La fuente cambió fuera del editor y tienes cambios sin aplicar.',
      ['Recargar (pierdo mis cambios)', () => { mutate(() => { comp = pendingExternal.comp; }); baseJson = pendingExternal.json; pendingExternal = null; updateDirty(); }],
      ['Mantener los míos', () => { baseJson = pendingExternal.json; pendingExternal = null; updateDirty(); }]);
  }

  async function apply(fromLive) {
    if (!source || !ws.connected) { if (!fromLive) showMsg('Conéctate a OBS y elige una fuente.', true); return; }
    const v = C.validate(json());
    if (!v.comp) { showMsg(v.errors.join(' '), true); return; }
    await fontsReady();                          // medir con la fuente ya cargada
    render();                                    // el HTML sale del lienzo ya dibujado
    const out = json();
    const settings = {
      renderer: 0, markdown_source: 0, css_source: 0,
      width: comp.canvas.width, height: comp.canvas.height,
      text: C.outputHtml($('stage')),
      css: C.outputCss(comp),
      mdfx_composition: out,
    };
    try {
      lastApplied = out;
      await ws.call('SetInputSettings', { inputName: source, inputSettings: settings, overlay: true });
    } catch (err) { showMsg('OBS rechazó el cambio: ' + err.message, true); return; }
    baseJson = out;
    drop(draftKey());
    updateDirty();
    if (!fromLive) showMsg('Aplicado a «' + source + '»', false);
  }
  $('btn-apply').addEventListener('click', () => apply(false));
  $('btn-cancel').addEventListener('click', () => {
    if (!baseJson) return;
    const v = C.validate(baseJson);
    if (v.comp) mutate(() => { comp = v.comp; fixSel(); });
    drop(draftKey());
  });

  $('btn-new-source').addEventListener('click', async () => {
    if (!ws.connected) return;
    try {
      const video = await ws.call('GetVideoSettings');
      const scene = await ws.call('GetCurrentProgramScene');
      const sceneName = scene.currentProgramSceneName || scene.sceneName;
      const all = ((await ws.call('GetInputList')).inputs || []).map((i) => i.inputName);
      let name = 'MDFX', n = 1;
      while (all.includes(name)) name = `MDFX ${++n}`;
      const W = video.baseWidth || 1920, H = video.baseHeight || 1080;
      const empty = C.emptyComposition(W, H);
      await ws.call('CreateInput', {
        sceneName, inputName: name, inputKind: 'markdown_source', sceneItemEnabled: true,
        inputSettings: { renderer: 0, markdown_source: 0, css_source: 0, width: W, height: H, text: '', css: C.outputCss(empty), mdfx_composition: JSON.stringify(empty) },
      });
      await refreshSources();
      await selectSource(name);
      showMsg(`Fuente «${name}» creada en «${sceneName}»`, false);
    } catch (err) { showMsg('No pude crear la fuente: ' + err.message, true); }
  });

  // Diálogo de conexión
  $('btn-conn').addEventListener('click', () => {
    const c = connConfig();
    $('f-host').value = c.host; $('f-port').value = c.port; $('f-pass').value = c.password; $('f-remember').checked = c.remember;
    $('f-msg').textContent = ''; $('f-msg').className = 'msg';
    $('conn').showModal();
  });
  $('conn').addEventListener('close', () => {
    if ($('conn').returnValue !== 'default') return;
    connect({ host: $('f-host').value.trim() || 'localhost', port: Number($('f-port').value) || 4455, password: $('f-pass').value, remember: $('f-remember').checked }, true);
  });

  // ---------------------------------------------------------------- arranque

  const local = load(draftKey(), null);
  if (local && local.json) { const v = C.validate(local.json); if (v.comp) comp = v.comp; }
  baseJson = '';
  setView(load('view', 'visual'));
  $('zoom').value = load('zoom', 'fit');
  renderTemplates();
  render();
  const conf = connConfig();
  if (conf.known) connect(conf, false); else setStatus('off', 'Sin conexión: presiona ⚙ para conectar');
})();
