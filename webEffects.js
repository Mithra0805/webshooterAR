import * as THREE from "three";
import { createProceduralSpider } from "./spider.js";

/**
 * Web Audio API procedural sound effects synthesizer ("THWIP!", web impact,
 * target-secured lock chime, and spider deploy cue).
 * Requires no external audio assets or APIs.
 */
export class SoundFX {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.noiseBuffer = null;
    this.lastReadyChirpMs = 0;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.noiseBuffer = this.#createNoiseBuffer(this.ctx, 0.35);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  #createNoiseBuffer(ctx, durationSec) {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  playThwip() {
    if (!this.enabled || !this.ctx || !this.noiseBuffer) return;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});

    const now = this.ctx.currentTime;

    const snapOsc = this.ctx.createOscillator();
    const snapGain = this.ctx.createGain();
    snapOsc.type = "triangle";
    snapOsc.frequency.setValueAtTime(1150, now);
    snapOsc.frequency.exponentialRampToValueAtTime(190, now + 0.085);
    snapGain.gain.setValueAtTime(0.28, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    snapOsc.connect(snapGain).connect(this.ctx.destination);
    snapOsc.start(now);
    snapOsc.stop(now + 0.095);

    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.setValueAtTime(2.6, now);
    filter.frequency.setValueAtTime(3400, now);
    filter.frequency.exponentialRampToValueAtTime(950, now + 0.16);

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.linearRampToValueAtTime(0.36, now + 0.015);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    noiseSrc.connect(filter).connect(noiseGain).connect(this.ctx.destination);
    noiseSrc.start(now);
    noiseSrc.stop(now + 0.19);
  }

  playImpact(impactType = "WALL") {
    if (!this.enabled || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    const thudOsc = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    thudOsc.type = "sine";
    thudOsc.frequency.setValueAtTime(195, now);
    thudOsc.frequency.exponentialRampToValueAtTime(52, now + 0.11);
    thudGain.gain.setValueAtTime(0.24, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    thudOsc.connect(thudGain).connect(this.ctx.destination);
    thudOsc.start(now);
    thudOsc.stop(now + 0.13);

    const splatSrc = this.ctx.createBufferSource();
    splatSrc.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(1400, now);
    lp.frequency.exponentialRampToValueAtTime(350, now + 0.08);
    const splatGain = this.ctx.createGain();
    splatGain.gain.setValueAtTime(0.14, now);
    splatGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    splatSrc.connect(lp).connect(splatGain).connect(this.ctx.destination);
    splatSrc.start(now);
    splatSrc.stop(now + 0.1);

    if (impactType === "OBJECT") {
      this.#playTargetSecuredChime(now + 0.04);
    } else {
      this.#playSpiderCue(now + 0.06);
    }
  }

  #playTargetSecuredChime(startTime) {
    const notes = [880, 1318.5];
    notes.forEach((freq, idx) => {
      const t = startTime + idx * 0.065;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.09, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.13);
    });
  }

  #playSpiderCue(startTime) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(420, startTime);
    osc.frequency.exponentialRampToValueAtTime(640, startTime + 0.055);
    gain.gain.setValueAtTime(0.055, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.065);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + 0.07);
  }

  playReady(nowMs) {
    if (!this.enabled || !this.ctx) return;
    if (nowMs - this.lastReadyChirpMs < 700) return;
    this.lastReadyChirpMs = nowMs;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.055);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }
}

/**
 * Recursively disposes unique geometries and materials of a Three.js Object3D tree.
 * @param {THREE.Object3D} root
 */
export function disposeObject3D(root) {
  const geometries = new Set();
  const materials = new Set();

  root.traverse((child) => {
    if (child.geometry) geometries.add(child.geometry);
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => materials.add(m));
      } else {
        materials.add(child.material);
      }
    }
  });

  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
}

/**
 * Creates a procedural 3D spider-web impact splat.
 * When `surfaceQuat` is supplied (WebXR spatial AR mode), the web and any spawned spider
 * are aligned onto the real-world surface whose normal points along `+Y` in hit-test pose space.
 *
 * @param {THREE.Vector3} position
 * @param {number} [baseRadius=0.92]
 * @param {boolean} [vfxEnabled=true]
 * @param {"WALL" | "OBJECT"} [impactType="WALL"]
 * @param {THREE.Quaternion | null} [surfaceQuat=null]
 */
export function createImpactWeb(
  position,
  baseRadius = 0.92,
  vfxEnabled = true,
  impactType = "WALL",
  surfaceQuat = null
) {
  const group = new THREE.Group();
  group.position.copy(position);

  // Inner surface alignment container:
  // In Camera Demo mode (surfaceQuat == null), local XY faces +Z (camera).
  // In WebXR AR mode (surfaceQuat != null), group.quaternion aligns +Y to the hit-test normal,
  // so rotating surfaceAlign by -PI/2 around X maps local +Z onto +Y (surface normal).
  const surfaceAlign = new THREE.Group();
  if (surfaceQuat) {
    group.quaternion.copy(surfaceQuat);
    surfaceAlign.rotation.x = -Math.PI * 0.5;
    surfaceAlign.position.y = 0.006; // subtle lift to avoid z-fighting on planar surfaces
  }
  group.add(surfaceAlign);

  const webMeshGroup = new THREE.Group();
  webMeshGroup.rotation.z = Math.random() * Math.PI * 2;
  if (!surfaceQuat) {
    webMeshGroup.rotation.x = (Math.random() - 0.5) * 0.22;
    webMeshGroup.rotation.y = (Math.random() - 0.5) * 0.22;
  }
  surfaceAlign.add(webMeshGroup);

  const spokeCount = 10 + Math.floor(Math.random() * 3);
  const ringCount = 5;
  const spokeAngles = [];
  const spokeLengths = [];

  for (let i = 0; i < spokeCount; i++) {
    const jitter = ((Math.random() - 0.5) * 0.24 * (Math.PI * 2)) / spokeCount;
    spokeAngles.push((i / spokeCount) * Math.PI * 2 + jitter);
    spokeLengths.push(baseRadius * (0.82 + Math.random() * 0.34));
  }

  // 1. Soft radial contrast shadow + glow backing via procedural GLSL shader
  if (vfxEnabled) {
    const haloGeo = new THREE.PlaneGeometry(baseRadius * 2.4, baseRadius * 2.4);
    const haloMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uOpacity: { value: 0.42 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform float uOpacity;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float shadow = smoothstep(0.95, 0.08, d) * 0.38;
          float centerGlow = smoothstep(0.45, 0.0, d) * 0.32;
          vec3 col = mix(vec3(0.03, 0.04, 0.07), vec3(0.95, 0.98, 1.0), centerGlow);
          gl_FragColor = vec4(col, (shadow + centerGlow) * uOpacity);
        }
      `,
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    haloMesh.position.z = -0.004;
    webMeshGroup.add(haloMesh);
  }

  // 2. Radial spokes + catenary spiral strands
  const mainPositions = [];
  const finePositions = [];

  for (let i = 0; i < spokeCount; i++) {
    const angle = spokeAngles[i];
    const len = spokeLengths[i];
    mainPositions.push(0, 0, 0.003, Math.cos(angle) * len, Math.sin(angle) * len, 0);
  }

  const subSegments = 6;
  for (let r = 1; r <= ringCount; r++) {
    const frac = Math.pow(r / ringCount, 0.92) * 0.88;
    const targetArr = r <= 2 ? mainPositions : finePositions;

    for (let i = 0; i < spokeCount; i++) {
      const next = (i + 1) % spokeCount;
      const a0 = spokeAngles[i];
      const a1 = spokeAngles[next];

      const r0 = spokeLengths[i] * frac * (0.94 + Math.random() * 0.1);
      const r1 = spokeLengths[next] * frac * (0.94 + Math.random() * 0.1);

      const p0x = Math.cos(a0) * r0;
      const p0y = Math.sin(a0) * r0;
      const p1x = Math.cos(a1) * r1;
      const p1y = Math.sin(a1) * r1;

      const midX = (p0x + p1x) * 0.5;
      const midY = (p0y + p1y) * 0.5;
      const sag = 0.84 - r * 0.015;
      const ctrlX = midX * sag;
      const ctrlY = midY * sag;

      let prevX = p0x;
      let prevY = p0y;
      for (let s = 1; s <= subSegments; s++) {
        const t = s / subSegments;
        const inv = 1 - t;
        const x = inv * inv * p0x + 2 * inv * t * ctrlX + t * t * p1x;
        const y = inv * inv * p0y + 2 * inv * t * ctrlY + t * t * p1y;
        targetArr.push(prevX, prevY, 0.002, x, y, 0.002);
        prevX = x;
        prevY = y;
      }
    }
  }

  for (let k = 0; k < 14; k++) {
    const a0 = Math.random() * Math.PI * 2;
    const a1 = a0 + 0.7 + Math.random() * 1.4;
    const r0 = baseRadius * (0.04 + Math.random() * 0.14);
    const r1 = baseRadius * (0.05 + Math.random() * 0.16);
    mainPositions.push(
      Math.cos(a0) * r0,
      Math.sin(a0) * r0,
      0.005,
      Math.cos(a1) * r1,
      Math.sin(a1) * r1,
      0.005
    );
  }

  const mainGeo = new THREE.BufferGeometry();
  mainGeo.setAttribute("position", new THREE.Float32BufferAttribute(mainPositions, 3));
  const mainMat = new THREE.LineBasicMaterial({
    color: 0xf8fafc,
    transparent: true,
    opacity: 0.94,
  });
  webMeshGroup.add(new THREE.LineSegments(mainGeo, mainMat));

  const fineGeo = new THREE.BufferGeometry();
  fineGeo.setAttribute("position", new THREE.Float32BufferAttribute(finePositions, 3));
  const fineMat = new THREE.LineBasicMaterial({
    color: 0xe2e8f0,
    transparent: true,
    opacity: 0.76,
  });
  webMeshGroup.add(new THREE.LineSegments(fineGeo, fineMat));

  const coreGeo = new THREE.CircleGeometry(baseRadius * 0.085, 16);
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  coreMesh.position.z = 0.006;
  webMeshGroup.add(coreMesh);

  // Expanding impact pulse ring
  const pulseColor = impactType === "OBJECT" ? 0xfb7185 : 0xffffff;
  const pulseGeo = new THREE.RingGeometry(baseRadius * 0.18, baseRadius * 0.26, 32);
  const pulseMat = new THREE.MeshBasicMaterial({
    color: pulseColor,
    transparent: true,
    opacity: vfxEnabled ? 0.9 : 0.45,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pulseRing = new THREE.Mesh(pulseGeo, pulseMat);
  pulseRing.position.z = 0.008;
  surfaceAlign.add(pulseRing);

  let spider = null;
  let lockRing = null;
  let lockMat = null;

  if (impactType === "WALL") {
    spider = createProceduralSpider(baseRadius, vfxEnabled);
    surfaceAlign.add(spider.root);
  } else {
    const lockGeo = new THREE.RingGeometry(baseRadius * 0.48, baseRadius * 0.54, 4);
    lockMat = new THREE.MeshBasicMaterial({
      color: 0xe11d48,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    lockRing = new THREE.Mesh(lockGeo, lockMat);
    lockRing.position.z = 0.012;
    lockRing.rotation.z = Math.PI * 0.25;
    surfaceAlign.add(lockRing);
  }

  return {
    group,
    impactType,
    pulseRing,
    pulseMat,
    lockRing,
    lockMat,
    spider,
    mainMat,
    fineMat,
    coreMat,
    anchor: null,
    ageSec: 0,
  };
}
