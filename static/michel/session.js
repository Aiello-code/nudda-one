// One focus session: each check grabs the newest frame, does the cheap motion check, runs
// the models only if needed, feeds the brain, logs a row and decides how soon the next
// check should be. Port of runner.py, usage.py, logger.py and camera.py's MotionCheck.
// Frames live only for the length of a check. Only numbers are kept.

import { Brain } from './brain.js';

// ---------------- motion check ----------------
export class MotionCheck {
  constructor(cfg) {
    this.cfg = cfg;
    this.reference = null;
  }

  /** RGBA frame -> softened grey thumbnail: 4x4 box average, then a 5x5 Gaussian blur. */
  thumb(frame) {
    const [tw, th] = this.cfg.MOTION_THUMB;
    const sx = Math.round(frame.width / tw), sy = Math.round(frame.height / th);
    const d = frame.data, small = new Float64Array(tw * th);
    for (let y = 0; y < frame.height; y++) {
      const ty = Math.min(Math.floor(y / sy), th - 1);
      for (let x = 0; x < frame.width; x++) {
        const i = (y * frame.width + x) * 4;
        small[ty * tw + Math.min(Math.floor(x / sx), tw - 1)]
          += Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      }
    }
    const scale = sx * sy;
    for (let i = 0; i < small.length; i++) small[i] = Math.round(small[i] / scale);
    return blur5(small, tw, th);
  }

  changedPixels(thumb) {
    if (this.reference === null) return thumb.length;
    const n = thumb.length, diff = new Float64Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) { diff[i] = thumb[i] - this.reference[i]; mean += diff[i]; }
    mean /= n;                                  // remove whole-picture brightness shift
    let changed = 0;
    for (let i = 0; i < n; i++) if (Math.abs(diff[i] - mean) > this.cfg.MOTION_PIXEL_DELTA) changed++;
    return changed;
  }

  isMotion(changed) { return changed >= this.cfg.MOTION_MIN_PIXELS; }
  modelsRan(thumb) { this.reference = thumb; }
  reset() { this.reference = null; }
}

const KERNEL = [1, 4, 6, 4, 1];                 // what OpenCV uses for a 5x5 blur

function reflect(i, n) {                        // OpenCV's default border
  if (i < 0) return -i;
  return i >= n ? 2 * n - 2 - i : i;
}

function blur5(src, w, h) {
  const tmp = new Float64Array(w * h), out = new Int16Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += KERNEL[k + 2] * src[y * w + reflect(x + k, w)];
      tmp[y * w + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += KERNEL[k + 2] * tmp[reflect(y + k, h) * w + x];
      out[y * w + x] = Math.round(s / 256);
    }
  }
  return out;
}

// ---------------- usage report ----------------
const median = (a) => {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile95 = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
};
const clockMs = () => performance.now();

export class Usage {
  constructor(cfg) { this.cfg = cfg; }

  start(now) {
    this.t0 = now;
    this.models = new Map();           // name -> [seconds]
    this.awakeSeconds = new Set();
    this.checks = 0;
    this.skipped = 0;
  }

  record(name, seconds) {
    if (!this.models.has(name)) this.models.set(name, []);
    this.models.get(name).push(seconds);
  }

  timed(name, fn) {
    const t0 = clockMs();
    const result = fn();
    this.record(name, (clockMs() - t0) / 1000);
    return result;
  }

  async timedAsync(name, fn) {
    const t0 = clockMs();
    const result = await fn();
    this.record(name, (clockMs() - t0) / 1000);
    return result;
  }

  checkDone(now, modelsRan) {
    this.checks += 1;
    if (modelsRan) this.awakeSeconds.add(Math.trunc(now - this.t0));
    else this.skipped += 1;
  }

  /** Browsers don't expose CPU time, so "% of 1 core" here is time spent working / session time. */
  report(now, refreshes = 0, fullRefreshes = 0) {
    const dur = Math.max(now - this.t0, 1e-9), minutes = dur / 60, hours = dur / 3600;
    const limit = this.cfg.CPU_FLAG_PERCENT;
    const flags = [];
    const lines = [
      '=== Usage report ===',
      `Session ${(dur / 60).toFixed(1)} min, ${this.checks} checks (${(this.checks / dur).toFixed(2)}/s), `
        + `models skipped on ${(100 * this.skipped / Math.max(this.checks, 1)).toFixed(0)}% (no motion)`,
      `${'part'.padEnd(18)}${'ms/run median'.padStart(14)}${'p95'.padStart(7)}${'runs/min'.padStart(10)}${'% of 1 core'.padStart(13)}`,
    ];
    for (const [name, secs] of this.models) {
      const ms = secs.map((s) => s * 1000);
      const pct = 100 * secs.reduce((a, b) => a + b, 0) / dur;
      lines.push(`${name.padEnd(18)}${median(ms).toFixed(1).padStart(14)}${percentile95(ms).toFixed(1).padStart(7)}`
        + `${(secs.length / minutes).toFixed(1).padStart(10)}${pct.toFixed(1).padStart(12)}%`);
      if (pct > limit) flags.push(`${name} used ${pct.toFixed(1)}% of one core (limit ${limit}%)`);
    }
    const awake = 100 * this.awakeSeconds.size / Math.max(Math.ceil(dur), 1);
    lines.push(`Models awake: ${awake.toFixed(0)}% of seconds`);
    lines.push(`Display refreshes: ${refreshes} (${fullRefreshes} full) = ${(refreshes / hours).toFixed(0)} per hour`);
    lines.push(...(flags.length ? flags.map((f) => `FLAG: ${f}`) : [`No flags: everything under ${limit}% of one core.`]));
    return { text: lines.join('\n'), flags };
  }
}

// ---------------- session log (same columns as the desktop CSV, so replay.py reads it) ----------------
const COLUMNS = [
  't', 'event', 'frame_age_ms', 'changed_px', 'models_ran', 'run_reason',
  'person', 'person_conf', 'phone', 'phone_conf', 'face', 'yaw_deg', 'pitch_down_deg', 'eye_open',
  'signals', 'pending', 'tripped', 'mood', 'checks_per_s', 'result_changed', 'false_alarm',
];

function cell(key, v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Set) return [...v].sort().join('+');
  if (typeof v === 'number') {
    if (key === 't') return String(v);            // t kept exact so replay is exact
    return String(Math.round(v * 1000) / 1000);
  }
  if (typeof v === 'string') return v;
  throw new TypeError(`refusing to log ${key}: numbers and words only`);
}

export class SessionLog {
  constructor() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    this.name = `session_${stamp}.csv`;
    this.lines = [COLUMNS.join(',')];
  }

  write(row) {
    this.lines.push(COLUMNS.map((k) => cell(k, row[k])).join(','));
  }

  csv() { return `${this.lines.join('\r\n')}\r\n`; }
}

// ---------------- the session itself ----------------
function sameSet(a, b) {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

function toObservation(det, face) {
  return {
    person: det.person || face.face, phone: det.phone, face: face.face,
    yaw_deg: face.yaw_deg, pitch_down_deg: face.pitch_down_deg, eye_open: face.eye_open,
  };
}

export class SessionRunner {
  constructor(cfg, camera, detector, face) {
    this.cfg = cfg;
    this.camera = camera;
    this.detector = detector;
    this.face = face;
    this.brain = new Brain(cfg);
    this.motion = new MotionCheck(cfg);
    this.usage = new Usage(cfg);
    this.active = false;
    this.log = null;
    this.checksPerS = cfg.WORK_CHECKS_PER_S;
  }

  // The brain runs on session time (seconds since start), exactly the "t" in the log.
  start(now) {
    this.motion.reset();
    this.brain.startSession(0.0);
    this.usage.start(now);
    this.log = new SessionLog();
    this.t0 = now;
    this.lastModelRun = null;
    this.lastModelSignals = null;
    this.checksPerS = this.cfg.WORK_CHECKS_PER_S;
    this.active = true;
    const state = this.brain.update(0.0, null);
    this.log.write({ t: 0.0, event: 'start', mood: state.mood });
    return state;
  }

  end(now, refreshes = 0, fullRefreshes = 0) {
    const t = now - this.t0;
    const rapport = this.brain.endSession(t);
    this.camera.close();
    this.active = false;
    const { text, flags } = this.usage.report(now, refreshes, fullRefreshes);
    this.log.write({ t, event: 'end', mood: 'Endormi' });
    return { rapport, usageText: text, flags };
  }

  async check(now) {
    const frame = this.camera.latest();
    const thumb = this.usage.timed('motion check', () => this.motion.thumb(frame.pixels));
    const changed = this.motion.changedPixels(thumb);

    const safety = this.cfg.SAFETY_RECHECK_S;
    let reason = '';
    if (this.motion.isMotion(changed)) reason = 'motion';
    else if (this.lastModelRun !== null && safety !== null && now - this.lastModelRun >= safety) reason = 'safety';

    let det = null, face = null, obs = null;
    if (reason) {
      det = await this.usage.timedAsync(this.detector.name, () => this.detector.detect(frame.canvas));
      face = this.usage.timed(this.face.name, () => this.face.analyze(frame.canvas));
      obs = toObservation(det, face);
      this.motion.modelsRan(thumb);
      this.lastModelRun = now;
    }

    const t = now - this.t0;
    const state = this.brain.update(t, obs);
    let resultChanged = null;
    if (reason) {
      resultChanged = this.lastModelSignals !== null && !sameSet(state.present, this.lastModelSignals);
      this.lastModelSignals = state.present;
    }
    this.usage.checkDone(now, Boolean(reason));
    this.checksPerS = state.wantsFastChecks ? this.cfg.SIGNAL_CHECKS_PER_S : this.cfg.WORK_CHECKS_PER_S;

    const row = {
      t, event: 'check', changed_px: changed, models_ran: Boolean(reason), run_reason: reason,
      signals: state.present, pending: state.pending, tripped: state.tripped, mood: state.mood,
      checks_per_s: this.checksPerS, result_changed: resultChanged,
    };
    if (obs !== null) {
      Object.assign(row, {
        person: obs.person, person_conf: det.person_conf, phone: obs.phone, phone_conf: det.phone_conf,
        face: obs.face, yaw_deg: obs.yaw_deg, pitch_down_deg: obs.pitch_down_deg, eye_open: obs.eye_open,
      });
    }
    this.log.write(row);
    return state;
  }

  nextInterval() { return 1.0 / this.checksPerS; }

  /** "I'm working". Returns {falseAlarm, state}. */
  tap(now) {
    const t = now - this.t0;
    const falseAlarm = this.brain.tap(t);
    const state = this.brain.update(t, null);
    this.log.write({ t, event: 'tap', false_alarm: falseAlarm, mood: state.mood });
    return { falseAlarm, state };
  }
}
