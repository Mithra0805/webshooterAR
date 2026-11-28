import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";

const VISION_WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

/**
 * Real-time MediaPipe Hand Landmarker wrapper supporting webcam <video> feeds
 * (mirrored front / unmirrored rear) and sampled WebXR AR camera canvases.
 */
export class HandTracker {
  constructor() {
    this.landmarker = null;
    this.lastVideoTime = -1;
    this.lastTimestampMs = -1;
    this.isReady = false;
  }

  /**
   * Loads the MediaPipe WASM runtime and HandLandmarker model.
   * Falls back from GPU to CPU delegate if WebGL inference initialization fails.
   * @param {(statusText: string) => void} [onStatus]
   */
  async init(onStatus) {
    if (this.landmarker) {
      this.dispose();
    }

    onStatus?.("Loading MediaPipe vision runtime...");
    const vision = await FilesetResolver.forVisionTasks(VISION_WASM_URL);

    onStatus?.("Downloading hand landmark model...");
    const baseOptions = {
      modelAssetPath: HAND_MODEL_URL,
      delegate: "GPU",
    };

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions,
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      });
    } catch (gpuError) {
      console.warn("GPU HandLandmarker init failed, falling back to CPU delegate:", gpuError);
      onStatus?.("Switching tracker to CPU mode...");
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      });
    }

    this.lastVideoTime = -1;
    this.lastTimestampMs = -1;
    this.isReady = true;
  }

  resetVideoClock() {
    this.lastVideoTime = -1;
  }

  /**
   * Runs detection on a <video> element if a new video frame is available.
   * @param {HTMLVideoElement} videoEl
   * @param {number} timestampMs
   */
  detect(videoEl, timestampMs) {
    if (!this.isReady || !this.landmarker) return null;
    if (videoEl.readyState < 2 || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      return null;
    }

    if (videoEl.currentTime === this.lastVideoTime) {
      return null;
    }
    this.lastVideoTime = videoEl.currentTime;

    const safeTs = Math.max(Math.floor(timestampMs), this.lastTimestampMs + 1);
    this.lastTimestampMs = safeTs;
    return this.landmarker.detectForVideo(videoEl, safeTs);
  }

  /**
   * Runs detection on an offscreen <canvas> (used for WebXR camera-access sampling).
   * @param {HTMLCanvasElement} canvasEl
   * @param {number} timestampMs
   */
  detectCanvas(canvasEl, timestampMs) {
    if (!this.isReady || !this.landmarker || !canvasEl) return null;
    if (canvasEl.width === 0 || canvasEl.height === 0) return null;

    const safeTs = Math.max(Math.floor(timestampMs), this.lastTimestampMs + 1);
    this.lastTimestampMs = safeTs;
    return this.landmarker.detectForVideo(canvasEl, safeTs);
  }

  /**
   * Maps a normalized MediaPipe landmark [0..1] into screen-space [0..1]
   * matching CSS `object-fit: cover` and optional horizontal mirroring (`scaleX(-1)`).
   */
  static mapLandmarkToScreen(
    landmark,
    videoWidth,
    videoHeight,
    viewWidth,
    viewHeight,
    isMirrored = true
  ) {
    const mx = isMirrored ? 1 - landmark.x : landmark.x;
    const ly = landmark.y;

    if (!videoWidth || !videoHeight || !viewWidth || !viewHeight) {
      return { sx: mx, sy: ly };
    }

    const videoAspect = videoWidth / videoHeight;
    const viewAspect = viewWidth / viewHeight;

    let sx = mx;
    let sy = ly;

    if (viewAspect > videoAspect) {
      sy = 0.5 + (ly - 0.5) * (viewAspect / videoAspect);
    } else if (viewAspect < videoAspect) {
      sx = 0.5 + (mx - 0.5) * (videoAspect / viewAspect);
    }

    return { sx, sy };
  }

  /**
   * Computes the web emitter origin (palm/wrist) and estimated screen-space aim target
   * from the tracked hand's landmarks.
   */
  static computeAimData(
    landmarks,
    videoWidth,
    videoHeight,
    viewWidth,
    viewHeight,
    isMirrored = true
  ) {
    const map = (lm) =>
      HandTracker.mapLandmarkToScreen(
        lm,
        videoWidth,
        videoHeight,
        viewWidth,
        viewHeight,
        isMirrored
      );

    const wrist = map(landmarks[0]);
    const indexMcp = map(landmarks[5]);
    const indexTip = map(landmarks[8]);
    const middleMcp = map(landmarks[9]);
    const pinkyMcp = map(landmarks[17]);

    const originSX = wrist.sx * 0.42 + middleMcp.sx * 0.36 + (indexMcp.sx + pinkyMcp.sx) * 0.11;
    const originSY = wrist.sy * 0.42 + middleMcp.sy * 0.36 + (indexMcp.sy + pinkyMcp.sy) * 0.11;

    const idxDx = indexTip.sx - indexMcp.sx;
    const idxDy = indexTip.sy - indexMcp.sy;
    const idxLen = Math.hypot(idxDx, idxDy);

    const palmDx = middleMcp.sx - wrist.sx;
    const palmDy = middleMcp.sy - wrist.sy;
    const palmLen = Math.hypot(palmDx, palmDy);

    let dirX = 0;
    let dirY = -0.3;

    if (idxLen > 0.025) {
      dirX = idxDx / idxLen;
      dirY = idxDy / idxLen;
    } else if (palmLen > 0.02) {
      dirX = palmDx / palmLen;
      dirY = palmDy / palmLen;
    }

    const lateralStrength = Math.min(1, idxLen / 0.13);
    const projectDistance = 0.08 + lateralStrength * 0.25;

    const rawTargetSX = indexTip.sx + dirX * projectDistance;
    const rawTargetSY = indexTip.sy + dirY * projectDistance;

    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

    return {
      originSX: clamp(originSX, 0.02, 0.98),
      originSY: clamp(originSY, 0.02, 0.98),
      targetSX: clamp(rawTargetSX, 0.07, 0.93),
      targetSY: clamp(rawTargetSY, 0.07, 0.93),
      indexTipSX: indexTip.sx,
      indexTipSY: indexTip.sy,
      screenLandmarks: landmarks.map(map),
    };
  }

  dispose() {
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.isReady = false;
    this.lastVideoTime = -1;
    this.lastTimestampMs = -1;
  }
}
