// Noise gate ("input floor"). Opens when the (already denoised) mic level rises
// above the threshold, holds briefly, then fades out. Reports levels for the meter.
//
// threshold -100 means automatic: the gate keeps track of the background level
// and opens only for sound clearly above it. In automatic mode the level is
// measured on the voice range only (above ~250 Hz), so a steady low hum from a
// pump, fan or fridge can't hold it open.
const AUTO_MARGIN = 6;                    // open at ~15 dB over the background
const AUTO_MIN = Math.pow(10, -60 / 20);  // ...and never below -60 dB

// 2nd-order Butterworth high-pass (RBJ cookbook), direct form I
function highpass(freq) {
  const w = 2 * Math.PI * freq / sampleRate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return { b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0, a1: -2 * cos / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function filter(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}

class ChoopaGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'threshold', defaultValue: -100, minValue: -100, maxValue: 0, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.env = 0;            // smoothed level (linear), what the meter shows
    this.voiceEnv = 0;       // same, voice range only
    this.noise = AUTO_MIN;   // background level estimate (voice range)
    this.gain = 1;           // current gate gain
    this.holdLeft = 0;       // samples left before closing
    this.holdSamples = Math.round(sampleRate * 0.25);
    this.attack = 1 - Math.exp(-1 / (sampleRate * 0.004));   // gain rise ~4ms
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.08));   // gain fall ~80ms
    this.envUp = 1 - Math.exp(-1 / (sampleRate * 0.005));
    this.envDown = 1 - Math.exp(-1 / (sampleRate * 0.12));
    // Background estimate: drops to quieter levels within ~0.3s, creeps up at ~6 dB/s.
    // Gaps between syllables keep pulling it back down while someone talks.
    this.noiseDown = 1 - Math.exp(-1 / (sampleRate * 0.3));
    this.noiseUp = Math.pow(10, 6 / 20 / sampleRate);
    this.hp = [highpass(250), highpass(250)];
    this.reportEvery = Math.round(sampleRate * 0.05);
    this.sinceReport = 0;
    this.peakDb = -100;
  }
  process(inputs, outputs, params) {
    const input = inputs[0];
    const out = outputs[0];
    const thrDb = params.threshold[0];
    const auto = thrDb <= -99.5;
    const thr = Math.pow(10, thrDb / 20);
    const inCh = input && input[0];
    const n = out[0].length;
    for (let i = 0; i < n; i++) {
      const x = inCh ? inCh[i] : 0;
      const a = Math.abs(x);
      this.env += (a > this.env ? this.envUp : this.envDown) * (a - this.env);
      // Kept up to date in manual mode too, so switching to automatic is instant
      const v = Math.abs(filter(this.hp[1], filter(this.hp[0], x)));
      this.voiceEnv += (v > this.voiceEnv ? this.envUp : this.envDown) * (v - this.voiceEnv);
      if (this.voiceEnv < this.noise) this.noise += this.noiseDown * (this.voiceEnv - this.noise);
      else this.noise *= this.noiseUp;
      if (this.noise < 1e-5) this.noise = 1e-5;
      const open = auto ? this.voiceEnv > Math.max(this.noise * AUTO_MARGIN, AUTO_MIN) : this.env > thr;
      if (open) this.holdLeft = this.holdSamples;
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
      this.port.postMessage({ db: this.peakDb, open: this.holdLeft > 0 });
      this.sinceReport = 0;
      this.peakDb = -100;
    }
    return true;
  }
}
registerProcessor('choopa-gate', ChoopaGate);
