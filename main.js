import { HandTracker } from "./handTracking.js";
import { GestureDetector } from "./gestureDetection.js";
import { WebShooter } from "./webShooter.js";
import { SoundFX } from "./webEffects.js";
import { SurfaceClassifier } from "./surfaceClassifier.js";
import { ARSessionManager, checkWebXRSupport } from "./webxrAR.js";

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const RETICLE_CIRCUMFERENCE = 2 * Math.PI * 36;
const DEMO_TARGET_MODES = ["AUTO", "WALL", "OBJECT"];
const AR_IMPACT_MODES = ["WALL", "OBJECT"];

function detectMobileDevice() {
  return (
    navigator.userAgentData?.mobile === true ||
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && window.matchMedia?.("(pointer: coarse)").matches)
  );
}

const isMobile = detectMobileDevice();
const supportsHaptics = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";

const dom = {
  stage: document.getElementById("app-stage"),
  uiOverlay: document.getElementById("ui-overlay"),
  video: document.getElementById("camera-feed"),
  webCanvas: document.getElementById("web-canvas"),
  hudCanvas: document.getElementById("hud-canvas"),
  reticle: document.getElementById("reticle"),
  reticleProgress: document.getElementById("reticle-progress"),
  reticleTag: document.getElementById("reticle-tag"),
  hudTop: document.getElementById("hud-top"),
  hudBottom: document.getElementById("hud-bottom"),
  modeBadge: document.getElementById("mode-badge"),
  camDot: document.getElementById("cam-dot"),
  camStatusText: document.getElementById("cam-status-text"),
  handDot: document.getElementById("hand-dot"),
  handStatusText: document.getElementById("hand-status-text"),
  shooterPill: document.getElementById("shooter-status-pill"),
  shooterStatusText: document.getElementById("shooter-status-text"),
  webCounter: document.getElementById("web-counter"),
  impactToast: document.getElementById("impact-toast"),
  impactToastText: document.getElementById("impact-toast-text"),
  poseDescText: document.getElementById("pose-desc-text"),
  arCapabilityBadge: document.getElementById("ar-capability-badge"),
  arSupportNote: document.getElementById("ar-support-note"),
  startScreen: document.getElementById("start-screen"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingTitle: document.getElementById("loading-title"),
  loadingDetail: document.getElementById("loading-detail"),
  errorOverlay: document.getElementById("error-overlay"),
  errorBadge: document.getElementById("error-badge"),
  errorTitle: document.getElementById("error-title"),
  errorMessage: document.getElementById("error-message"),
  btnEnterAr: document.getElementById("btn-enter-ar"),
  btnStartCamera: document.getElementById("btn-start-camera"),
  btnRetryCamera: document.getElementById("btn-retry-camera"),
  btnFallbackDemo: document.getElementById("btn-fallback-demo"),
  btnBackHome: document.getElementById("btn-back-home"),
  btnReset: document.getElementById("btn-reset"),
  btnSwitchCam: document.getElementById("btn-switch-cam"),
  btnTargetMode: document.getElementById("btn-target-mode"),
  btnDebugToggle: document.getElementById("btn-debug-toggle"),
  btnDebugFire: document.getElementById("btn-debug-fire"),
  btnSound: document.getElementById("btn-sound"),
  btnVfx: document.getElementById("btn-vfx"),
  btnHaptic: document.getElementById("btn-haptic"),
  btnExitAr: document.getElementById("btn-exit-ar"),
  btnRestart: document.getElementById("btn-restart"),
};

const appState = {
  appMode: "IDLE", // "IDLE" | "CAMERA_DEMO" | "IMMERSIVE_AR"
  lastAttemptedMode: "IMMERSIVE_AR",
  stream: null,
  videoDevices: [],
  activeDeviceId: null,
  desiredFacing: isMobile ? "environment" : "user",
  activeFacing: isMobile ? "environment" : "user",
  isMirrored: !isMobile,
  cameraBusy: false,
  arBusy: false,
  rafId: null,
  isRunning: false,
  vfxEnabled: true,
  soundEnabled: true,
  hapticEnabled: supportsHaptics,
  debugModeEnabled: false,
  demoTargetModeIndex: 0,
  arImpactModeIndex: 0, // 0 = WALL, 1 = OBJECT
  totalFiredCount: 0,
  lastFrameMs: 0,
  smoothAimSX: 0.5,
  smoothAimSY: 0.45,
  smoothOriginSX: 0.5,
  smoothOriginSY: 0.65,
  hasAimLock: false,
  reticleFlashUntil: 0,
  reticleSecureUntil: 0,
  reticleSecureLabel: "SECURED",
  wristFlashUntil: 0,
  toastTimerId: null,
  latestAimData: null,
  latestGestureResult: null,
  latestXRHandOrigin: null,
  lastArHandSeenMs: 0,
  arHandAvailable: false,
};

const handTracker = new HandTracker();
const gestureDetector = new GestureDetector();
const soundFX = new SoundFX();
const surfaceClassifier = new SurfaceClassifier();
const arManager = new ARSessionManager();
const hudCtx = dom.hudCanvas.getContext("2d");

if (supportsHaptics) {
  dom.btnHaptic.classList.remove("hidden");
}

function triggerHaptic(pattern) {
  if (!appState.hapticEnabled || !supportsHaptics) return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Ignore restricted vibration calls
  }
}

function showImpactToast(text, typeClass = "type-launch", durationMs = 2200) {
  if (appState.toastTimerId) {
    clearTimeout(appState.toastTimerId);
    appState.toastTimerId = null;
  }

  dom.impactToast.classList.remove("hidden", "visible", "type-wall", "type-object", "type-launch");
  dom.impactToast.classList.add(typeClass);
  dom.impactToastText.textContent = text;

  requestAnimationFrame(() => {
    dom.impactToast.classList.add("visible");
  });

  appState.toastTimerId = setTimeout(() => {
    dom.impactToast.classList.remove("visible");
    appState.toastTimerId = setTimeout(() => {
      dom.impactToast.classList.add("hidden");
    }, 280);
  }, durationMs);
}

const webShooter = new WebShooter(dom.webCanvas, {
  isMobile,
  resolveImpactType: (targetSX, targetSY) => {
    const viewWidth = dom.stage.clientWidth || window.innerWidth;
    const viewHeight = dom.stage.clientHeight || window.innerHeight;
    const manualMode = DEMO_TARGET_MODES[appState.demoTargetModeIndex];
    return surfaceClassifier.classify(
      dom.video,
      targetSX,
      targetSY,
      viewWidth,
      viewHeight,
      appState.isMirrored,
      manualMode
    );
  },
  onImpact: ({ type }) => {
    soundFX.playImpact(type);
    const now = performance.now();
    appState.reticleSecureUntil = now + 1150;

    if (type === "OBJECT") {
      appState.reticleSecureLabel = "SECURED";
      showImpactToast("TARGET SECURED", "type-object", 2300);
      triggerHaptic([14, 32, 18]);
    } else {
      appState.reticleSecureLabel = "SPIDER";
      showImpactToast("WALL SECURED · SPIDER DEPLOYED", "type-wall", 2500);
      triggerHaptic([16]);
    }
  },
});

function syncCanvasSizes() {
  if (appState.appMode === "IMMERSIVE_AR" || webShooter.renderer.xr.isPresenting) return;
  const width = dom.stage.clientWidth || window.innerWidth;
  const height = dom.stage.clientHeight || window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);

  webShooter.resize(width, height);
  dom.hudCanvas.width = Math.floor(width * dpr);
  dom.hudCanvas.height = Math.floor(height * dpr);
  hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function setLoading(visible, title = "INITIALIZING WEB SHOOTER", detail = "") {
  dom.loadingOverlay.classList.toggle("hidden", !visible);
  dom.loadingTitle.textContent = title;
  dom.loadingDetail.textContent = detail;
}

function showError(title, message, { badge = "SIGNAL INTERRUPTED", showDemoFallback = true } = {}) {
  setLoading(false);
  dom.startScreen.classList.add("hidden");
  dom.hudTop.classList.add("hidden");
  dom.hudBottom.classList.add("hidden");
  dom.reticle.classList.add("hidden");
  dom.impactToast.classList.add("hidden");
  dom.errorBadge.textContent = badge;
  dom.errorTitle.textContent = title;
  dom.errorMessage.textContent = message;
  dom.btnFallbackDemo.classList.toggle("hidden", !showDemoFallback);
  dom.errorOverlay.classList.remove("hidden");
}

function updateModeChrome() {
  const isAR = appState.appMode === "IMMERSIVE_AR";
  dom.stage.classList.toggle("ar-presenting", isAR);
  dom.video.classList.toggle("hidden", isAR);
  dom.hudCanvas.classList.toggle("hidden", isAR);
  if (isAR) {
    dom.reticle.classList.add("hidden");
  }

  dom.modeBadge.textContent = isAR ? "MODE B: IMMERSIVE AR" : "MODE A: CAMERA DEMO";
  dom.modeBadge.classList.toggle("ar-live", isAR);

  dom.btnExitAr.classList.toggle("hidden", !isAR);
  dom.btnRestart.classList.toggle("hidden", isAR);
  dom.btnDebugToggle.classList.toggle("hidden", !isAR);

  if (isAR) {
    dom.btnSwitchCam.classList.add("hidden");
    const arMode = AR_IMPACT_MODES[appState.arImpactModeIndex];
    dom.btnTargetMode.querySelector("span").textContent =
      arMode === "WALL" ? "Impact: Wall" : "Impact: Object";
    dom.btnTargetMode.classList.toggle("mode-wall", arMode === "WALL");
    dom.btnTargetMode.classList.toggle("mode-object", arMode === "OBJECT");
    dom.poseDescText.textContent = "Point at detected surface · Hold Thwip pose to shoot";
  } else {
    const mode = DEMO_TARGET_MODES[appState.demoTargetModeIndex];
    const labelMap = {
      AUTO: "Target: Auto",
      WALL: "Target: Wall",
      OBJECT: "Target: Object",
    };
    dom.btnTargetMode.querySelector("span").textContent = labelMap[mode];
    dom.btnTargetMode.classList.toggle("mode-wall", mode === "WALL");
    dom.btnTargetMode.classList.toggle("mode-object", mode === "OBJECT");
    dom.btnDebugFire.classList.add("hidden");
    dom.poseDescText.textContent = "Index & Pinky out · Middle & Ring curled";
  }
}

function updateHudVisibility(live) {
  dom.hudTop.classList.toggle("hidden", !live);
  dom.hudBottom.classList.toggle("hidden", !live);
}

function updateCameraStatus(live, label) {
  dom.camDot.className = `status-dot ${live ? "live" : "offline"}`;
  dom.camStatusText.textContent = label;
}

function updatePill(pillClass, text) {
  dom.shooterStatusText.textContent = text;
  dom.shooterPill.className = `shooter-pill ${pillClass}`;
}

function updateHandStatus(state, label) {
  dom.handDot.className = `status-dot ${
    state === "READY" || state === "FIRED"
      ? "tracking"
      : state === "WRONG_POSE"
        ? "warn"
        : "offline"
  }`;
  dom.handStatusText.textContent =
    state === "NO_HAND" ? "TRACKER SEARCHING" : "HAND LOCKED";

  if (state === "FIRED") updatePill("state-fired", label);
  else if (state === "READY") updatePill("state-ready", label);
  else if (state === "WRONG_POSE") updatePill("state-pose", label);
  else updatePill("state-idle", label);
}

function bumpWebCounter(count) {
  dom.webCounter.textContent = String(count);
  dom.webCounter.classList.remove("pop");
  void dom.webCounter.offsetWidth;
  dom.webCounter.classList.add("pop");
}

function inferFacingFromTrack(track, fallbackFacing) {
  const settings = track?.getSettings?.() || {};
  if (settings.facingMode === "environment" || settings.facingMode === "user") {
    return settings.facingMode;
  }
  const label = (track?.label || "").toLowerCase();
  if (/back|rear|environment|world/.test(label)) return "environment";
  if (/front|user|face|facetime|integrated|webcam/.test(label)) return "user";
  return fallbackFacing;
}

async function refreshVideoDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    appState.videoDevices = devices.filter((d) => d.kind === "videoinput");
    const canSwitch =
      appState.appMode === "CAMERA_DEMO" && (appState.videoDevices.length > 1 || isMobile);
    dom.btnSwitchCam.classList.toggle("hidden", !canSwitch);
    return appState.videoDevices;
  } catch {
    dom.btnSwitchCam.classList.toggle(
      "hidden",
      !(appState.appMode === "CAMERA_DEMO" && isMobile)
    );
    return [];
  }
}

function stopCameraStream() {
  if (appState.stream) {
    appState.stream.getTracks().forEach((track) => track.stop());
    appState.stream = null;
  }
  dom.video.srcObject = null;
}

async function waitForVideoReady() {
  await new Promise((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("VIDEO_PLAYBACK_ERROR"));
    };
    const cleanup = () => {
      dom.video.removeEventListener("loadedmetadata", onLoaded);
      dom.video.removeEventListener("error", onError);
    };
    dom.video.addEventListener("loadedmetadata", onLoaded);
    dom.video.addEventListener("error", onError);
  });

  await dom.video.play();
}

function buildVideoConstraints({ deviceId = null, facingMode = "environment", exactFacing = false }) {
  const base = {
    width: { ideal: isMobile ? 960 : 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 },
  };
  if (deviceId) {
    return { ...base, deviceId: { exact: deviceId } };
  }
  return {
    ...base,
    facingMode: exactFacing ? { exact: facingMode } : { ideal: facingMode },
  };
}

async function startCameraStream(desiredFacing = appState.desiredFacing, { exactFacing = false } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("UNSUPPORTED_BROWSER");
  }

  stopCameraStream();

  let stream = null;
  let primaryError = null;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: buildVideoConstraints({ facingMode: desiredFacing, exactFacing }),
    });
  } catch (err) {
    primaryError = err;
    if (
      err?.name === "OverconstrainedError" ||
      err?.name === "NotFoundError" ||
      err?.name === "ConstraintNotSatisfiedError"
    ) {
      const devices = await refreshVideoDevices();
      if (devices.length > 0) {
        const pattern =
          desiredFacing === "environment"
            ? /back|rear|environment|world/i
            : /front|user|face|webcam|integrated/i;
        const matched =
          devices.find((d) => pattern.test(d.label) && d.deviceId !== appState.activeDeviceId) ||
          devices.find((d) => d.deviceId !== appState.activeDeviceId) ||
          devices[0];

        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: buildVideoConstraints({ deviceId: matched.deviceId }),
        });
      }
    }
  }

  if (!stream) {
    throw primaryError || new Error("NotFoundError");
  }

  appState.stream = stream;
  dom.video.srcObject = stream;
  await waitForVideoReady();

  const activeTrack = stream.getVideoTracks()[0];
  const settings = activeTrack?.getSettings?.() || {};
  appState.activeDeviceId = settings.deviceId || null;

  const actualFacing = inferFacingFromTrack(activeTrack, desiredFacing);
  appState.activeFacing = actualFacing;
  appState.desiredFacing = actualFacing;
  appState.isMirrored = actualFacing === "user";

  dom.video.classList.toggle("mirrored", appState.isMirrored);

  await refreshVideoDevices();
  handTracker.resetVideoClock();
  syncCanvasSizes();

  const isRear = actualFacing === "environment";
  updateCameraStatus(true, isRear ? "REAR LIVE" : "FRONT LIVE");
  dom.btnSwitchCam.querySelector("span").textContent = isRear ? "CAM: REAR" : "CAM: FRONT";
}

function formatCameraError(err) {
  const name = err?.name || err?.message || "";
  if (name === "UNSUPPORTED_BROWSER" || !window.isSecureContext) {
    return {
      title: "HTTPS or Localhost Required",
      message:
        "Browser camera and WebXR access require a secure HTTPS connection (or localhost).",
    };
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      title: "Camera Permission Denied",
      message:
        "Camera access was blocked. Allow permission in your browser settings and try again.",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      title: "No Camera Detected",
      message: "No camera device was found on this device.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      title: "Camera Unavailable",
      message:
        "Your camera is currently in use by another app or failed to start. Close other camera apps and retry.",
    };
  }
  return {
    title: "Unable to Start Camera Demo",
    message: err?.message || "An unexpected error occurred while starting camera or hand tracking.",
  };
}

function drawHandOverlay(aimData, gestureResult, nowMs, viewWidth, viewHeight) {
  hudCtx.clearRect(0, 0, viewWidth, viewHeight);
  if (!appState.vfxEnabled || !aimData || appState.appMode !== "CAMERA_DEMO") return;

  const pts = aimData.screenLandmarks;
  const isReady = gestureResult.state === "READY" || gestureResult.state === "FIRED";
  const isFlashing = nowMs < appState.wristFlashUntil;

  hudCtx.save();
  hudCtx.lineWidth = isReady ? 2 : 1.3;
  hudCtx.strokeStyle = isReady
    ? "rgba(251, 113, 133, 0.72)"
    : "rgba(226, 232, 240, 0.34)";

  hudCtx.beginPath();
  for (const [a, b] of HAND_CONNECTIONS) {
    const pa = pts[a];
    const pb = pts[b];
    hudCtx.moveTo(pa.sx * viewWidth, pa.sy * viewHeight);
    hudCtx.lineTo(pb.sx * viewWidth, pb.sy * viewHeight);
  }
  hudCtx.stroke();

  const ox = aimData.originSX * viewWidth;
  const oy = aimData.originSY * viewHeight;

  if (isFlashing) {
    const flashGrad = hudCtx.createRadialGradient(ox, oy, 2, ox, oy, 38);
    flashGrad.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    flashGrad.addColorStop(0.45, "rgba(251, 113, 133, 0.65)");
    flashGrad.addColorStop(1, "rgba(225, 29, 72, 0)");
    hudCtx.beginPath();
    hudCtx.arc(ox, oy, 38, 0, Math.PI * 2);
    hudCtx.fillStyle = flashGrad;
    hudCtx.fill();
  }

  hudCtx.beginPath();
  hudCtx.arc(ox, oy, isReady ? 10 : 6, 0, Math.PI * 2);
  hudCtx.fillStyle = isReady ? "rgba(225, 29, 72, 0.48)" : "rgba(248, 250, 252, 0.2)";
  hudCtx.fill();
  hudCtx.lineWidth = 1.6;
  hudCtx.strokeStyle = isReady ? "#fb7185" : "rgba(248, 250, 252, 0.65)";
  hudCtx.stroke();

  const tx = appState.smoothAimSX * viewWidth;
  const ty = appState.smoothAimSY * viewHeight;
  hudCtx.setLineDash([4, 6]);
  hudCtx.lineWidth = 1.2;
  hudCtx.strokeStyle = isReady
    ? "rgba(251, 113, 133, 0.55)"
    : "rgba(255, 255, 255, 0.16)";
  hudCtx.beginPath();
  hudCtx.moveTo(ox, oy);
  hudCtx.lineTo(tx, ty);
  hudCtx.stroke();
  hudCtx.restore();
}

function updateReticle(aimData, gestureResult, nowMs, viewWidth, viewHeight) {
  if (appState.appMode !== "CAMERA_DEMO" || !aimData) {
    dom.reticle.classList.add("hidden");
    return;
  }

  dom.reticle.classList.remove("hidden");
  dom.reticle.style.left = `${appState.smoothAimSX * viewWidth}px`;
  dom.reticle.style.top = `${appState.smoothAimSY * viewHeight}px`;

  const offset = RETICLE_CIRCUMFERENCE * (1 - gestureResult.lockProgress);
  dom.reticleProgress.style.strokeDashoffset = `${offset}`;

  const isReady = gestureResult.state === "READY";
  const isFired = nowMs < appState.reticleFlashUntil || gestureResult.state === "FIRED";
  const isSecured = nowMs < appState.reticleSecureUntil;

  dom.reticle.classList.toggle("is-ready", isReady || isFired);
  dom.reticle.classList.toggle("is-fired", nowMs < appState.reticleFlashUntil);
  dom.reticle.classList.toggle("is-secured", isSecured);

  if (isSecured) {
    dom.reticleTag.textContent = appState.reticleSecureLabel;
  } else if (isFired) {
    dom.reticleTag.textContent = "THWIP";
  } else if (isReady) {
    dom.reticleTag.textContent = "LOCKED";
  } else {
    dom.reticleTag.textContent = "AIM";
  }
}

/* ============================================================================
   MODE A: CAMERA DEMO LOOP
   ============================================================================ */
function cameraDemoLoop(nowMs) {
  if (!appState.isRunning || appState.appMode !== "CAMERA_DEMO") return;

  const dtSec = appState.lastFrameMs ? (nowMs - appState.lastFrameMs) / 1000 : 0.016;
  appState.lastFrameMs = nowMs;

  const viewWidth = dom.stage.clientWidth || window.innerWidth;
  const viewHeight = dom.stage.clientHeight || window.innerHeight;

  const detection = handTracker.detect(dom.video, nowMs);
  if (detection !== null) {
    const gestureResult = gestureDetector.update(detection, nowMs);
    updateHandStatus(gestureResult.state, gestureResult.hudLabel);

    let aimData = null;
    if (gestureResult.hasHand && gestureResult.activeHandIndex >= 0) {
      const handLandmarks = detection.landmarks[gestureResult.activeHandIndex];
      aimData = HandTracker.computeAimData(
        handLandmarks,
        dom.video.videoWidth,
        dom.video.videoHeight,
        viewWidth,
        viewHeight,
        appState.isMirrored
      );

      const alpha = appState.hasAimLock ? 0.34 : 1;
      appState.smoothAimSX += (aimData.targetSX - appState.smoothAimSX) * alpha;
      appState.smoothAimSY += (aimData.targetSY - appState.smoothAimSY) * alpha;
      appState.smoothOriginSX += (aimData.originSX - appState.smoothOriginSX) * alpha;
      appState.smoothOriginSY += (aimData.originSY - appState.smoothOriginSY) * alpha;
      appState.hasAimLock = true;

      if (gestureResult.state === "READY" && gestureResult.lockProgress > 0.25) {
        soundFX.playReady(nowMs);
      }

      if (gestureResult.shouldFire) {
        webShooter.shootWeb(
          appState.smoothOriginSX,
          appState.smoothOriginSY,
          appState.smoothAimSX,
          appState.smoothAimSY
        );
        soundFX.playThwip();
        triggerHaptic(18);
        appState.totalFiredCount += 1;
        appState.reticleFlashUntil = nowMs + 240;
        appState.wristFlashUntil = nowMs + 180;
        bumpWebCounter(appState.totalFiredCount);
        showImpactToast("WEB DEPLOYED", "type-launch", 700);
      }
    } else {
      appState.hasAimLock = false;
    }

    drawHandOverlay(aimData, gestureResult, nowMs, viewWidth, viewHeight);
    updateReticle(aimData, gestureResult, nowMs, viewWidth, viewHeight);
    appState.latestAimData = aimData;
    appState.latestGestureResult = gestureResult;
  } else if (appState.latestAimData && appState.latestGestureResult) {
    updateReticle(appState.latestAimData, appState.latestGestureResult, nowMs, viewWidth, viewHeight);
  }

  webShooter.update(dtSec, true);
  appState.rafId = requestAnimationFrame(cameraDemoLoop);
}

/* ============================================================================
   MODE B: IMMERSIVE WEBXR AR LOOP
   ============================================================================ */
function fireSpatialWebFromCurrentHit(aimData = null, xrHandOrigin = null) {
  if (!arManager.hasSurface || !arManager.latestHitResult) {
    showImpactToast("NO SURFACE DETECTED", "type-launch", 1400);
    return false;
  }

  const originWorld = arManager.computeSpatialOrigin(webShooter.camera, aimData, xrHandOrigin);
  const anchorPromise = arManager.createAnchorForCurrentHit();
  const impactType = AR_IMPACT_MODES[appState.arImpactModeIndex];

  webShooter.shootWebSpatial({
    originWorld,
    targetWorld: arManager.latestHitPos,
    surfaceQuat: arManager.latestHitQuat,
    anchorPromise,
    impactType,
  });

  soundFX.playThwip();
  triggerHaptic(18);
  appState.totalFiredCount += 1;
  bumpWebCounter(appState.totalFiredCount);
  showImpactToast("WEB DEPLOYED", "type-launch", 750);
  return true;
}

function arRenderLoop(timestampMs, xrFrame) {
  if (!appState.isRunning || appState.appMode !== "IMMERSIVE_AR") return;

  const dtSec = appState.lastFrameMs ? (timestampMs - appState.lastFrameMs) / 1000 : 0.016;
  appState.lastFrameMs = timestampMs;

  if (xrFrame) {
    const arInfo = arManager.updateFrame(timestampMs, xrFrame, handTracker);
    webShooter.updateSpatialAnchors(xrFrame, arManager.localRefSpace);

    // Update surface detection status indicator
    updateCameraStatus(
      arInfo.hasSurface,
      arInfo.hasSurface ? "SURFACE DETECTED" : "SCAN ENVIRONMENT"
    );

    const hasTrackableSource = arInfo.handTrackingSource !== "UNAVAILABLE";
    appState.arHandAvailable = hasTrackableSource;
    const showDebugFire = appState.debugModeEnabled || !hasTrackableSource;
    dom.btnDebugFire.classList.toggle("hidden", !showDebugFire);

    if (arInfo.handResult) {
      appState.lastArHandSeenMs = timestampMs;
      const gestureResult = gestureDetector.update(arInfo.handResult, timestampMs);
      appState.latestGestureResult = gestureResult;

      let aimData = null;
      if (gestureResult.hasHand && gestureResult.activeHandIndex >= 0) {
        const handLandmarks = arInfo.handResult.landmarks[gestureResult.activeHandIndex];
        aimData = HandTracker.computeAimData(
          handLandmarks,
          256,
          192,
          dom.stage.clientWidth || window.innerWidth,
          dom.stage.clientHeight || window.innerHeight,
          false
        );
        appState.latestAimData = aimData;
      }

      appState.latestXRHandOrigin = arInfo.xrHandWorldOrigin;
      arManager.setReticleReadyState(gestureResult.state === "READY");

      if (gestureResult.state === "READY" && gestureResult.lockProgress > 0.25) {
        soundFX.playReady(timestampMs);
      }

      if (gestureResult.shouldFire) {
        if (arInfo.hasSurface) {
          fireSpatialWebFromCurrentHit(aimData, arInfo.xrHandWorldOrigin);
        } else {
          updatePill("state-pose", "NO SURFACE DETECTED");
          showImpactToast("AIM AT A DETECTED SURFACE", "type-launch", 1400);
        }
      }

      // Sync central HUD pill honestly for AR state
      if (gestureResult.state === "FIRED") {
        updateHandStatus("FIRED", "WEB FIRED");
      } else if (gestureResult.state === "READY") {
        if (arInfo.hasSurface) {
          updateHandStatus("READY", "WEB SHOOTER READY");
        } else {
          dom.handDot.className = "status-dot warn";
          dom.handStatusText.textContent = "HAND LOCKED";
          updatePill("state-pose", "NO SURFACE DETECTED");
        }
      } else if (gestureResult.state === "WRONG_POSE") {
        updateHandStatus(
          "WRONG_POSE",
          arInfo.hasSurface ? "SURFACE DETECTED · MAKE POSE" : "SCAN YOUR ENVIRONMENT"
        );
      } else {
        updateHandStatus(
          "NO_HAND",
          arInfo.hasSurface ? "SURFACE DETECTED" : "SCAN YOUR ENVIRONMENT"
        );
      }
    } else if (!hasTrackableSource) {
      dom.handDot.className = "status-dot offline";
      dom.handStatusText.textContent = "AR HAND N/A (DEBUG)";
      arManager.setReticleReadyState(false);
      if (arInfo.hasSurface) {
        updatePill("state-surface", "SURFACE DETECTED");
      } else {
        updatePill("state-idle", "SCAN YOUR ENVIRONMENT");
      }
    } else if (timestampMs - appState.lastArHandSeenMs > 450) {
      arManager.setReticleReadyState(false);
      dom.handDot.className = "status-dot offline";
      dom.handStatusText.textContent = "TRACKER SEARCHING";
      updatePill(
        arInfo.hasSurface ? "state-surface" : "state-idle",
        arInfo.hasSurface ? "SURFACE DETECTED" : "SCAN YOUR ENVIRONMENT"
      );
    }
  }

  webShooter.update(dtSec, false);
  webShooter.renderer.render(webShooter.scene, webShooter.camera);
}

/* ============================================================================
   MODE LAUNCHERS & CLEANUP
   ============================================================================ */
async function launchCameraDemo() {
  if (appState.cameraBusy || appState.arBusy) return;
  appState.cameraBusy = true;
  appState.lastAttemptedMode = "CAMERA_DEMO";

  soundFX.unlock();
  dom.startScreen.classList.add("hidden");
  dom.errorOverlay.classList.add("hidden");
  setLoading(
    true,
    "INITIALIZING CAMERA DEMO",
    isMobile ? "Starting rear camera..." : "Requesting webcam access..."
  );

  try {
    if (arManager.isActive) {
      await arManager.exit();
    }

    appState.appMode = "CAMERA_DEMO";
    updateModeChrome();

    await startCameraStream(appState.desiredFacing, { exactFacing: false });

    if (!handTracker.isReady) {
      await handTracker.init((status) => {
        setLoading(true, "CALIBRATING HAND TRACKER", status);
      });
    }

    syncCanvasSizes();
    gestureDetector.reset();
    appState.hasAimLock = false;
    appState.latestAimData = null;
    appState.latestGestureResult = null;
    appState.isRunning = true;
    appState.lastFrameMs = 0;

    setLoading(false);
    updateHudVisibility(true);
    updateHandStatus("NO_HAND", "SHOW YOUR HAND");

    if (appState.rafId) cancelAnimationFrame(appState.rafId);
    appState.rafId = requestAnimationFrame(cameraDemoLoop);
  } catch (err) {
    console.error("Camera Demo launch error:", err);
    appState.isRunning = false;
    appState.appMode = "IDLE";
    stopCameraStream();
    updateCameraStatus(false, "CAMERA OFFLINE");
    const { title, message } = formatCameraError(err);
    showError(title, message, { badge: "CAMERA DEMO ERROR", showDemoFallback: false });
  } finally {
    appState.cameraBusy = false;
  }
}

async function launchImmersiveAR() {
  if (appState.arBusy || appState.cameraBusy) return;
  appState.arBusy = true;
  appState.lastAttemptedMode = "IMMERSIVE_AR";

  soundFX.unlock();
  dom.startScreen.classList.add("hidden");
  dom.errorOverlay.classList.add("hidden");
  setLoading(true, "INITIALIZING AR", "Checking WebXR & ARCore support...");

  try {
    // Ensure webcam demo stream is completely stopped before requesting WebXR
    appState.isRunning = false;
    if (appState.rafId) {
      cancelAnimationFrame(appState.rafId);
      appState.rafId = null;
    }
    stopCameraStream();
    webShooter.resetWebs();
    appState.totalFiredCount = 0;
    dom.webCounter.textContent = "0";

    const sessionMeta = await arManager.start({
      renderer: webShooter.renderer,
      scene: webShooter.scene,
      domOverlayRoot: dom.uiOverlay,
      onStatus: (text) => setLoading(true, "INITIALIZING AR", text),
      onSessionEnd: handleARSessionEnded,
    });

    // Initialize MediaPipe Hand Landmarker if WebXR camera-access or hand-tracking is active
    if ((sessionMeta.hasCameraAccess || sessionMeta.enabledFeatures.includes("hand-tracking")) && !handTracker.isReady) {
      try {
        await handTracker.init((status) => {
          setLoading(true, "CALIBRATING AR HAND TRACKER", status);
        });
      } catch (trackerErr) {
        console.warn("MediaPipe init skipped during AR; falling back to debug trigger:", trackerErr);
      }
    }

    appState.appMode = "IMMERSIVE_AR";
    appState.isRunning = true;
    appState.lastFrameMs = 0;
    appState.latestAimData = null;
    appState.latestGestureResult = null;
    appState.latestXRHandOrigin = null;
    appState.lastArHandSeenMs = 0;
    gestureDetector.reset();

    updateModeChrome();
    setLoading(false);
    updateHudVisibility(true);
    updateCameraStatus(false, "SCAN ENVIRONMENT");
    updatePill("state-idle", "SCAN YOUR ENVIRONMENT");

    if (sessionMeta.hasCameraAccess) {
      dom.handStatusText.textContent = "AR HAND READY";
      showImpactToast("AR ACTIVE · SCAN A SURFACE", "type-wall", 2200);
    } else {
      dom.handStatusText.textContent = "AR HAND N/A (DEBUG)";
      showImpactToast("AR ACTIVE · DEBUG SHOT ENABLED", "type-launch", 2400);
    }

    webShooter.renderer.setAnimationLoop(arRenderLoop);
  } catch (err) {
    console.error("Immersive AR launch error:", err);
    appState.isRunning = false;
    appState.appMode = "IDLE";
    updateModeChrome();
    await arManager.exit();

    let title = "Immersive AR Unavailable";
    let message =
      err?.message ||
      "Unable to start a WebXR immersive-ar session. Use an ARCore-supported Android phone with Google Chrome over HTTPS.";

    if (err?.name === "NotAllowedError" || err?.name === "SecurityError") {
      title = "AR Permission Denied";
      message =
        "Camera or spatial tracking permission was denied. Allow permissions in Chrome and try again, or open Camera Demo Mode.";
    } else if (err?.code === "AR_UNSUPPORTED" || err?.name === "NotSupportedError") {
      title = "WebXR AR Not Supported";
      message =
        "This browser or device does not support WebXR immersive-ar. Spatial AR requires an ARCore-compatible Android device with Google Chrome over HTTPS. You can test hand tracking in Camera Demo Mode.";
    }

    showError(title, message, { badge: "WEBXR AR", showDemoFallback: true });
  } finally {
    appState.arBusy = false;
  }
}

function handleARSessionEnded() {
  webShooter.renderer.setAnimationLoop(null);
  appState.isRunning = false;
  appState.appMode = "IDLE";
  webShooter.resetWebs();
  appState.totalFiredCount = 0;
  dom.webCounter.textContent = "0";
  dom.impactToast.classList.add("hidden");
  updateHudVisibility(false);
  updateModeChrome();
  syncCanvasSizes();
  dom.startScreen.classList.remove("hidden");
}

async function switchCamera() {
  if (appState.cameraBusy || appState.appMode !== "CAMERA_DEMO") return;
  appState.cameraBusy = true;

  const nextFacing = appState.activeFacing === "environment" ? "user" : "environment";
  const previousFacing = appState.activeFacing;

  setLoading(
    true,
    "SWITCHING CAMERA",
    nextFacing === "environment" ? "Activating rear camera..." : "Activating front camera..."
  );

  try {
    await startCameraStream(nextFacing, { exactFacing: true });
    gestureDetector.reset();
    appState.hasAimLock = false;
    appState.latestAimData = null;
    appState.latestGestureResult = null;
    hudCtx.clearRect(0, 0, dom.stage.clientWidth, dom.stage.clientHeight);
    setLoading(false);
    showImpactToast(
      appState.activeFacing === "environment" ? "REAR CAMERA ACTIVE" : "FRONT CAMERA MIRRORED",
      "type-launch",
      1500
    );
  } catch (err) {
    console.warn("Switch camera failed, attempting to restore previous camera:", err);
    try {
      await startCameraStream(previousFacing, { exactFacing: false });
      setLoading(false);
      showImpactToast("SINGLE CAMERA ONLY", "type-launch", 1600);
    } catch (restoreErr) {
      appState.isRunning = false;
      stopCameraStream();
      updateCameraStatus(false, "CAMERA OFFLINE");
      const { title, message } = formatCameraError(restoreErr);
      showError(title, message, { badge: "CAMERA SWITCH ERROR", showDemoFallback: false });
    }
  } finally {
    appState.cameraBusy = false;
  }
}

function handleResetWebs() {
  webShooter.resetWebs();
  appState.totalFiredCount = 0;
  dom.webCounter.textContent = "0";
  dom.impactToast.classList.remove("visible");
  dom.impactToast.classList.add("hidden");
}

function handleCycleTargetMode() {
  if (appState.appMode === "IMMERSIVE_AR") {
    appState.arImpactModeIndex = (appState.arImpactModeIndex + 1) % AR_IMPACT_MODES.length;
    updateModeChrome();
    return;
  }

  appState.demoTargetModeIndex = (appState.demoTargetModeIndex + 1) % DEMO_TARGET_MODES.length;
  updateModeChrome();
}

function handleToggleDebug() {
  appState.debugModeEnabled = !appState.debugModeEnabled;
  dom.btnDebugToggle.classList.toggle("active", appState.debugModeEnabled);
  dom.btnDebugToggle.setAttribute("aria-pressed", String(appState.debugModeEnabled));
  dom.btnDebugToggle.querySelector("span").textContent = `Debug: ${appState.debugModeEnabled ? "ON" : "OFF"}`;
  const showFire = appState.debugModeEnabled || !appState.arHandAvailable;
  dom.btnDebugFire.classList.toggle("hidden", !(appState.appMode === "IMMERSIVE_AR" && showFire));
}

function handleDebugFire() {
  if (appState.appMode !== "IMMERSIVE_AR") return;
  fireSpatialWebFromCurrentHit(appState.latestAimData, appState.latestXRHandOrigin);
}

function handleToggleSound() {
  soundFX.unlock();
  appState.soundEnabled = !appState.soundEnabled;
  soundFX.setEnabled(appState.soundEnabled);
  dom.btnSound.classList.toggle("active", appState.soundEnabled);
  dom.btnSound.setAttribute("aria-pressed", String(appState.soundEnabled));
  dom.btnSound.querySelector("span").textContent = `Sound: ${appState.soundEnabled ? "ON" : "OFF"}`;
}

function handleToggleVfx() {
  appState.vfxEnabled = !appState.vfxEnabled;
  webShooter.setVfxEnabled(appState.vfxEnabled);
  dom.btnVfx.classList.toggle("active", appState.vfxEnabled);
  dom.btnVfx.setAttribute("aria-pressed", String(appState.vfxEnabled));
  dom.btnVfx.querySelector("span").textContent = `VFX: ${appState.vfxEnabled ? "ON" : "OFF"}`;
  if (!appState.vfxEnabled) {
    hudCtx.clearRect(0, 0, dom.stage.clientWidth, dom.stage.clientHeight);
  }
}

function handleToggleHaptic() {
  appState.hapticEnabled = !appState.hapticEnabled;
  dom.btnHaptic.classList.toggle("active", appState.hapticEnabled);
  dom.btnHaptic.setAttribute("aria-pressed", String(appState.hapticEnabled));
  dom.btnHaptic.querySelector("span").textContent = `Vibrate: ${appState.hapticEnabled ? "ON" : "OFF"}`;
  if (appState.hapticEnabled) triggerHaptic(15);
}

async function handleExitAR() {
  await arManager.exit();
}

async function handleRestartCameraDemo() {
  if (appState.cameraBusy) return;
  appState.isRunning = false;
  if (appState.rafId) {
    cancelAnimationFrame(appState.rafId);
    appState.rafId = null;
  }
  handleResetWebs();
  stopCameraStream();
  handTracker.dispose();
  gestureDetector.reset();
  hudCtx.clearRect(0, 0, dom.stage.clientWidth, dom.stage.clientHeight);
  await launchCameraDemo();
}

async function initCapabilityBadge() {
  const support = await checkWebXRSupport();
  dom.arCapabilityBadge.classList.remove("checking", "supported", "unsupported");

  if (support.isSupported) {
    dom.arCapabilityBadge.classList.add("supported");
    dom.arCapabilityBadge.textContent = "WEBXR IMMERSIVE-AR READY";
    dom.arSupportNote.textContent =
      "WebXR immersive-ar detected. Tap ENTER AR MODE for real-world surface hit testing and anchored 3D webs.";
  } else {
    dom.arCapabilityBadge.classList.add("unsupported");
    dom.arCapabilityBadge.textContent = isMobile
      ? "WEBXR AR UNAVAILABLE ON THIS BROWSER"
      : "DESKTOP DETECTED · NO SPATIAL AR";
    dom.arSupportNote.textContent = `${support.reason} Use CAMERA DEMO MODE on desktop or unsupported browsers.`;
  }
}

// Event Bindings
dom.btnEnterAr.addEventListener("click", launchImmersiveAR);
dom.btnStartCamera.addEventListener("click", launchCameraDemo);
dom.btnRetryCamera.addEventListener("click", () => {
  if (appState.lastAttemptedMode === "IMMERSIVE_AR") {
    launchImmersiveAR();
  } else {
    launchCameraDemo();
  }
});
dom.btnFallbackDemo.addEventListener("click", launchCameraDemo);
dom.btnBackHome.addEventListener("click", () => {
  dom.errorOverlay.classList.add("hidden");
  dom.startScreen.classList.remove("hidden");
});

dom.btnReset.addEventListener("click", handleResetWebs);
dom.btnSwitchCam.addEventListener("click", switchCamera);
dom.btnTargetMode.addEventListener("click", handleCycleTargetMode);
dom.btnDebugToggle.addEventListener("click", handleToggleDebug);
dom.btnDebugFire.addEventListener("click", handleDebugFire);
dom.btnSound.addEventListener("click", handleToggleSound);
dom.btnVfx.addEventListener("click", handleToggleVfx);
dom.btnHaptic.addEventListener("click", handleToggleHaptic);
dom.btnExitAr.addEventListener("click", handleExitAR);
dom.btnRestart.addEventListener("click", handleRestartCameraDemo);

window.addEventListener("resize", syncCanvasSizes);
window.addEventListener("orientationchange", () => {
  setTimeout(syncCanvasSizes, 120);
});
window.screen?.orientation?.addEventListener?.("change", () => {
  setTimeout(syncCanvasSizes, 120);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    appState.lastFrameMs = performance.now();
  }
});

syncCanvasSizes();
initCapabilityBadge();
