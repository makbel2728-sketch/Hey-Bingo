import {
  AudioSegment,
  BINGO_VOICE_MESSAGES,
  getAudioSegmentForNumber,
} from './bingoAudioMap';

const AUDIO_URL = '/assets/aistudio/Enat_Bingo_bd2233da.mp3';

class SoundManager {
  public enabled: boolean = false;
  private ctx: AudioContext | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private loadingPromise: Promise<AudioBuffer | null> | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private fallbackAudio: HTMLAudioElement | null = null;
  private fallbackTimer: number | null = null;
  private playbackGeneration: number = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Call synchronously inside user gesture handlers (e.g., Enter Game, Sound toggle)
   * so browsers & Telegram WebViews allow immediate playback.
   */
  public unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && !this.audioBuffer && !this.loadingPromise) {
      void this.loadBuffer();
    }
  }

  private async loadBuffer(): Promise<AudioBuffer | null> {
    if (this.audioBuffer) return this.audioBuffer;
    if (this.loadingPromise) return this.loadingPromise;

    const ctx = this.ensureContext();
    if (!ctx) return null;

    this.loadingPromise = fetch(AUDIO_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((arr) => ctx.decodeAudioData(arr))
      .then((decoded) => {
        this.audioBuffer = decoded;
        return decoded;
      })
      .catch(() => {
        this.loadingPromise = null;
        return null;
      });

    return this.loadingPromise;
  }

  private stopActiveClip(): void {
    if (this.currentSource) {
      try {
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch {
        // ignore if already stopped
      }
      this.currentSource = null;
    }
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.fallbackAudio) {
      try {
        this.fallbackAudio.pause();
      } catch {
        // ignore
      }
    }
  }

  private playSegmentWithFallback(segment: AudioSegment, gen: number): void {
    if (typeof window === 'undefined') return;
    if (!this.enabled || gen !== this.playbackGeneration) return;

    if (!this.fallbackAudio) {
      this.fallbackAudio = new Audio(AUDIO_URL);
      this.fallbackAudio.preload = 'auto';
    }
    const audio = this.fallbackAudio;
    const durationMs = Math.max(200, (segment.end - segment.start + 0.04) * 1000);

    try {
      audio.pause();
      audio.currentTime = segment.start;
      audio.play().catch(() => {});
      this.fallbackTimer = window.setTimeout(() => {
        if (this.fallbackAudio) {
          this.fallbackAudio.pause();
        }
      }, durationMs);
    } catch {
      // ignore
    }
  }

  private async playSegment(segment: AudioSegment): Promise<void> {
    if (!this.enabled) return;
    const gen = ++this.playbackGeneration;
    this.stopActiveClip();

    const ctx = this.ensureContext();
    if (!ctx) return;

    const buffer = this.audioBuffer ?? (await this.loadBuffer());

    // Bail if muted, stopped, or superseded while loading
    if (!this.enabled || gen !== this.playbackGeneration) {
      return;
    }

    if (!buffer) {
      this.playSegmentWithFallback(segment, gen);
      return;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // ignore
      }
    }

    if (!this.enabled || gen !== this.playbackGeneration) {
      return;
    }

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      const duration = Math.max(0.1, segment.end - segment.start + 0.03);

      // Gentle 15ms fade-out at end of slice to avoid clicks
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(1.0, now);
      gain.gain.setValueAtTime(1.0, now + Math.max(0.05, duration - 0.02));
      gain.gain.linearRampToValueAtTime(0.0, now + duration);

      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () => {
        if (this.currentSource === source) {
          this.currentSource = null;
        }
      };

      this.currentSource = source;
      source.start(now, segment.start, duration);
    } catch {
      this.playSegmentWithFallback(segment, gen);
    }
  }

  /** Subtle short UI click using Web Audio oscillator — never plays the bingo caller MP3. */
  playClick(): void {
    if (!this.enabled) return;
    try {
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(640, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(860, ctx.currentTime + 0.035);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.04);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.04);
    } catch {
      // ignore
    }
  }

  /** Plays the exact Amharic voice call for bingo number 1..75. */
  playNumberCall(num: number): void {
    if (!this.enabled) return;
    const segment = getAudioSegmentForNumber(num);
    if (!segment) return;
    void this.playSegment(segment);
  }

  /** Plays the "Good Bingo!" Amharic/English winner announcement. */
  playWin(): void {
    if (!this.enabled) return;
    void this.playSegment(BINGO_VOICE_MESSAGES.goodBingo);
  }

  /** Stops all active and pending audio immediately. */
  stop(): void {
    this.playbackGeneration++;
    this.stopActiveClip();
  }
}

export const soundManager = new SoundManager();
