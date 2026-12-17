import { Component, ChangeDetectionStrategy, ChangeDetectorRef, EventEmitter, Input, Output } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { ChatService } from '../../services/chat.service';
import { fileUrl } from '../../services/api.config';
import { buildChatPdf } from './chat-pdf';
import { saveFile } from '../../services/save-file';

type RangeKey = 'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom';

/** "Export chat": pick the days, get a PDF of the conversation. */
@Component({
  selector: 'app-chat-export',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./panels.scss'],
  template: `
    <section class="panel" role="dialog" aria-label="Export chat" (click)="$event.stopPropagation()">
      <header class="p-head">
        <button type="button" class="p-icon" (click)="closed.emit()" [disabled]="busy" aria-label="Close"><ion-icon name="close"></ion-icon></button>
        <div>
          <div class="p-title">Export chat as PDF</div>
          <div class="p-sub">{{ roomName }}</div>
        </div>
      </header>

      <div class="p-body">
        <div class="p-section">Which messages</div>
        <div class="chips">
          <button type="button" class="chip" *ngFor="let r of ranges" [class.on]="range === r.key" (click)="range = r.key">{{ r.label }}</button>
        </div>

        <div class="row2" *ngIf="range === 'custom'" style="margin-top:14px">
          <div class="field">
            <label for="ex-from">From</label>
            <input id="ex-from" type="date" [(ngModel)]="from" [max]="to || today" />
          </div>
          <div class="field">
            <label for="ex-to">To</label>
            <input id="ex-to" type="date" [(ngModel)]="to" [min]="from" [max]="today" />
          </div>
        </div>

        <p class="p-note">{{ rangeLabel }}</p>

        <label class="check"><input type="checkbox" [(ngModel)]="threads" /> Include thread replies</label>

        <p class="p-note">
          The PDF looks like the chat: names, times, emojis, photos, documents and voice note transcripts.
          {{ isApp ? 'It is saved in Documents › SITE CRM, and you can open or share it right away.' : 'It is saved to this device\'s Downloads.' }}
        </p>
        <p class="p-error" *ngIf="error">{{ error }}</p>
      </div>

      <footer class="p-foot">
        <button type="button" class="p-btn primary block" (click)="download()" [disabled]="busy || !valid">
          <ion-icon [name]="busy ? 'hourglass-outline' : 'download-outline'"></ion-icon>
          {{ busy ? status : 'Download PDF' }}
        </button>
      </footer>
    </section>
  `,
})
export class ChatExportComponent {
  @Input() roomId = '';
  @Input() roomName = '';
  @Input() isGroup = false;
  @Input() me = { id: '', name: '' };
  @Output() closed = new EventEmitter<void>();

  ranges: { key: RangeKey; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'week', label: 'Last 7 days' },
    { key: 'month', label: 'This month' },
    { key: 'all', label: 'Whole chat' },
    { key: 'custom', label: 'Pick dates' },
  ];
  range: RangeKey = 'today';
  today = this.ymd(new Date());
  from = this.today;
  to = this.today;
  threads = true;
  isApp = Capacitor.isNativePlatform();
  busy = false;
  status = '';
  error = '';

  constructor(private chat: ChatService, private cdr: ChangeDetectorRef) { }

  private ymd(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** Start and end of the chosen days, in this device's time. */
  private bounds(): { start: Date; end: Date } {
    const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
    const now = new Date();
    const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const endOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
    switch (this.range) {
      case 'today': return { start: startOf(now), end: endOf(now) };
      case 'yesterday': { const y = new Date(now); y.setDate(now.getDate() - 1); return { start: startOf(y), end: endOf(y) }; }
      case 'week': { const w = new Date(now); w.setDate(now.getDate() - 6); return { start: startOf(w), end: endOf(now) }; }
      case 'month': return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: endOf(now) };
      case 'all': return { start: new Date(2000, 0, 1), end: endOf(now) };
      default: return { start: startOf(day(this.from)), end: endOf(day(this.to)) };
    }
  }

  get valid(): boolean {
    return this.range !== 'custom' || (!!this.from && !!this.to && this.from <= this.to);
  }

  get rangeLabel(): string {
    if (!this.valid) return 'Pick a start and end date';
    if (this.range === 'all') return 'Every message in this chat';
    const { start, end } = this.bounds();
    const f = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    return f(start) === f(end) ? f(start) : `${f(start)} – ${f(end)}`;
  }

  async download() {
    if (this.busy || !this.valid) return;
    this.busy = true;
    this.error = '';
    this.status = 'Getting messages…';
    this.cdr.markForCheck();
    try {
      const { start, end } = this.bounds();
      const { messages, replies } = await this.chat.exportMessages(this.roomId, this.me.id, start, end, this.threads);
      const blob = await buildChatPdf({
        title: this.roomName,
        rangeLabel: this.rangeLabel,
        isGroup: this.isGroup,
        meId: this.me.id,
        meName: this.me.name,
        messages,
        replies,
        emojiUrl: e => 'https://cdn.jsdelivr.net/npm/emoji-datasource-google@15.1.2/img/google/64/' +
          Array.from(e).map(ch => ch.codePointAt(0)!.toString(16).padStart(4, '0')).join('-') + '.png',
        fileUrl: p => fileUrl(p),
        onProgress: t => { this.status = t; this.cdr.markForCheck(); },
      });
      const safe = this.roomName.replace(/[\\/:*?"<>|]+/g, '').trim() || 'Chat';
      const { start: s, end: e } = this.bounds();
      const name = this.range === 'all' ? `${safe} - full chat.pdf`
        : `${safe} - ${this.ymd(s)}${this.ymd(s) === this.ymd(e) ? '' : ' to ' + this.ymd(e)}.pdf`;
      const place = await saveFile(blob, name);
      this.status = place ? `Saved to ${place}` : 'Downloaded';
      this.closed.emit();
    } catch (err: any) {
      console.error('PDF export failed', err);
      this.error = err?.error?.error || 'Could not make the PDF. Check the connection and try again.';
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
}
