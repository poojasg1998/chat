import { Component, ChangeDetectionStrategy, ChangeDetectorRef, ElementRef, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild } from '@angular/core';
import { formatMarkup, markupToEditorHtml, stripMarkup } from '../../services/chat-format';
import { richToText, sanitizeRichHtml } from '../../services/rich-html';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { FormsModule } from '@angular/forms';
import { SharedIonicModule } from '../../shared/shared-ionic.module';
import { ChatSchedule, ChatService, ScheduleMode } from '../../services/chat.service';

/** A chat a schedule can send to (used when the panel is opened from the chat list). */
export interface ScheduleTarget {
  roomId: string;
  name: string;
  isGroup: boolean;
  contactId?: string;
  avatar?: string;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Scheduled messages for a chat, e.g. a daily report at 6 PM:
 *  - "Send automatically": the server posts the text at that time, even if nobody has the app open.
 *  - "Remind me": at that time you get a notification; tapping it opens this chat with the text typed in.
 */
@Component({
  selector: 'app-chat-schedule',
  standalone: true,
  imports: [CommonModule, FormsModule, SharedIonicModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./panels.scss', './chat-schedule.component.scss'],
  template: `
    <section class="panel" role="dialog" aria-label="Scheduled messages" (click)="$event.stopPropagation()">
      <header class="p-head">
        <button type="button" class="p-icon" (click)="back()" [attr.aria-label]="editing ? 'Back' : 'Close'">
          <ion-icon [name]="editing ? 'arrow-back-outline' : 'close'"></ion-icon>
        </button>
        <div class="h-text">
          <div class="p-title">{{ editing ? (picking ? 'Send to' : editing.id ? 'Edit schedule' : 'New schedule') : 'Scheduled messages' }}</div>
          <div class="p-sub">{{ roomId ? roomName : editing ? (picking ? 'Pick a chat or group' : 'Time, days and message') : 'All your chats and groups' }}</div>
        </div>
      </header>

      <!-- ===== List ===== -->
      <div class="sc-body" *ngIf="!editing">
        <p class="p-note center" *ngIf="loading">Loading…</p>

        <div class="empty" *ngIf="!loading && !list.length">
          <div class="empty-art"><ion-icon name="alarm-outline"></ion-icon></div>
          <h3>No scheduled messages</h3>
          <p>Send a daily report {{ roomId ? 'to this chat' : 'to any chat or group' }} at the same time every day, automatically or with a reminder.</p>
        </div>

        <div class="count" *ngIf="!loading && list.length">{{ activeCount }} of {{ list.length }} on</div>

        <article class="sc-card" *ngFor="let s of list" [class.off]="!s.active">
          <div class="sc-main">
            <div class="sc-clock">
              <b>{{ clock(s.time) }}</b>
              <small>{{ ampm(s.time) }}</small>
            </div>
            <div class="sc-info">
              <div class="sc-to" *ngIf="!roomId">
                <ion-icon [name]="isGroupRoom(s.roomId) ? 'people' : 'person'"></ion-icon><span>{{ nameOf(s) }}</span>
              </div>
              <div class="sc-name" *ngIf="s.title">{{ s.title }}</div>
              <div class="sc-days">{{ daysLabel(s.days) }}</div>
              <div class="sc-text">{{ oneLine(s.text) }}</div>
            </div>
          </div>
          <div class="sc-foot">
            <span class="sc-mode" [class.auto]="s.mode === 'auto'">
              <ion-icon [name]="s.mode === 'auto' ? 'send' : 'notifications-outline'"></ion-icon>
              {{ s.mode === 'auto' ? 'Auto send' : 'Reminder' }}
            </span>
            <ng-container *ngIf="s.createdBy === me.id; else notMine">
              <button type="button" class="p-icon sm" (click)="edit(s)" aria-label="Edit"><ion-icon name="create-outline"></ion-icon></button>
              <button type="button" class="p-icon sm danger" (click)="remove(s)" aria-label="Delete"><ion-icon name="trash-outline"></ion-icon></button>
              <label class="switch" [attr.aria-label]="s.active ? 'Turn off' : 'Turn on'">
                <input type="checkbox" [checked]="s.active" (change)="toggle(s)" /><span></span>
              </label>
            </ng-container>
            <ng-template #notMine><span class="sc-by">By another member</span></ng-template>
          </div>
        </article>
        <p class="p-error" *ngIf="error">{{ error }}</p>
      </div>

      <!-- ===== Form ===== -->
      <div class="sc-body form" *ngIf="editing as f">
        <!-- Choose the chat -->
        <ng-container *ngIf="picking; else formTpl">
          <div class="t-search">
            <ion-icon name="search-outline"></ion-icon>
            <input type="search" [(ngModel)]="targetSearch" placeholder="Search chats and groups" aria-label="Search chats and groups" />
          </div>
          <div class="box t-list" role="listbox" aria-label="Send to">
            <button type="button" class="t-item" role="option" *ngFor="let c of shownTargets" [attr.aria-selected]="f.roomId === c.roomId" [class.on]="f.roomId === c.roomId" (click)="pickTarget(f, c)">
              <img [src]="avatarOf(c)" alt="" />
              <span><b>{{ c.name }}</b><small>{{ c.isGroup ? 'Group' : 'Chat' }}</small></span>
              <ion-icon *ngIf="f.roomId === c.roomId" name="checkmark-circle"></ion-icon>
            </button>
            <p class="p-note center" *ngIf="!shownTargets.length">No chats found</p>
          </div>
        </ng-container>

        <ng-template #formTpl>
          <!-- Time -->
          <div class="hero">
            <div class="hero-label">{{ f.mode === 'auto' ? 'Sends automatically at' : 'Reminds you at' }}</div>
            <label class="hero-time">
              <input type="time" [(ngModel)]="f.time" required aria-label="Time" />
            </label>
            <div class="hero-sub">{{ daysLabel(f.days) }}<ng-container *ngIf="f.roomName"> · {{ f.roomName }}</ng-container></div>
          </div>

          <ng-container *ngIf="!roomId">
            <div class="sec-label">Send to</div>
            <button type="button" class="box row-btn" (click)="picking = true" [disabled]="!!f.id">
              <img *ngIf="f.roomId" [src]="avatarOf(targetOf(f.roomId))" alt="" />
              <span class="ph" *ngIf="!f.roomId"><ion-icon name="chatbubbles-outline"></ion-icon></span>
              <span class="rb-text"><b>{{ f.roomId ? f.roomName : 'Choose a chat or group' }}</b>
                <small>{{ f.roomId ? (isGroupRoom(f.roomId) ? 'Group' : 'Chat') : 'Where the message goes' }}</small></span>
              <ion-icon *ngIf="!f.id" name="chevron-forward" class="chev"></ion-icon>
            </button>
          </ng-container>

          <div class="sec-label">Repeat</div>
          <div class="box pad">
            <div class="days" role="group" aria-label="Days">
              <button type="button" class="day" *ngFor="let d of dayIdx" [class.on]="f.days.includes(d)" (click)="toggleDay(f, d)"
                      [attr.aria-pressed]="f.days.includes(d)" [attr.aria-label]="dayNames[d]">{{ dayNames[d][0] }}</button>
            </div>
            <div class="quick">
              <button type="button" [class.on]="daysLabel(f.days) === 'Every day'" (click)="f.days = [0,1,2,3,4,5,6]">Every day</button>
              <button type="button" [class.on]="daysLabel(f.days) === 'Mon–Fri'" (click)="f.days = [1,2,3,4,5]">Weekdays</button>
              <button type="button" [class.on]="daysLabel(f.days) === 'Mon–Sat'" (click)="f.days = [1,2,3,4,5,6]">Mon–Sat</button>
            </div>
          </div>

          <div class="sec-label">Delivery</div>
          <div class="box pad">
            <div class="seg" role="radiogroup" aria-label="How to send">
              <button type="button" role="radio" [attr.aria-checked]="f.mode === 'auto'" [class.on]="f.mode === 'auto'" (click)="setMode(f, 'auto')">
                <ion-icon name="send"></ion-icon>Auto send
              </button>
              <button type="button" role="radio" [attr.aria-checked]="f.mode === 'remind'" [class.on]="f.mode === 'remind'" (click)="setMode(f, 'remind')">
                <ion-icon name="notifications-outline"></ion-icon>Remind me
              </button>
            </div>
            <p class="seg-note">{{ f.mode === 'auto'
              ? 'Posted for you at the time, even when the app is closed.'
              : 'You get a notification. Tap it, check the text and send.' }}</p>
            <p class="seg-note warn" *ngIf="f.mode === 'remind' && notifyState === 'denied'">
              {{ isApp ? 'In the phone app the reminder shows as a banner while the app is open.' : 'Notifications are blocked for this site, so the reminder shows as a banner in the app.' }}
            </p>
          </div>

          <div class="sec-label">Message</div>
          <div class="box">
            <input class="title-in" type="text" [(ngModel)]="f.title" maxlength="80" placeholder="Title (optional)" aria-label="Title (optional)" />
            <div class="wp">
              <!-- WordPad-style toolbar (Quill fills in the icons and pickers) -->
              <div #tb class="wp-bar" role="toolbar" aria-label="Formatting">
                <span class="ql-formats">
                  <button type="button" class="wp-cmd" (click)="undo()" title="Undo" aria-label="Undo"><ion-icon name="arrow-undo-outline"></ion-icon></button>
                  <button type="button" class="wp-cmd" (click)="redo()" title="Redo" aria-label="Redo"><ion-icon name="arrow-redo-outline"></ion-icon></button>
                </span>
                <span class="ql-formats">
                  <select class="ql-font" title="Font" aria-label="Font">
                    <option selected></option><option value="serif"></option><option value="monospace"></option>
                  </select>
                  <select class="ql-size" title="Size" aria-label="Size">
                    <option value="small"></option><option selected></option><option value="large"></option><option value="huge"></option>
                  </select>
                </span>
                <span class="ql-formats">
                  <button type="button" class="ql-bold" title="Bold" aria-label="Bold"></button>
                  <button type="button" class="ql-italic" title="Italic" aria-label="Italic"></button>
                  <button type="button" class="ql-underline" title="Underline" aria-label="Underline"></button>
                  <button type="button" class="ql-strike" title="Strikethrough" aria-label="Strikethrough"></button>
                  <button type="button" class="ql-script" value="sub" title="Subscript" aria-label="Subscript"></button>
                  <button type="button" class="ql-script" value="super" title="Superscript" aria-label="Superscript"></button>
                </span>
                <span class="ql-formats">
                  <select class="ql-color" title="Text colour" aria-label="Text colour"></select>
                  <select class="ql-background" title="Highlight" aria-label="Highlight"></select>
                </span>
                <span class="ql-formats">
                  <select class="ql-align" title="Align" aria-label="Align"></select>
                  <button type="button" class="ql-list" value="bullet" title="Bullet list" aria-label="Bullet list"></button>
                  <button type="button" class="ql-list" value="ordered" title="Numbered list" aria-label="Numbered list"></button>
                  <button type="button" class="ql-indent" value="-1" title="Decrease indent" aria-label="Decrease indent"></button>
                  <button type="button" class="ql-indent" value="+1" title="Increase indent" aria-label="Increase indent"></button>
                </span>
                <span class="ql-formats">
                  <button type="button" class="ql-link" title="Link" aria-label="Link"></button>
                  <button type="button" class="ql-clean" title="Clear formatting" aria-label="Clear formatting"></button>
                </span>
                <span class="ql-formats">
                  <button type="button" class="wp-cmd tag" (click)="insertText('{date}')" title="Insert today's date">+ Date</button>
                  <button type="button" class="wp-cmd tag" (click)="insertText('{day}')" title="Insert the weekday">+ Day</button>
                </span>
              </div>
              <div #ed class="wp-area"></div>
              <div class="wp-foot">
                <span>{{ '{date}' }} / {{ '{day}' }} fill in when sent</span>
                <span [class.over]="f.text.length > 4000">{{ f.text.length }}/4000</span>
              </div>
            </div>
          </div>

          <ng-container *ngIf="f.text.trim()">
            <div class="sec-label">Preview</div>
            <div class="preview">
              <div class="pv-bubble">
                <div class="pv-text rich-msg" [innerHTML]="previewHtml(f)"></div>
                <span class="pv-time">{{ f.time ? time12(f.time) : '' }}</span>
              </div>
            </div>
          </ng-container>
        </ng-template>
        <p class="p-error" *ngIf="error">{{ error }}</p>
      </div>

      <footer class="p-foot">
        <button *ngIf="!editing" type="button" class="p-btn primary block" (click)="startNew()"><ion-icon name="add"></ion-icon>New schedule</button>
        <button *ngIf="editing && !picking" type="button" class="p-btn primary block" (click)="save()" [disabled]="saving || !canSave">
          <ion-icon name="checkmark"></ion-icon>{{ saving ? 'Saving…' : editing.id ? 'Save changes' : 'Create schedule' }}
        </button>
      </footer>
    </section>
  `,
})
export class ChatScheduleComponent implements OnInit, OnDestroy {
  @Input() roomId = '';
  @Input() roomName = '';
  @Input() contactId = '';
  @Input() me = { id: '', name: '' };
  /** Chats to choose from when the panel is opened outside a chat (roomId empty). */
  @Input() targets: ScheduleTarget[] = [];
  @Output() closed = new EventEmitter<void>();

  list: ChatSchedule[] = [];
  editing?: ChatSchedule;
  loading = true;
  saving = false;
  error = '';
  dayIdx = [1, 2, 3, 4, 5, 6, 0];
  dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  picking = false;
  isApp = Capacitor.isNativePlatform();
  targetSearch = '';
  private edEl?: HTMLElement;
  private quill?: any;
  private previewCache = new Map<string, SafeHtml>();
  @ViewChild('tb') private toolbarRef?: ElementRef<HTMLElement>;

  /** The editor appears with the form: start Quill on it, filled with the message. */
  @ViewChild('ed') set editorRef(ref: ElementRef<HTMLElement> | undefined) {
    const el = ref?.nativeElement;
    if (el === this.edEl) return;
    this.edEl = el;
    this.quill = undefined;
    if (el) setTimeout(() => this.startEditor(el));
  }
  notifyState = typeof Notification === 'undefined' ? 'denied' : Notification.permission;

  constructor(private chat: ChatService, private cdr: ChangeDetectorRef, private host: ElementRef<HTMLElement>, private sanitizer: DomSanitizer) { }

  async ngOnInit() {
    // Cover the whole screen (the chat list sits inside a box between the app's top and bottom bars)
    document.body.appendChild(this.host.nativeElement);
    try {
      this.list = await this.chat.listSchedules(this.roomId, this.me.id);
    } catch {
      this.error = 'Could not load schedules. Is the backend running?';
    }
    this.loading = false;
    this.cdr.markForCheck();
  }

  ngOnDestroy() {
    this.host.nativeElement.remove();
  }

  get activeCount(): number {
    return this.list.filter(s => s.active).length;
  }

  clock(hhmm: string): string {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')}`;
  }

  ampm(hhmm: string): string {
    return Number(hhmm.split(':')[0]) < 12 ? 'AM' : 'PM';
  }

  /** How the text will look today (same as the server fills it in). */
  fill(text: string): string {
    const now = new Date();
    return text
      .replace(/\{date\}/g, now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))
      .replace(/\{day\}/g, now.toLocaleDateString('en-GB', { weekday: 'long' }));
  }

  back() {
    if (this.picking && this.editing?.roomId) this.picking = false;
    else if (this.editing) { this.editing = undefined; this.picking = false; }
    else this.closed.emit();
  }

  /** How the message will look in the chat (already filtered, so colours and fonts may stay). */
  previewHtml(f: ChatSchedule): SafeHtml {
    const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const html = f.html ? sanitizeRichHtml(this.fill(f.html)) : formatMarkup(esc(this.fill(f.text)));
    let safe = this.previewCache.get(html);
    if (!safe) {
      if (this.previewCache.size > 20) this.previewCache.clear();
      safe = this.sanitizer.bypassSecurityTrustHtml(html); // filtered by sanitizeRichHtml / escaped above
      this.previewCache.set(html, safe);
    }
    return safe;
  }

  private async startEditor(el: HTMLElement) {
    const { default: Quill } = await import('quill');
    if (el !== this.edEl || !this.toolbarRef) return;
    const f = this.editing!;
    this.quill = new Quill(el, {
      theme: 'snow',
      placeholder: 'Type the report…',
      modules: { toolbar: this.toolbarRef.nativeElement, history: { delay: 600, maxStack: 200, userOnly: true } },
    });
    const start = f.html ? sanitizeRichHtml(f.html) : markupToEditorHtml(f.text);
    this.quill.clipboard.dangerouslyPasteHTML(0, start, 'silent'); // start is filtered / built by us
    this.quill.history.clear();
    this.quill.on('text-change', () => this.readEditor());
    this.readEditor();
  }

  /** Editor → the schedule: safe HTML for the formatted message, plain text for previews and checks. */
  private readEditor() {
    const f = this.editing;
    if (!f || !this.quill) return;
    const html = sanitizeRichHtml(this.quill.root.innerHTML);
    f.text = richToText(html);
    f.html = f.text ? html : undefined;
    this.cdr.markForCheck();
  }

  undo() {
    this.quill?.history.undo();
  }

  redo() {
    this.quill?.history.redo();
  }

  insertText(text: string) {
    if (!this.quill) return;
    const at = this.quill.getSelection(true)?.index ?? this.quill.getLength() - 1;
    this.quill.insertText(at, text, 'user');
    this.quill.setSelection(at + text.length, 0, 'silent');
  }

  /** Card preview: filled in, lines joined. */
  oneLine(text: string): string {
    return stripMarkup(this.fill(text)).split(/\n+/).map(l => l.trim().replace(/^[•*-]\s*/, '')).filter(Boolean).join(" · ");
  }

  time12(hhmm: string): string {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }

  daysLabel(days: number[]): string {
    const set = [...days].sort().join(',');
    if (set === '0,1,2,3,4,5,6') return 'Every day';
    if (set === '1,2,3,4,5') return 'Mon–Fri';
    if (set === '1,2,3,4,5,6') return 'Mon–Sat';
    if (!days.length) return 'No days picked';
    return [1, 2, 3, 4, 5, 6, 0].filter(d => days.includes(d)).map(d => DAY_NAMES[d]).join(', ');
  }

  get canSave(): boolean {
    const f = this.editing;
    return !!f && !!f.roomId && !!f.text.trim() && f.text.length <= 4000 && /^\d{2}:\d{2}$/.test(f.time) && f.days.length > 0;
  }

  isGroupRoom(roomId: string): boolean {
    return roomId.startsWith('g-');
  }

  targetOf(roomId: string): ScheduleTarget | undefined {
    return this.targets.find(t => t.roomId === roomId);
  }

  /** Latest chat name (a group may have been renamed since the schedule was made). */
  nameOf(s: ChatSchedule): string {
    return this.targetOf(s.roomId)?.name || s.roomName || 'Chat';
  }

  avatarOf(t?: ScheduleTarget): string {
    if (t?.avatar) return t.avatar;
    const name = t?.name || this.editing?.roomName || 'Chat';
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=${t?.isGroup ? '0D2F42' : '0B7AB8'}&color=fff`;
  }

  get shownTargets(): ScheduleTarget[] {
    const q = this.targetSearch.trim().toLowerCase();
    return this.targets.filter(t => !q || t.name.toLowerCase().includes(q));
  }

  pickTarget(f: ChatSchedule, t: ScheduleTarget) {
    f.roomId = t.roomId;
    f.roomName = t.name;
    f.contactId = t.isGroup ? undefined : t.contactId;
    this.picking = false;

  }

  startNew() {
    this.error = '';
    this.picking = !this.roomId;
    this.targetSearch = '';
    this.editing = {
      roomId: this.roomId, roomName: this.roomName, contactId: this.contactId || undefined, createdBy: this.me.id,
      title: 'Daily report', text: '*Daily report – {date}*\n• Site visits: \n• Bookings: \n• Follow-ups: ',
      time: '18:00', days: [1, 2, 3, 4, 5, 6], mode: 'remind', active: true,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata'
    };
  }

  edit(s: ChatSchedule) {
    this.error = '';
    this.picking = false;
    this.editing = { ...s, days: [...s.days] };
  }

  setMode(f: ChatSchedule, mode: ScheduleMode) {
    f.mode = mode;
  }

  toggleDay(f: ChatSchedule, d: number) {
    f.days = f.days.includes(d) ? f.days.filter(x => x !== d) : [...f.days, d];
  }

  async save() {
    const f = this.editing;
    if (!f || !this.canSave || this.saving) return;
    this.saving = true;
    this.error = '';
    this.cdr.markForCheck();
    try {
      if (f.mode === 'remind' && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        this.notifyState = await Notification.requestPermission();
      }
      const body = { title: f.title, text: f.text, html: f.html || '', time: f.time, days: f.days, mode: f.mode, timeZone: f.timeZone, active: f.active };
      if (f.id) {
        const saved = await this.chat.updateSchedule(f.id, this.me.id, body);
        this.list = this.list.map(s => (s.id === saved.id ? saved : s));
      } else {
        this.list = [...this.list, await this.chat.createSchedule(f)];
      }
      this.editing = undefined;
    } catch (err: any) {
      this.error = err?.error?.error || 'Could not save the schedule';
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  async toggle(s: ChatSchedule) {
    try {
      const saved = await this.chat.updateSchedule(s.id!, this.me.id, { active: !s.active });
      this.list = this.list.map(x => (x.id === saved.id ? saved : x));
    } catch {
      this.error = 'Could not change the schedule';
    }
    this.cdr.markForCheck();
  }

  async remove(s: ChatSchedule) {
    if (!confirm(`Delete the ${this.time12(s.time)} schedule?`)) return;
    try {
      await this.chat.deleteSchedule(s.id!, this.me.id);
      this.list = this.list.filter(x => x.id !== s.id);
    } catch {
      this.error = 'Could not delete the schedule';
    }
    this.cdr.markForCheck();
  }
}
