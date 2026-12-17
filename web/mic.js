// The microphone's sound, on the browser's audio thread: handed to the page (app.js, Microphone) in
// pieces of 10 ms, one channel.

class MicrophoneTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(Math.round(sampleRate / 100));
    this.filled = 0;
  }

  process([input]) {
    const samples = input[0];
    for (let i = 0; samples && i < samples.length; i++) {
      this.piece[this.filled++] = samples[i];
      if (this.filled < this.piece.length) continue;
      this.port.postMessage(this.piece, [this.piece.buffer]);
      this.piece = new Float32Array(Math.round(sampleRate / 100));
      this.filled = 0;
    }
    return true;
  }
}

registerProcessor("microphone-tap", MicrophoneTap);
