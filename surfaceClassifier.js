/**
 * Lightweight browser-side visual patch analyzer that estimates whether an impact
 * region on the live 2D camera feed resembles a uniform WALL or a distinct OBJECT.
 *
 * Note: Standard WebRTC camera streams do not expose hardware depth or 3D plane data.
 * This heuristic inspects local edge density, color/luminance variance, and center-vs-border
 * contrast in a small 48x48 patch around the target, and supports manual WALL / OBJECT override.
 */
export class SurfaceClassifier {
  constructor() {
    this.patchSize = 48;
    this.canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
    if (this.canvas) {
      this.canvas.width = this.patchSize;
      this.canvas.height = this.patchSize;
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    } else {
      this.ctx = null;
    }
  }

  /**
   * Maps screen-space [0..1]^2 back to raw <video> pixel coordinates, inverting
   * horizontal mirroring (if front camera) and CSS `object-fit: cover` cropping.
   */
  static screenToVideoCoords(sx, sy, videoWidth, videoHeight, viewWidth, viewHeight, isMirrored) {
    if (!videoWidth || !videoHeight || !viewWidth || !viewHeight) {
      return { vx: 0, vy: 0 };
    }

    const videoAspect = videoWidth / videoHeight;
    const viewAspect = viewWidth / viewHeight;

    let mx = sx;
    let ly = sy;

    if (viewAspect > videoAspect) {
      ly = 0.5 + (sy - 0.5) * (videoAspect / viewAspect);
    } else if (viewAspect < videoAspect) {
      mx = 0.5 + (sx - 0.5) * (viewAspect / videoAspect);
    }

    const lx = isMirrored ? 1 - mx : mx;
    return {
      vx: Math.max(0, Math.min(videoWidth - 1, lx * videoWidth)),
      vy: Math.max(0, Math.min(videoHeight - 1, ly * videoHeight)),
    };
  }

  /**
   * Analyzes raw RGBA pixel data of a square patch to estimate wall vs object likelihood.
   * Exposed as a pure static helper for unit testing and reuse.
   *
   * @param {Uint8ClampedArray} data
   * @param {number} size
   */
  static analyzePatchPixels(data, size) {
    const total = size * size;
    const luma = new Float32Array(total);

    let sumL = 0;
    let sumSqL = 0;
    let centerL = 0;
    let centerCount = 0;
    let borderL = 0;
    let borderCount = 0;

    const cMin = Math.floor(size * 0.3);
    const cMax = Math.ceil(size * 0.7);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const p = idx * 4;
        const yVal = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        luma[idx] = yVal;
        sumL += yVal;
        sumSqL += yVal * yVal;

        if (x >= cMin && x < cMax && y >= cMin && y < cMax) {
          centerL += yVal;
          centerCount++;
        } else {
          borderL += yVal;
          borderCount++;
        }
      }
    }

    const meanL = sumL / total;
    const variance = Math.max(0, sumSqL / total - meanL * meanL);
    const stdDev = Math.sqrt(variance);

    // Compute average local gradient magnitude (edge / texture richness)
    let gradSum = 0;
    let gradCount = 0;
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const idx = y * size + x;
        const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
        const gy = Math.abs(luma[idx + size] - luma[idx - size]);
        gradSum += (gx + gy) * 0.5;
        gradCount++;
      }
    }
    const meanGrad = gradCount > 0 ? gradSum / gradCount : 0;

    const avgCenter = centerCount > 0 ? centerL / centerCount : meanL;
    const avgBorder = borderCount > 0 ? borderL / borderCount : meanL;
    const centerContrast = Math.abs(avgCenter - avgBorder);

    // Combine normalized texture, variance, and center-vs-surround contrast
    const gradScore = Math.min(1, meanGrad / 24);
    const varScore = Math.min(1, stdDev / 42);
    const contrastScore = Math.min(1, centerContrast / 26);

    const objectScore = gradScore * 0.45 + varScore * 0.3 + contrastScore * 0.25;
    const type = objectScore >= 0.43 ? "OBJECT" : "WALL";
    const confidence =
      type === "OBJECT"
        ? Math.min(1, 0.5 + (objectScore - 0.43) * 1.1)
        : Math.min(1, 0.5 + (0.43 - objectScore) * 1.2);

    return {
      type,
      objectScore,
      confidence,
      metrics: { meanGrad, stdDev, centerContrast },
    };
  }

  /**
   * Classifies a screen-space target as "WALL" or "OBJECT".
   *
   * @param {HTMLVideoElement} videoEl
   * @param {number} targetSX
   * @param {number} targetSY
   * @param {number} viewWidth
   * @param {number} viewHeight
   * @param {boolean} isMirrored
   * @param {"AUTO" | "WALL" | "OBJECT"} [manualMode="AUTO"]
   */
  classify(
    videoEl,
    targetSX,
    targetSY,
    viewWidth,
    viewHeight,
    isMirrored,
    manualMode = "AUTO"
  ) {
    if (manualMode === "WALL" || manualMode === "OBJECT") {
      return {
        type: manualMode,
        source: "MANUAL",
        confidence: 1,
        objectScore: manualMode === "OBJECT" ? 1 : 0,
        metrics: null,
      };
    }

    if (!this.ctx || !videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) {
      return {
        type: "WALL",
        source: "FALLBACK",
        confidence: 0.5,
        objectScore: 0.3,
        metrics: null,
      };
    }

    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const { vx, vy } = SurfaceClassifier.screenToVideoCoords(
      targetSX,
      targetSY,
      vw,
      vh,
      viewWidth,
      viewHeight,
      isMirrored
    );

    const sampleSpan = Math.round(Math.min(vw, vh) * 0.16);
    const half = Math.floor(sampleSpan / 2);
    const sx = Math.max(0, Math.min(vw - sampleSpan, Math.round(vx - half)));
    const sy = Math.max(0, Math.min(vh - sampleSpan, Math.round(vy - half)));

    try {
      this.ctx.drawImage(
        videoEl,
        sx,
        sy,
        sampleSpan,
        sampleSpan,
        0,
        0,
        this.patchSize,
        this.patchSize
      );
      const imageData = this.ctx.getImageData(0, 0, this.patchSize, this.patchSize);
      const result = SurfaceClassifier.analyzePatchPixels(imageData.data, this.patchSize);
      return {
        ...result,
        source: "AUTO",
      };
    } catch {
      return {
        type: "WALL",
        source: "FALLBACK",
        confidence: 0.5,
        objectScore: 0.3,
        metrics: null,
      };
    }
  }
}
