function dist3D(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z || 0) - (b.z || 0);
  return Math.hypot(dx, dy, dz);
}

function segmentAlignment(a, b, c) {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v1z = (b.z || 0) - (a.z || 0);

  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const v2z = (c.z || 0) - (b.z || 0);

  const m1 = Math.hypot(v1x, v1y, v1z);
  const m2 = Math.hypot(v2x, v2y, v2z);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;

  return (v1x * v2x + v1y * v2y + v1z * v2z) / (m1 * m2);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/**
 * Classifies finger extension/curl states and detects the Spider-Man "thwip" web-shooting pose
 * with rotation-invariant 3D geometry, confidence scoring, hold stability, and cooldown logic.
 */
export class GestureDetector {
  /**
   * @param {object} [options]
   * @param {number} [options.confidenceThreshold=0.62]
   * @param {number} [options.holdDurationMs=190]
   * @param {number} [options.readyThresholdMs=55]
   * @param {number} [options.cooldownMs=1050]
   * @param {number} [options.firedBannerMs=850]
   * @param {number} [options.gracePeriodMs=130]
   */
  constructor(options = {}) {
    this.confidenceThreshold = options.confidenceThreshold ?? 0.62;
    this.holdDurationMs = options.holdDurationMs ?? 190;
    this.readyThresholdMs = options.readyThresholdMs ?? 55;
    this.cooldownMs = options.cooldownMs ?? 1050;
    this.firedBannerMs = options.firedBannerMs ?? 850;
    this.gracePeriodMs = options.gracePeriodMs ?? 130;

    this.holdStartMs = null;
    this.lastMatchMs = 0;
    this.cooldownUntilMs = 0;
    this.firedBannerUntilMs = 0;
    this.smoothedConfidence = 0;
    this.shotArmed = true;
  }

  reset() {
    this.holdStartMs = null;
    this.lastMatchMs = 0;
    this.cooldownUntilMs = 0;
    this.firedBannerUntilMs = 0;
    this.smoothedConfidence = 0;
    this.shotArmed = true;
  }

  /**
   * Evaluates a single hand's landmarks to score how closely it matches the Spider-Man gesture.
   * Uses worldLandmarks when available (metric 3D space) for rotation & distance invariance.
   *
   * @param {Array<{ x: number, y: number, z: number }>} landmarks
   * @param {Array<{ x: number, y: number, z: number }>} [worldLandmarks]
   */
  evaluateHand(landmarks, worldLandmarks) {
    const pts = worldLandmarks && worldLandmarks.length === 21 ? worldLandmarks : landmarks;
    if (!pts || pts.length < 21) {
      return { isMatch: false, confidence: 0, fingerStates: null };
    }

    const wrist = pts[0];
    const palmSize = Math.max(dist3D(wrist, pts[9]), 1e-4);

    const evalFinger = (mcpIdx, pipIdx, dipIdx, tipIdx, minExtendedLen) => {
      const mcp = pts[mcpIdx];
      const pip = pts[pipIdx];
      const dip = pts[dipIdx];
      const tip = pts[tipIdx];

      const pipAlign = segmentAlignment(mcp, pip, dip);
      const dipAlign = segmentAlignment(pip, dip, tip);
      const avgAlign = (pipAlign + dipAlign) * 0.5;

      const reachRatio = dist3D(wrist, tip) / Math.max(dist3D(wrist, pip), 1e-4);
      const lenRatio = dist3D(mcp, tip) / palmSize;

      // Extension score: straight joints + tip well beyond PIP + healthy length relative to palm
      const alignExt = clamp01((avgAlign - 0.32) / 0.55);
      const reachExt = clamp01((reachRatio - 1.06) / 0.34);
      const lenExt = clamp01((lenRatio - (minExtendedLen - 0.16)) / 0.28);
      const extendedScore = alignExt * 0.44 + reachExt * 0.36 + lenExt * 0.2;

      // Curl score: tip pulled back near PIP/palm OR sharp joint flexion
      const reachCurl = clamp01((1.24 - reachRatio) / 0.38);
      const alignCurl = clamp01((0.55 - avgAlign) / 0.65);
      const lenCurl = clamp01((0.88 - lenRatio) / 0.42);
      const curledScore = Math.max(
        reachCurl * 0.5 + alignCurl * 0.35 + lenCurl * 0.15,
        clamp01((1.1 - reachRatio) / 0.22) * 0.9
      );

      return {
        extendedScore: clamp01(extendedScore),
        curledScore: clamp01(curledScore),
        isExtended: extendedScore >= 0.54,
        isCurled: curledScore >= 0.52,
      };
    };

    const index = evalFinger(5, 6, 7, 8, 0.72);
    const middle = evalFinger(9, 10, 11, 12, 0.74);
    const ring = evalFinger(13, 14, 15, 16, 0.68);
    const pinky = evalFinger(17, 18, 19, 20, 0.52);

    // Thumb check: supports both Spider-Man variants:
    // 1) Thumb extended outward (classic comic / "ILY" orientation)
    // 2) Thumb resting across the curled middle/ring fingers
    const thumbTip = pts[4];
    const thumbIp = pts[3];
    const thumbMcp = pts[2];
    const thumbSpreadFromIndex = dist3D(thumbTip, pts[5]) / palmSize;
    const thumbSpreadFromMiddlePip = dist3D(thumbTip, pts[10]) / palmSize;
    const thumbAlign = segmentAlignment(thumbMcp, thumbIp, thumbTip);
    const thumbNotTouchingIndexTip = dist3D(thumbTip, pts[8]) / palmSize > 0.32;

    const thumbOutScore =
      clamp01((thumbSpreadFromIndex - 0.34) / 0.35) * 0.6 +
      clamp01((thumbAlign - 0.25) / 0.6) * 0.4;
    const thumbAcrossPalmScore =
      clamp01((0.72 - thumbSpreadFromMiddlePip) / 0.38) * 0.75 +
      (thumbNotTouchingIndexTip ? 0.25 : 0);

    const thumbScore = clamp01(Math.max(thumbOutScore, thumbAcrossPalmScore));
    const thumbValid = thumbScore >= 0.42 && thumbNotTouchingIndexTip;

    const confidence = clamp01(
      index.extendedScore * 0.26 +
        pinky.extendedScore * 0.26 +
        middle.curledScore * 0.2 +
        ring.curledScore * 0.2 +
        thumbScore * 0.08
    );

    const isMatch =
      index.isExtended &&
      pinky.isExtended &&
      middle.isCurled &&
      ring.isCurled &&
      thumbValid &&
      confidence >= this.confidenceThreshold;

    return {
      isMatch,
      confidence,
      fingerStates: {
        indexExtended: index.isExtended,
        pinkyExtended: pinky.isExtended,
        middleCurled: middle.isCurled,
        ringCurled: ring.isCurled,
        thumbValid,
      },
    };
  }

  /**
   * Selects the best hand from detected hands and updates the temporal stability state machine.
   *
   * @param {import("@mediapipe/tasks-vision").HandLandmarkerResult | null} result
   * @param {number} nowMs
   */
  update(result, nowMs) {
    const hands = result?.landmarks ?? [];
    const worldHands = result?.worldLandmarks ?? [];

    if (hands.length === 0) {
      if (nowMs - this.lastMatchMs > this.gracePeriodMs) {
        this.holdStartMs = null;
        this.shotArmed = true;
      }
      this.smoothedConfidence *= 0.75;

      const isFiredBanner = nowMs < this.firedBannerUntilMs;
      return {
        hasHand: false,
        activeHandIndex: -1,
        state: isFiredBanner ? "FIRED" : "NO_HAND",
        hudLabel: isFiredBanner ? "WEB FIRED" : "SHOW YOUR HAND",
        confidence: 0,
        lockProgress: 0,
        shouldFire: false,
        fingerStates: null,
      };
    }

    // Evaluate all visible hands and pick the strongest Spider-Man pose candidate
    let bestIdx = 0;
    let bestEval = this.evaluateHand(hands[0], worldHands[0]);

    for (let i = 1; i < hands.length; i++) {
      const candidate = this.evaluateHand(hands[i], worldHands[i]);
      if (
        (candidate.isMatch && !bestEval.isMatch) ||
        (candidate.isMatch === bestEval.isMatch && candidate.confidence > bestEval.confidence)
      ) {
        bestIdx = i;
        bestEval = candidate;
      }
    }

    this.smoothedConfidence = this.smoothedConfidence * 0.55 + bestEval.confidence * 0.45;

    let shouldFire = false;
    let lockProgress = 0;

    if (bestEval.isMatch) {
      this.lastMatchMs = nowMs;
      if (this.holdStartMs === null) {
        this.holdStartMs = nowMs;
      }

      if (nowMs >= this.cooldownUntilMs && !this.shotArmed) {
        this.shotArmed = true;
        this.holdStartMs = nowMs;
      }

      const heldMs = nowMs - this.holdStartMs;
      const cooldownDone = nowMs >= this.cooldownUntilMs;

      if (cooldownDone) {
        lockProgress = clamp01(heldMs / this.holdDurationMs);
        if (heldMs >= this.holdDurationMs && this.shotArmed) {
          shouldFire = true;
          this.shotArmed = false;
          this.cooldownUntilMs = nowMs + this.cooldownMs;
          this.firedBannerUntilMs = nowMs + this.firedBannerMs;
        }
      } else {
        lockProgress = 0;
      }
    } else {
      // If user drops the pose past the jitter grace window, reset hold & re-arm immediately
      if (nowMs - this.lastMatchMs > this.gracePeriodMs) {
        this.holdStartMs = null;
        this.shotArmed = true;
        this.cooldownUntilMs = Math.min(this.cooldownUntilMs, nowMs);
      }
    }

    let state = "WRONG_POSE";
    let hudLabel = "MAKE THE SPIDER-MAN GESTURE";

    if (nowMs < this.firedBannerUntilMs) {
      state = "FIRED";
      hudLabel = "WEB FIRED";
    } else if (bestEval.isMatch) {
      const heldMs = this.holdStartMs !== null ? nowMs - this.holdStartMs : 0;
      if (heldMs >= this.readyThresholdMs || nowMs < this.cooldownUntilMs) {
        state = "READY";
        hudLabel = "WEB SHOOTER READY";
      } else {
        state = "READY";
        hudLabel = "WEB SHOOTER READY";
      }
    }

    return {
      hasHand: true,
      activeHandIndex: bestIdx,
      state,
      hudLabel,
      confidence: this.smoothedConfidence,
      lockProgress,
      shouldFire,
      fingerStates: bestEval.fingerStates,
    };
  }
}
