// Michel's simulated hardware: the 200x200 black-and-white e-paper eyes, the buzzer and the
// single button. Ported from hardware/ in the desktop mock-up. Timing logic takes the time
// as an argument, so it can be tested without a page.

import { AGACE, ENDORMI, FACHE, FURIEUX, LEVELS, SATISFAIT, SEREIN, SOUPCONNEUX } from './brain.js';

export const SIZE = 200;
const B = '#000', W = '#fff';
const FLASH_STEP_S = 0.5;      // during a full refresh the screen alternates black/white this often
const OFF_GAP_S = 0.12;        // between buzz pulses

// ---------------- e-paper timing ----------------
export class EinkSim {
  constructor(cfg) {
    this.cfg = cfg;
    this.target = null;
    this.shown = null;
    this.phase = null;         // null, "partial" or "full"
    this.phaseStart = 0.0;
    this.phaseEnd = 0.0;
    this.refreshes = 0;        // completed screen updates (partial + full)
    this.fullRefreshes = 0;
    this.changesStarted = 0;
  }

  request(mood) { this.target = mood; }

  /** Returns ["face", mood], ["black"], ["white"] or ["blank"]. */
  view(now) {
    if (this.phase !== null && now >= this.phaseEnd) {
      this.shown = this.target;           // newest wish wins if it changed meanwhile
      this.phase = null;
      this.refreshes += 1;
    }
    if (this.phase === null && this.target !== null && this.target !== this.shown) {
      this.changesStarted += 1;
      // first draw ever, and every Nth change, is a full (flashing) refresh
      const full = this.changesStarted === 1 || this.changesStarted % this.cfg.FULL_REFRESH_EVERY === 0;
      this.phase = full ? 'full' : 'partial';
      this.phaseStart = now;
      this.phaseEnd = now + (full ? this.cfg.FULL_REFRESH_FLASH_S : this.cfg.DISPLAY_CHANGE_DELAY_S);
      if (full) this.fullRefreshes += 1;
    }
    if (this.phase === 'full') {
      return Math.trunc((now - this.phaseStart) / FLASH_STEP_S) % 2 === 0 ? ['black'] : ['white'];
    }
    return this.shown ? ['face', this.shown] : ['blank'];
  }
}

// ---------------- drawing (black on white only) ----------------
const LEFT_X = 65, RIGHT_X = 135, EYE_Y = 88, EYE_R = 24;

function line(c, pts, width, { cap = 'butt', join = 'round', color = B } = {}) {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.lineWidth = width;
  c.lineCap = cap;
  c.lineJoin = join;
  c.strokeStyle = color;
  c.stroke();
}

function disc(c, x, y, r, fill, stroke = null, width = 0) {
  c.beginPath();
  c.arc(x, y, r, 0, 2 * Math.PI);
  c.fillStyle = fill;
  c.fill();
  if (stroke) { c.lineWidth = width; c.strokeStyle = stroke; c.stroke(); }
}

// tk-style arc: bounding box, angles in degrees anticlockwise from 3 o'clock
function arc(c, x0, y0, x1, y1, start, extent, width) {
  const rad = Math.PI / 180;
  c.beginPath();
  c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0,
    -start * rad, -(start + extent) * rad, true);
  c.lineWidth = width;
  c.lineCap = 'butt';
  c.strokeStyle = B;
  c.stroke();
}

function eye(c, x, { y = EYE_Y, r = EYE_R, pupil = 9, px = 0, py = 0 } = {}) {
  disc(c, x, y, r, W, B, 4);
  disc(c, x + px, y + py, pupil, B);
}

// Cover the top of an eye with a lid whose edge drops leftDrop/rightDrop px.
function lid(c, x, leftDrop, rightDrop, y = EYE_Y, r = EYE_R) {
  const top = y - r - 5;
  c.beginPath();
  c.moveTo(x - r - 5, top);
  c.lineTo(x + r + 5, top);
  c.lineTo(x + r + 5, y - r + rightDrop);
  c.lineTo(x - r - 5, y - r + leftDrop);
  c.closePath();
  c.fillStyle = W;
  c.fill();
  line(c, [x - r - 2, y - r + leftDrop, x + r + 2, y - r + rightDrop], 4);
}

function angryLids(c, outer, inner) {
  lid(c, LEFT_X, outer, inner);
  lid(c, RIGHT_X, inner, outer);
}

function brows(c, outerY, innerY, width) {
  line(c, [LEFT_X - 28, outerY, LEFT_X + 22, innerY], width, { cap: 'round' });
  line(c, [RIGHT_X - 22, innerY, RIGHT_X + 28, outerY], width, { cap: 'round' });
}

const smile = (c, x0, y0, x1, y1, width = 4) => arc(c, x0, y0, x1, y1, 200, 140, width);
const frown = (c, x0, y0, x1, y1, width = 4) => arc(c, x0, y0, x1, y1, 20, 140, width);

export function drawFace(c, mood) {
  c.fillStyle = W;
  c.fillRect(0, 0, SIZE, SIZE);
  if (mood === SEREIN) {
    eye(c, LEFT_X); eye(c, RIGHT_X);
    smile(c, 75, 118, 125, 160);
  } else if (mood === SOUPCONNEUX) {
    eye(c, LEFT_X, { px: 11, py: 4 }); eye(c, RIGHT_X, { px: 11, py: 4 });
    lid(c, LEFT_X, 20, 20); lid(c, RIGHT_X, 18, 18);
    line(c, [LEFT_X - 26, 48, LEFT_X + 24, 40], 4);        // one brow raised
    line(c, [RIGHT_X - 24, 58, RIGHT_X + 26, 58], 4);
    line(c, [92, 150, 135, 146], 4);                       // side-mouth
  } else if (mood === AGACE) {
    eye(c, LEFT_X, { pupil: 8 }); eye(c, RIGHT_X, { pupil: 8 });
    angryLids(c, 10, 20);
    brows(c, 52, 60, 5);
    line(c, [80, 148, 120, 148], 4);
  } else if (mood === FACHE) {
    eye(c, LEFT_X, { pupil: 7, py: 4 }); eye(c, RIGHT_X, { pupil: 7, py: 4 });
    angryLids(c, 10, 28);
    brows(c, 46, 64, 7);
    frown(c, 72, 140, 128, 175);
  } else if (mood === FURIEUX) {
    eye(c, LEFT_X, { pupil: 5, py: 6 }); eye(c, RIGHT_X, { pupil: 5, py: 6 });
    angryLids(c, 12, 34);
    brows(c, 40, 68, 10);
    line(c, [62, 160, 76, 146, 90, 160, 104, 146, 118, 160, 132, 146, 140, 158], 4, { join: 'miter' });  // gritted teeth
    for (const seg of [[172, 6, 172, 18], [172, 26, 172, 38], [156, 22, 168, 22], [176, 22, 188, 22]]) {
      line(c, seg, 4);                                     // anger mark
    }
  } else if (mood === SATISFAIT) {
    for (const x of [LEFT_X, RIGHT_X]) arc(c, x - 22, EYE_Y - 14, x + 22, EYE_Y + 26, 20, 140, 5);   // ^ ^ eyes
    smile(c, 62, 100, 138, 170, 5);
  } else if (mood === ENDORMI) {
    for (const x of [LEFT_X, RIGHT_X]) line(c, [x - 22, EYE_Y + 4, x + 22, EYE_Y + 4], 4);           // closed eyes
    disc(c, 100, 146, 7, W, B, 3);
    c.fillStyle = B;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = 'bold 19px Arial, Helvetica, sans-serif';
    c.fillText('z', 160, 40);
    c.font = 'bold 27px Arial, Helvetica, sans-serif';
    c.fillText('Z', 178, 22);
  }
}

/** Draw whatever EinkSim.view() says the screen shows, as true black and white. */
export function render(c, view) {
  const kind = view[0];
  if (kind === 'face') drawFace(c, view[1]);
  else {
    c.fillStyle = kind === 'black' ? B : W;
    c.fillRect(0, 0, SIZE, SIZE);
    return;
  }
  const img = c.getImageData(0, 0, SIZE, SIZE);     // no greys on e-paper
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i] < 128 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
}

// ---------------- buzzer ----------------
/** Pulses for anger level 1..4 as a list of [seconds on, strength 0..1]. */
export function buzzPattern(level) {
  if (level <= 0) return [];
  return Array.from({ length: level }, () => [0.10 + 0.05 * level, level / 4]);
}

export class BuzzSim {
  constructor() {
    this.pulses = [];
    this.start = 0.0;
    this.count = 0;
    this.lastLevel = 0;
  }

  /** Buzz only when the anger level goes up. Returns true if it buzzed. */
  moodChanged(mood, now) {
    const level = Math.max(LEVELS.indexOf(mood), 0);
    const buzzed = level > this.lastLevel;
    if (buzzed) {
      this.pulses = buzzPattern(level);
      this.start = now;
      this.count += 1;
    }
    this.lastLevel = level;
    return buzzed;
  }

  /** A rule just tripped: buzz at the current anger level even if the face didn't change. */
  nudge(mood, now) {
    this.pulses = buzzPattern(Math.max(1, Math.max(LEVELS.indexOf(mood), 0)));
    this.start = now;
    this.count += 1;
  }

  /** How strong the flash is right now (0 = off). */
  strength(now) {
    let t = now - this.start;
    for (const [on, strength] of this.pulses) {
      if (t < on) return strength;
      t -= on + OFF_GAP_S;
      if (t < 0) return 0.0;
    }
    return 0.0;
  }
}

// ---------------- button ----------------
export class ButtonLogic {
  constructor(cfg) {
    this.cfg = cfg;
    this.downAt = null;
    this.holdFired = false;
  }

  press(now) {
    if (this.downAt === null) {       // ignore keyboard auto-repeat while held
      this.downAt = now;
      this.holdFired = false;
    }
  }

  /** Call often. Returns "hold" once, as soon as it has been held long enough. */
  poll(now) {
    if (this.downAt !== null && !this.holdFired && now - this.downAt >= this.cfg.HOLD_TO_TOGGLE_S) {
      this.holdFired = true;
      return 'hold';
    }
    return null;
  }

  /** Returns "tap" for a short press; null otherwise (holds fire from poll). */
  release(now) {
    if (this.downAt === null) return null;
    const held = now - this.downAt;
    this.downAt = null;
    return !this.holdFired && held <= this.cfg.TAP_MAX_S ? 'tap' : null;
  }
}
