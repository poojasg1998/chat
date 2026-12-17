/**
 * Formatted (WordPad-style) messages are stored as HTML. Anything that is saved or shown goes through
 * this allow-list first: only formatting tags survive, links must be http(s)/mailto, only Quill's own
 * ql-* classes are kept, and style may only set a colour. Scripts, event handlers, images, iframes etc. are dropped.
 */

const TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'SPAN', 'OL', 'UL', 'LI',
  'A', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'CODE', 'PRE', 'DIV']);
/** Tags whose content is dropped too (not just the tag). */
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'TITLE', 'META', 'LINK']);
const CLASS_OK = /^ql-(align-(center|right|justify)|size-(small|large|huge)|font-(serif|monospace)|indent-[1-8]|direction-rtl)$/;
const COLOR_OK = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
const MAX = 20000;

export function sanitizeRichHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(`<div>${html.slice(0, MAX * 2)}</div>`, 'text/html');
  const root = doc.body.firstElementChild as HTMLElement;
  clean(root, doc);
  groupLists(root, doc);
  // Quill leaves empty <span>s in list items, and a blank line at the end
  root.querySelectorAll('span').forEach(s => { if (!s.childNodes.length) s.remove(); });
  let last = root.lastElementChild;
  while (last && last.tagName === 'P' && !(last.textContent || '').trim() && !last.querySelector('a')) {
    last.remove();
    last = root.lastElementChild;
  }
  return root.innerHTML.slice(0, MAX);
}

function clean(node: Element, doc: Document) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) { child.remove(); continue; }
    const el = child as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (DROP.has(tag)) { el.remove(); continue; }
    clean(el, doc);
    if (!TAGS.has(tag)) { el.replaceWith(...Array.from(el.childNodes)); continue; }

    // Keep only safe attributes
    const keep: Record<string, string> = {};
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(c => CLASS_OK.test(c));
    if (cls.length) keep['class'] = cls.join(' ');
    if (tag === 'LI') {
      const list = el.getAttribute('data-list');
      if (list === 'bullet' || list === 'ordered') keep['data-list'] = list;
    }
    if (tag === 'A') {
      const href = (el.getAttribute('href') || '').trim();
      if (/^(https?:|mailto:)/i.test(href)) {
        keep['href'] = href;
        keep['target'] = '_blank';
        keep['rel'] = 'noopener noreferrer';
      }
    }
    const styles: string[] = [];
    for (const prop of ['color', 'background-color']) {
      const v = el.style.getPropertyValue(prop).trim();
      if (v && COLOR_OK.test(v)) styles.push(`${prop}: ${v}`);
    }
    if (styles.length) keep['style'] = styles.join('; ');

    for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
    for (const [k, v] of Object.entries(keep)) el.setAttribute(k, v);
  }
}

/** Quill keeps every list as <ol><li data-list="bullet|ordered">: turn them into real <ul>/<ol>. */
function groupLists(root: Element, doc: Document) {
  for (const ol of Array.from(root.querySelectorAll('ol'))) {
    const items = Array.from(ol.children).filter(c => c.tagName === 'LI');
    if (!items.some(li => li.hasAttribute('data-list'))) continue;
    const frag = doc.createDocumentFragment();
    let current: HTMLElement | null = null;
    let kind = '';
    for (const li of items) {
      const k = li.getAttribute('data-list') === 'bullet' ? 'ul' : 'ol';
      if (!current || k !== kind) { current = doc.createElement(k); kind = k; frag.appendChild(current); }
      li.removeAttribute('data-list');
      current.appendChild(li);
    }
    ol.replaceWith(frag);
  }
}

/** Plain text of formatted HTML (previews, notifications, search). */
export function richToText(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${sanitizeRichHtml(html)}</div>`, 'text/html');
  const root = doc.body.firstElementChild as HTMLElement;
  root.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  root.querySelectorAll('ul > li').forEach(li => li.prepend('• '));
  root.querySelectorAll('ol').forEach(ol => Array.from(ol.children).forEach((li, i) => li.prepend(`${i + 1}. `)));
  root.querySelectorAll('p, li, div, h1, h2, h3, blockquote, pre').forEach(b => b.append('\n'));
  return (root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}
