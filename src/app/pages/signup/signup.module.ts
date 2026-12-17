import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { SharedIonicModule } from '../../shared/shared-ionic.module';

import { SignupPageRoutingModule } from './signup-routing.module';

import { SignupPage } from './signup.page';

@NgModule({
  imports: [CommonModule, FormsModule, SharedIonicModule, SignupPageRoutingModule],
  declarations: [SignupPage],
})
export class SignupPageModule {}
