import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { io, Socket } from 'socket.io-client';
import { BehaviorSubject, Observable, Subject, firstValueFrom } from 'rxjs';
import { API_URL, SOCKET_URL } from './api.config';

export type MessageType = 'text' | 'image' | 'video' | 'audio' | 'file' | 'system';
export type MessageStatus = 'sending' | 'sent' | 'read' | 'failed';

export interface ReplyRef {
  id: string;
  sender: string;
  preview: string;
}

export interface ChatMessage {
  id?: string;
  /** Temporary id for a message that is still uploading/saving. */
  localId?: string;
  roomId: string;
  sender: string;
  senderId?: string;
  type?: MessageType;
  text: string;
  fileUrl?: string;
  /** Object URL used to show a local preview while the upload runs. */
  localUrl?: string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
  duration?: number;
  replyTo?: ReplyRef;
  /** Voice note: what was said (speech-to-text while recording). */
  transcript?: string;
  /** Formatted (WordPad-style) version of the text, as safe HTML. text holds the plain version. */
  html?: string;
  /** Set on a thread reply: the id of the message it belongs to. */
  threadId?: string;
  /** Main chat only: number of thread replies, time of the last one, and who replied. */
  threadCount?: number;
  threadLast?: string;
  threadUsers?: string[];
  /** Posted by the scheduler. */
  scheduled?: boolean;
  /** User ids @mentioned in the text. */
  mentions?: string[];
  status?: MessageStatus;
  deleted?: boolean;
  timestamp?: string;
}

export interface GroupMember {
  id: string;
  name: string;
}

export interface ChatGroup {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  members: GroupMember[];
}

export type ScheduleMode = 'auto' | 'remind';

/** A message that goes out (or reminds you) at a set time on chosen days. */
export interface ChatSchedule {
  id?: string;
  roomId: string;
  roomName?: string;
  contactId?: string;
  createdBy: string;
  title?: string;
  text: string;
  /** Formatted version of text (safe HTML), from the WordPad-style editor. */
  html?: string;
  /** "HH:mm" in timeZone */
  time: string;
  /** 0 = Sunday … 6 = Saturday */
  days: number[];
  timeZone: string;
  mode: ScheduleMode;
  active: boolean;
  lastRunDate?: string;
}

/** "It's time to send your report" — from a "remind" schedule. */
export interface ScheduleReminder {
  scheduleId: string;
  roomId: string;
  roomName?: string;
  contactId?: string;
  isGroup: boolean;
  title: string;
  text: string;
  html?: string;
}

/** Extra details for a message: thread, @mentions, voice note transcript. */
export interface SendOptions {
  threadId?: string;
  mentions?: string[];
  transcript?: string;
  /** Formatted version of a text message (safe HTML). */
  html?: string;
}

/** Text waiting to be sent in a chat (from a "remind me" schedule). */
export interface ChatDraft {
  text: string;
  html?: string;
}

export interface Attachment {
  blob: Blob;
  fileName: string;
  type: MessageType;
  duration?: number;
}

export interface ActivityEvent {
  roomId: string;
  sender: string;
  kind: 'typing' | 'recording';
  active: boolean;
}

interface UploadResult {
  fileUrl: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

interface MessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
}

export function previewOf(m: ChatMessage): string {
  if (m.deleted) return '🚫 This message was deleted';
  switch (m.type) {
    case 'image': return '📷 Photo';
    case 'video': return '🎥 Video';
    case 'audio': return '🎤 Voice message';
    case 'file': return `📄 ${m.fileName || 'Document'}`;
    default: return m.text;
  }
}

export function typeForFile(file: File): MessageType {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  return 'file';
}

@Injectable({ providedIn: 'root' })
export class ChatService {
  private socket: Socket;
  private messagesUrl = `${API_URL}/messages`;

  private messagesSubject = new BehaviorSubject<ChatMessage[]>([]);
  public messages$: Observable<ChatMessage[]> = this.messagesSubject.asObservable();

  private activitySubject = new Subject<ActivityEvent>();
  public activity$ = this.activitySubject.asObservable();

  /** Fires when any chat of the logged-in user changes (for the chat list). */
  private chatUpdatedSubject = new Subject<string>();
  public chatUpdated$ = this.chatUpdatedSubject.asObservable();

  private presenceSubject = new Subject<{ userId: string; online: boolean; lastSeen?: string }>();
  public presence$ = this.presenceSubject.asObservable();

  /** The open thread: its parent message and its replies. */
  private threadSubject = new BehaviorSubject<ChatMessage[]>([]);
  public thread$ = this.threadSubject.asObservable();
  private openThreadId = '';

  /** Reminders from "remind me" schedules (shown as a notification / banner anywhere in the app). */
  private reminderSubject = new Subject<ScheduleReminder>();
  public reminder$ = this.reminderSubject.asObservable();
  /** Text to put in a chat's message box when it opens (from a reminder). */
  private drafts = new Map<string, ChatDraft>();
  /** Fires with a roomId when a draft is waiting for that chat. */
  private draftReadySubject = new Subject<string>();
  public draftReady$ = this.draftReadySubject.asObservable();

  private currentRoomId = '';
  private registeredUserId = '';
  public hasMore = false;
  /** How to re-send each failed message, by its localId. */
  private retries = new Map<string, () => Promise<unknown>>();

  constructor(private http: HttpClient) {
    this.socket = io(SOCKET_URL);

    // Re-register after a reconnect so notifications keep working.
    this.socket.on('connect', () => {
      if (this.registeredUserId) this.socket.emit('register', this.registeredUserId);
      if (this.currentRoomId) this.socket.emit('joinRoom', this.currentRoomId);
    });

    this.socket.on('newMessage', (message: ChatMessage) => {
      if (message.roomId !== this.currentRoomId) return;
      if (message.threadId) {
        this.countThreadReply(message);
        if (message.threadId === this.openThreadId && !this.threadSubject.value.some(m => m.id === message.id)) {
          this.threadSubject.next([...this.threadSubject.value, message]);
        }
        return;
      }
      const list = this.messagesSubject.value;
      if (list.some(m => m.id === message.id)) return;
      this.messagesSubject.next([...list, message]);
    });

    this.socket.on('messagesRead', ({ roomId, ids }: { roomId: string; ids: string[] }) => {
      if (roomId !== this.currentRoomId) return;
      const set = new Set(ids);
      const mark = (list: ChatMessage[]) => list.map(m => (m.id && set.has(m.id) ? { ...m, status: 'read' as const } : m));
      this.messagesSubject.next(mark(this.messagesSubject.value));
      this.threadSubject.next(mark(this.threadSubject.value));
    });

    this.socket.on('messageDeleted', ({ roomId, id }: { roomId: string; id: string }) => {
      if (roomId === this.currentRoomId) this.applyDeleted(id);
      this.chatUpdatedSubject.next(roomId);
    });

    this.socket.on('userTyping', ({ roomId, sender }: { roomId: string; sender: string }) =>
      this.activitySubject.next({ roomId, sender, kind: 'typing', active: true }));
    this.socket.on('userStoppedTyping', ({ roomId, sender }: { roomId: string; sender: string }) =>
      this.activitySubject.next({ roomId, sender, kind: 'typing', active: false }));
    this.socket.on('userRecording', ({ roomId, sender, active }: { roomId: string; sender: string; active: boolean }) =>
      this.activitySubject.next({ roomId, sender, kind: 'recording', active }));

    this.socket.on('chatUpdated', ({ roomId }: { roomId: string }) => this.chatUpdatedSubject.next(roomId));
    this.socket.on('presence', (p: { userId: string; online: boolean; lastSeen?: string }) => this.presenceSubject.next(p));
    this.socket.on('scheduleReminder', (r: ScheduleReminder) => this.reminderSubject.next(r));
  }

  /** Call once after login so this device gets updates for all of the user's chats. */
  register(userId: string) {
    if (!userId || this.registeredUserId === userId) return;
    this.registeredUserId = userId;
    this.socket.emit('register', userId);
  }

  isOnline(userId: string): Promise<boolean> {
    return new Promise(resolve => this.socket.emit('isOnline', userId, (online: boolean) => resolve(online)));
  }

  /** Opens a room: leaves the previous one and loads its latest page of messages. */
  async joinRoom(roomId: string): Promise<void> {
    if (this.currentRoomId && this.currentRoomId !== roomId) {
      this.socket.emit('leaveRoom', this.currentRoomId);
    }
    this.currentRoomId = roomId;
    this.messagesSubject.next([]);
    this.socket.emit('joinRoom', roomId);
    const page = await this.fetchPage(roomId);
    if (this.currentRoomId !== roomId) return;
    this.hasMore = page.hasMore;
    this.messagesSubject.next(page.messages);
  }

  leaveRoom() {
    if (this.currentRoomId) this.socket.emit('leaveRoom', this.currentRoomId);
    this.currentRoomId = '';
    this.messagesSubject.next([]);
    this.closeThread();
  }

  // ---------- Groups ----------

  createGroup(name: string, memberIds: string[], createdBy: string): Promise<ChatGroup> {
    return firstValueFrom(this.http.post<ChatGroup>(`${API_URL}/groups`, { name, memberIds, createdBy }));
  }

  getGroup(id: string, userId: string): Promise<ChatGroup> {
    return firstValueFrom(this.http.get<ChatGroup>(`${API_URL}/groups/${id}`, { params: { userId } }));
  }

  // ---------- Export ----------

  /** Messages between two times (oldest first), plus thread replies, for the PDF. */
  exportMessages(roomId: string, userId: string, from: Date, to: Date, threads: boolean) {
    return firstValueFrom(this.http.get<{ messages: ChatMessage[]; replies: ChatMessage[] }>(`${this.messagesUrl}/export`, {
      params: { roomId, userId, from: from.toISOString(), to: to.toISOString(), threads: threads ? '1' : '0' }
    }));
  }

  // ---------- Scheduled messages ----------

  /** Schedules of one chat, or (roomId empty) every schedule I made. */
  listSchedules(roomId: string, userId: string) {
    const params: Record<string, string> = roomId ? { roomId, userId } : { userId };
    return firstValueFrom(this.http.get<ChatSchedule[]>(`${API_URL}/schedules`, { params }));
  }

  createSchedule(s: ChatSchedule) {
    return firstValueFrom(this.http.post<ChatSchedule>(`${API_URL}/schedules`, s));
  }

  updateSchedule(id: string, userId: string, changes: Partial<ChatSchedule>) {
    return firstValueFrom(this.http.patch<ChatSchedule>(`${API_URL}/schedules/${id}`, changes, { params: { userId } }));
  }

  deleteSchedule(id: string, userId: string) {
    return firstValueFrom(this.http.delete(`${API_URL}/schedules/${id}`, { params: { userId } }));
  }

  setDraft(roomId: string, text: string, html?: string) {
    this.drafts.set(roomId, { text, html });
    this.draftReadySubject.next(roomId);
  }

  /** The waiting draft for this chat, once. */
  takeDraft(roomId: string): ChatDraft | undefined {
    const d = this.drafts.get(roomId);
    this.drafts.delete(roomId);
    return d;
  }

  // ---------- Threads (replies that stay out of the main chat) ----------

  /** Opens a message's thread and loads its replies. */
  async openThread(parent: ChatMessage): Promise<void> {
    if (!parent.id) return;
    this.openThreadId = parent.id;
    this.threadSubject.next([]);
    const page = await firstValueFrom(this.http.get<MessagePage>(this.messagesUrl, {
      params: { roomId: parent.roomId, threadId: parent.id }
    }));
    if (this.openThreadId !== parent.id) return;
    this.threadSubject.next(page.messages);
  }

  closeThread() {
    this.openThreadId = '';
    this.threadSubject.next([]);
  }

  /** Updates "N replies" under the parent message in the main chat. */
  private countThreadReply(reply: ChatMessage) {
    this.messagesSubject.next(this.messagesSubject.value.map(m => {
      if (m.id !== reply.threadId) return m;
      const users = [...(m.threadUsers || []).filter(n => n !== reply.sender), reply.sender].slice(-3);
      return { ...m, threadCount: (m.threadCount || 0) + 1, threadLast: reply.timestamp, threadUsers: users };
    }));
  }

  /** The list a message is shown in: its thread, or the main chat. */
  private listFor(threadId?: string): BehaviorSubject<ChatMessage[]> {
    return threadId ? this.threadSubject : this.messagesSubject;
  }

  /** Loads the page before the oldest loaded message. Returns how many were added. */
  async loadOlder(): Promise<number> {
    const list = this.messagesSubject.value;
    const oldest = list.find(m => m.timestamp)?.timestamp;
    if (!this.currentRoomId || !oldest || !this.hasMore) return 0;
    const roomId = this.currentRoomId;
    const page = await this.fetchPage(roomId, oldest);
    if (this.currentRoomId !== roomId) return 0;
    this.hasMore = page.hasMore;
    const known = new Set(list.map(m => m.id));
    const older = page.messages.filter(m => !known.has(m.id));
    this.messagesSubject.next([...older, ...this.messagesSubject.value]);
    return older.length;
  }

  private fetchPage(roomId: string, before?: string): Promise<MessagePage> {
    const params: Record<string, string> = { roomId, limit: '30' };
    if (before) params['before'] = before;
    return firstValueFrom(this.http.get<MessagePage>(this.messagesUrl, { params }));
  }

  sendText(sender: { id: string; name: string }, text: string, roomId: string, recipientId: string, replyTo?: ReplyRef,
    opts: SendOptions = {}) {
    return this.send({ roomId, sender: sender.name, senderId: sender.id, type: 'text', text, replyTo, ...this.clean(opts) }, recipientId);
  }

  private clean(opts: SendOptions): SendOptions {
    const out: SendOptions = {};
    if (opts.threadId) out.threadId = opts.threadId;
    if (opts.mentions?.length) out.mentions = opts.mentions;
    if (opts.transcript?.trim()) out.transcript = opts.transcript.trim();
    if (opts.html?.trim()) out.html = opts.html;
    return out;
  }

  /** Uploads a file / photo / voice note and sends it as a message. Shows it right away while uploading. */
  async sendAttachment(sender: { id: string; name: string }, att: Attachment, roomId: string, recipientId: string,
    caption = '', replyTo?: ReplyRef, opts: SendOptions = {}) {
    const extra = this.clean(opts);
    const list = this.listFor(extra.threadId);
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const pending: ChatMessage = {
      localId, roomId, sender: sender.name, senderId: sender.id, type: att.type, text: caption,
      localUrl: URL.createObjectURL(att.blob), fileName: att.fileName, fileSize: att.blob.size,
      mimeType: att.blob.type, duration: att.duration, replyTo, status: 'sending',
      timestamp: new Date().toISOString(), ...extra
    };
    list.next([...list.value, pending]);

    try {
      const up = await firstValueFrom(this.http.post<UploadResult>(`${API_URL}/upload`, att.blob, {
        headers: {
          'Content-Type': att.blob.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(att.fileName)
        }
      }));
      await this.send({
        roomId, sender: sender.name, senderId: sender.id, type: att.type, text: caption,
        fileUrl: up.fileUrl, fileName: att.fileName, fileSize: up.fileSize, mimeType: up.mimeType,
        duration: att.duration, replyTo, ...extra
      }, recipientId, localId);
    } catch (err) {
      console.error('Upload failed', err);
      this.patchLocal(localId, { status: 'failed' });
      this.retries.set(localId, () => this.sendAttachment(sender, att, roomId, recipientId, caption, replyTo, opts));
      throw err;
    }
  }

  private async send(draft: ChatMessage, recipientId: string, localId?: string) {
    const isAttachment = !!localId;
    const list = this.listFor(draft.threadId);
    if (!localId) {
      localId = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      list.next([...list.value, { ...draft, localId, status: 'sending', timestamp: new Date().toISOString() }]);
    }
    try {
      const saved = await firstValueFrom(this.http.post<ChatMessage>(this.messagesUrl, draft));
      // Keep the local preview so the image does not flash while the uploaded copy loads.
      const local = list.value.find(m => m.localId === localId);
      list.next(list.value.map(m => m.localId === localId ? { ...saved, localUrl: local?.localUrl } : m));
      if (saved.threadId) this.countThreadReply(saved);
      this.socket.emit('sendMessage', { roomId: draft.roomId, message: saved, recipientId });
      return saved;
    } catch (err) {
      this.patchLocal(localId, { status: 'failed' });
      if (!isAttachment) this.retries.set(localId, () => this.send(draft, recipientId));
      throw err;
    }
  }

  /** Re-sends a failed message (text or upload). */
  retry(localId: string) {
    const again = this.retries.get(localId);
    this.discardLocal(localId);
    if (again) again().catch(() => { /* shown as failed again */ });
  }

  private patchLocal(localId: string, patch: Partial<ChatMessage>) {
    for (const list of [this.messagesSubject, this.threadSubject]) {
      list.next(list.value.map(m => (m.localId === localId ? { ...m, ...patch } : m)));
    }
  }

  /** Removes a failed message from the screen (it was never saved). */
  discardLocal(localId: string) {
    this.retries.delete(localId);
    for (const list of [this.messagesSubject, this.threadSubject]) {
      list.next(list.value.filter(m => m.localId !== localId));
    }
  }

  async deleteForEveryone(message: ChatMessage, userId: string) {
    if (!message.id) return;
    await firstValueFrom(this.http.delete(`${this.messagesUrl}/${message.id}`, { params: { userId } }));
    this.applyDeleted(message.id);
    this.socket.emit('deleteMessage', { roomId: message.roomId, id: message.id });
  }

  private applyDeleted(id: string) {
    for (const list of [this.messagesSubject, this.threadSubject]) {
      list.next(list.value.map(m =>
        m.id === id ? { ...m, deleted: true, text: '', transcript: undefined, fileUrl: undefined, localUrl: undefined } : m));
    }
  }

  markRoomAsRead(roomId: string, userId: string) {
    if (roomId && userId) this.socket.emit('markRead', { roomId, userId });
  }

  sendTyping(roomId: string, sender: string) {
    this.socket.emit('typing', { roomId, sender });
  }

  sendStopTyping(roomId: string, sender: string) {
    this.socket.emit('stopTyping', { roomId, sender });
  }

  sendRecording(roomId: string, sender: string, active: boolean) {
    this.socket.emit('recording', { roomId, sender, active });
  }
}
