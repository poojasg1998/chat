import { Component, ChangeDetectorRef } from '@angular/core';
import { Router, NavigationEnd, Event } from '@angular/router';
import { filter, map, startWith } from 'rxjs/operators';
import { Observable } from 'rxjs';
import { addIcons } from 'ionicons';
import { 
  homeOutline, chatbubbles, mailOutline, lockClosedOutline, 
  personOutline, send, arrowBackOutline, menuOutline
} from 'ionicons/icons';
import { AuthService } from './services/auth.service';
import { ChatService, ScheduleReminder } from './services/chat.service';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  standalone: false,
})
export class AppComponent {
  showMenu$: Observable<boolean>;
  /** A "remind me" schedule came due: shown as a banner (and a system notification when allowed). */
  reminder?: ScheduleReminder;

  constructor(
    private router: Router,
    private auth: AuthService,
    private chat: ChatService,
    private cdr: ChangeDetectorRef,
  ) {
    // Connect for the signed-in user on every page, so reminders arrive anywhere in the app
    this.auth.currentUser$.subscribe(user => { if (user?.id) this.chat.register(user.id); });
    this.chat.reminder$.subscribe(r => this.showReminder(r));

    addIcons({
      homeOutline, chatbubbles, mailOutline, lockClosedOutline,
      personOutline, send, arrowBackOutline, menuOutline
    });

    this.showMenu$ = this.router.events.pipe(
      filter((event: Event) => event instanceof NavigationEnd),
      map((event: any) => {
        const url = event.urlAfterRedirects || event.url;
        return !url.includes('login') && !url.includes('signup') && !url.includes('chat-room');
      }),
      startWith(false) // Starts as false to hide layout before initial route resolves
    );
  }

  private showReminder(r: ScheduleReminder) {
    this.reminder = r;
    this.cdr.markForCheck();
    // System notification (phone / desktop) when the site is allowed to show them
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const n = new Notification(`⏰ ${r.title}`, {
          body: `Time to send to ${r.roomName || 'the chat'}. Tap to open it with the text ready.`,
          tag: `schedule-${r.scheduleId}`,
          requireInteraction: true,
        });
        n.onclick = () => { window.focus(); this.openReminder(); n.close(); };
      } catch { /* some phones only allow notifications from a service worker: the banner still shows */ }
    }
  }

  /** Opens the chat with the reminder's text typed in the message box. */
  openReminder() {
    const r = this.reminder;
    if (!r) return;
    this.reminder = undefined;
    this.chat.setDraft(r.roomId, r.text, r.html);
    const params = r.isGroup
      ? { group: r.roomId, name: r.roomName }
      : { id: r.contactId, name: r.roomName };
    this.router.navigate(['/chat-room'], { queryParams: params });
    this.cdr.markForCheck();
  }

  dismissReminder() {
    this.reminder = undefined;
    this.cdr.markForCheck();
  }
}
