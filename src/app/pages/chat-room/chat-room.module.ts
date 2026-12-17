import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PickerComponent } from '@ctrl/ngx-emoji-mart';

import { SharedIonicModule } from '../../shared/shared-ionic.module';

import { ChatRoomPageRoutingModule } from './chat-room-routing.module';

import { ChatRoomPage } from './chat-room.page';
import { AudioBubbleComponent } from './audio-bubble.component';
import { ChatInfoComponent } from './chat-info.component';
import { ChatExportComponent } from './chat-export.component';
import { ChatScheduleComponent } from './chat-schedule.component';

@NgModule({
  imports: [CommonModule, FormsModule, SharedIonicModule, ChatRoomPageRoutingModule, PickerComponent, ChatScheduleComponent],
  declarations: [ChatRoomPage, AudioBubbleComponent, ChatInfoComponent, ChatExportComponent],
})
export class ChatRoomPageModule {}
