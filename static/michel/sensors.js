// The camera and the two models, all running on this device. Each model takes a frame held
// in memory and returns numbers only. Nothing here keeps a frame, draws it anywhere visible
// or sends it anywhere.

import * as ort from './vendor/ort.wasm.min.mjs';
import { FaceLandmarker } from './vendor/vision_bundle.mjs';

const here = (path) => new URL(path, import.meta.url).href;
const WASM_ROUTE = '/michel/wasm/';          // gzipped runtimes, served by app.py

// ---------------- camera ----------------
export class Camera {
  constructor(cfg, video) {
    this.cfg = cfg;
    this.video = video;
    this.stream = null;
    this.onEnded = null;
    this.canvas = document.createElement('canvas');
    this.canvas.width = cfg.CAMERA_WIDTH;
    this.canvas.height = cfg.CAMERA_HEIGHT;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }

  async open() {
    if (!navigator.mediaDevices?.getUserMedia) {
      const err = new Error('no camera api');
      err.name = 'NoCameraApi';
      throw err;
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: this.cfg.CAMERA_WIDTH },
        height: { ideal: this.cfg.CAMERA_HEIGHT },
        frameRate: { ideal: 10, max: 15 },
        facingMode: 'user',
      },
    });
    const track = this.stream.getVideoTracks()[0];
    track.addEventListener('ended', () => this.onEnded?.());
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise((resolve) => this.video.addEventListener('loadeddata', resolve, { once: true }));
    }
  }

  get paused() {
    const track = this.stream?.getVideoTracks()[0];
    return Boolean(track && track.muted);
  }

  /** The newest frame at 320x240, cropped (not stretched) to fit. */
  latest() {
    const { videoWidth: vw, videoHeight: vh } = this.video;
    const { width: w, height: h } = this.canvas;
    const scale = Math.min(vw / w, vh / h);
    const sw = w * scale, sh = h * scale;
    this.ctx.drawImage(this.video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, h);
    return { canvas: this.canvas, pixels: this.ctx.getImageData(0, 0, w, h) };
  }

  close() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}

// ---------------- person + phone: YOLOX-Nano through ONNX Runtime ----------------
const COCO_PERSON = 0, COCO_CELL_PHONE = 67, PAD_GREY = 114;

export class YoloxPersonPhone {
  name = 'yolox_nano';

  static async load(cfg) {
    ort.env.wasm.numThreads = 1;              // same limit as the hardware: one thread
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      mjs: here('./vendor/ort-wasm-simd-threaded.mjs'),
      wasm: `${WASM_ROUTE}ort-wasm-simd-threaded.wasm`,
    };
    const session = await ort.InferenceSession.create(here('./models/yolox_nano.onnx'), {
      executionProviders: ['xnnpack', 'wasm'],
      graphOptimizationLevel: 'all',
      executionMode: 'sequential',
    });
    return new YoloxPersonPhone(cfg, session);
  }

  constructor(cfg, session) {
    this.cfg = cfg;
    this.session = session;
    const size = cfg.DETECTOR_INPUT_PX;
    this.size = size;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    this.input = new Float32Array(3 * size * size);
  }

  /** Fit the frame into the model's square without stretching, pad the rest grey. */
  prepare(frame) {
    const s = this.size;
    const r = Math.min(s / frame.height, s / frame.width);
    this.ctx.fillStyle = `rgb(${PAD_GREY},${PAD_GREY},${PAD_GREY})`;
    this.ctx.fillRect(0, 0, s, s);
    this.ctx.drawImage(frame, 0, 0, Math.trunc(frame.width * r), Math.trunc(frame.height * r));
    const d = this.ctx.getImageData(0, 0, s, s).data, x = this.input, n = s * s;
    for (let i = 0; i < n; i++) {             // BGR, channels first, 0-255 as YOLOX expects
      x[i] = d[i * 4 + 2];
      x[n + i] = d[i * 4 + 1];
      x[2 * n + i] = d[i * 4];
    }
  }

  async detect(frame) {
    this.prepare(frame);
    const tensor = new ort.Tensor('float32', this.input, [1, 3, this.size, this.size]);
    const results = await this.session.run({ [this.session.inputNames[0]]: tensor });
    const out = results[this.session.outputNames[0]];
    const data = out.data, stride = out.dims[2], rows = out.dims[1];   // x y w h obj + 80 classes
    // We only need "is there one, and how sure": the best score per class.
    let personConf = 0, phoneConf = 0;
    for (let i = 0; i < rows; i++) {
      const o = i * stride, obj = data[o + 4];
      personConf = Math.max(personConf, obj * data[o + 5 + COCO_PERSON]);
      phoneConf = Math.max(phoneConf, obj * data[o + 5 + COCO_CELL_PHONE]);
    }
    out.dispose?.();
    const person = personConf >= this.cfg.PERSON_MIN_CONFIDENCE;
    const phone = phoneConf >= this.cfg.PHONE_MIN_CONFIDENCE;
    return { person, person_conf: person ? personConf : 0, phone, phone_conf: phone ? phoneConf : 0 };
  }
}

// ---------------- head angles and eyes: MediaPipe Face Landmarker ----------------
export function headAngles(rows, pitchSign = 1) {
  const fx = rows[0][2], fy = rows[1][2], fz = rows[2][2];     // rotated (0, 0, 1)
  const deg = 180 / Math.PI;
  const yaw = Math.atan2(fx, fz) * deg;
  const pitchDown = Math.asin(Math.max(-1, Math.min(1, -fy))) * deg * pitchSign;
  return { yaw, pitchDown };
}

export class MediaPipeFace {
  name = 'face_landmarker';

  static async load(cfg) {
    const landmarker = await FaceLandmarker.createFromOptions({
      wasmLoaderPath: here('./vendor/vision_wasm_internal.js'),
      wasmBinaryPath: `${WASM_ROUTE}vision_wasm_internal.wasm`,
    }, {
      baseOptions: { modelAssetPath: here('./models/face_landmarker.task'), delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    return new MediaPipeFace(cfg, landmarker);
  }

  constructor(cfg, landmarker) {
    this.cfg = cfg;
    this.landmarker = landmarker;
  }

  analyze(frame) {
    const res = this.landmarker.detect(frame);
    if (!res.faceLandmarks.length) return { face: false, yaw_deg: 0, pitch_down_deg: 0, eye_open: 1 };
    const { data } = res.facialTransformationMatrixes[0];
    const { yaw, pitchDown } = headAngles(toRows(data), this.cfg.FACE_PITCH_SIGN);
    const score = (name) => res.faceBlendshapes[0].categories.find((c) => c.categoryName === name)?.score ?? 0;
    const blink = (score('eyeBlinkLeft') + score('eyeBlinkRight')) / 2;
    return { face: true, yaw_deg: yaw, pitch_down_deg: pitchDown, eye_open: 1 - blink };
  }
}

// Python gets the 4x4 matrix as rows. The browser library flattens it column by column
// (the head's position sits at positions 12-14); this puts it back.
const toRows = (d) => [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => d[c * 4 + r]));
