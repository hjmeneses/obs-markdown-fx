// Markdown → HTML para MDFX (versión HTML). Sin dependencias.
//
// Por qué un parser propio y no dejar que el plugin de Exeldro (md4c) convierta el Markdown:
// el editor necesita el mismo HTML en su vista previa y en OBS. Si cada lado convirtiera con su
// propio parser, cualquier diferencia (listas, tablas, escapes) haría que el preview mintiera.
// Aquí el editor convierte una sola vez y le manda a OBS HTML ya hecho; md4c lo deja pasar tal cual.
//
// Cubre: títulos, párrafos, énfasis, negritas, tachado, código en línea y en bloque, listas
// (con casillas), citas, tablas GFM, separadores. Los enlaces se muestran como texto (no hay
// clics en un overlay) y el HTML crudo se muestra literal: nunca se ejecuta.
// Los títulos aceptan una anotación de efectos al final: `# Hola {fx=wavy+rainbow speed=0.5}`.
(function () {
  'use strict';

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------- anotaciones {fx=...}

  // Anotación al final de un título: espacio + { pares key=value } al final de la línea.
  // Una llave escapada (\{) no abre anotación.
  const ANNOT_RE = /(^|[^\\])(\s+)\{([^{}]*)\}\s*$/;

  // Devuelve { text, attrs, start, end } o null. start/end = posición de la anotación dentro de la
  // línea (incluye el espacio previo), para que el editor pueda reemplazarla sin tocar lo demás.
  function parseAnnotation(line) {
    const m = ANNOT_RE.exec(line);
    if (!m) return null;
    const body = m[3].trim();
    if (!/^[a-z]+\s*=/.test(body)) return null;           // "{algo}" sin key=value: texto normal
    const attrs = {};
    const bad = [];
    const re = /([a-z_]+)\s*=\s*("([^"]*)"|[^\s"]+)|(\S+)/g;
    let t;
    while ((t = re.exec(body))) {
      if (t[4]) { bad.push(t[4]); continue; }
      attrs[t[1]] = t[3] !== undefined ? t[3] : t[2];
    }
    const start = m.index + m[1].length;
    return { text: line.slice(0, start), attrs, bad, start, end: line.length };
  }

  // ---------------------------------------------------------------- inline

  function inline(src) {
    let out = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === '\\' && i + 1 < n && /[\\`*_{}\[\]()#+\-.!|~<>]/.test(src[i + 1])) {
        out += esc(src[i + 1]); i += 2; continue;
      }
      if (c === '`') {
        let k = i; while (src[k] === '`') k++;
        const ticks = src.slice(i, k);
        const close = src.indexOf(ticks, k);
        if (close > 0) {
          let code = src.slice(k, close);
          if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
          out += '<code>' + esc(code) + '</code>';
          i = close + ticks.length; continue;
        }
        out += esc(ticks); i = k; continue;
      }
      if (c === '!' && src[i + 1] === '[') {
        const m = /^!\[([^\]]*)\]\(([^)]*)\)/.exec(src.slice(i));
        if (m) { out += '<span class="md-img">' + esc(m[1]) + '</span>'; i += m[0].length; continue; }
      }
      if (c === '[') {
        const m = /^\[([^\]]+)\]\(([^)]*)\)/.exec(src.slice(i));
        if (m) { out += '<span class="md-link">' + inline(m[1]) + '</span>'; i += m[0].length; continue; }
      }
      if (c === '<') {
        const m = /^<(https?:\/\/[^>\s]+)>/.exec(src.slice(i));
        if (m) { out += '<span class="md-link">' + esc(m[1]) + '</span>'; i += m[0].length; continue; }
      }
      if ((c === '*' || c === '_' || c === '~') ) {
        let k = i; while (src[k] === c) k++;
        const run = k - i;
        if (c === '~' && run !== 2) { out += esc(src.slice(i, k)); i = k; continue; }
        const len = Math.min(run, c === '~' ? 2 : 3);
        const marker = c.repeat(len);
        // un delimitador que abre no puede ir seguido de espacio
        if (k < n && !/\s/.test(src[k])) {
          const close = findClose(src, k, marker, c);
          if (close > k) {
            const inner = inline(src.slice(k, close));
            const tag = c === '~' ? ['<del>', '</del>']
              : len === 3 ? ['<strong><em>', '</em></strong>']
              : len === 2 ? ['<strong>', '</strong>'] : ['<em>', '</em>'];
            out += esc(src.slice(i, k - len)) + tag[0] + inner + tag[1];
            i = close + len; continue;
          }
        }
        out += esc(src.slice(i, k)); i = k; continue;
      }
      if (c === '\n') { out += src[i - 1] === ' ' && src[i - 2] === ' ' ? '<br>' : ' '; i++; continue; }
      out += esc(c); i++;
    }
    return out.replace(/ +<br>/g, '<br>');
  }

  function findClose(src, from, marker, ch) {
    let j = from;
    while ((j = src.indexOf(marker, j)) >= 0) {
      const before = src[j - 1];
      const after = src[j + marker.length];
      if (before && !/\s/.test(before) && after !== ch) {
        // _ dentro de palabras (snake_case) no cierra
        if (ch === '_' && after && /\w/.test(after)) { j++; continue; }
        return j;
      }
      j++;
    }
    return -1;
  }

  // ---------------------------------------------------------------- bloques

  // Convierte Markdown a una lista de bloques HTML. Cada título lleva su número de línea y su
  // anotación ya leída; el que aplica los efectos es fx.js.
  function render(md, opts = {}) {
    const lines = md.replace(/\r\n?/g, '\n').split('\n');
    const diags = [];
    const headings = [];
    const html = blocks(lines, 0, lines.length, 0, diags, headings, opts);
    return { html, diags, headings };
  }

  function blocks(lines, from, to, lineBase, diags, headings, opts) {
    let out = '';
    let i = from;
    const isBlank = (l) => /^\s*$/.test(l);

    while (i < to) {
      const line = lines[i];
      if (isBlank(line)) { i++; continue; }

      // Código en bloque ``` o ~~~
      let m = /^(\s{0,3})(`{3,}|~{3,})\s*([^`\s]*)/.exec(line);
      if (m) {
        const fence = m[2];
        const body = [];
        let j = i + 1;
        while (j < to && !new RegExp('^\\s{0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[j])) {
          body.push(lines[j]); j++;
        }
        if (j >= to) diags.push({ line: lineBase + i + 1, level: 'warn', msg: 'code_fence_open' });
        const lang = m[3] ? ' class="lang-' + esc(m[3]) + '"' : '';
        out += '<pre><code' + lang + '>' + esc(body.join('\n')) + '</code></pre>';
        i = Math.min(j + 1, to); continue;
      }

      // Título ATX
      m = /^\s{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
      if (m) {
        const level = m[1].length;
        let text = (m[2] || '').replace(/[ \t]+#+[ \t]*$/, '');
        const a = parseAnnotation(text);
        let fx = null;
        if (a) {
          text = a.text.replace(/\s+$/, '');
          fx = { attrs: a.attrs, bad: a.bad };
          const col = line.indexOf(m[2]) + a.start;
          fx.span = { line: lineBase + i, start: col, end: line.length };
        }
        const id = headings.length;
        headings.push({ id, line: lineBase + i, level, text, fx });
        out += `<h${level} data-h="${id}">` + inline(text) + `</h${level}>`;
        i++; continue;
      }

      // Separador
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out += '<hr>'; i++; continue; }

      // Cita
      if (/^\s{0,3}>/.test(line)) {
        const body = [];
        let j = i;
        while (j < to && !isBlank(lines[j]) && (/^\s{0,3}>/.test(lines[j]) || body.length)) {
          body.push(lines[j].replace(/^\s{0,3}> ?/, '')); j++;
        }
        out += '<blockquote>' + blocks(body, 0, body.length, lineBase + i, diags, headings, opts) + '</blockquote>';
        i = j; continue;
      }

      // Tabla GFM: encabezado | ... seguido de |---|
      if (line.includes('|') && i + 1 < to && /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        const cells = (l) => {
          let s = l.trim();
          if (s.startsWith('|')) s = s.slice(1);
          if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
          return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
        };
        const head = cells(line);
        const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
        const st = (k) => (align[k] ? ` style="text-align:${align[k]}"` : '');
        let t = '<table><thead><tr>' + head.map((c, k) => `<th${st(k)}>` + inline(c) + '</th>').join('') + '</tr></thead><tbody>';
        let j = i + 2;
        while (j < to && !isBlank(lines[j]) && lines[j].includes('|')) {
          const row = cells(lines[j]);
          t += '<tr>' + head.map((_, k) => `<td${st(k)}>` + inline(row[k] || '') + '</td>').join('') + '</tr>';
          j++;
        }
        out += t + '</tbody></table>';
        i = j; continue;
      }

      // Lista
      m = /^(\s*)([-*+]|\d{1,9}[.)])\s+/.exec(line);
      if (m) {
        const res = list(lines, i, to, lineBase, diags, headings, opts);
        out += res.html; i = res.next; continue;
      }

      // HTML crudo: se muestra como texto, nunca se interpreta (R2.4)
      // Párrafo: líneas seguidas hasta una en blanco o un bloque nuevo
      const para = [line.trim()];
      let j = i + 1;
      while (j < to && !isBlank(lines[j]) && !/^\s{0,3}(#{1,6}(\s|$)|>|```|~~~|([-*_])(\s*\3){2,}\s*$)/.test(lines[j]) &&
             !/^\s*([-*+]|\d{1,9}[.)])\s+/.test(lines[j])) {
        para.push(lines[j].replace(/^\s+/, '')); j++;
      }
      if (/^<[a-zA-Z!/]/.test(para[0])) diags.push({ line: lineBase + i + 1, level: 'info', msg: 'raw_html_literal' });
      out += '<p>' + inline(para.join('\n')) + '</p>';
      i = j;
    }
    return out;
  }

  function list(lines, from, to, lineBase, diags, headings, opts) {
    const first = /^(\s*)([-*+]|\d{1,9}[.)])\s+/.exec(lines[from]);
    const indent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const startNum = ordered ? parseInt(first[2], 10) : 1;
    let html = ordered ? (startNum !== 1 ? `<ol start="${startNum}">` : '<ol>') : '<ul>';
    let i = from;
    while (i < to) {
      const m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i]);
      if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
      const contentIndent = m[0].length - m[3].length;
      const item = [m[3]];
      let j = i + 1;
      while (j < to) {
        const l = lines[j];
        if (/^\s*$/.test(l)) {
          // una línea en blanco sigue en el elemento solo si lo que sigue está sangrado
          if (j + 1 < to && lines[j + 1].search(/\S/) >= contentIndent) { item.push(''); j++; continue; }
          break;
        }
        const lead = l.search(/\S/);
        if (lead < contentIndent && /^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(l)) break;
        if (lead < contentIndent && /^\s{0,3}(#|>|```)/.test(l)) break;
        item.push(lead >= contentIndent ? l.slice(contentIndent) : l.trim());
        j++;
      }
      let body = item;
      let check = '';
      const t = /^\[([ xX])\]\s+/.exec(body[0]);
      if (t) {
        check = `<input type="checkbox" disabled${t[1] !== ' ' ? ' checked' : ''}> `;
        body = [body[0].slice(t[0].length), ...body.slice(1)];
      }
      const tight = !body.includes('');
      let inner = blocks(body, 0, body.length, lineBase + i, diags, headings, opts);
      if (tight) inner = inner.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
      html += `<li${check ? ' class="task"' : ''}>` + check + inner + '</li>';
      i = j;
      while (i < to && /^\s*$/.test(lines[i]) && i + 1 < to && /^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(lines[i + 1]) &&
             /^(\s*)/.exec(lines[i + 1])[1].length === indent) i++;
    }
    return { html: html + (ordered ? '</ol>' : '</ul>'), next: i };
  }

  window.MDFX = window.MDFX || {};
  window.MDFX.md = { render, inline, parseAnnotation, esc };
})();
