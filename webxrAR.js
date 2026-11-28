import * as THREE from "three";
import { disposeObject3D } from "./webEffects.js";

// Mapping from WebXR XRHand joint names -> MediaPipe 21-landmark indices
const XR_TO_MEDIAPIPE_JOINTS = [
  "wrist",
  "thumb-metacarpal",
  "thumb-phalanx-proximal",
  "thumb-phalanx-distal",
  "thumb-tip",
  "index-finger-metacarpal",
  "index-finger-phalanx-proximal",
  "index-finger-phalanx-intermediate",
  "index-finger-tip",
  "middle-finger-metacarpal",
  "middle-finger-phalanx-proximal",
  "middle-finger-phalanx-intermediate",
  "middle-finger-tip",
  "ring-finger-metacarpal",
  "ring-finger-phalanx-proximal",
  "ring-finger-phalanx-intermediate",
  "ring-finger-tip",
  "pinky-finger-metacarpal",
  "pinky-finger-phalanx-proximal",
  "pinky-finger-phalanx-intermediate",
  "pinky-finger-tip",
];

/**
 * Checks browser WebXR Device API availability and `immersive-ar` support.
 */
export async function checkWebXRSupport() {
  if (!window.isSecureContext) {
    return {
      hasXR: false,
      isSupported: false,
      reason: "HTTPS or localhost is required for WebXR immersive AR.",
    };
  }
  if (!("xr" in navigator) || !navigator.xr) {
    return {
      hasXR: false,
      isSupported: false,
      reason: "WebXR Device API (navigator.xr) is not available in this browser.",
    };
  }
  try {
    const supported = await navigator.xr.isSessionSupported("immersive-ar");
    return {
      hasXR: true,
      isSupported: Boolean(supported),
      reason: supported
        ? "WebXR immersive-ar supported."
        : "This device or browser does not support immersive-ar (requires Android Chrome + ARCore).",
    };
  } catch (err) {
    return {
      hasXR: true,
      isSupported: false,
      reason: err?.message || "Unable to verify immersive-ar support.",
    };
  }
}

/**
 * Lightweight WebGL2 offscreen sampler that reads downscaled 256x192 frames
 * from WebXR `view.camera` opaque textures for MediaPipe Hand Landmarker
 * without stalling the AR render loop.
 */
class ARCameraSampler {
  constructor(gl, width = 256, height = 192) {
    this.gl = gl;
    this.width = width;
    this.height = height;
    this.pixelBuffer = new Uint8Array(width * height * 4);
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext("2d");
    this.imageData = this.ctx.createImageData(width, height);

    this.fbo = null;
    this.colorTex = null;
    this.program = null;
    this.vbo = null;
    this.posLoc = -1;
    this.texLoc = null;
    this.ready = false;

    this.#initGL();
  }

  #initGL() {
    const gl = this.gl;
    if (!gl) return;

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        // Flip V so gl.readPixels produces top-down upright image for MediaPipe
        vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec2 vUv;
      uniform sampler2D uCamTex;
      void main() {
        gl_FragColor = texture2D(uCamTex, vUv);
      }
    `;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return;
    }

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const colorTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, colorTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      this.width,
      this.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(colorTex);
      gl.deleteBuffer(vbo);
      gl.deleteProgram(prog);
      return;
    }

    this.program = prog;
    this.vbo = vbo;
    this.colorTex = colorTex;
    this.fbo = fbo;
    this.posLoc = gl.getAttribLocation(prog, "aPos");
    this.texLoc = gl.getUniformLocation(prog, "uCamTex");
    this.ready = true;
  }

  /**
   * Copies the opaque WebXR camera texture into the reusable 256x192 2D canvas.
   */
  sampleCameraTexture(cameraTexture, renderer) {
    if (!this.ready || !cameraTexture) return false;
    const gl = this.gl;

    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevViewport = gl.getParameter(gl.VIEWPORT);
    const prevProg = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);

    try {
      if (prevVao !== null) gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, this.width, this.height);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cameraTexture);
      gl.uniform1i(this.texLoc, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.enableVertexAttribArray(this.posLoc);
      gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, this.pixelBuffer);
      this.imageData.data.set(this.pixelBuffer);
      this.ctx.putImageData(this.imageData, 0, 0);
      return true;
    } catch {
      return false;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      if (prevViewport) {
        gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
      }
      gl.useProgram(prevProg);
      if (prevVao !== null) gl.bindVertexArray(prevVao);
      renderer?.resetState();
    }
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.colorTex) gl.deleteTexture(this.colorTex);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.program) gl.deleteProgram(this.program);
    this.ready = false;
  }
}

/**
 * Manages the WebXR `immersive-ar` session lifecycle, Hit Test surface detection,
 * spatial 3D reticle, WebXR Anchors, and AR hand tracking integration.
 */
export class ARSessionManager {
  constructor() {
    this.session = null;
    this.localRefSpace = null;
    this.viewerRefSpace = null;
    this.hitTestSource = null;
    this.xrWebGLBinding = null;
    this.cameraSampler = null;
    this.scene = null;
    this.renderer = null;

    this.reticle = null;
    this.reticleInnerMat = null;
    this.reticleOuterMat = null;
    this.hasSurface = false;
    this.latestHitResult = null;
    this.latestHitPos = new THREE.Vector3();
    this.latestHitQuat = new THREE.Quaternion();
    this.smoothReticlePos = new THREE.Vector3();
    this.smoothReticleQuat = new THREE.Quaternion();
    this.reticleInitialized = false;

    this.lastCamSampleMs = 0;
    this.sampleIntervalMs = 85; // ~11-12 Hz MediaPipe sampling keeps AR render loop smooth
    this.hasCameraAccess = false;
    this.hasXRHand = false;

    this._tmpMat = new THREE.Matrix4();
    this._tmpPos = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpScale = new THREE.Vector3();
  }

  get isActive() {
    return this.session !== null;
  }

  #createSpatialReticle() {
    const group = new THREE.Group();
    group.visible = false;

    // Outer Spider-Man targeting ring aligned flush with hit-test surface (+Y normal -> XZ plane)
    const outerGeo = new THREE.RingGeometry(0.068, 0.082, 32);
    outerGeo.rotateX(-Math.PI * 0.5);
    this.reticleOuterMat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const outerMesh = new THREE.Mesh(outerGeo, this.reticleOuterMat);

    // Inner crimson lock ring
    const innerGeo = new THREE.RingGeometry(0.025, 0.036, 24);
    innerGeo.rotateX(-Math.PI * 0.5);
    this.reticleInnerMat = new THREE.MeshBasicMaterial({
      color: 0xe11d48,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const innerMesh = new THREE.Mesh(innerGeo, this.reticleInnerMat);
    innerMesh.position.y = 0.002;

    // 4 directional ticks
    const tickPositions = [];
    const r0 = 0.046;
    const r1 = 0.064;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      tickPositions.push(Math.cos(a) * r0, 0.003, Math.sin(a) * r0);
      tickPositions.push(Math.cos(a) * r1, 0.003, Math.sin(a) * r1);
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute("position", new THREE.Float32BufferAttribute(tickPositions, 3));
    const tickMat = new THREE.LineBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.92,
    });
    const ticks = new THREE.LineSegments(tickGeo, tickMat);

    group.add(outerMesh, innerMesh, ticks);
    return group;
  }

  /**
   * Starts an immersive-ar WebXR session with hit-test, dom-overlay, anchors, and optional hand/camera features.
   */
  async start({ renderer, scene, domOverlayRoot, onSessionEnd, onStatus }) {
    if (this.session) {
      throw new Error("AR_SESSION_ALREADY_ACTIVE");
    }

    const support = await checkWebXRSupport();
    if (!support.isSupported) {
      const err = new Error(support.reason);
      err.code = "AR_UNSUPPORTED";
      throw err;
    }

    this.renderer = renderer;
    this.scene = scene;

    onStatus?.("Requesting WebXR immersive-ar session...");
    const sessionInit = {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["anchors", "dom-overlay", "local-floor", "hand-tracking", "camera-access"],
    };
    if (domOverlayRoot) {
      sessionInit.domOverlay = { root: domOverlayRoot };
    }

    const session = await navigator.xr.requestSession("immersive-ar", sessionInit);
    this.session = session;

    session.addEventListener("end", () => {
      this.#cleanupResources();
      onSessionEnd?.();
    });

    onStatus?.("Configuring spatial reference spaces...");
    this.renderer.xr.setReferenceSpaceType("local");
    await this.renderer.xr.setSession(session);

    this.localRefSpace = await session.requestReferenceSpace("local");
    this.viewerRefSpace = await session.requestReferenceSpace("viewer");
    this.hitTestSource = await session.requestHitTestSource({ space: this.viewerRefSpace });

    const enabledFeatures = session.enabledFeatures ? Array.from(session.enabledFeatures) : [];
    this.hasCameraAccess = enabledFeatures.includes("camera-access");

    const gl = this.renderer.getContext();
    if (this.hasCameraAccess && typeof XRWebGLBinding !== "undefined") {
      try {
        this.xrWebGLBinding = new XRWebGLBinding(session, gl);
        this.cameraSampler = new ARCameraSampler(gl, 256, 192);
      } catch {
        this.xrWebGLBinding = null;
        this.cameraSampler = null;
        this.hasCameraAccess = false;
      }
    }

    this.reticle = this.#createSpatialReticle();
    this.scene.add(this.reticle);
    this.hasSurface = false;
    this.reticleInitialized = false;
    this.latestHitResult = null;
    this.lastCamSampleMs = 0;

    return {
      enabledFeatures,
      hasDomOverlay: Boolean(session.domOverlayState),
      hasAnchors: enabledFeatures.includes("anchors"),
      hasCameraAccess: this.hasCameraAccess,
    };
  }

  /**
   * Updates hit-test results, reticle pose, and optional XRHand / camera-access hand detection.
   */
  updateFrame(timestampMs, frame, handTracker) {
    if (!this.session || !frame || !this.localRefSpace) {
      return { hasSurface: false, handResult: null, xrHandWorldOrigin: null };
    }

    // 1. Real-world surface detection via WebXR Hit Test
    this.latestHitResult = null;
    if (this.hitTestSource) {
      try {
        const hitResults = frame.getHitTestResults(this.hitTestSource);
        if (hitResults.length > 0) {
          const hit = hitResults[0];
          const pose = hit.getPose(this.localRefSpace);
          if (pose) {
            this.latestHitResult = hit;
            this._tmpMat.fromArray(pose.transform.matrix);
            this._tmpMat.decompose(this._tmpPos, this._tmpQuat, this._tmpScale);

            this.latestHitPos.copy(this._tmpPos);
            this.latestHitQuat.copy(this._tmpQuat);

            if (!this.reticleInitialized) {
              this.smoothReticlePos.copy(this._tmpPos);
              this.smoothReticleQuat.copy(this._tmpQuat);
              this.reticleInitialized = true;
            } else {
              this.smoothReticlePos.lerp(this._tmpPos, 0.35);
              this.smoothReticleQuat.slerp(this._tmpQuat, 0.35);
            }

            this.reticle.position.copy(this.smoothReticlePos);
            this.reticle.quaternion.copy(this.smoothReticleQuat);
            this.reticle.visible = true;
            this.hasSurface = true;
          }
        } else {
          this.hasSurface = false;
          this.reticle.visible = false;
        }
      } catch {
        this.hasSurface = false;
        this.reticle.visible = false;
      }
    }

    // 2. Check native WebXR Hand Tracking if supported by device
    let handResult = null;
    let xrHandWorldOrigin = null;
    this.hasXRHand = false;

    for (const inputSource of this.session.inputSources) {
      if (inputSource.hand) {
        this.hasXRHand = true;
        const adapted = this.#extractXRHandLandmarks(inputSource.hand, frame);
        if (adapted) {
          handResult = {
            landmarks: [adapted.landmarks],
            worldLandmarks: [adapted.landmarks],
          };
          xrHandWorldOrigin = adapted.worldOrigin;
          break;
        }
      }
    }

    // 3. Otherwise sample WebXR camera-access texture periodically for MediaPipe Hand Landmarker
    if (
      !handResult &&
      this.hasCameraAccess &&
      this.xrWebGLBinding &&
      this.cameraSampler?.ready &&
      handTracker?.isReady &&
      timestampMs - this.lastCamSampleMs >= this.sampleIntervalMs
    ) {
      const viewerPose = frame.getViewerPose(this.localRefSpace);
      const camView = viewerPose?.views?.find((v) => v.camera);
      if (camView?.camera) {
        this.lastCamSampleMs = timestampMs;
        try {
          const camTex = this.xrWebGLBinding.getCameraImage(camView.camera);
          if (camTex && this.cameraSampler.sampleCameraTexture(camTex, this.renderer)) {
            handResult = handTracker.detectCanvas(this.cameraSampler.canvas, timestampMs);
          }
        } catch {
          // Camera access image unavailable on this frame
        }
      }
    }

    return {
      hasSurface: this.hasSurface,
      handResult,
      xrHandWorldOrigin,
      handTrackingSource: this.hasXRHand
        ? "XR_HAND"
        : this.hasCameraAccess
          ? "AR_CAMERA"
          : "UNAVAILABLE",
    };
  }

  #extractXRHandLandmarks(xrHand, frame) {
    const landmarks = [];
    let wristPos = null;
    let middleMcpPos = null;

    for (let i = 0; i < XR_TO_MEDIAPIPE_JOINTS.length; i++) {
      const jointSpace = xrHand.get(XR_TO_MEDIAPIPE_JOINTS[i]);
      if (!jointSpace) return null;
      const pose = frame.getJointPose(jointSpace, this.localRefSpace);
      if (!pose) return null;
      const p = pose.transform.position;
      landmarks.push({ x: p.x, y: p.y, z: p.z });
      if (i === 0) wristPos = new THREE.Vector3(p.x, p.y, p.z);
      if (i === 9) middleMcpPos = new THREE.Vector3(p.x, p.y, p.z);
    }

    const worldOrigin =
      wristPos && middleMcpPos ? wristPos.lerp(middleMcpPos, 0.45) : wristPos;
    return { landmarks, worldOrigin };
  }

  /**
   * Computes a spatial projectile launch origin near the tracked hand (or viewer wrist offset fallback).
   */
  computeSpatialOrigin(camera, handAimData = null, xrHandWorldOrigin = null) {
    if (xrHandWorldOrigin) {
      return xrHandWorldOrigin.clone();
    }

    const xrCam = this.renderer?.xr?.isPresenting ? this.renderer.xr.getCamera() : camera;
    const activeCam = xrCam?.cameras?.[0] || xrCam || camera;
    activeCam.updateMatrixWorld?.(true);

    const camPos = new THREE.Vector3().setFromMatrixPosition(activeCam.matrixWorld);
    const camQuat = new THREE.Quaternion().setFromRotationMatrix(activeCam.matrixWorld);

    if (handAimData) {
      // Project tracked screen-space wrist/palm origin ~0.36m ahead of the live AR camera pose
      const ndc = new THREE.Vector3(
        handAimData.originSX * 2 - 1,
        -(handAimData.originSY * 2 - 1),
        0.5
      );
      ndc.unproject(activeCam);
      const dir = ndc.sub(camPos).normalize();
      return camPos.addScaledVector(dir, 0.36);
    }

    // Fallback wrist-mounted firing origin slightly below camera lens in viewer space
    const offset = new THREE.Vector3(0.06, -0.14, -0.26).applyQuaternion(camQuat);
    return camPos.add(offset);
  }

  /**
   * Requests a persistent WebXR Anchor from the current frame's hit-test result if supported.
   * Must be called inside the active XRFrame while `latestHitResult` is valid.
   */
  createAnchorForCurrentHit() {
    if (!this.latestHitResult || typeof this.latestHitResult.createAnchor !== "function") {
      return null;
    }
    try {
      return this.latestHitResult.createAnchor().catch(() => null);
    } catch {
      return null;
    }
  }

  setReticleReadyState(isReady) {
    if (!this.reticleInnerMat || !this.reticleOuterMat) return;
    this.reticleInnerMat.color.setHex(isReady ? 0xffffff : 0xe11d48);
    this.reticleOuterMat.color.setHex(isReady ? 0xfb7185 : 0xf8fafc);
  }

  async exit() {
    if (this.session) {
      const s = this.session;
      this.session = null;
      try {
        await s.end();
      } catch {
        this.#cleanupResources();
      }
    } else {
      this.#cleanupResources();
    }
  }

  #cleanupResources() {
    if (this.hitTestSource) {
      try {
        this.hitTestSource.cancel();
      } catch {
        // Ignore already-canceled source
      }
      this.hitTestSource = null;
    }

    if (this.cameraSampler) {
      this.cameraSampler.dispose();
      this.cameraSampler = null;
    }

    if (this.reticle && this.scene) {
      this.scene.remove(this.reticle);
      disposeObject3D(this.reticle);
      this.reticle = null;
    }

    if (this.renderer) {
      try {
        this.renderer.xr.setSession(null);
      } catch {
        // Ignore
      }
    }

    this.xrWebGLBinding = null;
    this.localRefSpace = null;
    this.viewerRefSpace = null;
    this.session = null;
    this.hasSurface = false;
    this.latestHitResult = null;
    this.reticleInitialized = false;
  }
}
