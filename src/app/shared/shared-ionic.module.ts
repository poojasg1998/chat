import { NgModule } from '@angular/core';
import { 
  IonApp, IonHeader, IonToolbar, IonTitle, IonContent, IonList, 
  IonMenuToggle, IonItem, IonIcon, IonLabel, IonFooter, IonButton, 
  IonInput, IonCard, IonCardHeader, IonCardTitle, IonCardContent, 
  IonGrid, IonRow, IonCol, IonBadge, IonAvatar, IonNote, 
  IonMenuButton, IonButtons, IonBackButton, IonMenu, 
  IonTabBar, IonTabButton, IonSearchbar,
  IonInfiniteScroll, IonInfiniteScrollContent
} from '@ionic/angular';

@NgModule({
  imports: [
    IonApp, IonHeader, IonToolbar, IonTitle, IonContent, IonList, 
    IonMenuToggle, IonItem, IonIcon, IonLabel, IonFooter, IonButton, 
    IonInput, IonCard, IonCardHeader, IonCardTitle, IonCardContent, 
    IonGrid, IonRow, IonCol, IonBadge, IonAvatar, IonNote, 
    IonMenuButton, IonButtons, IonBackButton, IonMenu,
    IonTabBar, IonTabButton, IonSearchbar, IonInfiniteScroll, IonInfiniteScrollContent
  ],
  exports: [
    IonApp, IonHeader, IonToolbar, IonTitle, IonContent, IonList, 
    IonMenuToggle, IonItem, IonIcon, IonLabel, IonFooter, IonButton, 
    IonInput, IonCard, IonCardHeader, IonCardTitle, IonCardContent, 
    IonGrid, IonRow, IonCol, IonBadge, IonAvatar, IonNote, 
    IonMenuButton, IonButtons, IonBackButton, IonMenu,
    IonTabBar, IonTabButton, IonSearchbar, IonInfiniteScroll, IonInfiniteScrollContent
  ]
})
export class SharedIonicModule {}
