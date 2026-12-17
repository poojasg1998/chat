import { Component, ChangeDetectorRef, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { ChatService } from '../../services/chat.service';
import { API_URL } from '../../services/api.config';
import { stripMarkup } from '../../services/chat-format';
import { ScheduleTarget } from '../chat-room/chat-schedule.component';

interface RoomSummary {
  roomId: string;
  contactId: string;
  contactName: string;
  lastMessage: string;
  lastFromMe: boolean;
  lastStatus: string | null;
  lastTimestamp: string | null;
  unreadCount: number;
  online: boolean;
  isGroup?: boolean;
  memberCount?: number;
  /** Unread replies inside threads (groups). */
  threadUnread?: number;
  /** Someone @mentioned me in an unread message. */
  mentioned?: boolean;
}

interface PickUser {
  id: string;
  name: string;
  avatar: string;
}

interface ChatContact extends RoomSummary {
  avatar: string;
  time: string;
}

@Component({
  selector: 'app-chat-list',
  templateUrl: './chat-list.page.html',
  styleUrls: ['./chat-list.page.scss'],
  standalone: false,
})
export class ChatListPage implements OnDestroy {
  contacts: ChatContact[] = [];
  search = '';
  loading = true;
  error = '';
  private subs: Subscription[] = [];

  // Scheduled messages for any chat
  showSchedules = false;

  get me() {
    const u = this.authService.currentUserValue;
    return { id: u?.id || '', name: u?.name || '' };
  }

  /** Every chat and group I can schedule a message to. */
  get scheduleTargets(): ScheduleTarget[] {
    return this.contacts.map(c => ({
      roomId: c.roomId, name: c.contactName, isGroup: !!c.isGroup,
      contactId: c.isGroup ? undefined : c.contactId, avatar: c.avatar
    }));
  }

  // "New group" sheet
  groupSheet = false;
  groupName = '';
  groupPicked = new Set<string>();
  groupSearch = '';
  groupUsers: PickUser[] = [];
  groupBusy = false;
  groupError = '';

  constructor(
    private authService: AuthService,
    private chatService: ChatService,
    private http: HttpClient,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) { }

  /** Where tapping a chat goes: a group opens by its id, a person by theirs. */
  roomParams(c: ChatContact) {
    return c.isGroup
      ? { group: c.roomId, name: c.contactName, avatar: c.avatar }
      : { id: c.contactId, name: c.contactName, avatar: c.avatar };
  }

  // ---------- New group ----------

  openGroupSheet() {
    const me = this.authService.currentUserValue;
    this.groupSheet = true;
    this.groupName = '';
    this.groupPicked.clear();
    this.groupSearch = '';
    this.groupError = '';
    this.http.get<{ id: string; name: string }[]>(`${API_URL}/users`).subscribe({
      next: users => {
        this.groupUsers = users
          .filter(u => u.id !== me?.id)
          .map(u => ({ ...u, avatar: this.avatarFor(u.name, false) }))
          .sort((a, b) => a.name.localeCompare(b.name));
        this.cdr.markForCheck();
      },
      error: () => { this.groupError = 'Could not load people. Is the backend running?'; this.cdr.markForCheck(); }
    });
  }

  get groupMatches(): PickUser[] {
    const q = this.groupSearch.trim().toLowerCase();
    return q ? this.groupUsers.filter(u => u.name.toLowerCase().includes(q)) : this.groupUsers;
  }

  get pickedUsers(): PickUser[] {
    return this.groupUsers.filter(u => this.groupPicked.has(u.id));
  }

  togglePick(id: string) {
    this.groupPicked.has(id) ? this.groupPicked.delete(id) : this.groupPicked.add(id);
  }

  async createGroup() {
    const me = this.authService.currentUserValue;
    const name = this.groupName.trim();
    if (!me?.id || !name || !this.groupPicked.size || this.groupBusy) return;
    this.groupBusy = true;
    this.groupError = '';
    try {
      const group = await this.chatService.createGroup(name, [...this.groupPicked], me.id);
      this.groupSheet = false;
      this.router.navigate(['/chat-room'], {
        queryParams: { group: group.id, name: group.name, avatar: this.avatarFor(group.name, true) }
      });
    } catch (err: any) {
      this.groupError = err?.error?.error || 'Could not create the group';
    } finally {
      this.groupBusy = false;
      this.cdr.markForCheck();
    }
  }

  private avatarFor(name: string, group: boolean) {
    // Groups get the navy colour so they stand apart from people
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'User')}&background=${group ? '0D2F42' : '0B7AB8'}&color=fff`;
  }

  get filtered(): ChatContact[] {
    const q = this.search.trim().toLowerCase();
    return q ? this.contacts.filter(c => c.contactName.toLowerCase().includes(q)) : this.contacts;
  }

  ionViewWillEnter() {
    const user = this.authService.currentUserValue;
    if (!user?.id) return;
    this.chatService.register(user.id);
    this.load();

    this.subs.push(
      this.chatService.chatUpdated$.subscribe(() => this.load()),
      this.chatService.presence$.subscribe(p => {
        const c = this.contacts.find(x => x.contactId === p.userId);
        if (c) { c.online = p.online; this.cdr.markForCheck(); }
      })
    );
  }

  ionViewWillLeave() {
    this.subs.forEach(s => s.unsubscribe());
    this.subs = [];
  }

  ngOnDestroy() {
    this.ionViewWillLeave();
  }

  private load() {
    const user = this.authService.currentUserValue;
    if (!user?.id) return;
    this.http.get<RoomSummary[]>(`${API_URL}/rooms/summary`, { params: { userId: user.id } }).subscribe({
      next: summaries => {
        this.contacts = summaries.map(s => ({
          ...s,
          lastMessage: stripMarkup(s.lastMessage || ''),
          avatar: this.avatarFor(s.contactName, !!s.isGroup),
          time: this.formatTime(s.lastTimestamp)
        }));
        this.loading = false;
        this.error = '';
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.error = 'Could not load chats. Is the backend running?';
        this.cdr.markForCheck();
      }
    });
  }

  /** WhatsApp style: time today, "Yesterday", weekday this week, else date. */
  private formatTime(iso: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = 24 * 60 * 60 * 1000;
    if (d.getTime() >= startOfToday) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.getTime() >= startOfToday - day) return 'Yesterday';
    if (d.getTime() >= startOfToday - 6 * day) return d.toLocaleDateString([], { weekday: 'long' });
    return d.toLocaleDateString();
  }

  trackById(_: number, c: ChatContact) {
    return c.contactId;
  }
}
