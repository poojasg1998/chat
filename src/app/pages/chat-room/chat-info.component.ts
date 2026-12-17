import { Component, ChangeDetectionStrategy, ChangeDetectorRef, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { ChatService, GroupMember } from '../../services/chat.service';

/** Group info: name, who made it, and every member (online first). For a one-to-one chat: the contact. */
@Component({
  selector: 'app-chat-info',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./panels.scss', './chat-info.component.scss'],
  template: `
    <section class="panel" role="dialog" [attr.aria-label]="isGroup ? 'Group info' : 'Contact info'" (click)="$event.stopPropagation()">
      <header class="p-head">
        <button type="button" class="p-icon" (click)="closed.emit()" aria-label="Close"><ion-icon name="close"></ion-icon></button>
        <div class="p-title">{{ isGroup ? 'Group info' : 'Contact info' }}</div>
      </header>

      <div class="p-body">
        <div class="hero">
          <img [src]="avatar" alt="" />
          <h2>{{ name }}</h2>
          <p *ngIf="isGroup">Group · {{ members.length }} members</p>
          <p *ngIf="!isGroup">{{ online[contactId] ? 'online' : 'SITE CRM contact' }}</p>
        </div>

        <div class="created" *ngIf="isGroup && createdAt">
          Created by {{ creatorName }} on {{ createdAt | date:'d MMM y, h:mm a' }}
        </div>

        <ng-container *ngIf="isGroup">
          <div class="p-section">{{ members.length }} members</div>
          <input class="search" type="search" [(ngModel)]="search" placeholder="Search members" aria-label="Search members" *ngIf="members.length > 6" />
          <div class="member" *ngFor="let u of shown">
            <span class="m-av"><img [src]="avatarOf(u.name)" alt="" /><i class="dot" *ngIf="online[u.id]"></i></span>
            <span class="m-text">
              <b>{{ u.id === meId ? 'You' : u.name }}</b>
              <small>{{ online[u.id] ? 'online' : 'offline' }}</small>
            </span>
            <span class="admin" *ngIf="u.id === createdBy">Group admin</span>
          </div>
        </ng-container>
      </div>
    </section>
  `,
})
export class ChatInfoComponent implements OnInit {
  @Input() isGroup = false;
  @Input() name = '';
  @Input() avatar = '';
  @Input() members: GroupMember[] = [];
  @Input() meId = '';
  @Input() contactId = '';
  @Input() createdBy = '';
  @Input() createdAt = '';
  @Output() closed = new EventEmitter<void>();

  online: Record<string, boolean> = {};
  search = '';

  constructor(private chat: ChatService, private cdr: ChangeDetectorRef) { }

  ngOnInit() {
    const ids = this.isGroup ? this.members.map(m => m.id) : [this.contactId];
    ids.filter(Boolean).forEach(async id => {
      this.online[id] = id === this.meId || await this.chat.isOnline(id);
      this.cdr.markForCheck();
    });
  }

  get creatorName(): string {
    if (this.createdBy === this.meId) return 'you';
    return this.members.find(m => m.id === this.createdBy)?.name || 'someone';
  }

  /** You first, then online people, then A–Z. */
  get shown(): GroupMember[] {
    const q = this.search.trim().toLowerCase();
    return this.members
      .filter(m => !q || m.name.toLowerCase().includes(q))
      .sort((a, b) => (a.id === this.meId ? -1 : b.id === this.meId ? 1 : 0)
        || Number(!!this.online[b.id]) - Number(!!this.online[a.id])
        || a.name.localeCompare(b.name));
  }

  avatarOf(name: string): string {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'User')}&background=0B7AB8&color=fff`;
  }
}
