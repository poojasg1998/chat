import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { SharedIonicModule } from '../../shared/shared-ionic.module';

import { ChatListPageRoutingModule } from './chat-list-routing.module';

import { ChatListPage } from './chat-list.page';
import { ChatScheduleComponent } from '../chat-room/chat-schedule.component';

@NgModule({
  imports: [CommonModule, FormsModule, SharedIonicModule, ChatListPageRoutingModule, ChatScheduleComponent],
  declarations: [ChatListPage],
})
export class ChatListPageModule {}
