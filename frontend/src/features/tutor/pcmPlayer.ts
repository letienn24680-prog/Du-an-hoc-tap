/**
 * 24kHz 16-bit PCM Queue Player with AnalyserNode & instant Barge-in stopAll().
 */
export class PcmAudioPlayer {
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private nextPlayTime = 0;
  private freqData: Uint8Array<ArrayBuffer>;
  private onPlaybackStateChange?: (isPlaying: boolean) => void;

  constructor(ctx: AudioContext, onPlaybackStateChange?: (isPlaying: boolean) => void) {
    this.ctx = ctx;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.connect(ctx.destination);
    this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    this.onPlaybackStateChange = onPlaybackStateChange;
  }

  enqueueBase64Pcm24k(base64Pcm: string): void {
    const binary = window.atob(base64Pcm);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    if (int16.length === 0) return;

    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i += 1) {
      float32[i] = int16[i] / 32768;
    }

    const audioBuffer = this.ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const source = this.ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);

    const now = this.ctx.currentTime;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + 0.02;
    }
    const startAt = this.nextPlayTime;
    this.nextPlayTime += audioBuffer.duration;

    this.activeSources.add(source);
    this.onPlaybackStateChange?.(true);

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this.onPlaybackStateChange?.(false);
      }
    };

    source.start(startAt);
  }

  /**
   * Immediately cancel all queued/playing AudioBufferSourceNodes and reset schedule clock.
   */
  stopAll(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.onPlaybackStateChange?.(false);
  }

  getNormalizedLevel(): number {
    if (this.activeSources.size === 0) return 0;
    this.analyser.getByteFrequencyData(this.freqData);
    let sum = 0;
    for (let i = 0; i < this.freqData.length; i += 1) {
      sum += this.freqData[i];
    }
    return Math.min(1, sum / (this.freqData.length * 140));
  }

  get isPlaying(): boolean {
    return this.activeSources.size > 0;
  }
}
