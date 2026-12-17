/**
 * WhatsApp-style text formatting, stored as plain text so it works everywhere:
 *   *bold*   _italic_   ~strike~   ```monospace```
 *   "• item" / "- item" lines are bullets, "1. item" lines are numbered.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function marker(mark: string, tag: string) {
  const m = mark.replace(/[*~]/g, '\\$&');
  // The mark must hug the text (*bold* yes, "2 * 3 * 4" no) and sit at a word edge
  return {
    re: new RegExp(`(^|[\\s(>\\[])${m}(?=\\S)([^\\n]*?\\S)${m}(?=$|[\\s.,!?;:)\\]<&'"])`, 'gm'),
    tag,
  };
}
const MARKS = [marker('*', 'b'), marker('_', 'i'), marker('~', 's')];

/** Formatting for text that is ALREADY HTML-escaped. */
export function formatMarkup(escaped: string): string {
  let html = escaped.replace(/```([\s\S]+?)```/g, '<code>$1</code>');
  for (const { re, tag } of MARKS) html = html.replace(re, `$1<${tag}>$2</${tag}>`);
  return html.replace(/^([ \t]*)[-*] (?=\S)/gm, '$1• ');
}

/** Plain text, for one-line previews and notifications. */
export function stripMarkup(text: string): string {
  let t = text.replace(/```([\s\S]+?)```/g, '$1');
  for (const mark of ['*', '_', '~']) {
    const m = mark.replace(/[*~]/g, '\\$&');
    t = t.replace(new RegExp(`(^|[\\s(\\[])${m}(?=\\S)([^\\n]*?\\S)${m}(?=$|[\\s.,!?;:)\\]'"])`, 'gm'), '$1$2');
  }
  return t;
}

/** Text → HTML for the formatting editor (real lists so the list buttons work). */
export function markupToEditorHtml(text: string): string {
  const out: string[] = [];
  let list: 'ul' | 'ol' | '' = '';
  const close = () => { if (list) { out.push(`</${list}>`); list = ''; } };
  for (const line of text.split('\n')) {
    const bullet = line.match(/^\s*[•*-] (.*)$/);
    const num = line.match(/^\s*\d+[.)] (.*)$/);
    const kind = bullet ? 'ul' : num ? 'ol' : '';
    const body = bullet?.[1] ?? num?.[1] ?? line;
    // Spaces the browser would hide (at the end, or two in a row) are kept as non-breaking spaces
    const html = formatMarkup(esc(body)).replace(/^• /, '').replace(/ (?= |$)/g, '&nbsp;') || '<br>';
    if (kind) {
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${html}</li>`);
    } else {
      close();
      out.push(`<div>${html}</div>`);
    }
  }
  close();
  return out.join('');
}

/** What the formatting editor holds → text with marks. */
export function editorToMarkup(root: HTMLElement): string {
  const BREAK = '\u0001';
  const wrap = (inner: string, mark: string) => inner.split('\n').map(line => {
    const m = line.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : line;
  }).join('\n');

  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/ /g, ' ');
    if (!(node instanceof HTMLElement)) return '';
    const tag = node.tagName.toLowerCase();
    const kids = () => Array.from(node.childNodes).map(walk).join('');
    const weight = node.style?.fontWeight;
    switch (tag) {
      case 'br': return '\n';
      case 'b': case 'strong': return wrap(kids(), '*');
      case 'i': case 'em': return wrap(kids(), '_');
      case 's': case 'strike': case 'del': return wrap(kids(), '~');
      case 'code': return '```' + kids() + '```';
      case 'ul': case 'ol': {
        let n = 0;
        return BREAK + Array.from(node.children).map(li =>
          `${tag === 'ul' ? '• ' : `${++n}. `}${walk(li).replace(new RegExp(BREAK, 'g'), '').replace(/\n+$/, '')}`).join('\n') + BREAK;
      }
      case 'li': return Array.from(node.childNodes).map(walk).join('');
      case 'div': case 'p': return BREAK + kids() + BREAK;
      default:
        if (weight === 'bold' || Number(weight) >= 600) return wrap(kids(), '*');
        if (node.style?.fontStyle === 'italic') return wrap(kids(), '_');
        return kids();
    }
  };

  // A block starts on a new line unless it already does
  const raw = walk(root);
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== BREAK) { out += raw[i]; continue; }
    if (out && !out.endsWith('\n') && i < raw.length - 1) out += '\n';
  }
  return out.replace(/\s+$/, '');
}
