/**
 * Chat → PDF. The chat is laid out as A4 pages that look like the chat (names, times, bubbles,
 * Google emojis, photos), each page is drawn with html2canvas and put into a PDF with jsPDF.
 * Drawing the page (instead of writing PDF text) keeps emojis and Indian-language text correct.
 * Both libraries load only when someone exports.
 */
import { ChatMessage } from '../../services/chat.service';
import { formatMarkup } from '../../services/chat-format';
import { sanitizeRichHtml } from '../../services/rich-html';

export interface ChatPdfInput {
  title: string;
  rangeLabel: string;
  isGroup: boolean;
  meId: string;
  meName: string;
  messages: ChatMessage[];
  /** Thread replies (shown under their message). */
  replies: ChatMessage[];
  emojiUrl: (emoji: string) => string;
  fileUrl: (path?: string) => string;
  onProgress?: (text: string) => void;
}

const PAGE_W = 794; // A4 at 96 dpi
const PAGE_H = 1123;
const PAD = 40;
const FOOTER_H = 28;
const EMOJI_RE = /\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic}️?)*/gu;
const NAME_COLORS = ['#0b7ab8', '#c2410c', '#7c3aed', '#047857', '#be185d', '#b45309', '#0e7490', '#4d7c0f'];

function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function nameColor(name: string): string {
  let h = 0;
  for (const ch of name || '') h = (h * 31 + ch.charCodeAt(0)) | 0;
  return NAME_COLORS[Math.abs(h) % NAME_COLORS.length];
}

function timeOf(iso?: string): string {
  return iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}

function dayOf(iso?: string): string {
  return iso ? new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

function sizeOf(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function duration(sec?: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Loads a picture first so its size is known before the page is laid out. Null if it can't load. */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const t = setTimeout(() => resolve(null), 15000);
    img.onload = () => { clearTimeout(t); resolve(img); };
    img.onerror = () => { clearTimeout(t); resolve(null); };
    img.src = src;
  });
}

export async function buildChatPdf(input: ChatPdfInput): Promise<Blob> {
  const progress = input.onProgress || (() => undefined);
  progress('Loading…');
  const [{ jsPDF }, html2canvasMod] = await Promise.all([import('jspdf'), import('html2canvas')]);
  const html2canvas = (html2canvasMod as any).default || html2canvasMod;

  // Emojis as the same Google pictures as the chat. Picture files are named with or without "-fe0f",
  // so try both; an emoji with no picture stays as text.
  progress('Loading emojis…');
  const allText = [input.title, '📷🎥🎤', ...input.messages.flatMap(m => [m.text, m.transcript, m.replyTo?.preview]),
    ...input.replies.map(r => r.text)].filter(Boolean).join(' ');
  const emojiSrc = new Map<string, string | null>();
  await Promise.all([...new Set(allText.match(EMOJI_RE) || [])].map(async e => {
    const url = input.emojiUrl(e);
    const alt = url.includes('-fe0f') ? url.replace(/-fe0f/g, '') : url.replace(/\.png$/, '-fe0f.png');
    const ok = (await loadImage(url)) ? url : (await loadImage(alt)) ? alt : null;
    emojiSrc.set(e, ok);
  }));
  const rich = (text: string) => formatMarkup(esc(text)).replace(EMOJI_RE, e => {
    const src = emojiSrc.get(e);
    return src ? `<img src="${src}" crossorigin="anonymous" style="width:18px;height:18px;vertical-align:-4px;margin:0 1px" alt="">` : e;
  });

  // Photos: load them first to know their size
  progress('Loading photos…');
  const photos = new Map<string, HTMLImageElement | null>();
  await Promise.all(input.messages.filter(m => m.type === 'image' && !m.deleted && m.fileUrl).map(async m => {
    photos.set(m.id!, await loadImage(input.fileUrl(m.fileUrl)));
  }));

  const repliesOf = new Map<string, ChatMessage[]>();
  input.replies.forEach(r => {
    const list = repliesOf.get(r.threadId!) || [];
    list.push(r);
    repliesOf.set(r.threadId!, list);
  });

  // Off-screen work area
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;z-index:-1;';
  document.body.appendChild(host);

  const pages: HTMLDivElement[] = [];
  let body!: HTMLDivElement;
  const newPage = () => {
    const page = document.createElement('div');
    page.style.cssText = `width:${PAGE_W}px;height:${PAGE_H}px;box-sizing:border-box;padding:${PAD}px ${PAD}px 0;` +
      'background:#ffffff;font-family:Poppins,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif;color:#111b21;position:relative;overflow:hidden;';
    body = document.createElement('div');
    body.style.cssText = `height:${PAGE_H - PAD - FOOTER_H - 12}px;overflow:hidden;`;
    page.appendChild(body);
    const foot = document.createElement('div');
    foot.className = 'pdf-foot';
    foot.style.cssText = `position:absolute;left:${PAD}px;right:${PAD}px;bottom:14px;display:flex;justify-content:space-between;` +
      'font-size:11px;color:#8696a0;border-top:1px solid #e9edef;padding-top:8px;';
    page.appendChild(foot);
    host.appendChild(page);
    pages.push(page);
  };

  /** Adds a block; moves it to a new page if it does not fit. */
  const add = (html: string) => {
    const block = document.createElement('div');
    block.innerHTML = html;
    body.appendChild(block);
    if (body.scrollHeight > body.clientHeight && body.childElementCount > 1) {
      body.removeChild(block);
      newPage();
      body.appendChild(block);
    }
  };

  newPage();

  // Cover header
  const now = new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  add(`<div style="display:flex;align-items:center;gap:14px;padding-bottom:16px;margin-bottom:12px;border-bottom:3px solid #0b7ab8">
      <div style="width:48px;height:48px;border-radius:50%;background:#0d2f42;color:#fff;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700">${esc((input.title[0] || '?').toUpperCase())}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:22px;font-weight:700;color:#0d2f42">${rich(input.title)}</div>
        <div style="font-size:13px;color:#54656f;margin-top:2px">${input.isGroup ? 'Group chat' : 'Chat'} · ${esc(input.rangeLabel)} · ${input.messages.filter(m => m.type !== 'system').length} messages</div>
      </div>
      <div style="text-align:right;font-size:11px;color:#8696a0">SITE CRM<br>Exported ${esc(now)}<br>by ${esc(input.meName)}</div>
    </div>`);

  if (!input.messages.length) {
    add('<p style="text-align:center;color:#667781;font-size:15px;margin-top:40px">No messages in this period.</p>');
  }

  let lastDay = '';
  let lastSender = '';
  for (const m of input.messages) {
    const day = dayOf(m.timestamp);
    if (day !== lastDay) {
      add(`<div style="text-align:center;margin:14px 0 8px"><span style="display:inline-block;background:#eef2f5;color:#54656f;font-size:12px;padding:4px 12px;border-radius:8px">${esc(day)}</span></div>`);
      lastDay = day;
      lastSender = '';
    }
    if (m.type === 'system') {
      add(`<div style="text-align:center;margin:6px 0"><span style="display:inline-block;background:#fdf6d8;color:#54656f;font-size:12px;padding:4px 12px;border-radius:8px">${rich(m.text)}</span></div>`);
      lastSender = '';
      continue;
    }

    const mine = m.senderId ? m.senderId === input.meId : m.sender === input.meName;
    const who = mine ? 'You' : m.sender;
    const showName = !mine && input.isGroup && who !== lastSender;
    lastSender = mine ? '' : who;

    let content = '';
    if (m.deleted) {
      content = `<i style="color:#667781">${mine ? 'You deleted this message' : 'This message was deleted'}</i>`;
    } else {
      if (m.replyTo) {
        content += `<div style="border-left:3px solid #0b7ab8;background:rgba(0,0,0,0.04);border-radius:4px;padding:4px 8px;margin-bottom:4px;font-size:12px">
          <b style="color:#0b7ab8">${esc(m.replyTo.sender)}</b><br><span style="color:#54656f">${rich(m.replyTo.preview || '')}</span></div>`;
      }
      switch (m.type) {
        case 'image': {
          const img = photos.get(m.id!);
          if (img) {
            const scale = Math.min(1, 300 / img.naturalWidth, 260 / img.naturalHeight);
            const w = Math.round(img.naturalWidth * scale);
            const h = Math.round(img.naturalHeight * scale);
            content += `<img src="${esc(img.src)}" crossorigin="anonymous" style="display:block;width:${w}px;height:${h}px;border-radius:6px;object-fit:cover" alt="">`;
          } else {
            content += `<span style="color:#54656f">${rich('📷')} Photo${m.fileName ? ' · ' + esc(m.fileName) : ''}</span>`;
          }
          break;
        }
        case 'video':
          content += `<span style="color:#54656f">${rich('🎥')} Video · ${esc(m.fileName || '')} ${sizeOf(m.fileSize)}</span>`;
          break;
        case 'audio':
          content += `<span style="color:#54656f">${rich('🎤')} Voice message · ${duration(m.duration)}</span>`;
          if (m.transcript) {
            content += `<div style="margin-top:4px;padding:5px 8px;background:rgba(0,0,0,0.04);border-radius:6px;font-size:13px">
              <span style="font-size:10px;font-weight:700;color:#667781;letter-spacing:.3px">TRANSCRIPT</span><br>${rich(m.transcript)}</div>`;
          }
          break;
        case 'file':
          content += `<div style="display:flex;align-items:center;gap:8px;background:rgba(0,0,0,0.04);border-radius:6px;padding:8px">
            <span style="width:26px;height:32px;border-radius:3px;background:${/\.pdf$/i.test(m.fileName || '') ? '#e5252a' : '#5b7083'};color:#fff;font-size:8px;font-weight:700;display:flex;align-items:flex-end;justify-content:center;padding-bottom:4px;box-sizing:border-box">${esc((m.fileName || '').split('.').pop()?.toUpperCase().slice(0, 4) || 'FILE')}</span>
            <span style="font-size:13px;word-break:break-all">${esc(m.fileName || 'Document')}<br><span style="color:#667781;font-size:11px">${sizeOf(m.fileSize)}</span></span></div>`;
          break;
      }
      if (m.html && !m.deleted) {
        content += `<div class="rich-msg" style="font-size:14px;line-height:1.45">${sanitizeRichHtml(m.html)}</div>`;
      } else if (m.text) {
        content += `<div style="white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.45;${m.type && m.type !== 'text' ? 'margin-top:4px' : ''}">${rich(m.text)}</div>`;
      }
    }

    const meta = `<div style="text-align:right;font-size:10.5px;color:#667781;margin-top:3px">${m.scheduled ? '⏱ Scheduled · ' : ''}${timeOf(m.timestamp)}${mine && m.status === 'read' ? ' · Read' : ''}</div>`;
    const name = showName ? `<div style="font-size:12.5px;font-weight:700;color:${nameColor(m.sender)};margin-bottom:2px">${esc(m.sender)}</div>` : '';
    add(`<div style="display:flex;justify-content:${mine ? 'flex-end' : 'flex-start'};margin:${showName ? 8 : 3}px 0">
        <div style="max-width:72%;background:${mine ? '#d6ecf8' : '#f0f2f5'};border-radius:10px;padding:6px 10px">${name}${content}${meta}</div>
      </div>`);

    // Thread replies under their message
    const replies = m.id ? repliesOf.get(m.id) : undefined;
    if (replies?.length) {
      add(`<div style="margin:0 0 4px ${mine ? 'auto' : '16px'};max-width:66%;font-size:11.5px;color:#0b7ab8;font-weight:600">↳ Thread · ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}</div>`);
      for (const r of replies) {
        const rMine = r.senderId ? r.senderId === input.meId : r.sender === input.meName;
        add(`<div style="margin:2px 0 2px ${mine ? 'auto' : '16px'};max-width:66%;border-left:2px solid #cfe3f1;padding:3px 0 3px 10px;font-size:13px">
          <b style="color:${rMine ? '#0d2f42' : nameColor(r.sender)}">${esc(rMine ? 'You' : r.sender)}</b>
          <span style="color:#8696a0;font-size:10.5px">${timeOf(r.timestamp)}</span><br>
          <span style="white-space:pre-wrap;word-break:break-word">${rich(r.text || '')}</span></div>`);
      }
    }
  }

  // Footers ("Page 2 of 5") now that the number of pages is known
  pages.forEach((p, i) => {
    p.querySelector('.pdf-foot')!.innerHTML =
      `<span>${esc(input.title)} · ${esc(input.rangeLabel)}</span><span>SITE CRM · Page ${i + 1} of ${pages.length}</span>`;
  });

  // Wait for emoji pictures
  await Promise.all(Array.from(host.querySelectorAll('img')).map(img => img.complete ? null :
    new Promise(r => { img.onload = img.onerror = r; setTimeout(r, 10000); })));

  try {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    for (let i = 0; i < pages.length; i++) {
      progress(`Making page ${i + 1} of ${pages.length}…`);
      const canvas = await html2canvas(pages[i], {
        scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false, width: PAGE_W, height: PAGE_H, windowWidth: PAGE_W
      });
      if (i > 0) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.86), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
    pdf.setProperties({ title: `${input.title} – ${input.rangeLabel}`, creator: 'SITE CRM' });
    return pdf.output('blob');
  } finally {
    host.remove();
  }
}
