// TeX in Markdown the way GitHub writes it (macOS MathRenderer): `$…$` in a line, `$$…$$` as a
// block of its own, and ```math fences. Typeset by MathJax, offline, only when a document has any.

import DOMPurify from 'dompurify';
import { t } from '../i18n.svelte.js';

/** Where a formula opened at `open` closes; -1 when it is not one: `$5` is a price. */
function closing(text, open) {
  if (/[\s$]|^$/.test(text[open + 1] ?? '')) return -1;
  for (let at = text.indexOf('$', open + 1); at > 0; at = text.indexOf('$', at + 1)) {
    if (!/[\\\s]/.test(text[at - 1]) && !/\d/.test(text[at + 1] ?? '')) return at;
  }
  return -1;
}

export function mathPlugin(md) {
  const { escapeHtml } = md.utils;
  md.inline.ruler.after('escape', 'math', (state, silent) => {
    const { src, pos } = state;
    if (src[pos] !== '$') return false;
    // `$$` in a line is text, both of them.
    const end = src[pos + 1] === '$' ? pos + 1 : closing(src, pos);
    if (end < 0) return false;
    if (!silent) {
      const formula = end > pos + 1;
      state.push(formula ? 'math_inline' : 'text', '', 0).content = src.slice(pos + (formula ? 1 : 0), formula ? end : end + 1);
    }
    state.pos = end + 1;
    return true;
  });
  md.renderer.rules.math_inline = (tokens, i) => `<span class="math" data-tex="${escapeHtml(tokens[i].content)}">$${escapeHtml(tokens[i].content)}$</span>`;

  md.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
    const lineAt = (line) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trimEnd();
    if (state.sCount[start] - state.blkIndent >= 4 || !lineAt(start).startsWith('$$')) return false;
    // One paragraph: a blank line, or the end of the list or quote it is in, ends the search.
    let text = lineAt(start).slice(2);
    let last = start;
    while (!text.includes('$$')) {
      last++;
      if (last >= end || state.isEmpty(last) || state.sCount[last] < state.blkIndent) return false;
      text += `\n${lineAt(last)}`;
    }
    const tex = text.slice(0, -2).trim();
    if (text.indexOf('$$') !== text.length - 2 || !tex) return false;
    if (silent) return true;
    const token = state.push('math_block', 'div', 0);
    token.content = tex;
    token.map = [start, last + 1];
    state.line = last + 1;
    return true;
  }, { alt: ['paragraph', 'blockquote', 'list'] });
  md.renderer.rules.math_block = (tokens, i, options, env, self) => {
    const tex = escapeHtml(tokens[i].content);
    return `<div class="math-block" data-tex="${tex}"${self.renderAttrs(tokens[i])}><pre><code>${tex}</code></pre></div>\n`;
  };
}

/** A ```math fence as the same block. */
export function mathBlock(tex) {
  const block = Object.assign(document.createElement('div'), { className: 'math-block' });
  block.dataset.tex = tex.trim();
  block.innerHTML = '<pre><code></code></pre>';
  block.querySelector('code').textContent = tex.trim();
  return block;
}

let engine = null;
let loading = null;

async function load() {
  // Read by the library as it starts. The whole engine is in the one file; it asks for nothing else.
  window.MathJax = { startup: { typeset: false }, svg: { fontCache: 'none' }, options: { enableMenu: false } };
  await import('mathjax/es5/tex-svg-full.js');
  await window.MathJax.startup.promise;
  engine = window.MathJax;
}

/** The formulas typeset so far as SVG text, null for those that cannot be read. Sizes are in `ex` and colours are the text's. */
const typeset = new Map();

function svgOf(tex, display) {
  const key = `${display ? 'D' : 'I'}${tex}`;
  if (!typeset.has(key)) {
    const svg = engine.tex2svg(tex, { display }).querySelector('svg');
    const bad = !svg || svg.querySelector('[data-mml-node="merror"], [data-mjx-error]');
    // A formula may hold links (\href): they are cleaned like any other markup.
    typeset.set(key, bad ? null : DOMPurify.sanitize(svg.outerHTML, { USE_PROFILES: { svg: true } }));
  }
  return typeset.get(key);
}

/** Typesets the formulas inside `root`: at once when the library is here, else once it is. */
export function renderMath(root) {
  const nodes = root.querySelectorAll('.math[data-tex], .math-block[data-tex]');
  if (!nodes.length) return undefined;
  if (!engine) return (loading ??= load()).then(() => renderMath(root));
  for (const node of nodes) {
    const block = node.classList.contains('math-block');
    const svg = svgOf(node.dataset.tex, block);
    if (svg) node.innerHTML = svg;
    else if (block) node.append(Object.assign(document.createElement('span'), { className: 'diagram-note', textContent: `math · ${t('No se pudo leer esta fórmula.')}` }));
    node.classList.toggle('failed', !svg);
    node.removeAttribute('data-tex');
  }
  return undefined;
}
