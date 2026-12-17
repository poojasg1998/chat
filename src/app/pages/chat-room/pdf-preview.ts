/**
 * First-page picture and page count of a PDF, for the document card in the chat (like WhatsApp).
 * pdf.js is loaded only when a PDF is shown. The worker file is served from src/assets/pdfjs/
 * (copied from node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs — copy it again after upgrading pdfjs-dist).
 */
export interface PdfPreview {
  thumb: string;
  pages: number;
}

const THUMB_WIDTH = 460; // px; shown at ~250px, so it stays sharp on phones
const cache = new Map<string, Promise<PdfPreview | null>>();

/** Same key for the file while it is being sent and after it is saved, so the picture is made once. */
export function pdfKey(fileName?: string, size?: number): string {
  return `${fileName || ''}|${size || 0}`;
}

export function isPdf(fileName?: string, mimeType?: string): boolean {
  return mimeType === 'application/pdf' || /\.pdf$/i.test(fileName || '');
}

/** Makes (or returns the cached) preview. `source` is a URL to fetch or the file itself. Never throws. */
export function pdfPreview(key: string, source: string | Blob): Promise<PdfPreview | null> {
  let job = cache.get(key);
  if (!job) {
    job = render(source).catch(err => {
      console.warn('PDF preview failed', err);
      return null;
    });
    cache.set(key, job);
  }
  return job;
}

async function render(source: string | Blob): Promise<PdfPreview | null> {
  const data = typeof source === 'string'
    ? await fetch(source).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
    : await source.arrayBuffer();

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/assets/pdfjs/pdf.worker.min.mjs';
  // isEvalSupported false: a PDF can never run script (fix for CVE-2024-4367 style attacks).
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false }).promise;
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return { thumb: canvas.toDataURL('image/jpeg', 0.75), pages: pdf.numPages };
  } finally {
    pdf.destroy();
  }
}
