// Shared sound on Linux, "choopa-peak": brings the capture back to the app's own level
// and keeps it from clipping. linux-audio.js captures 12 dB low, so films that go past
// full scale arrive whole; this multiplies by processorOptions.gain (4) to undo that
// exactly. Anything that would then still go past CEIL is turned down smoothly for that
// moment only (2 ms look-ahead, 100 ms release); everything else passes untouched.
const CEIL = 0.97; // -0.26 dBFS

class Peak extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.gain = o.gain || 1;
    const L = this.L = Math.max(1, Math.round(sampleRate * 0.002));
    this.W = 2 * L;
    this.rel = 1 - Math.exp(-1 / (sampleRate * 0.1));
    this.delay = [new Float32Array(L), new Float32Array(L)]; // the sound, held back L samples
    this.need = new Float32Array(this.W).fill(1);              // gain each of the last W samples needs
    this.ramp = new Float32Array(L).fill(1);                    // the last L gains, averaged into a ramp
    this.sum = L;
    this.env = 1;
    this.since = Infinity; // samples since one needed turning down
    this.flat = Infinity;  // samples since the gain was last below 1
    this.i = 0; this.j = 0;
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const a = inp[0], b = inp[1] || inp[0];
    const n = out[0].length, L = this.L, W = this.W, g0 = this.gain;
    for (let s = 0; s < n; s++) {
      const x0 = a ? a[s] * g0 : 0, x1 = b ? b[s] * g0 : 0;
      const pk = Math.max(Math.abs(x0), Math.abs(x1));
      const need = pk > CEIL ? CEIL / pk : 1;
      this.need[this.j] = need; this.j = (this.j + 1) % W;
      this.since = need < 1 ? 0 : this.since + 1;
      // Lowest gain any sample still in the window needs (only near a peak)
      let h = 1;
      if (this.since < W) for (let t = 0; t < W; t++) if (this.need[t] < h) h = this.need[t];
      // Down at once, back up slowly
      this.env = h < this.env ? h : this.env + (h - this.env) * this.rel;
      if (this.env > 0.999999) this.env = 1;
      this.flat = this.env === 1 ? this.flat + 1 : 0;
      // Averaged over L samples: the gain glides down and is there when the peak comes out
      this.sum += this.env - this.ramp[this.i];
      this.ramp[this.i] = this.env;
      if (this.flat >= L) this.sum = L; // all 1 again (exactly, however long it runs)
      const g = this.flat >= L ? 1 : this.sum / L;
      const y0 = this.delay[0][this.i], y1 = this.delay[1][this.i];
      this.delay[0][this.i] = x0; this.delay[1][this.i] = x1;
      this.i = (this.i + 1) % L;
      out[0][s] = Math.max(-1, Math.min(1, y0 * g));
      if (out[1]) out[1][s] = Math.max(-1, Math.min(1, y1 * g));
    }
    return true;
  }
}

registerProcessor('choopa-peak', Peak);
