import * as THREE from "three";
import { createImpactWeb, disposeObject3D } from "./webEffects.js";

const ORIGIN_PLANE_Z = -2.1;
const TARGET_PLANE_Z = -5.8;
const MAX_STUCK_WEBS = 18;

/**
 * Manages the Three.js scene, WebXR spatial rendering support, 3D web projectiles,
 * and stuck wall/object impact effects (both Camera Demo screen-space and WebXR anchored).
 */
export class WebShooter {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} [callbacks]
   * @param {(targetSX: number, targetSY: number) => { type: "WALL" | "OBJECT", source: string }} [callbacks.resolveImpactType]
   * @param {(info: { type: "WALL" | "OBJECT", source: string }) => void} [callbacks.onImpact]
   * @param {boolean} [callbacks.isMobile=false]
   */
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.resolveImpactType = callbacks.resolveImpactType;
    this.onImpact = callbacks.onImpact;
    this.isMobile = Boolean(callbacks.isMobile);
    this.vfxEnabled = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, 1, 0.02, 60);
    this.camera.position.set(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: !this.isMobile,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType("local");

    const ambient = new THREE.AmbientLight(0xffffff, 0.95);
    const dirLight = new THREE.DirectionalLight(0xf8fafc, 0.95);
    dirLight.position.set(1.5, 2.5, 3);
    this.scene.add(ambient, dirLight);

    this.projectiles = [];
    this.stuckWebs = [];
    this.muzzleFlashes = [];

    this._raycaster = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._tmpVec = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpScale = new THREE.Vector3();
    this._tmpMat = new THREE.Matrix4();

    this.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
  }

  setVfxEnabled(enabled) {
    this.vfxEnabled = Boolean(enabled);
  }

  resize(width, height) {
    if (!width || !height || this.renderer.xr.isPresenting) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const maxDpr = this.isMobile ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(width, height, false);
  }

  /**
   * Converts normalized screen coordinates [0..1]^2 into 3D world space at `planeZ`
   * for Camera Demo mode.
   */
  screenToWorld(sx, sy, planeZ) {
    this._ndc.set(sx * 2 - 1, -(sy * 2 - 1));
    this._raycaster.setFromCamera(this._ndc, this.camera);

    const ray = this._raycaster.ray;
    const t = (planeZ - ray.origin.z) / ray.direction.z;
    return ray.origin.clone().addScaledVector(ray.direction, t);
  }

  #spawnMuzzleFlash(startWorld, scaleFactor = 1) {
    if (!this.vfxEnabled) return;

    const ringGeo = new THREE.RingGeometry(0.03 * scaleFactor, 0.08 * scaleFactor, 20);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(ringGeo, ringMat);
    mesh.position.copy(startWorld);
    mesh.lookAt(this.camera.position);
    this.scene.add(mesh);

    this.muzzleFlashes.push({
      mesh,
      mat: ringMat,
      ageSec: 0,
      durationSec: 0.18,
    });
  }

  /**
   * Camera Demo screen-space web launcher.
   */
  shootWeb(originSX, originSY, targetSX, targetSY) {
    const startWorld = this.screenToWorld(originSX, originSY, ORIGIN_PLANE_Z);
    const targetWorld = this.screenToWorld(targetSX, targetSY, TARGET_PLANE_Z);

    this.#launchProjectile({
      startWorld,
      targetWorld,
      surfaceQuat: null,
      webRadius: 0.94,
      anchorPromise: null,
      impactTypeOverride: null,
      targetSX,
      targetSY,
    });
  }

  /**
   * Spatial WebXR AR web launcher targeting a real-world hit-test pose.
   *
   * @param {object} params
   * @param {THREE.Vector3} params.originWorld
   * @param {THREE.Vector3} params.targetWorld
   * @param {THREE.Quaternion} params.surfaceQuat
   * @param {Promise<XRAnchor | null> | null} [params.anchorPromise=null]
   * @param {"WALL" | "OBJECT"} [params.impactType="WALL"]
   */
  shootWebSpatial({
    originWorld,
    targetWorld,
    surfaceQuat,
    anchorPromise = null,
    impactType = "WALL",
  }) {
    const dist = originWorld.distanceTo(targetWorld);
    const webRadius = THREE.MathUtils.clamp(dist * 0.17, 0.14, 0.42);

    this.#launchProjectile({
      startWorld: originWorld.clone(),
      targetWorld: targetWorld.clone(),
      surfaceQuat: surfaceQuat.clone(),
      webRadius,
      anchorPromise,
      impactTypeOverride: impactType,
      targetSX: 0.5,
      targetSY: 0.5,
    });
  }

  #launchProjectile({
    startWorld,
    targetWorld,
    surfaceQuat,
    webRadius,
    anchorPromise,
    impactTypeOverride,
    targetSX,
    targetSY,
  }) {
    const scaleFactor = webRadius / 0.94;
    this.#spawnMuzzleFlash(startWorld, scaleFactor);

    const strandSegments = 20;
    const corePoints = new Array(strandSegments + 1).fill(0).map(() => new THREE.Vector3());
    const helixPoints = new Array(strandSegments + 1).fill(0).map(() => new THREE.Vector3());

    const coreGeo = new THREE.BufferGeometry().setFromPoints(corePoints);
    const coreMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
    });
    const coreLine = new THREE.Line(coreGeo, coreMat);

    const helixGeo = new THREE.BufferGeometry().setFromPoints(helixPoints);
    const helixMat = new THREE.LineBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.72,
    });
    const helixLine = new THREE.Line(helixGeo, helixMat);

    const headGeo = new THREE.SphereGeometry(0.055 * scaleFactor, 10, 10);
    const headMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
    });
    const headMesh = new THREE.Mesh(headGeo, headMat);
    headMesh.position.copy(startWorld);

    const glowGeo = new THREE.SphereGeometry(0.11 * scaleFactor, 10, 10);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: this.vfxEnabled ? 0.38 : 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowMesh = new THREE.Mesh(glowGeo, glowMat);
    headMesh.add(glowMesh);

    const sparkCount = this.vfxEnabled ? 6 : 0;
    let sparkPoints = null;
    let sparkGeo = null;
    let sparkMat = null;
    if (sparkCount > 0) {
      sparkGeo = new THREE.BufferGeometry();
      sparkGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(sparkCount * 3), 3)
      );
      sparkMat = new THREE.PointsMaterial({
        color: 0xffffff,
        size: Math.max(0.015, 0.06 * scaleFactor),
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      sparkPoints = new THREE.Points(sparkGeo, sparkMat);
    }

    const group = new THREE.Group();
    group.add(coreLine, helixLine, headMesh);
    if (sparkPoints) group.add(sparkPoints);
    this.scene.add(group);

    const dir = new THREE.Vector3().subVectors(targetWorld, startWorld).normalize();
    const up = new THREE.Vector3(0, 1, 0);
    const perpA = new THREE.Vector3().crossVectors(dir, up);
    if (perpA.lengthSq() < 1e-4) perpA.set(1, 0, 0);
    perpA.normalize();
    const perpB = new THREE.Vector3().crossVectors(dir, perpA).normalize();

    const projectile = {
      group,
      startWorld,
      targetWorld,
      surfaceQuat,
      webRadius,
      scaleFactor,
      resolvedAnchor: null,
      impactTypeOverride,
      targetSX,
      targetSY,
      perpA,
      perpB,
      strandSegments,
      coreGeo,
      coreMat,
      helixGeo,
      helixMat,
      headMesh,
      headMat,
      glowMat,
      sparkPoints,
      sparkGeo,
      sparkMat,
      sparkCount,
      elapsedSec: 0,
      flightDurationSec: 0.22,
      tetherFadeDurationSec: 0.32,
      impacted: false,
      phaseOffset: Math.random() * Math.PI * 2,
    };

    if (anchorPromise) {
      anchorPromise
        .then((anchor) => {
          if (anchor) projectile.resolvedAnchor = anchor;
        })
        .catch(() => {});
    }

    this.projectiles.push(projectile);
  }

  #spawnImpactWeb(targetWorld, surfaceQuat, webRadius, impactType, resolvedAnchor = null) {
    while (this.stuckWebs.length >= MAX_STUCK_WEBS) {
      const oldest = this.stuckWebs.shift();
      oldest.anchor?.delete?.();
      this.scene.remove(oldest.group);
      disposeObject3D(oldest.group);
    }

    const web = createImpactWeb(targetWorld, webRadius, this.vfxEnabled, impactType, surfaceQuat);
    web.anchor = resolvedAnchor;
    web.group.scale.setScalar(0.14);
    this.scene.add(web.group);
    this.stuckWebs.push(web);
  }

  /**
   * Synchronizes any WebXR-anchored webs with their tracked real-world anchor pose.
   * Non-anchored webs remain at their world-space local reference coordinates.
   */
  updateSpatialAnchors(frame, localRefSpace) {
    if (!frame || !localRefSpace) return;
    for (const w of this.stuckWebs) {
      if (!w.anchor) continue;
      try {
        const pose = frame.getPose(w.anchor.anchorSpace, localRefSpace);
        if (pose) {
          this._tmpMat.fromArray(pose.transform.matrix);
          this._tmpMat.decompose(this._tmpVec, this._tmpQuat, this._tmpScale);
          w.group.position.copy(this._tmpVec);
          w.group.quaternion.copy(this._tmpQuat);
        }
      } catch {
        // Detach failed/expired anchor and preserve last world pose
        w.anchor = null;
      }
    }
  }

  /**
   * Steps projectile, impact web, and spider animations.
   * Pass `shouldRender = false` if caller renders separately, or true (default).
   */
  update(dtSec, shouldRender = true) {
    const dt = Math.min(dtSec, 0.05);

    for (let i = this.muzzleFlashes.length - 1; i >= 0; i--) {
      const f = this.muzzleFlashes[i];
      f.ageSec += dt;
      const t = Math.min(1, f.ageSec / f.durationSec);
      f.mesh.scale.setScalar(1 + t * 2.2);
      f.mat.opacity = (1 - t) * 0.85;
      if (t >= 1) {
        this.scene.remove(f.mesh);
        disposeObject3D(f.mesh);
        this.muzzleFlashes.splice(i, 1);
      }
    }

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.elapsedSec += dt;

      const rawProgress = Math.min(1, p.elapsedSec / p.flightDurationSec);
      const easeProgress = 1 - Math.pow(1 - rawProgress, 2.4);

      if (!p.impacted && rawProgress >= 1) {
        p.impacted = true;
        p.headMesh.visible = false;

        const impactInfo = p.impactTypeOverride
          ? { type: p.impactTypeOverride, source: "MANUAL" }
          : this.resolveImpactType
            ? this.resolveImpactType(p.targetSX, p.targetSY)
            : { type: "WALL", source: "DEFAULT" };

        this.#spawnImpactWeb(
          p.targetWorld,
          p.surfaceQuat,
          p.webRadius,
          impactInfo.type,
          p.resolvedAnchor
        );
        p.resolvedAnchor = null; // ownership transferred to stuckWeb

        this.onImpact?.({
          ...impactInfo,
          targetSX: p.targetSX,
          targetSY: p.targetSY,
        });
      }

      const currentHead = this._tmpVec.lerpVectors(p.startWorld, p.targetWorld, easeProgress);
      p.headMesh.position.copy(currentHead);

      const coreAttr = p.coreGeo.getAttribute("position");
      const helixAttr = p.helixGeo.getAttribute("position");
      const postImpactFrac = p.impacted
        ? Math.min(1, (p.elapsedSec - p.flightDurationSec) / p.tetherFadeDurationSec)
        : 0;
      const whipAmp = (1 - easeProgress * 0.65) * (1 - postImpactFrac) * 0.085 * p.scaleFactor;
      const helixRadius =
        (this.vfxEnabled ? 0.028 : 0.012) * p.scaleFactor * (1 - postImpactFrac * 0.7);

      for (let s = 0; s <= p.strandSegments; s++) {
        const u = s / p.strandSegments;
        const bx = THREE.MathUtils.lerp(p.startWorld.x, currentHead.x, u);
        const by = THREE.MathUtils.lerp(p.startWorld.y, currentHead.y, u);
        const bz = THREE.MathUtils.lerp(p.startWorld.z, currentHead.z, u);

        const envelope = Math.sin(u * Math.PI);
        const wave =
          Math.sin(u * 10 - p.elapsedSec * 38 + p.phaseOffset) * whipAmp * envelope;
        const wave2 =
          Math.cos(u * 8 - p.elapsedSec * 32 + p.phaseOffset) * whipAmp * 0.6 * envelope;

        coreAttr.setXYZ(
          s,
          bx + p.perpA.x * wave + p.perpB.x * wave2,
          by + p.perpA.y * wave + p.perpB.y * wave2,
          bz + p.perpA.z * wave + p.perpB.z * wave2
        );

        const spiralAngle = u * Math.PI * 7 - p.elapsedSec * 22 + p.phaseOffset;
        const hx = Math.cos(spiralAngle) * helixRadius * envelope;
        const hy = Math.sin(spiralAngle) * helixRadius * envelope;
        helixAttr.setXYZ(
          s,
          bx + p.perpA.x * (wave + hx) + p.perpB.x * (wave2 + hy),
          by + p.perpA.y * (wave + hx) + p.perpB.y * (wave2 + hy),
          bz + p.perpA.z * (wave + hx) + p.perpB.z * (wave2 + hy)
        );
      }
      coreAttr.needsUpdate = true;
      helixAttr.needsUpdate = true;

      if (p.sparkPoints && p.sparkGeo) {
        const sparkAttr = p.sparkGeo.getAttribute("position");
        for (let k = 0; k < p.sparkCount; k++) {
          const u = Math.max(0.1, easeProgress - k * 0.055);
          const jitter = (1 - postImpactFrac) * 0.05 * p.scaleFactor;
          const sx =
            THREE.MathUtils.lerp(p.startWorld.x, p.targetWorld.x, u) +
            Math.sin(p.elapsedSec * 40 + k * 2.1) * jitter;
          const sy =
            THREE.MathUtils.lerp(p.startWorld.y, p.targetWorld.y, u) +
            Math.cos(p.elapsedSec * 36 + k * 1.7) * jitter;
          const sz = THREE.MathUtils.lerp(p.startWorld.z, p.targetWorld.z, u);
          sparkAttr.setXYZ(k, sx, sy, sz);
        }
        sparkAttr.needsUpdate = true;
        p.sparkMat.opacity = (1 - postImpactFrac) * 0.75;
      }

      if (p.impacted) {
        const alpha = 1 - postImpactFrac;
        p.coreMat.opacity = alpha * 0.9;
        p.helixMat.opacity = alpha * 0.65;
        if (postImpactFrac >= 1) {
          p.resolvedAnchor?.delete?.();
          this.scene.remove(p.group);
          disposeObject3D(p.group);
          this.projectiles.splice(i, 1);
        }
      }
    }

    for (let i = 0; i < this.stuckWebs.length; i++) {
      const w = this.stuckWebs[i];
      w.ageSec += dt;

      if (w.ageSec < 0.28) {
        const t = w.ageSec / 0.28;
        const spring = 1 - Math.pow(1 - t, 3) + Math.sin(t * Math.PI) * 0.09;
        w.group.scale.setScalar(0.14 + spring * 0.86);
      } else {
        w.group.scale.setScalar(1);
      }

      if (w.pulseRing.visible) {
        const pulseT = Math.min(1, w.ageSec / 0.36);
        w.pulseRing.scale.setScalar(1 + pulseT * 3.8);
        w.pulseMat.opacity = (1 - pulseT) * (this.vfxEnabled ? 0.82 : 0.4);
        if (pulseT >= 1) {
          w.pulseRing.visible = false;
        }
      }

      if (w.lockRing && w.lockRing.visible) {
        const lockT = Math.min(1, w.ageSec / 0.78);
        const lockScale = 1.55 - lockT * 0.62;
        w.lockRing.scale.setScalar(lockScale);
        w.lockRing.rotation.z = Math.PI * 0.25 + lockT * 0.35;
        w.lockMat.opacity = Math.sin(lockT * Math.PI) * 0.92;
        if (lockT >= 1) {
          w.lockRing.visible = false;
        }
      }

      if (w.spider) {
        w.spider.update(dt);
      }
    }

    if (shouldRender) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  resetWebs() {
    for (const f of this.muzzleFlashes) {
      this.scene.remove(f.mesh);
      disposeObject3D(f.mesh);
    }
    this.muzzleFlashes.length = 0;

    for (const p of this.projectiles) {
      p.resolvedAnchor?.delete?.();
      this.scene.remove(p.group);
      disposeObject3D(p.group);
    }
    this.projectiles.length = 0;

    for (const w of this.stuckWebs) {
      w.anchor?.delete?.();
      this.scene.remove(w.group);
      disposeObject3D(w.group);
    }
    this.stuckWebs.length = 0;

    if (!this.renderer.xr.isPresenting) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  getActiveWebCount() {
    return this.stuckWebs.length;
  }

  dispose() {
    this.resetWebs();
    this.renderer.dispose();
  }
}
