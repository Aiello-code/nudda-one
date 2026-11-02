// Michel's brain: rules, timers and moods. A direct port of brain/ in the desktop mock-up.
// Feed it Observations with a timestamp; it never touches the camera, the models or the
// page. Keep it that way, and keep it in step with the Python.

export const SIGNALS = ['phone', 'looking_away', 'eyes_closed', 'away'];

export const SEREIN = 'Serein';
export const SOUPCONNEUX = 'Soupçonneux';
export const AGACE = 'Agacé';
export const FACHE = 'Fâché';
export const FURIEUX = 'Furieux';
export const SATISFAIT = 'Satisfait';
export const ENDORMI = 'Endormi';

export const LEVELS = [SEREIN, SOUPCONNEUX, AGACE, FACHE, FURIEUX];   // index = anger level

const rank = (mood) => Math.max(LEVELS.indexOf(mood), 0);

// ---------------- signals.py ----------------
class SignalReader {
  constructor(cfg) {
    this.cfg = cfg;
    this.lastFacePitchDown = 0.0;   // head angle the last time a face was seen
  }

  read(obs) {
    const c = this.cfg;
    if (!obs.person) return new Set(['away']);
    const found = new Set();
    if (obs.phone) found.add('phone');
    if (obs.face) {
      this.lastFacePitchDown = obs.pitch_down_deg;
      // Head down is checked before eyes: looking down makes eyelids look closed.
      if (obs.pitch_down_deg >= c.HEAD_DOWN_DEG) found.add('phone');
      else if (obs.eye_open < c.EYES_CLOSED_BELOW) found.add('eyes_closed');
      else if (Math.abs(obs.yaw_deg) >= c.LOOK_AWAY_YAW_DEG || -obs.pitch_down_deg >= c.LOOK_AWAY_UP_DEG) {
        found.add('looking_away');
      }
    } else if (!found.has('phone')) {
      // Person there but no face: head went down onto the desk, or turned away.
      found.add(this.lastFacePitchDown >= c.HEAD_DOWN_DEG ? 'eyes_closed' : 'looking_away');
    }
    return found;
  }
}

// ---------------- rules.py ----------------
class Persistence {
  constructor(cfg) {
    this.cfg = cfg;
    this.started = new Map();      // signal -> time it began
    this.lastSeen = new Map();     // signal -> last time it was present
    this.snoozeUntil = new Map();  // signal -> ignore until this time
  }

  update(now, present) {
    for (const s of SIGNALS) {
      const until = this.snoozeUntil.has(s) ? this.snoozeUntil.get(s) : -Infinity;
      if (present.has(s) && now >= until) {
        if (!this.started.has(s)) this.started.set(s, now);
        this.lastSeen.set(s, now);
      } else if (this.started.has(s) && now - this.lastSeen.get(s) > this.cfg.GAP_TOLERANCE_S) {
        this.started.delete(s);
        this.lastSeen.delete(s);
      }
    }
    const tripped = new Set();
    const pending = new Set();
    for (const [s, t0] of this.started) {
      (now - t0 >= this.cfg.PERSIST_S[s] ? tripped : pending).add(s);
    }
    return { pending, tripped };
  }

  snooze(now) {
    for (const s of this.started.keys()) this.snoozeUntil.set(s, now + this.cfg.FALSE_ALARM_SNOOZE_S);
    this.started.clear();
    this.lastSeen.clear();
  }

  reset() {
    this.started.clear();
    this.lastSeen.clear();
    this.snoozeUntil.clear();
  }
}

// ---------------- mood.py ----------------
class MoodMachine {
  constructor(cfg) {
    this.cfg = cfg;
    // time after the trip at which each level is reached: 0, 30, 90, 210 s
    this.levelAt = [0];
    for (const step of cfg.ESCALATE_AFTER_S) this.levelAt.push(this.levelAt.at(-1) + step);
    this.inSession = false;
    this.reset();
  }

  reset() {
    this.level = 0;
    this.alarmStart = null;      // set while a rule is tripped
    this.lastStep = null;        // time of the last calm-down step
    this.satisfaitUntil = null;
  }

  start() { this.inSession = true; this.reset(); }
  stop() { this.inSession = false; this.reset(); }

  update(now, tripped) {
    if (!this.inSession) return { mood: ENDORMI, newNudge: false };
    let newNudge = false;
    if (tripped) {
      if (this.alarmStart === null) {
        newNudge = true;
        // if he was still calming down, carry on from his current level
        const startLevel = Math.max(this.level, 1);
        this.alarmStart = now - this.levelAt[startLevel - 1];
        this.satisfaitUntil = null;
      }
      const elapsed = now - this.alarmStart;
      this.level = this.levelAt.filter((t) => elapsed >= t).length;
    } else {
      if (this.alarmStart !== null) {            // just got back to work
        this.alarmStart = null;
        this.level -= 1;                         // first step down is immediate
        this.lastStep = now;
        if (this.level === 0) this.satisfaitUntil = now + this.cfg.SATISFAIT_HOLD_S;
      }
      while (this.level > 0 && now - this.lastStep >= this.cfg.CALM_STEP_S) {
        this.level -= 1;
        this.lastStep += this.cfg.CALM_STEP_S;
        if (this.level === 0) this.satisfaitUntil = this.lastStep + this.cfg.SATISFAIT_HOLD_S;
      }
    }
    return { mood: this.current(now), newNudge };
  }

  imWorking(now) {
    const wasAlarmed = this.inSession && this.level > 0;
    if (this.inSession) {
      this.reset();
      this.satisfaitUntil = now + this.cfg.SATISFAIT_HOLD_S;
    }
    return wasAlarmed;
  }

  current(now) {
    if (!this.inSession) return ENDORMI;
    if (this.level > 0) return LEVELS[this.level];
    if (this.satisfaitUntil !== null && now < this.satisfaitUntil) return SATISFAIT;
    return SEREIN;
  }
}

// ---------------- face.py ----------------
class FaceChooser {
  constructor(cfg) {
    this.cfg = cfg;
    this.reset(0.0);
  }

  reset(now) {
    this.caughtUntil = null;
    this.focusSince = now;
  }

  forgive() { this.caughtUntil = null; }

  choose(now, mood, angerLevel, timers, phoneSeen) {
    const c = this.cfg;
    // Caught = phone actually seen for 1 s (not just the timer's gap tolerance).
    if (phoneSeen !== null && phoneSeen[1] - phoneSeen[0] >= c.CAUGHT_ON_PHONE_AFTER_S) {
      this.caughtUntil = phoneSeen[1] + c.CAUGHT_HOLD_S;
    }
    const caught = this.caughtUntil !== null && now < this.caughtUntil;

    let face = mood;
    if (caught && rank(mood) < rank(c.CAUGHT_FACE)) face = c.CAUGHT_FACE;

    const distracted = caught || angerLevel > 0
      || Object.values(timers).some((t) => t >= c.FOCUS_RESET_AFTER_S);
    if (distracted) this.focusSince = now;
    else if (face === SEREIN && now - this.focusSince >= c.FOCUS_HAPPY_AFTER_S) face = SATISFAIT;
    return face;
  }
}

// ---------------- session.py ----------------
export class Rapport {
  constructor() {
    this.duration_s = 0.0;
    this.focused_s = 0.0;
    this.nudges = 0;
    this.false_alarms = 0;
    this.trips = Object.fromEntries(SIGNALS.map((s) => [s, 0]));
  }

  text() {
    const trips = Object.entries(this.trips).map(([s, n]) => `${s} ${n}`).join(', ');
    return [
      '=== Rapport ===',
      `Session length : ${(this.duration_s / 60).toFixed(1)} min`,
      `Minutes focused: ${(this.focused_s / 60).toFixed(1)} min`,
      `Nudges         : ${this.nudges}`,
      `False alarms   : ${this.false_alarms}`,
      `Rules tripped  : ${trips}`,
    ].join('\n');
  }
}

// ---------------- __init__.py ----------------
export class Brain {
  constructor(cfg) {
    this.cfg = cfg;
    this.reader = new SignalReader(cfg);
    this.rules = new Persistence(cfg);
    this.mood = new MoodMachine(cfg);
    this.face = new FaceChooser(cfg);
    this.inSession = false;
    this.rapport = null;
    this.present = new Set();
    this.tripped = new Set();
    this.active = new Set();
    this.lastT = null;
  }

  startSession(now) {
    this.inSession = true;
    this.reader = new SignalReader(this.cfg);
    this.rules.reset();
    this.mood.start();
    this.face.reset(now);
    this.rapport = new Rapport();
    this.present = new Set();
    this.tripped = new Set();
    this.active = new Set();
    this.startT = this.lastT = now;
  }

  endSession(now) {
    this.account(now);
    this.inSession = false;
    this.mood.stop();
    this.rapport.duration_s = now - this.startT;
    return this.rapport;
  }

  /** "I'm working" button. Returns true if it counted as a false alarm. */
  tap(now) {
    if (!this.inSession) return false;
    this.account(now);
    this.rules.snooze(now);
    this.face.forgive();
    this.tripped = new Set();
    this.active = new Set();
    const falseAlarm = this.mood.imWorking(now);
    if (falseAlarm) this.rapport.false_alarms += 1;
    return falseAlarm;
  }

  /** obs=null means the models were skipped (no motion): keep the last reading. */
  update(now, obs) {
    if (!this.inSession) {
      return { mood: ENDORMI, present: new Set(), pending: new Set(), tripped: new Set(), newNudge: false, wantsFastChecks: false };
    }
    this.account(now);
    if (obs !== null) this.present = this.reader.read(obs);
    const { pending, tripped } = this.rules.update(now, this.present);
    for (const s of tripped) if (!this.tripped.has(s)) this.rapport.trips[s] += 1;
    this.tripped = tripped;
    this.active = new Set([...pending, ...tripped]);
    const { mood, newNudge } = this.mood.update(now, tripped.size > 0);
    if (newNudge) this.rapport.nudges += 1;
    let phoneSeen = null;
    if (this.rules.started.has('phone')) {
      phoneSeen = [this.rules.started.get('phone'), this.rules.lastSeen.get('phone')];
    }
    const face = this.face.choose(now, mood, this.mood.level, this.timers(now), phoneSeen);
    const present = new Set(this.present);
    return {
      mood: face, present, pending, tripped, newNudge,
      wantsFastChecks: present.size > 0 || pending.size > 0 || tripped.size > 0,
    };
  }

  /** {signal: seconds it has lasted so far} for signals currently being timed. */
  timers(now) {
    const out = {};
    for (const [s, t0] of this.rules.started) out[s] = now - t0;
    return out;
  }

  // Count the time since the last update as focused if no signal was active
  // (snoozed signals don't count against you).
  account(now) {
    if (this.lastT !== null && this.active.size === 0) this.rapport.focused_s += now - this.lastT;
    this.lastT = now;
  }
}
