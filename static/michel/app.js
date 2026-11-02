// Connects Michel's brain, sensors and simulated hardware to the page. Port of main.py and
// hardware/panel.py. Models download on the first session; the camera is on only during one.

import { config } from './config.js';
import { ENDORMI } from './brain.js';
import { BuzzSim, ButtonLogic, EinkSim, render, SIZE } from './hardware.js';

const TICK_MS = 50;
const clock = () => performance.now() / 1000;

const MOOD_LINES = {
  Serein: 'All is well.',
  Soupçonneux: 'He’s giving you a look.',
  Agacé: 'He’s noticed.',
  Fâché: 'He’s not pleased.',
  Furieux: 'He’s very not pleased.',
  Satisfait: 'He approves.',
  Endormi: 'Hold the button to wake him.',
};
const SIGNAL_NAMES = {
  phone: 'phone', looking_away: 'looking away', eyes_closed: 'eyes closed', away: 'away from desk',
};

const $ = (id) => document.getElementById(id);
const robot = $('robot'), slot = $('robot-slot'), moodName = $('mood-name'), moodLine = $('mood-line');
const statusEl = $('status'), button = $('button'), rapportEl = $('rapport');
const eyes = $('eyes').getContext('2d', { willReadFrequently: true });

const eink = new EinkSim(config);
const buzz = new BuzzSim();
const logic = new ButtonLogic(config);
const events = [];                       // button events, handled between checks

let runner = null;                       // created on the first session (needs the models)
let waking = false;
let inCheck = false;
let due = 0;
let refresh0 = [0, 0];
let lastView = '';
let lastStrength = -1;
let lastSessionLog = null;

// ---------------- the panel ----------------
function setMood(mood) {
  eink.request(mood);
  return buzz.moodChanged(mood, clock());
}

function setStatus(text) {
  if (statusEl.textContent !== text) statusEl.textContent = text;
}

function drawPanel(now) {
  const view = eink.view(now);
  const key = view.join();
  if (key !== lastView) {                // e-paper: only redraw on a real change
    render(eyes, view);
    lastView = key;
    if (view[0] === 'face') {
      robot.dataset.mood = view[1];
      moodName.textContent = view[1];
      moodLine.textContent = MOOD_LINES[view[1]];
      $('eyes').setAttribute('aria-label', `Michel’s face: ${view[1]}`);
    }
  }
  const strength = buzz.strength(now);
  if (strength !== lastStrength) {
    robot.style.setProperty('--buzz', strength);
    robot.classList.toggle('buzzing', strength > 0);
    lastStrength = strength;
  }
}

// ---------------- sessions ----------------
async function loadRunner() {
  // Imported here, not at the top, so nothing heavy downloads until someone wakes him.
  const [{ Camera, MediaPipeFace, YoloxPersonPhone }, { SessionRunner }] = await Promise.all([
    import('./sensors.js'), import('./session.js'),
  ]);
  const [detector, face] = await Promise.all([YoloxPersonPhone.load(config), MediaPipeFace.load(config)]);
  const camera = new Camera(config, $('camera'));
  camera.onEnded = () => { if (runner?.active) endSession('The camera stopped, so the session ended.'); };
  return new SessionRunner(config, camera, detector, face);
}

function cameraProblem(err) {
  if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
    return 'He can’t see you. Allow the camera for this site, then try again.';
  }
  if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') return 'No camera found on this device.';
  if (err.name === 'NotReadableError') return 'Another app is using your camera. Close it, then try again.';
  if (err.name === 'NoCameraApi') return 'This browser can’t reach a camera here.';
  return 'The camera didn’t start. Try again, or try another browser.';
}

async function startSession() {
  if (waking) return;
  waking = true;
  robot.classList.add('waking');
  try {
    if (!document.createElement('canvas').getContext('webgl2')) {
      setStatus('He needs WebGL, which is off in this browser. Turn on hardware acceleration, or try another browser.');
      return;
    }
    if (!runner) {
      setStatus('Waking him up. The first visit downloads about 16 MB.');
      try {
        runner = await loadRunner();
      } catch (err) {
        console.error(err);
        setStatus('He wouldn’t wake up. Check your connection and try again, or try a recent version of Chrome, Edge, Safari or Firefox.');
        return;
      }
    }
    setStatus('Opening the camera...');
    try {
      await runner.camera.open();
    } catch (err) {
      console.error(err);
      setStatus(cameraProblem(err));
      return;
    }
    const state = runner.start(clock());
    refresh0 = [eink.refreshes, eink.fullRefreshes];
    due = clock();
    setMood(state.mood);
    rapportEl.hidden = true;
    document.body.classList.add('in-session');
  } finally {
    waking = false;
    robot.classList.remove('waking');
  }
}

function endSession(message = '') {
  const [r0, f0] = refresh0;
  const { rapport, usageText } = runner.end(clock(), eink.refreshes - r0, eink.fullRefreshes - f0);
  setMood(ENDORMI);
  setStatus(message);
  document.body.classList.remove('in-session');
  lastSessionLog = runner.log;
  showRapport(rapport, usageText);
}

function showRapport(rapport, usageText) {
  $('r-focused').textContent = (rapport.focused_s / 60).toFixed(1);
  $('r-length').textContent = (rapport.duration_s / 60).toFixed(1);
  $('r-nudges').textContent = rapport.nudges;
  $('r-false').textContent = rapport.false_alarms;
  const trips = Object.entries(rapport.trips).filter(([, n]) => n).map(([s, n]) => `${SIGNAL_NAMES[s]} ${n}`);
  $('r-trips').textContent = trips.length ? `Rules tripped: ${trips.join(', ')}.` : 'No rules tripped.';
  $('r-usage').textContent = usageText;
  rapportEl.hidden = false;
}

function downloadLog() {
  if (!lastSessionLog) return;
  const url = URL.createObjectURL(new Blob([lastSessionLog.csv()], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = lastSessionLog.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function check(now) {
  inCheck = true;
  try {
    const state = await runner.check(now);
    const buzzed = setMood(state.mood);
    if (state.newNudge && !buzzed) buzz.nudge(state.mood, clock());    // a rule tripped: always buzz, but once
    const seconds = Math.trunc(now - runner.t0);
    const clockText = `${String(Math.trunc(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    const timers = Object.entries(runner.brain.timers(now - runner.t0))
      .map(([s, sec]) => `${SIGNAL_NAMES[s]} ${sec.toFixed(0)}/${config.PERSIST_S[s]} s`).join(' · ');
    const paused = runner.camera.paused ? ' · camera paused' : '';
    setStatus(`Session ${clockText} · ${runner.checksPerS} checks/s${paused}\n${timers || 'no signals'}`);
    // keep a steady rhythm: next check is due one interval after the last one was due
    due = Math.max(due + runner.nextInterval(), now);
  } catch (err) {
    console.error(err);
    endSession('Something went wrong, so the session ended.');
  } finally {
    inCheck = false;
  }
}

function handleButton(event) {
  if (event === 'hold') {
    if (runner?.active) endSession();
    else startSession();
  } else if (event === 'tap' && runner?.active) {
    const { state } = runner.tap(clock());
    setMood(state.mood);
  }
}

// ---------------- the heartbeat ----------------
function tick() {
  const now = clock();
  const ev = logic.poll(now);
  if (ev) events.push(ev);
  drawPanel(now);
  if (inCheck) return;                   // one thing at a time, as on the single-threaded desktop app
  while (events.length) handleButton(events.shift());
  if (runner?.active && now >= due) check(now);
}

// ---------------- the button: coral button or space bar ----------------
function press() { logic.press(clock()); button.classList.add('down'); }
function release() {
  const ev = logic.release(clock());
  if (ev) events.push(ev);
  button.classList.remove('down');
}

function isSpace(e) {
  return e.code === 'Space' && !e.target.closest?.('a, summary, button:not(#button)');
}

function bindKeys(doc) {
  doc.addEventListener('keydown', (e) => {
    if (!isSpace(e)) return;
    e.preventDefault();
    if (!e.repeat) press();
  });
  doc.addEventListener('keyup', (e) => {
    if (!isSpace(e)) return;
    e.preventDefault();
    release();
  });
}

button.addEventListener('pointerdown', (e) => {
  button.setPointerCapture(e.pointerId);
  press();
});
button.addEventListener('pointerup', release);
button.addEventListener('pointercancel', release);
button.addEventListener('contextmenu', (e) => e.preventDefault());
bindKeys(document);

// ---------------- pop out: keep him on top of your other windows (Chrome and Edge) ----------------
const popButton = $('pop-out');
if ('documentPictureInPicture' in window) {
  popButton.hidden = false;
  popButton.addEventListener('click', async () => {
    const pip = await window.documentPictureInPicture.requestWindow({ width: 300, height: 540 });
    const link = pip.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = document.querySelector('link[rel=stylesheet]').href;
    pip.document.head.append(link);
    pip.document.title = 'michel';
    pip.document.body.className = 'pip';
    pip.document.body.append(robot, moodName, moodLine);
    bindKeys(pip.document);
    popButton.hidden = true;
    pip.addEventListener('pagehide', () => {
      slot.append(robot);
      slot.after(moodName, moodLine);
      popButton.hidden = false;
    });
  });
}

$('download').addEventListener('click', downloadLog);
$('eyes').width = $('eyes').height = SIZE;

// Stop the camera if the page goes away mid-session.
window.addEventListener('pagehide', () => { if (runner?.active) runner.camera.close(); });

setMood(ENDORMI);
setStatus('');
const ticker = new Worker(new URL('./ticker.js', import.meta.url));
ticker.onmessage = tick;
ticker.postMessage(TICK_MS);
