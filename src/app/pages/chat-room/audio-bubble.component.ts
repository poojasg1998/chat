import {
  Component, ChangeDetectionStrategy, ChangeDetectorRef, ElementRef, Input, OnDestroy, ViewChild
} from '@angular/core';

/** WhatsApp style voice note player: play/pause, seek bar, time. Only one plays at a time. */
@Component({
  selector: 'app-audio-bubble',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="audio" [class.mine]="mine">
      <div class="mic-avatar" *ngIf="voice">
        <img [src]="avatar" alt="" />
        <ion-icon name="mic" class="mic-badge"></ion-icon>
      </div>
      <button type="button" class="play" (click)="toggle()" [attr.aria-label]="playing ? 'Pause' : 'Play'">
        <ion-icon [name]="playing ? 'pause' : 'play'"></ion-icon>
      </button>
      <div class="track">
        <input type="range" min="0" [max]="total || 0" step="0.05" [value]="current" [style.--p]="percent + '%'"
               (input)="seek($event)" aria-label="Seek" />
        <div class="meta">
          <span>{{ format(playing || current > 0 ? current : total) }}</span>
          <button type="button" class="speed" *ngIf="voice" (click)="cycleSpeed()">{{ speed }}×</button>
        </div>
      </div>
      <audio #player [src]="src" preload="metadata"
             (loadedmetadata)="onMeta()" (timeupdate)="onTime()" (ended)="onEnded()"
             (pause)="playing = false; cdr.markForCheck()" (play)="playing = true; cdr.markForCheck()"></audio>
    </div>
  `,
  styles: [`
    .audio { display: flex; align-items: center; gap: 6px; width: 250px; max-width: 100%; padding: 4px 2px 0; }
    .mic-avatar { position: relative; width: 44px; height: 44px; flex-shrink: 0; }
    .mic-avatar img { width: 44px; height: 44px; border-radius: 50%; object-fit: cover; }
    .mic-badge { position: absolute; bottom: -2px; right: -4px; font-size: 18px; color: var(--ion-color-primary); }
    .mine .mic-badge { color: #34b7f1; }
    .play { flex-shrink: 0; width: 36px; height: 36px; background: none; border: 0; padding: 0; cursor: pointer; color: #54656f; font-size: 28px; display: flex; align-items: center; justify-content: center; }
    .track { flex: 1; min-width: 0; display: flex; flex-direction: column; padding-top: 14px; }
    /* Thin WhatsApp-style track: played part in blue, rest grey, small round thumb */
    input[type=range] {
      -webkit-appearance: none; appearance: none; width: 100%; height: 4px; margin: 0; border-radius: 2px; cursor: pointer; outline: none;
      background: linear-gradient(to right, var(--ion-color-primary) var(--p, 0%), #cfd8dd var(--p, 0%));
    }
    .mine input[type=range] { background: linear-gradient(to right, var(--ion-color-primary) var(--p, 0%), #a9c9dc var(--p, 0%)); }
    input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 13px; height: 13px; border-radius: 50%; background: var(--ion-color-primary); border: 0; }
    input[type=range]::-moz-range-thumb { width: 13px; height: 13px; border-radius: 50%; background: var(--ion-color-primary); border: 0; }
    input[type=range]:focus-visible { box-shadow: 0 0 0 3px rgba(11, 122, 184, 0.25); }
    .meta { display: flex; justify-content: space-between; align-items: center; height: 18px; margin-top: 5px; font-size: 11px; color: #667781; }
    .speed { border: 0; border-radius: 10px; background: rgba(0,0,0,.08); font-size: 11px; padding: 1px 6px; cursor: pointer; color: #54656f; }
  `]
})
export class AudioBubbleComponent implements OnDestroy {
  private static active?: AudioBubbleComponent;

  @Input() src = '';
  @Input() duration?: number;
  @Input() mine = false;
  @Input() voice = true;
  @Input() avatar = '';
  @ViewChild('player', { static: true }) player!: ElementRef<HTMLAudioElement>;

  playing = false;
  current = 0;
  total = 0;
  speed = 1;

  constructor(public cdr: ChangeDetectorRef) { }

  ngOnInit() {
    this.total = this.duration || 0;
  }

  toggle() {
    const a = this.player.nativeElement;
    if (a.paused) {
      if (AudioBubbleComponent.active && AudioBubbleComponent.active !== this) {
        AudioBubbleComponent.active.player.nativeElement.pause();
      }
      AudioBubbleComponent.active = this;
      a.playbackRate = this.speed;
      a.play().catch(err => console.warn('Audio play failed', err));
    } else {
      a.pause();
    }
  }

  seek(ev: Event) {
    const value = Number((ev.target as HTMLInputElement).value);
    this.player.nativeElement.currentTime = value;
    this.current = value;
  }

  cycleSpeed() {
    this.speed = this.speed === 1 ? 1.5 : this.speed === 1.5 ? 2 : 1;
    this.player.nativeElement.playbackRate = this.speed;
  }

  onMeta() {
    const d = this.player.nativeElement.duration;
    // Recorded webm often reports Infinity; then keep the duration saved with the message.
    if (isFinite(d) && d > 0) this.total = d;
    this.cdr.markForCheck();
  }

  onTime() {
    this.current = this.player.nativeElement.currentTime;
    if (this.current > this.total) this.total = this.current;
    this.cdr.markForCheck();
  }

  onEnded() {
    this.playing = false;
    this.current = 0;
    this.cdr.markForCheck();
  }

  /** How much has been played, for the blue part of the track. */
  get percent(): number {
    return this.total ? Math.min(100, (this.current / this.total) * 100) : 0;
  }

  format(sec: number): string {
    const s = Math.max(0, Math.round(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  ngOnDestroy() {
    this.player?.nativeElement.pause();
    if (AudioBubbleComponent.active === this) AudioBubbleComponent.active = undefined;
  }
}
