// All of Michel's tunable numbers. Same names and values as config.py in the desktop
// mock-up, so a change there can be copied straight across. Only the lines marked WEB differ.
// Times are in seconds, angles in degrees.

export const config = {
  // ---- Camera and detector ----
  CAMERA_WIDTH: 320,
  CAMERA_HEIGHT: 240,
  DETECTOR_INPUT_PX: 416,      // WEB: YOLOX-Nano's fixed input (desktop YOLO11n: 320)

  // ---- Reading one check: what counts as each signal ----
  PERSON_MIN_CONFIDENCE: 0.40,
  PHONE_MIN_CONFIDENCE: 0.30,  // WEB: set for YOLOX on a small test set; check on real desks (desktop: 0.40)
  HEAD_DOWN_DEG: 12,           // head pitched down at least this much = "head down at phone"
  LOOK_AWAY_YAW_DEG: 30,       // head turned left/right at least this much = looking away
  LOOK_AWAY_UP_DEG: 20,        // head tilted up at least this much = looking away
  EYES_CLOSED_BELOW: 0.35,     // eye openness (0 = shut, 1 = wide open) below this = closed
  FACE_PITCH_SIGN: 1,

  // ---- How long a signal must last before it counts ----
  PERSIST_S: { phone: 30, looking_away: 60, eyes_closed: 20, away: 5 * 60 },
  GAP_TOLERANCE_S: 2.0,

  // ---- Moods ----
  ESCALATE_AFTER_S: [30, 60, 120],
  CALM_STEP_S: 2.0,
  SATISFAIT_HOLD_S: 5.0,
  FALSE_ALARM_SNOOZE_S: 60,

  // ---- Face shown (on top of the moods above) ----
  CAUGHT_ON_PHONE_AFTER_S: 1.0,
  CAUGHT_FACE: 'Agacé',
  CAUGHT_HOLD_S: 10.0,
  FOCUS_HAPPY_AFTER_S: 2 * 60,
  FOCUS_RESET_AFTER_S: 3.0,

  // ---- Check rate ----
  WORK_CHECKS_PER_S: 1.5,
  SIGNAL_CHECKS_PER_S: 5,
  SAFETY_RECHECK_S: 5,

  // ---- The cheap motion check ----
  MOTION_THUMB: [80, 60],
  MOTION_PIXEL_DELTA: 12,
  MOTION_MIN_PIXELS: 30,

  // ---- Button ----
  HOLD_TO_TOGGLE_S: 1.0,
  TAP_MAX_S: 0.5,

  // ---- Simulated e-paper display ----
  DISPLAY_CHANGE_DELAY_S: 0.3,
  FULL_REFRESH_EVERY: 10,
  FULL_REFRESH_FLASH_S: 2.0,

  // ---- Reports ----
  CPU_FLAG_PERCENT: 10,
};
