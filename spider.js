import * as THREE from "three";

/**
 * Creates a lightweight procedural 3D spider (2-segment charcoal body, Spider-Man
 * crimson accents, drop shadow, and 8 articulated crawling legs) that emerges from
 * a wall web impact and crawls across the web before settling.
 *
 * @param {number} [webRadius=0.94]
 * @param {boolean} [vfxEnabled=true]
 */
export function createProceduralSpider(webRadius = 0.94, vfxEnabled = true) {
  const root = new THREE.Group();
  root.position.z = 0.025;

  // Shared lightweight materials & primitives per spider for mobile performance
  const bodyMat = new THREE.MeshPhongMaterial({
    color: 0x161922,
    specular: 0x64748b,
    shininess: 55,
  });
  const legMat = new THREE.MeshPhongMaterial({
    color: 0x0f1117,
    specular: 0x475569,
    shininess: 40,
  });
  const accentMat = new THREE.MeshBasicMaterial({
    color: 0xe11d48,
  });

  const scaleUnit = webRadius * 0.145;

  // Soft shadow disc beneath the spider
  const shadowGeo = new THREE.CircleGeometry(scaleUnit * 1.45, 16);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x020305,
    transparent: true,
    opacity: vfxEnabled ? 0.42 : 0.24,
    depthWrite: false,
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.position.z = -0.012;
  root.add(shadowMesh);

  // Body container (faces +Y in local space before heading rotation)
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // 1. Cephalothorax (front head/thorax segment)
  const headGeo = new THREE.SphereGeometry(scaleUnit * 0.46, 12, 10);
  const headMesh = new THREE.Mesh(headGeo, bodyMat);
  headMesh.scale.set(0.92, 1.05, 0.72);
  headMesh.position.set(0, scaleUnit * 0.44, scaleUnit * 0.12);
  bodyGroup.add(headMesh);

  // Two tiny glowing crimson eyes
  const eyeGeo = new THREE.SphereGeometry(scaleUnit * 0.09, 6, 6);
  const leftEye = new THREE.Mesh(eyeGeo, accentMat);
  leftEye.position.set(-scaleUnit * 0.16, scaleUnit * 0.84, scaleUnit * 0.22);
  const rightEye = new THREE.Mesh(eyeGeo, accentMat);
  rightEye.position.set(scaleUnit * 0.16, scaleUnit * 0.84, scaleUnit * 0.22);
  bodyGroup.add(leftEye, rightEye);

  // 2. Abdomen (larger rear segment)
  const abdomenGeo = new THREE.SphereGeometry(scaleUnit * 0.66, 12, 10);
  const abdomenMesh = new THREE.Mesh(abdomenGeo, bodyMat);
  abdomenMesh.scale.set(0.95, 1.24, 0.78);
  abdomenMesh.position.set(0, -scaleUnit * 0.56, scaleUnit * 0.16);
  bodyGroup.add(abdomenMesh);

  // Subtle crimson Spider-Man hourglass/diamond dorsal mark on abdomen
  const markGeo = new THREE.OctahedronGeometry(scaleUnit * 0.24, 0);
  const markMesh = new THREE.Mesh(markGeo, accentMat);
  markMesh.scale.set(0.8, 1.25, 0.22);
  markMesh.position.set(0, -scaleUnit * 0.52, scaleUnit * 0.64);
  bodyGroup.add(markMesh);

  // 3. Eight articulated legs (4 left, 4 right) using shared cylinder segments
  const femurLen = scaleUnit * 0.95;
  const tibiaLen = scaleUnit * 1.15;
  const femurGeo = new THREE.CylinderGeometry(scaleUnit * 0.065, scaleUnit * 0.055, femurLen, 5);
  femurGeo.translate(0, femurLen * 0.5, 0);

  const tibiaGeo = new THREE.CylinderGeometry(scaleUnit * 0.052, scaleUnit * 0.025, tibiaLen, 5);
  tibiaGeo.translate(0, tibiaLen * 0.5, 0);

  const jointGeo = new THREE.SphereGeometry(scaleUnit * 0.075, 6, 6);

  const legs = [];
  const baseAngles = [0.68, 0.22, -0.26, -0.78]; // front pair -> back pair

  for (let side = -1; side <= 1; side += 2) {
    for (let idx = 0; idx < 4; idx++) {
      const hipPivot = new THREE.Group();
      const yAnchor = scaleUnit * (0.45 - idx * 0.24);
      hipPivot.position.set(side * scaleUnit * 0.34, yAnchor, scaleUnit * 0.1);

      const baseYaw = side * (Math.PI * 0.5 - baseAngles[idx]);
      hipPivot.rotation.z = baseYaw;

      const femurGroup = new THREE.Group();
      const femurMesh = new THREE.Mesh(femurGeo, legMat);
      // Angle femur outward & slightly up away from body
      femurMesh.rotation.z = 0;
      femurMesh.rotation.x = -0.58;
      femurGroup.add(femurMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, Math.cos(-0.58) * femurLen, -Math.sin(-0.58) * femurLen);

      const kneeDot = new THREE.Mesh(jointGeo, idx === 0 ? accentMat : legMat);
      kneePivot.add(kneeDot);

      const tibiaMesh = new THREE.Mesh(tibiaGeo, legMat);
      // Angle tibia back down toward the wall surface
      tibiaMesh.rotation.x = 1.15;
      kneePivot.add(tibiaMesh);

      femurGroup.add(kneePivot);
      hipPivot.add(femurGroup);
      bodyGroup.add(hipPivot);

      // Alternating tetrapod gait phase: (side === 1) + idx parity
      const phaseOffset = ((idx + (side === 1 ? 1 : 0)) % 2) * Math.PI;
      legs.push({
        hipPivot,
        femurGroup,
        kneePivot,
        baseYaw,
        side,
        idx,
        phaseOffset,
      });
    }
  }

  // Choose an outward crawl target across the web/wall
  const crawlAngle = Math.random() * Math.PI * 2;
  const startOffset = webRadius * 0.06;
  const targetDistance = webRadius * (0.72 + Math.random() * 0.34);

  const startX = Math.cos(crawlAngle) * startOffset;
  const startY = Math.sin(crawlAngle) * startOffset;
  const endX = Math.cos(crawlAngle) * targetDistance;
  const endY = Math.sin(crawlAngle) * targetDistance;
  const curveAmp = (Math.random() - 0.5) * webRadius * 0.24;
  const perpX = -Math.sin(crawlAngle);
  const perpY = Math.cos(crawlAngle);

  root.position.x = startX;
  root.position.y = startY;
  root.scale.setScalar(0.05);

  let ageSec = 0;
  let walkPhase = Math.random() * Math.PI * 2;
  const emergeDuration = 0.22;
  const crawlDuration = 2.45;
  let prevX = startX;
  let prevY = startY;

  // Initial heading
  bodyGroup.rotation.z = crawlAngle - Math.PI * 0.5;
  shadowMesh.rotation.z = bodyGroup.rotation.z;

  return {
    root,
    update(dt) {
      ageSec += dt;

      // 1. Scale up smoothly from center of web
      const emergeT = Math.min(1, ageSec / emergeDuration);
      const scaleEase = 1 - Math.pow(1 - emergeT, 3);
      root.scale.setScalar(0.05 + scaleEase * 0.95);

      // 2. Crawl along slightly curved path and ease to a stop
      const rawMoveT = Math.min(1, Math.max(0, (ageSec - 0.12) / crawlDuration));
      // Smooth ease-out-quad so spider accelerates out and slows naturally
      const moveT = 1 - Math.pow(1 - rawMoveT, 1.85);
      const isCrawling = rawMoveT > 0 && rawMoveT < 1;

      const curve = Math.sin(moveT * Math.PI) * curveAmp;
      const curX = THREE.MathUtils.lerp(startX, endX, moveT) + perpX * curve;
      const curY = THREE.MathUtils.lerp(startY, endY, moveT) + perpY * curve;

      const dx = curX - prevX;
      const dy = curY - prevY;
      if (dx * dx + dy * dy > 1e-8) {
        const heading = Math.atan2(dy, dx) - Math.PI * 0.5;
        bodyGroup.rotation.z = heading;
        shadowMesh.rotation.z = heading;
      }

      root.position.x = curX;
      root.position.y = curY;
      prevX = curX;
      prevY = curY;

      // 3. Animate 8-leg crawling gait or subtle idle breathing once settled
      const speedFactor = isCrawling ? 1 - rawMoveT * 0.45 : 0;
      walkPhase += dt * (isCrawling ? 21 * speedFactor + 5 : 2.6);

      bodyGroup.position.z = isCrawling ? Math.abs(Math.sin(walkPhase)) * scaleUnit * 0.08 : 0;

      for (const leg of legs) {
        if (isCrawling) {
          const cycle = walkPhase + leg.phaseOffset;
          const swing = Math.sin(cycle) * 0.34 * speedFactor;
          const lift = Math.max(0, Math.cos(cycle)) * 0.28 * speedFactor;
          leg.hipPivot.rotation.z = leg.baseYaw + swing * leg.side;
          leg.femurGroup.rotation.x = lift;
          leg.kneePivot.rotation.x = -lift * 0.6;
        } else {
          const idleSway = Math.sin(walkPhase + leg.idx * 0.7) * 0.04;
          leg.hipPivot.rotation.z = leg.baseYaw + idleSway * leg.side;
          leg.femurGroup.rotation.x = 0;
          leg.kneePivot.rotation.x = 0;
        }
      }
    },
  };
}
