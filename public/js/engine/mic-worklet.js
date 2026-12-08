// AudioWorklet: acumula as amostras do microfone e envia uma janela a cada `hop` amostras,
// junto com o instante (AudioContext.currentTime) da última amostra.
class MicCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { bufferSize = 2048, hop = 1024 } = options.processorOptions || {};
    this.size = bufferSize;
    this.hop = hop;
    this.ring = new Float32Array(bufferSize);
    this.write = 0;
    this.filled = 0;
    this.sinceLast = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.ring[this.write] = ch[i];
        this.write = (this.write + 1) % this.size;
      }
      this.filled = Math.min(this.size, this.filled + ch.length);
      this.sinceLast += ch.length;
      if (this.sinceLast >= this.hop && this.filled === this.size) {
        this.sinceLast = 0;
        const out = new Float32Array(this.size);
        out.set(this.ring.subarray(this.write));
        out.set(this.ring.subarray(0, this.write), this.size - this.write);
        // eslint-disable-next-line no-undef
        const endTime = currentTime + ch.length / sampleRate;
        this.port.postMessage({ samples: out, endTime }, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor('mic-capture', MicCaptureProcessor);
