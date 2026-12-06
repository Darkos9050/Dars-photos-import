(function (global) {
  "use strict";

  const DarMint = (global.DarMint = global.DarMint || {});

  let barcodeDetector = null;
  if ("BarcodeDetector" in global) {
    try {
      barcodeDetector = new global.BarcodeDetector({ formats: ["qr_code"] });
    } catch (_) {
      barcodeDetector = null;
    }
  }

  async function loadBitmapOrImage(file) {
    if ("createImageBitmap" in global) {
      try {
        return await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch (_) {
        // Fallback to HTMLImageElement below
      }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }

  /**
   * Detects the coin circle inside the photo by comparing foreground coin pixels
   * against the brighter uniform background. Falls back safely if lighting is uniform.
   */
  function detectCoinBounds(ctx, width, height) {
    const imgData = ctx.getImageData(0, 0, width, height).data;

    // Sample outer corners to estimate background luminance
    const samples = [];
    const pad = Math.max(4, Math.floor(Math.min(width, height) * 0.04));
    const corners = [
      [pad, pad],
      [width - pad, pad],
      [pad, height - pad],
      [width - pad, height - pad]
    ];
    for (const [sx, sy] of corners) {
      const idx = (sy * width + sx) * 4;
      samples.push((imgData[idx] + imgData[idx + 1] + imgData[idx + 2]) / 3);
    }
    const bgLum = samples.reduce((a, b) => a + b, 0) / samples.length;
    const threshold = Math.max(30, bgLum - 35);

    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let count = 0;

    // Scan central 80% to avoid table edges
    const xStart = Math.floor(width * 0.1);
    const xEnd = Math.floor(width * 0.9);
    const yStart = Math.floor(height * 0.1);
    const yEnd = Math.floor(height * 0.9);

    for (let y = yStart; y < yEnd; y += 2) {
      for (let x = xStart; x < xEnd; x += 2) {
        const idx = (y * width + x) * 4;
        const lum = (imgData[idx] + imgData[idx + 1] + imgData[idx + 2]) / 3;
        if (lum < threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          count++;
        }
      }
    }

    const spanW = maxX - minX;
    const spanH = maxY - minY;
    if (count < 120 || spanW < width * 0.25 || spanH < height * 0.25) {
      return {
        cx: width * 0.5,
        cy: height * 0.53,
        r: Math.min(width, height) * 0.3
      };
    }

    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      r: Math.max(spanW, spanH) / 2
    };
  }

  /**
   * Computes mean luminance and edge density inside a normalized box relative to the coin circle.
   * nx, ny in [-1, 1] relative to (cx, cy) scaled by radius r.
   */
  function sampleCoinRegionStats(ctx, width, height, bounds, nx1, ny1, nx2, ny2) {
    const x1 = Math.max(1, Math.floor(bounds.cx + nx1 * bounds.r));
    const y1 = Math.max(1, Math.floor(bounds.cy + ny1 * bounds.r));
    const x2 = Math.min(width - 2, Math.ceil(bounds.cx + nx2 * bounds.r));
    const y2 = Math.min(height - 2, Math.ceil(bounds.cy + ny2 * bounds.r));

    const w = x2 - x1;
    const h = y2 - y1;
    if (w <= 4 || h <= 4) return { meanLum: 0, edgeEnergy: 0 };

    const data = ctx.getImageData(x1, y1, w, h).data;
    let lumSum = 0;
    let edgeSum = 0;
    let n = 0;

    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        const ir = (y * w + (x + 1)) * 4;
        const id = ((y + 1) * w + x) * 4;
        const l = (data[i] + data[i + 1] + data[i + 2]) / 3;
        const lr = (data[ir] + data[ir + 1] + data[ir + 2]) / 3;
        const ld = (data[id] + data[id + 1] + data[id + 2]) / 3;
        lumSum += l;
        edgeSum += Math.abs(l - lr) + Math.abs(l - ld);
        n++;
      }
    }
    return {
      meanLum: lumSum / Math.max(1, n),
      edgeEnergy: edgeSum / Math.max(1, n)
    };
  }

  /**
   * Builds a contrast-enhanced image data buffer for QR scanning on reflective metal.
   */
  function enhanceContrast(srcCanvas, invert) {
    const c = document.createElement("canvas");
    c.width = srcCanvas.width;
    c.height = srcCanvas.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);

    const img = ctx.getImageData(0, 0, c.width, c.height);
    const d = img.data;

    let min = 255;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (g < min) min = g;
      if (g > max) max = g;
    }
    const range = Math.max(1, max - min);

    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let v = ((g - min) / range) * 255;
      v = v > 128 ? Math.min(255, v * 1.18) : Math.max(0, v * 0.82);
      if (invert) v = 255 - v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /**
   * Builds a local adaptive thresholded black-and-white canvas using an integral image,
   * which cancels out uneven metallic reflections on engraved silver QR codes.
   */
  function adaptiveThresholdCanvas(srcCanvas, radius, bias, invert) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);

    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const gray = new Float32Array(w * h);
    const integral = new Float64Array((w + 1) * (h + 1));

    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        gray[y * w + x] = g;
        rowSum += g;
        integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
      }
    }

    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * (w + 1) + (x2 + 1)] -
          integral[y1 * (w + 1) + (x2 + 1)] -
          integral[(y2 + 1) * (w + 1) + x1] +
          integral[y1 * (w + 1) + x1];
        const localMean = sum / area;
        const isDark = gray[y * w + x] < localMean - bias;
        const v = (invert ? !isDark : isDark) ? 0 : 255;
        const i = (y * w + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  async function detectQrOnCanvas(canvas) {
    if (barcodeDetector) {
      try {
        const hits = await barcodeDetector.detect(canvas);
        if (hits && hits.length > 0 && hits[0].rawValue) {
          return hits[0].rawValue;
        }
      } catch (_) {
        // Continue to jsQR fallback
      }
    }

    if (typeof global.jsQR === "function") {
      try {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const res = global.jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: "attemptBoth"
        });
        if (res && res.data) return res.data;
      } catch (_) {
        // Ignore decode errors
      }
    }
    return null;
  }

  /**
   * Attempts QR detection on the expected QR region (lower-left-center of the coin)
   * across raw, contrast-stretched, adaptive-thresholded, and inverted variants.
   */
  async function tryDecodeCoinQr(sourceCanvas, bounds) {
    const qx = Math.max(0, Math.floor(bounds.cx - bounds.r * 0.68));
    const qy = Math.max(0, Math.floor(bounds.cy + bounds.r * 0.10));
    const qw = Math.min(sourceCanvas.width - qx, Math.ceil(bounds.r * 0.78));
    const qh = Math.min(sourceCanvas.height - qy, Math.ceil(bounds.r * 0.70));

    if (qw > 40 && qh > 40) {
      for (const targetW of [340, 460]) {
        const crop = document.createElement("canvas");
        const scale = targetW / qw;
        crop.width = Math.round(qw * scale);
        crop.height = Math.round(qh * scale);
        const cctx = crop.getContext("2d", { willReadFrequently: true });
        cctx.drawImage(sourceCanvas, qx, qy, qw, qh, 0, 0, crop.width, crop.height);

        const candidates = [
          crop,
          enhanceContrast(crop, false),
          enhanceContrast(crop, true),
          adaptiveThresholdCanvas(crop, 11, 4, false),
          adaptiveThresholdCanvas(crop, 11, 4, true),
          adaptiveThresholdCanvas(crop, 15, 2, true)
        ];
        for (const cand of candidates) {
          const val = await detectQrOnCanvas(cand);
          if (val) return val;
        }
      }
    }

    return detectQrOnCanvas(sourceCanvas);
  }

  /**
   * Generates a zoomed, slightly rotated crop of the lower-left rim
   * where the serial number (e.g. SC26-0001-7) is engraved so the operator
   * can read it horizontally in the verification card.
   */
  function createRimZoomDataUrl(sourceCanvas, bounds) {
    const sx = Math.max(0, Math.floor(bounds.cx - bounds.r * 0.96));
    const sy = Math.max(0, Math.floor(bounds.cy + bounds.r * 0.18));
    const sw = Math.min(sourceCanvas.width - sx, Math.ceil(bounds.r * 0.76));
    const sh = Math.min(sourceCanvas.height - sy, Math.ceil(bounds.r * 0.76));

    const out = document.createElement("canvas");
    out.width = 272;
    out.height = 104;
    if (sw < 20 || sh < 20) return out.toDataURL("image/jpeg", 0.85);

    const tmp = document.createElement("canvas");
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext("2d", { willReadFrequently: true });
    tctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const enhanced = enhanceContrast(tmp, false);

    const octx = out.getContext("2d");
    octx.fillStyle = "#101216";
    octx.fillRect(0, 0, out.width, out.height);
    octx.save();
    octx.translate(out.width / 2, out.height / 2);
    // Counter-rotate ~38 deg so the bottom-left curved serial text reads roughly horizontally
    octx.rotate((-38 * Math.PI) / 180);
    const drawScale = Math.max(out.width / sw, out.height / sh) * 0.92;
    octx.drawImage(
      enhanced,
      (-sw * drawScale) / 2,
      (-sh * drawScale) / 2,
      sw * drawScale,
      sh * drawScale
    );
    octx.restore();
    return out.toDataURL("image/jpeg", 0.9);
  }

  /**
   * Classifies whether a coin photo is the Front (ID + QR side) or Back (landscape side)
   * on a normalized 240px-wide canvas.
   * On the Back side, the engraved palm/temple/fortress fills the upper-left wing and
   * middle-right region with bright high-edge features; on the Front side, those wings
   * are smooth dark brushed metal flanking the central scales.
   */
  function classifyCoinSide(sourceCanvas, bounds, qrText) {
    if (qrText) {
      return { side: "front", confidence: 0.99, reason: "QR code decoded" };
    }

    const normW = 240;
    const normH = Math.max(1, Math.round((sourceCanvas.height * normW) / sourceCanvas.width));
    const normCanvas = document.createElement("canvas");
    normCanvas.width = normW;
    normCanvas.height = normH;
    const nctx = normCanvas.getContext("2d", { willReadFrequently: true });
    nctx.drawImage(sourceCanvas, 0, 0, normW, normH);

    const scale = normW / sourceCanvas.width;
    const normBounds = {
      cx: bounds.cx * scale,
      cy: bounds.cy * scale,
      r: bounds.r * scale
    };

    const wingL = sampleCoinRegionStats(nctx, normW, normH, normBounds, -0.78, -0.45, -0.40, 0.05);
    const midR = sampleCoinRegionStats(nctx, normW, normH, normBounds, 0.15, -0.25, 0.75, 0.25);

    // Measured across coin batch: Front feature avg ~16-22, Back feature avg ~37-42
    const backFeatureEnergy = (wingL.edgeEnergy + midR.edgeEnergy) / 2;
    const threshold = 29.0;

    if (backFeatureEnergy >= threshold) {
      const conf = Math.min(0.96, 0.68 + (backFeatureEnergy - threshold) / 25);
      return { side: "back", confidence: conf, reason: "Visual Back match" };
    }

    const conf = Math.min(0.96, 0.68 + (threshold - backFeatureEnergy) / 25);
    return { side: "front", confidence: conf, reason: "Visual Front match" };
  }

  async function analyzeCoinPhoto(file) {
    const timestamp = await DarMint.utils.resolvePhotoTimestamp(file);
    const bitmap = await loadBitmapOrImage(file);

    const maxDim = 1100;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    if (typeof bitmap.close === "function") {
      bitmap.close();
    }

    const bounds = detectCoinBounds(ctx, canvas.width, canvas.height);
    const qrText = await tryDecodeCoinQr(canvas, bounds);
    const extractedSerial = DarMint.utils.extractSerialFromQr(qrText);
    const classification = classifyCoinSide(canvas, bounds, qrText);
    const rimCropUrl = createRimZoomDataUrl(canvas, bounds);

    return {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      file,
      name: file.name,
      size: file.size,
      objectUrl: URL.createObjectURL(file),
      timestampMs: timestamp.timestampMs,
      timeLabel: timestamp.label,
      timeSource: timestamp.source,
      qrText,
      extractedSerial,
      side: classification.side,
      sideConfidence: classification.confidence,
      sideReason: classification.reason,
      rimCropUrl,
      rotationDeg: 0
    };
  }

  DarMint.analyzer = {
    analyzeCoinPhoto
  };
})(window);
