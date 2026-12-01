import { synthesizeWarbleSamples, type EarChannel } from './earCalibration';

/**
 * Click-free Web Audio looping player for calibrated -18 dBFS warble cues.
 */
export class EarTonePlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  async playTone(options: {
    freqHz: number;
    attenuationDb: number;
    channel: EarChannel;
  }): Promise<void> {
    this.stopImmediate();
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const { left, right, sampleRateHz } = synthesizeWarbleSamples({
      freqHz: options.freqHz,
      attenuationDb: options.attenuationDb,
      channel: options.channel,
      sampleRateHz: ctx.sampleRate || 48000,
    });

    const buffer = ctx.createBuffer(2, left.length, sampleRateHz);
    buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(1, ctx.currentTime);

    source.connect(gain);
    gain.connect(ctx.destination);
    source.start();

    this.source = source;
    this.gainNode = gain;
  }

  stopImmediate() {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // Already stopped
      }
      this.source.disconnect();
      this.source = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
  }

  dispose() {
    this.stopImmediate();
    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      void closing.close();
    }
  }
}
