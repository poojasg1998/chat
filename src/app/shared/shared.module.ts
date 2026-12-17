import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SharedIonicModule } from './shared-ionic.module';

import { HeaderComponent } from '../component/header/header.component';
import { FooterComponent } from '../component/footer/footer.component';
import { MenuComponent } from '../component/menu/menu.component';

import { RouterModule } from '@angular/router';

@NgModule({
  declarations: [HeaderComponent, FooterComponent, MenuComponent],
  imports: [CommonModule, RouterModule, SharedIonicModule],
  exports: [HeaderComponent, FooterComponent, MenuComponent, SharedIonicModule],
})
export class SharedModule {}
