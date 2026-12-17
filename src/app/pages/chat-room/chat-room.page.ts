import {
  Component, ChangeDetectorRef, ElementRef, OnInit, OnDestroy, ViewChild, ChangeDetectionStrategy, HostListener
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { IonContent } from '@ionic/angular';
import { Subscription } from 'rxjs';
import {
  ChatService, ChatMessage, Attachment, MessageType, ReplyRef, previewOf, typeForFile, GroupMember
} from '../../services/chat.service';
import { AuthService } from '../../services/auth.service';
import { fileUrl } from '../../services/api.config';
import { graphemes, isEmojiOnly } from './emoji-data';
import { PdfPreview, isPdf, pdfKey, pdfPreview } from './pdf-preview';
import { formatMarkup } from '../../services/chat-format';
import { saveFile } from '../../services/save-file';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { sanitizeRichHtml } from '../../services/rich-html';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const CANCEL_DISTANCE = 110; // px to slide left to cancel a recording
const LOCK_DISTANCE = 80;    // px to slide up to lock a recording
/** Google's Noto emoji pictures (what WhatsApp on Android shows), so emojis look the same on every device. */
const EMOJI_CDN = 'https://cdn.jsdelivr.net/npm/emoji-datasource-google@15.1.2/img/google/64/';
const EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic}\uFE0F?)*/gu;

/** A finished voice note waiting for "send voice / text / both". */
interface VoiceReview {
  blob: Blob;
  fileName: string;
  duration: number;
  url: string;
  text: string;
}

/** Colours for sender names in group chats (like WhatsApp). */
const NAME_COLORS = ['#0b7ab8', '#c2410c', '#7c3aed', '#047857', '#be185d', '#b45309', '#0e7490', '#4d7c0f'];

interface PendingAttachment extends Attachment {
  previewUrl: string;
  pdf?: PdfPreview | null;
}

@Component({
  selector: 'app-chat-room',
  templateUrl: './chat-room.page.html',
  styleUrls: ['./chat-room.page.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatRoomPage implements OnInit, OnDestroy {
  @ViewChild('chatContent') content!: IonContent;
  @ViewChild('composer') composer?: ElementRef<HTMLDivElement>;
  @ViewChild('docInput') docInput!: ElementRef<HTMLInputElement>;
  @ViewChild('mediaInput') mediaInput!: ElementRef<HTMLInputElement>;
  @ViewChild('cameraInput') cameraInput!: ElementRef<HTMLInputElement>;
  @ViewChild('audioInput') audioInput!: ElementRef<HTMLInputElement>;
  @ViewChild('threadComposer') threadComposer?: ElementRef<HTMLDivElement>;
  @ViewChild('threadBody') threadBody?: ElementRef<HTMLDivElement>;

  messages: ChatMessage[] = [];
  newMessage = '';
  me = { id: '', name: 'User' };

  contactId = '';
  contactName = 'Chat';
  contactAvatar = 'https://i.pravatar.cc/150?u=default';
  contactOnline = false;
  contactLastSeen = '';
  activityText = '';
  roomId = '';

  // Group chat
  isGroup = false;
  members: GroupMember[] = [];
  groupCreatedBy = '';
  groupCreatedAt = '';

  // Header ⋮ menu and its panels
  showMenu = false;
  showInfo = false;
  showExport = false;
  showSchedule = false;

  // @mentions: the suggestion list shown while typing "@na…"
  mentionOpen = false;
  mentionMatches: GroupMember[] = [];
  mentionIndex = 0;
  private mentionAt?: { node: Text; start: number; end: number };

  // Thread: replies to one message, kept out of the main chat
  threadParent?: ChatMessage;
  threadMessages: ChatMessage[] = [];
  threadDraft = '';

  // Voice note transcription (speech-to-text while recording)
  transcribing = false;
  transcriptFinal = '';
  transcriptInterim = '';
  voiceReview?: VoiceReview;
  expandedTranscripts = new Set<string | undefined>();
  private recognition?: any;
  private transcriptDone: Promise<void> = Promise.resolve();

  // UI state
  showEmoji = false;
  showAttach = false;
  emojiSearchOn = false;
  emojiI18n = { categories: { recent: 'Recents', people: 'Smileys & People' } };
  private richCache = new Map<string, string>();
  /** First-page pictures of PDFs, by pdfKey(name, size). null = still making it, or it failed. */
  docInfo: Record<string, PdfPreview | null> = {};
  /** Where the cursor was in the message box (kept while the emoji panel has focus). */
  private savedRange: Range | null = null;
  /** Emojis that have no Google picture: shown as plain text, never retried. */
  private noPicture = new Set<string>();
  replyTo?: ReplyRef;
  selected?: ChatMessage;
  pending?: PendingAttachment;
  caption = '';
  viewerUrl = '';
  showScrollDown = false;
  newWhileAway = 0;
  notice = '';
  hasMore = false;
  loadingOlder = false;

  // Voice recording
  recording = false;
  recordLocked = false;
  recordSeconds = 0;
  recordPaused = false;
  waveIdx = Array.from({ length: 28 }, (_, i) => i);
  private pausedAt = 0;
  private pausedTotal = 0;
  slideX = 0;
  slideY = 0;
  private recorder?: MediaRecorder;
  private recordStream?: MediaStream;
  private recordChunks: Blob[] = [];
  private recordStart = 0;
  private recordTimer?: ReturnType<typeof setInterval>;
  private pointerStart?: { x: number; y: number };
  private cancelRecording = false;

  private subs: Subscription[] = [];
  private typingTimeout?: ReturnType<typeof setTimeout>;
  private noticeTimeout?: ReturnType<typeof setTimeout>;
  private activityTimeout?: ReturnType<typeof setTimeout>;
  private longPressTimer?: ReturnType<typeof setTimeout>;
  private nearBottom = true;
  private typingSent = false;

  constructor(
    private chatService: ChatService,
    private authService: AuthService,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private sanitizer: DomSanitizer,
  ) { }

  ngOnInit() {
    const user = this.authService.currentUserValue;
    if (user) this.me = { id: user.id || '', name: user.name };
    this.chatService.register(this.me.id);
    document.addEventListener('error', this.onEmojiImgError, true);

    this.subs.push(this.route.queryParams.subscribe(params => {
      if (params['name']) this.contactName = params['name'];
      if (params['avatar']) this.contactAvatar = params['avatar'];
      if (params['group']) {
        this.isGroup = true;
        this.contactId = '';
        this.roomId = params['group'];
        this.loadGroup();
        this.openRoom();
      } else if (params['id']) {
        this.isGroup = false;
        this.contactId = params['id'];
        const sortedIds = [this.me.id, this.contactId].sort();
        this.roomId = params['roomId'] || `${sortedIds[0]}_${sortedIds[1]}`;
        this.openRoom();
      }
    }));

    this.subs.push(this.chatService.messages$.subscribe(msgs => {
      const prevLast = this.messages[this.messages.length - 1];
      this.messages = msgs;
      this.hasMore = this.chatService.hasMore;
      this.loadDocPreviews(msgs);
      const last = msgs[msgs.length - 1];
      const appended = !!last && last !== prevLast && (!prevLast || (last.timestamp || '') >= (prevLast.timestamp || ''));
      if (appended && last.id !== prevLast?.id) {
        const mine = this.isMine(last);
        if (!mine) this.chatService.markRoomAsRead(this.roomId, this.me.id);
        if (mine || this.nearBottom) {
          this.scrollToBottom(prevLast ? 200 : 0);
        } else {
          this.newWhileAway++;
        }
      }
      this.cdr.markForCheck();
    }));

    // A reminder was tapped while this chat is open: put its text in the box
    this.subs.push(this.chatService.draftReady$.subscribe(roomId => {
      if (roomId === this.roomId) setTimeout(() => this.applyDraft());
    }));

    this.subs.push(this.chatService.thread$.subscribe(list => {
      const grew = list.length > this.threadMessages.length;
      this.threadMessages = list;
      if (grew) this.scrollThreadToBottom();
      this.cdr.markForCheck();
    }));

    this.subs.push(this.chatService.activity$.subscribe(ev => {
      if (ev.roomId !== this.roomId || ev.sender === this.me.name) return;
      const what = ev.kind === 'typing' ? 'typing…' : 'recording audio…';
      // In a group, say who: "Pooja is typing…"
      this.activityText = ev.active ? (this.isGroup ? `${ev.sender.split(' ')[0]} is ${what}` : what) : '';
      // Safety net in case the "stopped" event never arrives.
      clearTimeout(this.activityTimeout);
      if (ev.active) this.activityTimeout = setTimeout(() => { this.activityText = ''; this.cdr.markForCheck(); }, 8000);
      this.cdr.markForCheck();
    }));

    this.subs.push(this.chatService.presence$.subscribe(p => {
      if (p.userId !== this.contactId) return;
      this.contactOnline = p.online;
      if (!p.online && p.lastSeen) this.contactLastSeen = p.lastSeen;
      this.cdr.markForCheck();
    }));
  }

  private async openRoom() {
    try {
      await this.chatService.joinRoom(this.roomId);
      this.chatService.markRoomAsRead(this.roomId, this.me.id);
      this.scrollToBottom(0);
      this.applyDraft();
    } catch {
      this.flash('Could not load messages. Is the backend running?');
    }
    if (!this.isGroup) this.contactOnline = await this.chatService.isOnline(this.contactId);
    this.cdr.markForCheck();
  }

  /** Text waiting from a "remind me" schedule goes into the message box, ready to check and send. */
  private applyDraft() {
    const draft = this.chatService.takeDraft(this.roomId);
    if (!draft?.text) return;
    if (this.threadParent) this.closeThread();
    if (draft.html) {
      // Formatted (WordPad-style) message: show it ready to send, formatting kept
      this.richDraft = { text: draft.text, html: draft.html };
      this.cdr.markForCheck();
      return;
    }
    const text = draft.text;
    this.composer?.nativeElement.focus();
    this.setEditorText(text);
    const range = this.savedRange;
    if (range) { const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range); }
    this.flash('Your scheduled message is ready. Check it and tap send.');
    this.cdr.markForCheck();
  }

  /** A formatted message from a "remind me" schedule, waiting for the person to send it. */
  richDraft?: { text: string; html: string };
  private richCache2 = new Map<string, SafeHtml>();

  /** Formatted message → safe HTML for the bubble (filtered first, so colours and fonts may stay). */
  richHtml(html: string): SafeHtml {
    let safe = this.richCache2.get(html);
    if (!safe) {
      safe = this.sanitizer.bypassSecurityTrustHtml(sanitizeRichHtml(html)); // filtered by the allow-list
      this.richCache2.set(html, safe);
    }
    return safe;
  }

  sendRichDraft() {
    const d = this.richDraft;
    if (!d) return;
    this.richDraft = undefined;
    this.chatService.sendText(this.me, d.text, this.roomId, this.contactId, undefined, { html: sanitizeRichHtml(d.html) })
      .catch(() => this.flash('Message not sent. Tap the red icon to retry.'));
    this.scrollToBottom();
    this.cdr.markForCheck();
  }

  /** Puts the reminder in the normal message box as plain text instead. */
  editRichDraftAsText() {
    const d = this.richDraft;
    if (!d) return;
    this.richDraft = undefined;
    this.composer?.nativeElement.focus();
    this.setEditorText(d.text);
    this.cdr.markForCheck();
  }

  openPanel(which: 'info' | 'export' | 'schedule') {
    this.showMenu = false;
    this.showInfo = which === 'info';
    this.showExport = which === 'export';
    this.showSchedule = which === 'schedule';
  }

  private async loadGroup() {
    try {
      const group = await this.chatService.getGroup(this.roomId, this.me.id);
      this.members = group.members;
      this.contactName = group.name;
      this.groupCreatedBy = group.createdBy;
      this.groupCreatedAt = group.createdAt;
      this.richCache.clear(); // @mentions can now be drawn with names
    } catch {
      this.flash('Could not load this group');
    }
    this.cdr.markForCheck();
  }

  /** Voice note transcript: long ones show 3 lines until tapped. */
  toggleTranscript(m: ChatMessage) {
    const k = m.id || m.localId;
    this.expandedTranscripts.has(k) ? this.expandedTranscripts.delete(k) : this.expandedTranscripts.add(k);
  }

  ngOnDestroy() {
    document.removeEventListener('error', this.onEmojiImgError, true);
    this.subs.forEach(s => s.unsubscribe());
    if (this.typingSent) this.chatService.sendStopTyping(this.roomId, this.me.name);
    this.stopRecording(true);
    if (this.voiceReview) URL.revokeObjectURL(this.voiceReview.url);
    this.chatService.leaveRoom();
    clearTimeout(this.typingTimeout);
    clearTimeout(this.noticeTimeout);
    clearTimeout(this.activityTimeout);
    if (this.pending) URL.revokeObjectURL(this.pending.previewUrl);
  }

  // ---------- Helpers used by the template ----------

  get headerStatus(): string {
    if (this.activityText) return this.activityText;
    if (this.isGroup) {
      // "You, Pooja S G, pallavi"
      const others = this.members.filter(m => m.id !== this.me.id).map(m => m.name);
      return this.members.length ? ['You', ...others].join(', ') : 'tap here for group info';
    }
    if (this.contactOnline) return 'online';
    if (this.contactLastSeen) {
      const d = new Date(this.contactLastSeen);
      return `last seen today at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }
    return '';
  }

  isMine(m: ChatMessage): boolean {
    return m.senderId ? m.senderId === this.me.id : m.sender === this.me.name;
  }

  src(m: ChatMessage): string {
    return m.localUrl || fileUrl(m.fileUrl);
  }

  bigEmoji(m: ChatMessage): boolean {
    return (!m.type || m.type === 'text') && isEmojiOnly(m.text);
  }

  showDateSeparator(i: number): boolean {
    if (i === 0) return true;
    return this.dayKey(this.messages[i].timestamp) !== this.dayKey(this.messages[i - 1].timestamp);
  }

  /** First message of a run from the same person gets the bubble "tail" (and, in groups, the sender's name). */
  isFirstOfGroup(i: number): boolean {
    if (i === 0 || this.showDateSeparator(i)) return true;
    const cur = this.messages[i];
    const prev = this.messages[i - 1];
    if (prev.type === 'system') return true;
    if (this.isMine(cur) !== this.isMine(prev)) return true;
    return !this.isMine(cur) && (cur.senderId || cur.sender) !== (prev.senderId || prev.sender);
  }

  nameColor(name: string): string {
    let h = 0;
    for (const ch of name || '') h = (h * 31 + ch.charCodeAt(0)) | 0;
    return NAME_COLORS[Math.abs(h) % NAME_COLORS.length];
  }

  avatarOf(name: string): string {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'User')}&background=0B7AB8&color=fff`;
  }

  /** Avatar for a received voice note: the contact, or in a group the sender. */
  senderAvatar(m: ChatMessage): string {
    if (this.isMine(m)) return this.myAvatar;
    return this.isGroup ? this.avatarOf(m.sender) : this.contactAvatar;
  }

  /** "Last reply 2:30 PM" / "Last reply yesterday" under a message with a thread. */
  lastReplyLabel(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    const day = this.dateLabel(iso);
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    return day === 'Today' ? `Last reply ${time}` : `Last reply ${day.toLowerCase() === 'yesterday' ? 'yesterday' : day}`;
  }

  dateLabel(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  }

  private dayKey(iso?: string) {
    return iso ? new Date(iso).toDateString() : '';
  }

  fileSize(bytes?: number): string {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} kB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  /** Messages whose file is being downloaded right now. */
  downloading = new Set<string | undefined>();

  /**
   * Saves the document under its real name. The file lives on the API server (another origin),
   * where the browser ignores a link's download name, so it is fetched and saved from a local blob.
   */
  async downloadDoc(m: ChatMessage, ev: Event) {
    ev.preventDefault();
    if (m.status === 'sending' || this.downloading.has(m.id)) return;
    const url = this.src(m);
    if (!url) return;
    this.downloading.add(m.id);
    this.cdr.markForCheck();
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const place = await saveFile(await res.blob(), m.fileName || 'document');
      if (place) this.flash(`Saved to ${place}`);
    } catch (err) {
      console.warn('Download failed', err);
      this.flash('Could not download this file. Check your connection and try again.');
    } finally {
      this.downloading.delete(m.id);
      this.cdr.markForCheck();
    }
  }

  docPreview(m: { fileName?: string; fileSize?: number }): PdfPreview | null | undefined {
    return this.docInfo[pdfKey(m.fileName, m.fileSize)];
  }

  /** "3 pages • PDF • 120 kB", like WhatsApp's document card. */
  docMeta(fileName?: string, size?: number): string {
    const pages = this.docInfo[pdfKey(fileName, size)]?.pages;
    return [pages ? `${pages} ${pages === 1 ? 'page' : 'pages'}` : '', this.fileExt(fileName), this.fileSize(size)]
      .filter(Boolean).join(' • ');
  }

  /** Makes the first-page picture for each PDF in the chat (once per file). */
  private loadDocPreviews(msgs: ChatMessage[]) {
    for (const m of msgs) {
      if (m.type !== 'file' || m.deleted || !isPdf(m.fileName, m.mimeType)) continue;
      const key = pdfKey(m.fileName, m.fileSize);
      if (key in this.docInfo) continue;
      const source = this.src(m);
      if (!source) continue;
      this.docInfo[key] = null;
      pdfPreview(key, source).then(p => {
        this.docInfo[key] = p;
        this.cdr.markForCheck();
      });
    }
  }

  fileExt(name?: string): string {
    const ext = (name || '').split('.').pop() || '';
    return ext.length <= 5 ? ext.toUpperCase() : 'FILE';
  }

  /** File name that wraps after _ - . (file names rarely have spaces), not in the middle of a word. */
  docLabel(name?: string): string {
    return (name || 'Document').replace(/([_\-.])/g, '$1\u200b');
  }

  /** Colour group for the file badge on a document card. */
  fileKind(name?: string): string {
    const ext = (name || '').split('.').pop()?.toLowerCase() || '';
    if (ext === 'pdf') return 'pdf';
    if (['doc', 'docx', 'rtf', 'odt'].includes(ext)) return 'word';
    if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return 'excel';
    if (['ppt', 'pptx', 'odp'].includes(ext)) return 'ppt';
    if (['zip', 'rar', '7z'].includes(ext)) return 'zip';
    return 'file';
  }

  fileIcon(name?: string): string {
    const ext = (name || '').split('.').pop()?.toLowerCase() || '';
    if (ext === 'pdf') return 'document-text';
    if (['xls', 'xlsx', 'csv'].includes(ext)) return 'grid';
    if (['zip', 'rar', '7z'].includes(ext)) return 'archive';
    return 'document';
  }

  formatSeconds(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  get myAvatar(): string {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(this.me.name)}&background=0D2F42&color=fff`;
  }

  /** Images change height when they load; stay pinned to the bottom if the user was there. */
  async onMediaLoaded(ev: Event) {
    // The image just grew by its own height, so measure the gap without it.
    const grown = (ev.target as HTMLElement).offsetHeight;
    const el = await this.content.getScrollElement();
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight - grown;
    if (this.nearBottom || gap < 150) this.scrollToBottom(0);
  }

  trackByMessage(_: number, m: ChatMessage) {
    return m.localId || m.id;
  }

  // ---------- Scrolling ----------

  scrollToBottom(duration = 200) {
    this.newWhileAway = 0;
    setTimeout(() => this.content?.scrollToBottom(duration), 30);
  }

  async onScroll() {
    const el = await this.content.getScrollElement();
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    this.nearBottom = distance < 150;
    const show = distance > 400;
    if (this.nearBottom) this.newWhileAway = 0;
    // WhatsApp-style: near the top, the next older page loads by itself
    if (el.scrollTop < 200 && this.hasMore && !this.loadingOlder && this.messages.length) this.loadOlder();
    if (show !== this.showScrollDown || this.nearBottom) {
      this.showScrollDown = show;
      this.cdr.markForCheck();
    }
  }

  /** Loads the previous 30 messages above the current ones, keeping the same message in view. */
  async loadOlder() {
    if (this.loadingOlder || !this.hasMore) return;
    this.loadingOlder = true;
    this.cdr.detectChanges();
    const el = await this.content.getScrollElement();
    const before = el.scrollHeight - el.scrollTop;
    try {
      await this.chatService.loadOlder();
    } catch {
      this.flash('Could not load older messages. Scroll up to try again.');
    } finally {
      this.loadingOlder = false;
      this.cdr.detectChanges();
      el.scrollTop = el.scrollHeight - before;
    }
    // Still at the top (short pages, tall screen): keep going until the screen can scroll.
    if (this.hasMore && el.scrollTop < 200) setTimeout(() => this.loadOlder(), 50);
  }

  jumpTo(id?: string) {
    if (!id) return;
    const el = document.getElementById(`msg-${id}`);
    if (!el) { this.flash('Original message is not loaded'); return; }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1200);
  }

  // ---------- Composer (a rich box, so emojis show as the same Google pictures while typing) ----------

  /** The box being typed in: the thread's when a thread is open, else the main one. */
  private get editor(): HTMLDivElement | undefined {
    return this.threadParent ? this.threadComposer?.nativeElement : this.composer?.nativeElement;
  }

  /** Called on every change in the message box. */
  onEditorInput() {
    const root = this.editor;
    if (!root) return;
    this.emojify(root);
    const text = this.readEditor();
    if (this.threadParent) this.threadDraft = text; else this.newMessage = text;
    // An emptied box keeps a stray <br>; clear it so the "Message" placeholder shows again.
    if (!text) root.innerHTML = '';
    this.saveRange();
    this.checkMention();
    this.onInput();
    this.cdr.markForCheck();
  }

  // ---------- @mentions (groups) ----------

  /** Shows member suggestions while the word before the cursor starts with "@". */
  private checkMention() {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    const root = this.editor;
    if (!this.isGroup || !sel || !node || node.nodeType !== Node.TEXT_NODE || !root?.contains(node)) {
      this.closeMention();
      return;
    }
    const before = (node as Text).data.slice(0, sel.anchorOffset);
    const m = /(?:^|[\s(])@([^\s@]{0,30})$/u.exec(before);
    if (!m) { this.closeMention(); return; }
    const q = m[1].toLowerCase();
    this.mentionMatches = this.members
      .filter(u => u.id !== this.me.id)
      .filter(u => !q || u.name.toLowerCase().split(/\s+/).some(w => w.startsWith(q)) || u.name.toLowerCase().startsWith(q));
    this.mentionOpen = this.mentionMatches.length > 0;
    this.mentionIndex = 0;
    this.mentionAt = { node: node as Text, start: sel.anchorOffset - m[1].length - 1, end: sel.anchorOffset };
  }

  closeMention() {
    this.mentionOpen = false;
    this.mentionAt = undefined;
  }

  /** Replaces "@na" with a mention chip "@Name" (kept as one piece when deleting). */
  pickMention(member: GroupMember, ev?: Event) {
    ev?.preventDefault();
    const at = this.mentionAt;
    const root = this.editor;
    if (!at || !root || !root.contains(at.node)) { this.closeMention(); return; }
    const range = document.createRange();
    range.setStart(at.node, Math.max(0, at.start));
    range.setEnd(at.node, Math.min(at.node.length, at.end));
    range.deleteContents();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    this.savedRange = range.cloneRange();
    this.insertMention(member);
    this.closeMention();
    root.focus();
    this.onEditorInput();
  }

  private insertMention(member: GroupMember) {
    const chip = document.createElement('span');
    chip.className = 'mention';
    chip.contentEditable = 'false';
    chip.dataset['id'] = member.id;
    chip.textContent = `@${member.name}`;
    this.insertNodeAtCursor(chip);
    this.insertNodeAtCursor(document.createTextNode('\u00a0'));
  }

  /** Who is mentioned: chips in the box, plus "@Full Name" typed by hand. */
  private mentionsIn(text: string): string[] {
    if (!this.isGroup) return [];
    const ids = new Set<string>();
    this.editor?.querySelectorAll<HTMLElement>('span.mention').forEach(s => s.dataset['id'] && ids.add(s.dataset['id']));
    this.members.forEach(u => { if (text.includes(`@${u.name}`)) ids.add(u.id); });
    ids.delete(this.me.id);
    return [...ids];
  }

  onInput() {
    if (!this.roomId) return;
    if (!this.typingSent) {
      this.chatService.sendTyping(this.roomId, this.me.name);
      this.typingSent = true;
    }
    clearTimeout(this.typingTimeout);
    this.typingTimeout = setTimeout(() => this.stopTyping(), 1500);
  }

  private stopTyping() {
    if (this.typingSent) this.chatService.sendStopTyping(this.roomId, this.me.name);
    this.typingSent = false;
  }

  onKeydown(ev: KeyboardEvent) {
    // Member suggestions: arrows move, Enter/Tab pick, Esc closes
    if (this.mentionOpen && !ev.isComposing) {
      const n = this.mentionMatches.length;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        this.mentionIndex = (this.mentionIndex + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n;
        return;
      }
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        ev.preventDefault();
        this.pickMention(this.mentionMatches[this.mentionIndex]);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeMention();
        return;
      }
    }
    if (ev.key !== 'Enter' || ev.isComposing) return;
    ev.preventDefault();
    // Enter sends, Shift+Enter adds a new line (like WhatsApp Web).
    if (ev.shiftKey) {
      this.insertNodeAtCursor(document.createTextNode('\n'));
      this.onEditorInput();
    } else {
      this.sendMessage();
    }
  }

  /** Pasted text goes in as plain text (no outside formatting); pasted files are handled by onPaste. */
  onEditorPaste(ev: ClipboardEvent) {
    if (ev.clipboardData?.files?.length) return;
    ev.preventDefault();
    const text = ev.clipboardData?.getData('text/plain') || '';
    if (!text) return;
    this.insertNodeAtCursor(document.createTextNode(text));
    this.onEditorInput();
  }

  saveRange() {
    const root = this.editor;
    const sel = window.getSelection();
    if (root && sel && sel.rangeCount && root.contains(sel.getRangeAt(0).startContainer)) {
      this.savedRange = sel.getRangeAt(0).cloneRange();
    }
  }

  /** Puts a node where the cursor is (or at the end) and moves the cursor after it. */
  private insertNodeAtCursor(node: Node) {
    const root = this.editor;
    if (!root) return;
    const r = this.savedRange && root.contains(this.savedRange.startContainer) ? this.savedRange : null;
    const range = r || document.createRange();
    if (!r) { range.selectNodeContents(root); range.collapse(false); }
    range.deleteContents();
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    this.savedRange = range.cloneRange();
  }

  /** The box as plain text: emoji pictures become their emoji characters again. */
  private readEditor(): string {
    const root = this.editor;
    if (!root) return '';
    const walk = (node: Node): string => {
      let out = '';
      node.childNodes.forEach((child, i) => {
        if (child.nodeType === Node.TEXT_NODE) out += (child as Text).data;
        else if (child instanceof HTMLImageElement) out += child.alt;
        else if (child instanceof HTMLBRElement) out += '\n';
        else if (child instanceof HTMLElement && child.classList.contains('mention')) out += child.textContent || '';
        else if (child instanceof HTMLElement) out += (i > 0 ? '\n' : '') + walk(child);
      });
      return out;
    };
    return walk(root).replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
  }

  /** Replaces emoji characters typed from the keyboard with Google pictures, keeping the cursor in place. */
  private emojify(root: HTMLElement) {
    const sel = window.getSelection();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const tn of nodes) {
      const text = tn.data;
      const matches = Array.from(text.matchAll(EMOJI_RE)).filter(m => !this.noPicture.has(m[0]));
      if (!matches.length) continue;
      const caret = sel && sel.anchorNode === tn ? sel.anchorOffset : -1;
      const frag = document.createDocumentFragment();
      let last = 0;
      let caretAt: { node: Node; offset: number } | null = null;
      const addText = (from: number, to: number) => {
        if (to <= from) return;
        const piece = document.createTextNode(text.slice(from, to));
        frag.append(piece);
        if (caret >= from && caret <= to) caretAt = { node: piece, offset: caret - from };
      };
      for (const m of matches) {
        const start = m.index!;
        addText(last, start);
        const img = this.emojiImg(m[0]);
        frag.append(img);
        last = start + m[0].length;
        if (caret === last) caretAt = { node: img, offset: -1 };
      }
      addText(last, text.length);
      tn.replaceWith(frag);
      if (caretAt && sel) {
        const { node, offset } = caretAt as { node: Node; offset: number };
        const range = document.createRange();
        if (offset < 0) range.setStartAfter(node); else range.setStart(node, offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }

  private emojiImg(emoji: string): HTMLImageElement {
    const img = document.createElement('img');
    img.className = 'in-emoji';
    img.src = this.emojiUrl(emoji);
    img.alt = emoji;
    img.draggable = false;
    return img;
  }

  /** Replaces the whole box with this text (emojis drawn as pictures), cursor at the end. */
  private setEditorText(text: string) {
    const root = this.editor;
    if (!root) return;
    root.textContent = text;
    this.emojify(root);
    if (this.threadParent) this.threadDraft = this.readEditor(); else this.newMessage = this.readEditor();
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    this.savedRange = range;
  }

  sendMessage() {
    const text = this.readEditor().trim();
    if (!text || !this.roomId) return;
    const mentions = this.mentionsIn(text);
    if (this.threadParent) {
      // Reply inside the thread: it does not show in the main chat
      this.chatService.sendText(this.me, text, this.roomId, this.contactId, undefined,
        { threadId: this.threadParent.id, mentions })
        .catch(() => this.flash('Reply not sent. Tap the red icon to retry.'));
    } else {
      this.chatService.sendText(this.me, text, this.roomId, this.contactId, this.replyTo, { mentions })
        .catch(() => this.flash('Message not sent. Tap the red icon to retry.'));
    }
    this.setEditorText('');
    this.closeMention();
    this.replyTo = undefined;
    this.showEmoji = false;
    clearTimeout(this.typingTimeout);
    this.stopTyping();
    this.editor?.focus();
    this.cdr.markForCheck();
  }

  @HostListener('document:paste', ['$event'])
  onPaste(ev: ClipboardEvent) {
    const file = Array.from(ev.clipboardData?.files || [])[0];
    if (file) {
      ev.preventDefault();
      this.prepareFile(file);
    }
  }

  // ---------- Emoji ----------

  toggleEmoji() {
    this.showEmoji = !this.showEmoji;
    this.showAttach = false;
    this.emojiSearchOn = false;
  }

  /** Puts the picked emoji (as a Google picture) where the cursor is. The picker keeps its own "Recents". */
  insertEmoji(emoji: string) {
    this.insertNodeAtCursor(this.emojiImg(emoji));
    this.newMessage = this.readEditor();
    this.onInput();
    this.cdr.markForCheck();
  }

  /** The panel's delete key: removes the last emoji or letter. */
  backspace() {
    const chars = graphemes(this.readEditor());
    chars.pop();
    this.setEditorText(chars.join(''));
    this.cdr.markForCheck();
  }

  emojiUrl(e: string): string {
    return EMOJI_CDN + Array.from(e).map(ch => ch.codePointAt(0)!.toString(16).padStart(4, '0')).join('-') + '.png';
  }

  /** Message text as safe HTML with each emoji drawn as a Google emoji picture. */
  richText(text: string, mentions?: string[]): string {
    const key = mentions?.length ? `${text}\u0000${mentions.join(',')}` : text;
    const cached = this.richCache.get(key);
    if (cached !== undefined) return cached;
    const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    // *bold* _italic_ ~strike~ and bullet lines
    let html = formatMarkup(esc(text));
    // @mentions in blue; a mention of me stands out more
    for (const id of mentions || []) {
      const name = this.members.find(u => u.id === id)?.name;
      if (!name) continue;
      const tag = esc(`@${name}`);
      html = html.split(tag).join(`<span class="mention-tag${id === this.me.id ? ' me' : ''}">${tag}</span>`);
    }
    html = html.replace(EMOJI_RE, e => `<img class="in-emoji" src="${this.emojiUrl(e)}" alt="${e}">`);
    this.richCache.set(key, html);
    return html;
  }

  // ---------- Threads ----------

  /** Opens the replies of a message in a side panel; replies don't go into the main chat. */
  async openThread(m?: ChatMessage) {
    this.selected = undefined;
    if (!m?.id || m.deleted || m.type === 'system') return;
    this.saveRange();
    this.threadParent = m;
    this.threadMessages = [];
    this.threadDraft = '';
    this.showEmoji = false;
    this.showAttach = false;
    this.closeMention();
    this.cdr.detectChanges();
    try {
      await this.chatService.openThread(m);
    } catch {
      this.flash('Could not load the replies');
    }
    // In a group, start the reply with @their name (like Slack / WhatsApp communities)
    const box = this.threadComposer?.nativeElement;
    if (!box) return;
    box.focus();
    const author = this.members.find(u => u.id === m.senderId);
    if (this.isGroup && author && author.id !== this.me.id && !box.textContent) {
      const range = document.createRange();
      range.selectNodeContents(box);
      range.collapse(false);
      this.savedRange = range;
      this.insertMention(author);
      this.threadDraft = this.readEditor();
    }
    this.cdr.markForCheck();
  }

  closeThread() {
    this.threadParent = undefined;
    this.threadMessages = [];
    this.threadDraft = '';
    this.closeMention();
    this.chatService.closeThread();
    this.savedRange = null;
    this.newMessage = this.readEditor();
    this.cdr.markForCheck();
  }

  private scrollThreadToBottom() {
    setTimeout(() => {
      const el = this.threadBody?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 30);
  }

  /** Short text for a message shown at the top of its thread. */
  previewOf(m: ChatMessage): string {
    return previewOf(m);
  }

  /** An emoji picture failed: try with/without the "-fe0f" marker once, then show the plain emoji. */
  private onEmojiImgError = (ev: Event) => {
    const img = ev.target as HTMLImageElement;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('in-emoji')) return;
    if (!img.dataset['retry']) {
      img.dataset['retry'] = '1';
      img.src = img.src.includes('-fe0f') ? img.src.replace('-fe0f', '') : img.src.replace(/\/([0-9a-f-]+)\.png$/, '/$1-fe0f.png');
      return;
    }
    if (img.alt) this.noPicture.add(img.alt);
    img.replaceWith(document.createTextNode(img.alt || ''));
  };

  // ---------- Attachments ----------

  toggleAttach() {
    this.showAttach = !this.showAttach;
    this.showEmoji = false;
  }

  pick(kind: 'doc' | 'media' | 'camera' | 'audio') {
    this.showAttach = false;
    const input = { doc: this.docInput, media: this.mediaInput, camera: this.cameraInput, audio: this.audioInput }[kind];
    input.nativeElement.value = '';
    input.nativeElement.click();
  }

  onFilePicked(ev: Event, forceDocument = false) {
    const files = Array.from((ev.target as HTMLInputElement).files || []);
    if (!files.length) return;
    if (files.length > 1 && !forceDocument) {
      // Several photos at once: send directly, one message each.
      files.forEach(f => this.sendFile(f, typeForFile(f)));
      return;
    }
    files.length === 1 ? this.prepareFile(files[0], forceDocument) : files.forEach(f => this.sendFile(f, 'file'));
  }

  /** Shows a preview with an optional caption before sending (WhatsApp does the same). */
  private prepareFile(file: File, forceDocument = false) {
    if (file.size > MAX_FILE_BYTES) {
      this.flash(`"${file.name}" is larger than 25 MB`);
      return;
    }
    if (this.pending) URL.revokeObjectURL(this.pending.previewUrl);
    this.pending = {
      blob: file,
      fileName: file.name || `pasted-${Date.now()}.png`,
      type: forceDocument ? 'file' : typeForFile(file),
      previewUrl: URL.createObjectURL(file)
    };
    const pending = this.pending;
    if (pending.type === 'file' && isPdf(pending.fileName, file.type)) {
      const key = pdfKey(pending.fileName, file.size);
      pdfPreview(key, file).then(p => {
        this.docInfo[key] = p; // the sent message reuses it
        pending.pdf = p;
        this.cdr.markForCheck();
      });
    }
    this.caption = '';
    this.showEmoji = false;
    this.cdr.markForCheck();
  }

  cancelPending() {
    if (this.pending) URL.revokeObjectURL(this.pending.previewUrl);
    this.pending = undefined;
  }

  sendPending() {
    if (!this.pending) return;
    const { blob, fileName, type, duration } = this.pending;
    URL.revokeObjectURL(this.pending.previewUrl);
    this.pending = undefined;
    this.chatService.sendAttachment(this.me, { blob, fileName, type, duration }, this.roomId, this.contactId,
      this.caption.trim(), this.replyTo).catch(() => this.flash('Upload failed. Tap the red icon to retry.'));
    this.replyTo = undefined;
    this.caption = '';
  }

  private sendFile(file: File, type: MessageType) {
    if (file.size > MAX_FILE_BYTES) {
      this.flash(`"${file.name}" is larger than 25 MB`);
      return;
    }
    this.chatService.sendAttachment(this.me, { blob: file, fileName: file.name, type }, this.roomId, this.contactId)
      .catch(() => this.flash('Upload failed. Tap the red icon to retry.'));
  }

  openViewer(m: ChatMessage) {
    this.viewerUrl = this.src(m);
  }

  // ---------- Voice notes: hold to record, slide left to cancel, slide up to lock ----------

  async onMicDown(ev: PointerEvent) {
    ev.preventDefault();
    if (this.recording) return;
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
    this.pointerStart = { x: ev.clientX, y: ev.clientY };
    this.slideX = 0;
    this.slideY = 0;
    await this.startRecording();
  }

  onMicMove(ev: PointerEvent) {
    if (!this.recording || this.recordLocked || !this.pointerStart) return;
    this.slideX = Math.min(0, ev.clientX - this.pointerStart.x);
    this.slideY = Math.min(0, ev.clientY - this.pointerStart.y);
    if (-this.slideX > CANCEL_DISTANCE) {
      this.stopRecording(true);
    } else if (-this.slideY > LOCK_DISTANCE) {
      this.recordLocked = true;
      this.slideX = 0;
      this.slideY = 0;
    }
    this.cdr.markForCheck();
  }

  onMicUp() {
    this.pointerStart = undefined;
    if (!this.recording || this.recordLocked) return;
    if (Date.now() - this.recordStart < 1000) {
      this.stopRecording(true);
      this.flash('Hold to record, release to send');
      return;
    }
    this.stopRecording(false);
  }

  private async startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      this.flash('Voice recording is not supported in this browser');
      return;
    }
    try {
      this.recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.flash('Microphone permission is needed to record voice messages');
      this.cdr.markForCheck();
      return;
    }
    // The finger may already be lifted while the permission prompt was open.
    if (!this.pointerStart) {
      this.recordStream.getTracks().forEach(t => t.stop());
      this.flash('Hold to record, release to send');
      return;
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']
      .find(t => MediaRecorder.isTypeSupported(t));
    this.recorder = new MediaRecorder(this.recordStream, mimeType ? { mimeType } : undefined);
    this.recordChunks = [];
    this.cancelRecording = false;
    this.recorder.ondataavailable = e => { if (e.data.size) this.recordChunks.push(e.data); };
    this.recorder.onstop = () => this.finishRecording();
    try {
      this.recorder.start(250);
    } catch (err) {
      console.error('Could not start recording', err);
      this.recordStream.getTracks().forEach(t => t.stop());
      this.recorder = undefined;
      this.flash('Could not start the microphone');
      return;
    }
    this.recordStart = Date.now();
    this.recordSeconds = 0;
    this.recordPaused = false;
    this.pausedTotal = 0;
    this.recording = true;
    this.recordLocked = false;
    this.showEmoji = false;
    this.showAttach = false;
    this.recordTimer = setInterval(() => {
      if (this.recordPaused) return;
      this.recordSeconds = (Date.now() - this.recordStart - this.pausedTotal) / 1000;
      this.cdr.markForCheck();
    }, 200);
    this.chatService.sendRecording(this.roomId, this.me.name, true);
    this.transcriptFinal = '';
    this.transcriptInterim = '';
    this.startTranscription();
    navigator.vibrate?.(30);
    this.cdr.markForCheck();
  }

  // ---------- Voice note transcription (the browser's speech recognition) ----------

  get liveTranscript(): string {
    return `${this.transcriptFinal}${this.transcriptInterim}`.trim();
  }

  /** Writes down what is said while recording. Chrome / Edge / Safari; others just record. */
  private startTranscription() {
    const w = window as any;
    const Speech = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Speech) { this.transcribing = false; return; }
    const rec = new Speech();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-IN';
    let ended!: () => void;
    this.transcriptDone = new Promise<void>(resolve => (ended = resolve));
    rec.onresult = (e: any) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const piece = e.results[i][0]?.transcript || '';
        if (e.results[i].isFinal) this.transcriptFinal += piece.trim() + ' ';
        else interim += piece;
      }
      this.transcriptInterim = interim;
      this.cdr.markForCheck();
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.transcribing = false;
    };
    rec.onend = () => {
      // Chrome stops after a silence: carry on while still recording
      if (this.recognition === rec && this.recording && !this.recordPaused) {
        try { rec.start(); return; } catch { /* fall through */ }
      }
      this.transcriptFinal += this.transcriptInterim ? this.transcriptInterim.trim() + ' ' : '';
      this.transcriptInterim = '';
      ended();
      this.cdr.markForCheck();
    };
    try {
      rec.start();
      this.recognition = rec;
      this.transcribing = true;
    } catch {
      this.transcribing = false;
      ended();
    }
  }

  /** Stops listening; the last words arrive a moment later (waits at most 1.5 s). */
  private stopTranscription() {
    const rec = this.recognition;
    this.recognition = undefined;
    if (!rec) return;
    const done = this.transcriptDone;
    this.transcriptDone = Promise.race([done, new Promise<void>(r => setTimeout(r, 1500))]);
    try { rec.stop(); } catch { /* already stopped */ }
  }

  /** Locked recording only: Pause / Resume like WhatsApp. */
  togglePauseRecording() {
    if (!this.recorder || !this.recordLocked) return;
    if (this.recordPaused) {
      this.recorder.resume();
      this.pausedTotal += Date.now() - this.pausedAt;
      this.recordPaused = false;
      if (this.transcribing) this.startTranscription();
      this.chatService.sendRecording(this.roomId, this.me.name, true);
    } else {
      this.recorder.pause();
      this.pausedAt = Date.now();
      this.recordPaused = true;
      this.stopTranscription();
      this.chatService.sendRecording(this.roomId, this.me.name, false);
    }
    this.cdr.markForCheck();
  }

  /** Stops recording; sends the voice note unless `cancel` is true. */
  stopRecording(cancel: boolean) {
    if (!this.recording) return;
    this.cancelRecording = cancel;
    if (this.recordPaused) this.pausedTotal += Date.now() - this.pausedAt;
    this.recordPaused = false;
    this.recording = false;
    this.recordLocked = false;
    this.slideX = 0;
    this.slideY = 0;
    clearInterval(this.recordTimer);
    this.stopTranscription();
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recordStream?.getTracks().forEach(t => t.stop());
    this.chatService.sendRecording(this.roomId, this.me.name, false);
    if (cancel) navigator.vibrate?.([20, 40, 20]);
    this.cdr.markForCheck();
  }

  private async finishRecording() {
    const duration = Math.max(1, Math.round((Date.now() - this.recordStart - this.pausedTotal) / 1000));
    if (this.cancelRecording || !this.recordChunks.length) return;
    const type = this.recorder?.mimeType || 'audio/webm';
    const blob = new Blob(this.recordChunks, { type });
    const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
    const fileName = `voice-${Date.now()}.${ext}`;
    await this.transcriptDone;
    const text = this.liveTranscript;
    if (!text) {
      // Nothing was written down (silence, or no speech recognition): send the voice note as before
      this.sendVoice({ blob, fileName, duration, url: '', text: '' }, 'voice');
      return;
    }
    // Let the sender choose: voice note, its text, or both
    this.voiceReview = { blob, fileName, duration, url: URL.createObjectURL(blob), text };
    this.cdr.markForCheck();
  }

  /** "Voice only", "Text only" or "Voice + text" from the review sheet. */
  sendVoice(review: VoiceReview | undefined, mode: 'voice' | 'text' | 'both') {
    if (!review) return;
    const text = review.text.trim();
    if (mode !== 'voice' && !text) { this.flash('The transcript is empty'); return; }
    if (mode === 'text') {
      this.chatService.sendText(this.me, text, this.roomId, this.contactId, this.replyTo,
        { mentions: this.members.filter(u => u.id !== this.me.id && text.includes(`@${u.name}`)).map(u => u.id) })
        .catch(() => this.flash('Message not sent. Tap the red icon to retry.'));
    } else {
      this.chatService.sendAttachment(this.me,
        { blob: review.blob, fileName: review.fileName, type: 'audio', duration: review.duration },
        this.roomId, this.contactId, '', this.replyTo, { transcript: mode === 'both' ? text : undefined }
      ).catch(() => this.flash('Voice message not sent. Tap the red icon to retry.'));
    }
    this.replyTo = undefined;
    this.closeVoiceReview();
  }

  closeVoiceReview() {
    if (this.voiceReview?.url) URL.revokeObjectURL(this.voiceReview.url);
    this.voiceReview = undefined;
    this.transcriptFinal = '';
    this.transcriptInterim = '';
    this.cdr.markForCheck();
  }

  // ---------- Message actions (long-press / right-click) ----------

  onBubblePointerDown(m: ChatMessage) {
    clearTimeout(this.longPressTimer);
    this.longPressTimer = setTimeout(() => this.select(m), 500);
  }

  cancelLongPress() {
    clearTimeout(this.longPressTimer);
  }

  select(m: ChatMessage, ev?: Event) {
    ev?.preventDefault();
    if (m.deleted || !m.id || m.type === 'system') return;
    this.selected = m;
    navigator.vibrate?.(20);
    this.cdr.markForCheck();
  }

  clearSelection() {
    this.selected = undefined;
  }

  reply() {
    if (!this.selected?.id) return;
    this.replyTo = {
      id: this.selected.id,
      sender: this.isMine(this.selected) ? 'You' : this.selected.sender,
      preview: previewOf(this.selected) || this.selected.text
    };
    this.selected = undefined;
    setTimeout(() => this.composer?.nativeElement.focus());
  }

  async copy() {
    const m = this.selected;
    this.selected = undefined;
    if (!m) return;
    try {
      await navigator.clipboard.writeText(m.text || m.fileName || '');
      this.flash('Message copied');
    } catch {
      this.flash('Could not copy');
    }
  }

  async deleteSelected() {
    const m = this.selected;
    this.selected = undefined;
    if (!m) return;
    if (!confirm('Delete this message for everyone?')) return;
    try {
      await this.chatService.deleteForEveryone(m, this.me.id);
    } catch {
      this.flash('Could not delete the message');
    }
  }

  retry(m: ChatMessage) {
    if (!m.localId) return;
    if (confirm('Message not sent. Try again?\n(Cancel removes it)')) {
      this.chatService.retry(m.localId);
    } else {
      this.chatService.discardLocal(m.localId);
    }
  }

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.showMenu || this.showInfo || this.showExport || this.showSchedule) {
      this.showMenu = this.showInfo = this.showExport = this.showSchedule = false;
      this.cdr.markForCheck();
      return;
    }
    if (this.mentionOpen) this.closeMention();
    else if (this.voiceReview) this.closeVoiceReview();
    else if (this.viewerUrl) this.viewerUrl = '';
    else if (this.threadParent && !this.selected) this.closeThread();
    else if (this.pending) this.cancelPending();
    else if (this.selected) this.selected = undefined;
    else if (this.recordLocked) this.stopRecording(true);
    else { this.showEmoji = false; this.showAttach = false; }
    this.cdr.markForCheck();
  }

  flash(text: string) {
    this.notice = text;
    clearTimeout(this.noticeTimeout);
    this.noticeTimeout = setTimeout(() => { this.notice = ''; this.cdr.markForCheck(); }, 2500);
    this.cdr.markForCheck();
  }
}
