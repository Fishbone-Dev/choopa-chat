// Noise gate ("input floor"). Opens when the (already denoised) mic level rises
// above the threshold, holds briefly, then fades out. Reports levels for the meter.
class ChoopaGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'threshold', defaultValue: -100, minValue: -100, maxValue: 0, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.env = 0;            // smoothed level (linear)
    this.gain = 1;           // current gate gain
    this.holdLeft = 0;       // samples left before closing
    this.holdSamples = Math.round(sampleRate * 0.25);
    this.attack = 1 - Math.exp(-1 / (sampleRate * 0.004));   // gain rise ~4ms
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.08));   // gain fall ~80ms
    this.envUp = 1 - Math.exp(-1 / (sampleRate * 0.005));
    this.envDown = 1 - Math.exp(-1 / (sampleRate * 0.12));
    this.reportEvery = Math.round(sampleRate * 0.05);
    this.sinceReport = 0;
    this.peakDb = -100;
    this.open = true;
  }
  process(inputs, outputs, params) {
    const input = inputs[0];
    const out = outputs[0];
    const thrDb = params.threshold[0];
    const disabled = thrDb <= -99.5;
    const thr = Math.pow(10, thrDb / 20);
    const inCh = input && input[0];
    const n = out[0].length;
    for (let i = 0; i < n; i++) {
      const x = inCh ? inCh[i] : 0;
      const a = Math.abs(x);
      this.env += (a > this.env ? this.envUp : this.envDown) * (a - this.env);
      // RMS-ish level of a sine ≈ 0.707 * peak envelope; good enough for a gate
      if (disabled || this.env > thr) { this.holdLeft = this.holdSamples; }
      else if (this.holdLeft > 0) this.holdLeft--;
      const target = this.holdLeft > 0 ? 1 : 0;
      this.gain += (target > this.gain ? this.attack : this.release) * (target - this.gain);
      const y = x * this.gain;
      for (let c = 0; c < out.length; c++) out[c][i] = y;
    }
    const db = 20 * Math.log10(Math.max(this.env, 1e-5));
    if (db > this.peakDb) this.peakDb = db;
    this.sinceReport += n;
    if (this.sinceReport >= this.reportEvery) {
      this.port.postMessage({ db: this.peakDb, open: this.holdLeft > 0 && (disabled ? this.env > 0.01 : true) });
      this.sinceReport = 0;
      this.peakDb = -100;
    }
    return true;
  }
}
registerProcessor('choopa-gate', ChoopaGate);
