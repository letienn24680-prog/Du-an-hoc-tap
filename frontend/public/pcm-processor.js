// AudioWorkletProcessor: downsamples microphone Float32 frames to 16kHz 16-bit PCM
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._targetRate = 16000;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channel = input[0];
    const ratio = sampleRate / this._targetRate;

    // Compute RMS energy for visualizer / barge-in detection
    let sumSq = 0;
    for (let i = 0; i < channel.length; i += 1) {
      sumSq += channel[i] * channel[i];
    }
    const rms = Math.sqrt(sumSq / channel.length);

    // Linear-step downsample to 16kHz
    for (let idx = 0; idx < channel.length; idx += ratio) {
      const sample = Math.max(-1, Math.min(1, channel[Math.floor(idx)]));
      this._buffer.push(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
    }

    if (this._buffer.length >= 1600) {
      const pcm = new Int16Array(this._buffer.splice(0, 1600));
      this.port.postMessage({ pcmBuffer: pcm.buffer, rms }, [pcm.buffer]);
    } else {
      this.port.postMessage({ rms });
    }
    return true;
  }
}

registerProcessor('pcm-16k-processor', Pcm16kProcessor);
