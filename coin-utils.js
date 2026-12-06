(function (global) {
  "use strict";

  const DarMint = (global.DarMint = global.DarMint || {});

  /**
   * Parses camera filename timestamps such as IMG_20261123_134734.jpg
   * or 2026-11-23_13-47-34.jpg into milliseconds since epoch.
   */
  function parseFilenameTimestamp(filename) {
    const compact = filename.match(/(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/);
    if (compact) {
      const [, y, m, d, hh, mm, ss] = compact;
      const ms = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
      if (!Number.isNaN(ms)) {
        return {
          timestampMs: ms,
          label: `${y}-${m}-${d} ${hh}:${mm}:${ss}`,
          source: "filename"
        };
      }
    }

    const dashed = filename.match(/(20\d{2})[-_](\d{2})[-_](\d{2})[T _-](\d{2})[-_:](\d{2})[-_:](\d{2})/);
    if (dashed) {
      const [, y, m, d, hh, mm, ss] = dashed;
      const ms = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
      if (!Number.isNaN(ms)) {
        return {
          timestampMs: ms,
          label: `${y}-${m}-${d} ${hh}:${mm}:${ss}`,
          source: "filename"
        };
      }
    }

    return null;
  }

  /**
   * Minimal pure-JS JPEG EXIF DateTimeOriginal (0x9003) / DateTime (0x0132) reader.
   */
  async function readExifTimestamp(file) {
    const slice = await file.slice(0, 131072).arrayBuffer();
    const view = new DataView(slice);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
      return null;
    }

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        const header = getAscii(view, offset + 2, 4);
        if (header === "Exif") {
          const tiffStart = offset + 8;
          const parsed = parseTiffForDate(view, tiffStart);
          if (parsed) return parsed;
        }
        break;
      }
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda || marker === 0xffd9) {
        break;
      }
      const size = view.getUint16(offset, false);
      if (size < 2) break;
      offset += size;
    }
    return null;
  }

  function parseTiffForDate(view, tiffStart) {
    if (tiffStart + 8 > view.byteLength) return null;
    const endian = getAscii(view, tiffStart, 2);
    const little = endian === "II";
    if (!little && endian !== "MM") return null;

    const firstIfdOffset = view.getUint32(tiffStart + 4, little);
    const ifd0 = readIfd(view, tiffStart, tiffStart + firstIfdOffset, little);

    if (ifd0.exifPointer !== null) {
      const exifIfd = readIfd(view, tiffStart, tiffStart + ifd0.exifPointer, little);
      if (exifIfd.dateStr) return parseExifDateString(exifIfd.dateStr);
    }
    if (ifd0.dateStr) return parseExifDateString(ifd0.dateStr);
    return null;
  }

  function readIfd(view, tiffStart, ifdPos, little) {
    const result = { dateStr: null, exifPointer: null };
    if (ifdPos + 2 > view.byteLength) return result;
    const entries = view.getUint16(ifdPos, little);

    for (let i = 0; i < entries; i++) {
      const entryPos = ifdPos + 2 + i * 12;
      if (entryPos + 12 > view.byteLength) break;
      const tag = view.getUint16(entryPos, little);
      const count = view.getUint32(entryPos + 4, little);
      const valOffset = view.getUint32(entryPos + 8, little);

      if (tag === 0x8769) {
        result.exifPointer = valOffset;
      } else if (tag === 0x9003 || tag === 0x0132) {
        const strPos = count > 4 ? tiffStart + valOffset : entryPos + 8;
        if (strPos + count <= view.byteLength) {
          const text = getAscii(view, strPos, count).replace(/\0+$/, "").trim();
          if (tag === 0x9003 || !result.dateStr) {
            result.dateStr = text;
          }
        }
      }
    }
    return result;
  }

  function parseExifDateString(str) {
    const m = str.match(/(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
    if (!m) return null;
    const [, y, mo, d, hh, mm, ss] = m;
    const ms = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
    if (Number.isNaN(ms)) return null;
    return {
      timestampMs: ms,
      label: `${y}-${mo}-${d} ${hh}:${mm}:${ss}`,
      source: "exif"
    };
  }

  function getAscii(view, start, length) {
    let out = "";
    const end = Math.min(view.byteLength, start + length);
    for (let i = start; i < end; i++) {
      out += String.fromCharCode(view.getUint8(i));
    }
    return out;
  }

  /**
   * Resolves the best chronological timestamp for ordering photos.
   */
  async function resolvePhotoTimestamp(file) {
    const fromName = parseFilenameTimestamp(file.name);
    if (fromName) return fromName;

    try {
      const fromExif = await readExifTimestamp(file);
      if (fromExif) return fromExif;
    } catch (_) {
      // Ignore malformed EXIF and fall back to file modified time.
    }

    const d = new Date(file.lastModified || Date.now());
    const pad = (n) => String(n).padStart(2, "0");
    return {
      timestampMs: d.getTime(),
      label: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
      source: "file"
    };
  }

  function comparePhotosChronologically(a, b) {
    if (a.timestampMs !== b.timestampMs) {
      return a.timestampMs - b.timestampMs;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  }

  function formatCoinSerial(prefix, numberValue, padDigits) {
    const digits = Math.min(8, Math.max(1, Number(padDigits) || 4));
    const padded = String(Math.max(0, Number(numberValue) || 1)).padStart(digits, "0");
    return `${prefix || ""}${padded}`;
  }

  /**
   * Extracts the sequential coin number from a serial like "SC26-0004-9" -> 4.
   */
  function extractSerialNumberIndex(serial) {
    if (!serial) return null;
    const m = String(serial).trim().match(/^[A-Z0-9]+-(\d+)(?:-\d+)?$/i);
    if (m) return parseInt(m[1], 10);
    const tail = String(serial).trim().match(/(\d+)/);
    return tail ? parseInt(tail[1], 10) : null;
  }

  function extractSerialFromQr(text) {
    if (!text) return null;
    const trimmed = String(text).trim();
    const direct = trimmed.match(/[A-Z]{1,6}\d{0,4}-\d{3,6}(?:-\d+)?/i);
    if (direct) return direct[0].toUpperCase();

    const queryMatch = trimmed.match(/(?:id|serial|code|coin)=([A-Z0-9_-]+)/i);
    if (queryMatch) return queryMatch[1].toUpperCase();

    return null;
  }

  function sanitizeFilenamePart(value) {
    return String(value || "coin")
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "coin";
  }

  function getFileExtension(filename) {
    const idx = filename.lastIndexOf(".");
    return idx >= 0 ? filename.slice(idx).toLowerCase() : ".jpg";
  }

  function formatBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  const AUTO_COMPRESSION_THRESHOLD = Math.round(1.2 * 1024 * 1024);
  const MAX_COIN_EXPORT_DIM = 2560;

  async function loadImageSource(file) {
    if ("createImageBitmap" in global) {
      try {
        return await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch (_) {
        // Fallback below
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

  function canvasToBlobAsync(canvas, mime, quality) {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    });
  }

  /**
   * Prepares a coin photo for upload/ZIP export according to the selected compression mode.
   * Skips re-encoding for already-compact JPEGs/WebPs in "auto"/"jpeg" mode unless rotated.
   */
  async function prepareCoinImageForOutput(photo, mode) {
    const rotation = ((photo.rotationDeg || 0) % 360 + 360) % 360;
    const cacheKey = `${mode}_${rotation}`;
    if (photo._prepared && photo._prepared.key === cacheKey) {
      return photo._prepared.result;
    }

    const origExt = getFileExtension(photo.name);
    const isWebFriendly = /\.(jpe?g|webp)$/i.test(photo.name);

    if (
      mode === "original" ||
      ((mode === "auto" || mode === "jpeg") &&
        rotation === 0 &&
        isWebFriendly &&
        photo.size <= AUTO_COMPRESSION_THRESHOLD)
    ) {
      const result = {
        blob: photo.file,
        ext: origExt,
        originalSize: photo.size,
        finalSize: photo.size,
        compressed: false,
        note: mode === "original" ? "original" : "kept original (≤ 1.2 MB)"
      };
      photo._prepared = { key: cacheKey, result };
      return result;
    }

    const bitmap = await loadImageSource(photo.file);
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    const scale = Math.min(1, MAX_COIN_EXPORT_DIM / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const swapDims = rotation === 90 || rotation === 270;
    const canvas = document.createElement("canvas");
    canvas.width = swapDims ? targetH : targetW;
    canvas.height = swapDims ? targetW : targetH;

    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(bitmap, -targetW / 2, -targetH / 2, targetW, targetH);

    if (typeof bitmap.close === "function") {
      bitmap.close();
    }

    const wantWebP = mode === "auto" || mode === "high";
    const quality = mode === "high" || mode === "jpeg" ? 0.9 : 0.88;
    let outMime = wantWebP ? "image/webp" : "image/jpeg";
    let blob = await canvasToBlobAsync(canvas, outMime, quality);

    if (!blob || (wantWebP && blob.type !== "image/webp")) {
      outMime = "image/jpeg";
      blob = await canvasToBlobAsync(canvas, outMime, 0.9);
    }

    // Never upload a larger re-encoded file if no rotation was needed
    if (!blob || (rotation === 0 && isWebFriendly && blob.size >= photo.size)) {
      const result = {
        blob: photo.file,
        ext: origExt,
        originalSize: photo.size,
        finalSize: photo.size,
        compressed: false,
        note: "kept smaller original"
      };
      photo._prepared = { key: cacheKey, result };
      return result;
    }

    const outExt = outMime === "image/webp" ? ".webp" : ".jpg";
    const result = {
      blob,
      ext: outExt,
      originalSize: photo.size,
      finalSize: blob.size,
      compressed: true,
      note: `${outExt.slice(1).toUpperCase()} optimized`
    };
    photo._prepared = { key: cacheKey, result };
    return result;
  }

  // ---- Pure-JS Uncompressed (STORE) ZIP Archive Builder ----
  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
      const crc = crc32(data);

      const localHeader = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(localHeader);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true); // STORE (no compression)
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(localHeader, 30).set(nameBytes);

      const centralHeader = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(centralHeader);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(centralHeader, 46).set(nameBytes);

      localParts.push(localHeader, data);
      centralParts.push(centralHeader);
      offset += localHeader.byteLength + data.length;
    }

    const centralSize = centralParts.reduce((sum, buf) => sum + buf.byteLength, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  DarMint.utils = {
    parseFilenameTimestamp,
    resolvePhotoTimestamp,
    comparePhotosChronologically,
    formatCoinSerial,
    extractSerialNumberIndex,
    extractSerialFromQr,
    sanitizeFilenamePart,
    getFileExtension,
    formatBytes,
    prepareCoinImageForOutput,
    buildZipBlob
  };
})(window);
