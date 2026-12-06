(function (global) {
  "use strict";

  const DarMint = (global.DarMint = global.DarMint || {});

  const state = {
    photosById: new Map(),
    coins: [],
    trayIds: [],
    filter: "all",
    dragPayload: null,
    lightboxPhotoId: null
  };

  const els = {
    prefixInput: document.getElementById("serial-prefix"),
    startInput: document.getElementById("start-number"),
    padInput: document.getElementById("pad-digits"),
    pairingModeInput: document.getElementById("pairing-mode"),
    compressionModeInput: document.getElementById("compression-mode"),
    endpointInput: document.getElementById("upload-endpoint"),
    dropZone: document.getElementById("drop-zone"),
    fileInput: document.getElementById("file-input"),
    folderInput: document.getElementById("folder-input"),
    btnSelectFiles: document.getElementById("btn-select-files"),
    btnSelectFolder: document.getElementById("btn-select-folder"),
    btnClearAll: document.getElementById("btn-clear-all"),
    btnVerifyAll: document.getElementById("btn-verify-all"),
    btnUpload: document.getElementById("btn-upload"),
    btnRePair: document.getElementById("btn-re-pair"),
    readyCount: document.getElementById("ready-count"),
    progressWrap: document.getElementById("progress-wrap"),
    progressLabel: document.getElementById("progress-label"),
    progressPct: document.getElementById("progress-pct"),
    progressBar: document.getElementById("progress-bar"),
    toolbar: document.getElementById("toolbar"),
    statPhotos: document.getElementById("stat-photos"),
    statCoins: document.getElementById("stat-coins"),
    statVerified: document.getElementById("stat-verified"),
    statWarnings: document.getElementById("stat-warnings"),
    filterBtns: document.querySelectorAll(".filter-btn"),
    traySection: document.getElementById("tray-section"),
    trayCount: document.getElementById("tray-count"),
    trayList: document.getElementById("tray-list"),
    coinsGrid: document.getElementById("coins-grid"),
    lightbox: document.getElementById("lightbox"),
    lightboxTitle: document.getElementById("lightbox-title"),
    lightboxMeta: document.getElementById("lightbox-meta"),
    lightboxImg: document.getElementById("lightbox-img"),
    lightboxRotate: document.getElementById("lightbox-rotate"),
    uploadModal: document.getElementById("upload-modal"),
    uploadWarningsBanner: document.getElementById("upload-warnings-banner"),
    uploadSizeSummary: document.getElementById("upload-size-summary"),
    uploadSummaryBody: document.getElementById("upload-summary-body"),
    uploadStatusLog: document.getElementById("upload-status-log"),
    btnDownloadZip: document.getElementById("btn-download-zip"),
    btnConfirmUpload: document.getElementById("btn-confirm-upload")
  };

  function getSettings() {
    return {
      prefix: els.prefixInput.value,
      startNumber: Math.max(1, parseInt(els.startInput.value, 10) || 1),
      padDigits: Math.min(8, Math.max(1, parseInt(els.padInput.value, 10) || 4)),
      pairingMode: els.pairingModeInput ? els.pairingModeInput.value : "auto",
      compressionMode: els.compressionModeInput ? els.compressionModeInput.value : "auto",
      endpoint: els.endpointInput.value.trim()
    };
  }

  function makeCoinUid() {
    return `coin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Assigns sequential coin IDs anchored by any QR-decoded serials so that
   * skipped coins or unpaired backs do not shift subsequent IDs out of order.
   */
  function assignSequentialCoinIds(coins) {
    const { prefix, startNumber, padDigits } = getSettings();
    let nextNum = startNumber;

    for (const coin of coins) {
      if (coin.manualIdEdited) continue;
      const front = coin.frontPhotoId ? state.photosById.get(coin.frontPhotoId) : null;
      if (front && front.extractedSerial) {
        coin.coinId = front.extractedSerial;
        const parsedIdx = DarMint.utils.extractSerialNumberIndex(front.extractedSerial);
        if (parsedIdx !== null && parsedIdx >= nextNum) {
          nextNum = parsedIdx + 1;
        } else {
          nextNum++;
        }
      } else {
        coin.coinId = DarMint.utils.formatCoinSerial(prefix, nextNum, padDigits);
        nextNum++;
      }
    }
  }

  /**
   * Pairs chronologically sorted photos into coins.
   * - In "auto" mode: pairs each Front with the immediately following Back, while
   *   protecting against consecutive Front shots (missing Back does not shift later coins).
   * - In "alternating" mode: pairs every 2 consecutive photos as Front, Back.
   */
  function pairAllPhotosChronologically() {
    const sorted = Array.from(state.photosById.values()).sort(DarMint.utils.comparePhotosChronologically);
    const { pairingMode } = getSettings();

    const coins = [];
    let i = 0;

    if (pairingMode === "alternating") {
      while (i < sorted.length) {
        const first = sorted[i];
        const second = sorted[i + 1] || null;
        coins.push({
          uid: makeCoinUid(),
          coinId: first.extractedSerial || "",
          frontPhotoId: first.id,
          backPhotoId: second ? second.id : null,
          verified: false,
          manualIdEdited: false
        });
        i += second ? 2 : 1;
      }
    } else {
      while (i < sorted.length) {
        const curr = sorted[i];
        const next = sorted[i + 1];

        if (curr.side === "front") {
          if (next && next.side === "back") {
            coins.push({
              uid: makeCoinUid(),
              coinId: curr.extractedSerial || "",
              frontPhotoId: curr.id,
              backPhotoId: next.id,
              verified: false,
              manualIdEdited: false
            });
            i += 2;
          } else {
            coins.push({
              uid: makeCoinUid(),
              coinId: curr.extractedSerial || "",
              frontPhotoId: curr.id,
              backPhotoId: null,
              verified: false,
              manualIdEdited: false
            });
            i += 1;
          }
        } else {
          coins.push({
            uid: makeCoinUid(),
            coinId: "",
            frontPhotoId: null,
            backPhotoId: curr.id,
            verified: false,
            manualIdEdited: false
          });
          i += 1;
        }
      }
    }

    assignSequentialCoinIds(coins);
    state.coins = coins;
    state.trayIds = [];
  }

  function refreshAutoCoinIds() {
    assignSequentialCoinIds(state.coins);
    render();
  }

  function getDuplicateCoinIds() {
    const counts = new Map();
    for (const c of state.coins) {
      const key = c.coinId.trim().toUpperCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const dups = new Set();
    for (const [key, count] of counts.entries()) {
      if (count > 1) dups.add(key);
    }
    return dups;
  }

  function getCoinIssues(coin, duplicateSet) {
    const issues = [];
    const trimmed = coin.coinId.trim();
    if (!trimmed) issues.push("Missing Coin ID");
    if (trimmed && duplicateSet.has(trimmed.toUpperCase())) issues.push("Duplicate ID");
    if (!coin.frontPhotoId) issues.push("Missing Front Photo");
    if (!coin.backPhotoId) issues.push("Missing Back Photo");
    return issues;
  }

  async function handleIncomingFiles(fileList) {
    const imageFiles = Array.from(fileList || []).filter(
      (f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp)$/i.test(f.name)
    );
    if (imageFiles.length === 0) return;

    els.progressWrap.classList.remove("hidden");
    els.progressBar.style.width = "0%";
    els.progressPct.textContent = "0%";

    for (let i = 0; i < imageFiles.length; i++) {
      const file = imageFiles[i];
      els.progressLabel.textContent = `Sorting & analyzing (${i + 1}/${imageFiles.length}): ${file.name}`;
      const analyzed = await DarMint.analyzer.analyzeCoinPhoto(file);
      state.photosById.set(analyzed.id, analyzed);

      const pct = Math.round(((i + 1) / imageFiles.length) * 100);
      els.progressBar.style.width = `${pct}%`;
      els.progressPct.textContent = `${pct}%`;
    }

    pairAllPhotosChronologically();
    els.progressLabel.textContent = `Loaded ${imageFiles.length} photo(s) in chronological order.`;
    setTimeout(() => els.progressWrap.classList.add("hidden"), 1200);
    render();
  }

  function clearAll() {
    for (const photo of state.photosById.values()) {
      URL.revokeObjectURL(photo.objectUrl);
    }
    state.photosById.clear();
    state.coins = [];
    state.trayIds = [];
    render();
  }

  function removePhotoEverywhere(photoId, deleteFile) {
    for (const coin of state.coins) {
      if (coin.frontPhotoId === photoId) {
        coin.frontPhotoId = null;
        coin.verified = false;
      }
      if (coin.backPhotoId === photoId) {
        coin.backPhotoId = null;
        coin.verified = false;
      }
    }
    state.trayIds = state.trayIds.filter((id) => id !== photoId);
    state.coins = state.coins.filter((c) => c.frontPhotoId || c.backPhotoId);

    if (deleteFile) {
      const photo = state.photosById.get(photoId);
      if (photo) URL.revokeObjectURL(photo.objectUrl);
      state.photosById.delete(photoId);
    } else if (!state.trayIds.includes(photoId)) {
      state.trayIds.push(photoId);
    }
  }

  async function uploadPhotoToSlot(file, targetCoinUid, targetSide) {
    if (!file) return;
    const coin = state.coins.find((c) => c.uid === targetCoinUid);
    if (!coin) return;

    const analyzed = await DarMint.analyzer.analyzeCoinPhoto(file);
    analyzed.side = targetSide;
    analyzed.sideReason = analyzed.qrText ? "QR code decoded" : "Uploaded manually";
    state.photosById.set(analyzed.id, analyzed);

    if (targetSide === "front") {
      coin.frontPhotoId = analyzed.id;
      if (analyzed.extractedSerial && !coin.manualIdEdited) {
        coin.coinId = analyzed.extractedSerial;
      }
    } else {
      coin.backPhotoId = analyzed.id;
    }
    coin.verified = false;
    render();
  }

  function assignPhotoToSlot(photoId, targetCoinUid, targetSide) {
    const targetCoin = state.coins.find((c) => c.uid === targetCoinUid);
    if (!targetCoin || !state.photosById.has(photoId)) return;

    const existingTargetPhotoId = targetSide === "front" ? targetCoin.frontPhotoId : targetCoin.backPhotoId;
    if (existingTargetPhotoId === photoId) return;

    // Locate source location before moving so we can perform a clean swap if needed
    let sourceCoin = null;
    let sourceSide = null;
    for (const c of state.coins) {
      if (c.frontPhotoId === photoId) {
        sourceCoin = c;
        sourceSide = "front";
        break;
      }
      if (c.backPhotoId === photoId) {
        sourceCoin = c;
        sourceSide = "back";
        break;
      }
    }

    if (sourceCoin) {
      if (sourceSide === "front") sourceCoin.frontPhotoId = existingTargetPhotoId;
      else sourceCoin.backPhotoId = existingTargetPhotoId;
      sourceCoin.verified = false;
    } else {
      state.trayIds = state.trayIds.filter((id) => id !== photoId);
      if (existingTargetPhotoId) state.trayIds.push(existingTargetPhotoId);
    }

    if (targetSide === "front") targetCoin.frontPhotoId = photoId;
    else targetCoin.backPhotoId = photoId;
    targetCoin.verified = false;

    const photo = state.photosById.get(photoId);
    if (photo) {
      photo.side = targetSide;
      photo.sideReason = "Assigned manually";
    }

    state.coins = state.coins.filter((c) => c.frontPhotoId || c.backPhotoId);
    render();
  }

  function swapCoinSides(coinUid) {
    const coin = state.coins.find((c) => c.uid === coinUid);
    if (!coin) return;
    const tmp = coin.frontPhotoId;
    coin.frontPhotoId = coin.backPhotoId;
    coin.backPhotoId = tmp;
    coin.verified = false;
    render();
  }

  function createCoinFromTrayPhoto(photoId) {
    const photo = state.photosById.get(photoId);
    if (!photo) return;
    state.trayIds = state.trayIds.filter((id) => id !== photoId);
    const { prefix, startNumber, padDigits } = getSettings();
    const newId = photo.extractedSerial || DarMint.utils.formatCoinSerial(prefix, startNumber + state.coins.length, padDigits);
    state.coins.push({
      uid: makeCoinUid(),
      coinId: newId,
      frontPhotoId: photo.side === "back" ? null : photoId,
      backPhotoId: photo.side === "back" ? photoId : null,
      verified: false,
      manualIdEdited: Boolean(photo.extractedSerial)
    });
    render();
  }

  function render() {
    const totalPhotos = state.photosById.size;
    const duplicateSet = getDuplicateCoinIds();

    let verifiedCount = 0;
    let warningCount = 0;
    for (const coin of state.coins) {
      const issues = getCoinIssues(coin, duplicateSet);
      if (issues.length > 0) warningCount++;
      if (coin.verified && issues.length === 0) verifiedCount++;
    }

    const hasPhotos = totalPhotos > 0;
    els.toolbar.classList.toggle("hidden", !hasPhotos);
    els.btnClearAll.disabled = !hasPhotos;
    els.btnVerifyAll.disabled = state.coins.length === 0;
    els.btnUpload.disabled = state.coins.length === 0;
    els.readyCount.textContent = String(verifiedCount);

    els.statPhotos.textContent = String(totalPhotos);
    els.statCoins.textContent = String(state.coins.length);
    els.statVerified.textContent = String(verifiedCount);
    els.statWarnings.textContent = String(warningCount);

    renderTray();
    renderCoins(duplicateSet);
  }

  function renderTray() {
    els.traySection.classList.toggle("hidden", state.trayIds.length === 0);
    els.trayCount.textContent = String(state.trayIds.length);
    els.trayList.innerHTML = "";

    for (const photoId of state.trayIds) {
      const photo = state.photosById.get(photoId);
      if (!photo) continue;

      const card = document.createElement("div");
      card.className = "tray-item";
      card.draggable = true;
      card.addEventListener("dragstart", () => {
        state.dragPayload = { photoId };
      });

      const img = document.createElement("img");
      img.src = photo.objectUrl;
      img.alt = photo.name;
      img.addEventListener("click", () => openLightbox(photo.id));

      const name = document.createElement("div");
      name.className = "photo-filename";
      name.textContent = photo.name;

      const time = document.createElement("div");
      time.className = "photo-time";
      time.textContent = photo.timeLabel;

      const actions = document.createElement("div");
      actions.className = "photo-actions";

      const btnNew = document.createElement("button");
      btnNew.type = "button";
      btnNew.className = "btn btn-outline btn-sm";
      btnNew.textContent = "+ New Coin";
      btnNew.addEventListener("click", () => createCoinFromTrayPhoto(photo.id));

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-danger-ghost btn-sm";
      btnDel.textContent = "Delete";
      btnDel.addEventListener("click", () => {
        removePhotoEverywhere(photo.id, true);
        render();
      });

      actions.append(btnNew, btnDel);
      card.append(img, name, time, actions);
      els.trayList.appendChild(card);
    }
  }

  function renderCoins(duplicateSet) {
    els.coinsGrid.innerHTML = "";

    state.coins.forEach((coin, idx) => {
      const issues = getCoinIssues(coin, duplicateSet);
      const isComplete = issues.length === 0;
      const isVerified = coin.verified && isComplete;

      if (state.filter === "warnings" && isComplete && isVerified) return;
      if (state.filter === "verified" && !isVerified) return;

      const card = document.createElement("article");
      card.className = `coin-card ${isVerified ? "is-verified" : !isComplete ? "has-warning" : ""}`;

      // Header
      const header = document.createElement("div");
      header.className = "coin-header";

      const idCluster = document.createElement("div");
      idCluster.className = "coin-id-cluster";

      const indexBadge = document.createElement("div");
      indexBadge.className = "coin-index";
      indexBadge.textContent = `#${idx + 1}`;

      const idField = document.createElement("div");
      idField.className = "coin-id-field";
      const idLabel = document.createElement("label");
      idLabel.textContent = "Coin Serial ID";
      const idInput = document.createElement("input");
      idInput.type = "text";
      idInput.className = `coin-id-input ${!coin.coinId.trim() || duplicateSet.has(coin.coinId.trim().toUpperCase()) ? "invalid" : ""}`;
      idInput.value = coin.coinId;
      idInput.addEventListener("input", (e) => {
        coin.coinId = e.target.value;
        coin.manualIdEdited = true;
        coin.verified = false;
        renderSummaryBadgesOnly();
      });
      idInput.addEventListener("change", () => render());
      idField.append(idLabel, idInput);

      idCluster.append(indexBadge, idField);

      // Rim zoomed preview from Front photo
      const frontPhoto = coin.frontPhotoId ? state.photosById.get(coin.frontPhotoId) : null;
      if (frontPhoto && frontPhoto.rimCropUrl) {
        const rimBox = document.createElement("div");
        rimBox.className = "rim-zoom-box";
        const rimImg = document.createElement("img");
        rimImg.src = frontPhoto.rimCropUrl;
        rimImg.alt = "Zoomed coin serial rim";
        rimImg.style.width = "136px";
        rimImg.style.height = "52px";
        rimImg.style.borderRadius = "5px";
        rimImg.style.objectFit = "cover";
        rimImg.style.cursor = "zoom-in";
        rimImg.addEventListener("click", () => openLightbox(frontPhoto.id));

        const rimText = document.createElement("div");
        rimText.className = "rim-zoom-label";
        rimText.textContent = frontPhoto.extractedSerial
          ? `QR: ${frontPhoto.extractedSerial}`
          : "Serial Rim Zoom (verify ID)";
        rimBox.append(rimImg, rimText);
        idCluster.appendChild(rimBox);
      }

      const headerActions = document.createElement("div");
      headerActions.className = "coin-header-actions";

      if (issues.length > 0) {
        for (const issue of issues) {
          const b = document.createElement("span");
          b.className = "badge badge-warn";
          b.textContent = `⚠ ${issue}`;
          headerActions.appendChild(b);
        }
      } else if (isVerified) {
        const b = document.createElement("span");
        b.className = "badge badge-ok";
        b.textContent = "✓ Verified";
        headerActions.appendChild(b);
      } else {
        const b = document.createElement("span");
        b.className = "badge badge-neutral";
        b.textContent = "Ready to Verify";
        headerActions.appendChild(b);
      }

      const btnSwap = document.createElement("button");
      btnSwap.type = "button";
      btnSwap.className = "btn btn-outline btn-sm";
      btnSwap.textContent = "Swap Front ↔ Back";
      btnSwap.addEventListener("click", () => swapCoinSides(coin.uid));

      if (!coin.frontPhotoId && coin.backPhotoId && idx > 0 && !state.coins[idx - 1].backPhotoId) {
        const prevCoin = state.coins[idx - 1];
        const btnAttachPrev = document.createElement("button");
        btnAttachPrev.type = "button";
        btnAttachPrev.className = "btn btn-outline btn-sm";
        btnAttachPrev.textContent = `Attach as #${idx} Back`;
        btnAttachPrev.addEventListener("click", () => {
          assignPhotoToSlot(coin.backPhotoId, prevCoin.uid, "back");
        });
        headerActions.appendChild(btnAttachPrev);
      }

      const btnVerify = document.createElement("button");
      btnVerify.type = "button";
      btnVerify.className = `btn btn-sm ${isVerified ? "btn-outline" : "btn-gold"}`;
      btnVerify.textContent = isVerified ? "Unverify" : "Verify Coin";
      btnVerify.disabled = !isComplete;
      btnVerify.addEventListener("click", () => {
        coin.verified = !coin.verified;
        render();
      });

      headerActions.append(btnSwap, btnVerify);
      header.append(idCluster, headerActions);

      // Front & Back slots
      const sides = document.createElement("div");
      sides.className = "coin-sides";
      sides.append(
        buildSideSlot(coin, "front", coin.frontPhotoId),
        buildSideSlot(coin, "back", coin.backPhotoId)
      );

      card.append(header, sides);
      els.coinsGrid.appendChild(card);
    });
  }

  function renderSummaryBadgesOnly() {
    const duplicateSet = getDuplicateCoinIds();
    let verifiedCount = 0;
    let warningCount = 0;
    for (const coin of state.coins) {
      const issues = getCoinIssues(coin, duplicateSet);
      if (issues.length > 0) warningCount++;
      if (coin.verified && issues.length === 0) verifiedCount++;
    }
    els.statVerified.textContent = String(verifiedCount);
    els.statWarnings.textContent = String(warningCount);
    els.readyCount.textContent = String(verifiedCount);
  }

  function buildSideSlot(coin, side, photoId) {
    const slot = document.createElement("div");
    slot.className = "side-slot";

    slot.addEventListener("dragover", (e) => {
      e.preventDefault();
      slot.classList.add("drop-target");
    });
    slot.addEventListener("dragleave", () => slot.classList.remove("drop-target"));
    slot.addEventListener("drop", (e) => {
      e.preventDefault();
      slot.classList.remove("drop-target");
      if (state.dragPayload && state.dragPayload.photoId) {
        assignPhotoToSlot(state.dragPayload.photoId, coin.uid, side);
        state.dragPayload = null;
        return;
      }
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const file = Array.from(e.dataTransfer.files).find(
          (f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp)$/i.test(f.name)
        );
        if (file) {
          uploadPhotoToSlot(file, coin.uid, side);
        }
      }
    });

    const head = document.createElement("div");
    head.className = "side-slot-head";
    const title = document.createElement("span");
    title.className = "side-title";
    title.textContent = side === "front" ? "Front (ID & QR Side)" : "Back (Design Side)";
    head.appendChild(title);

    const photo = photoId ? state.photosById.get(photoId) : null;
    if (photo) {
      const badge = document.createElement("span");
      badge.className = "badge badge-neutral";
      badge.textContent = photo.sideReason;
      head.appendChild(badge);
    }

    slot.appendChild(head);

    if (!photo) {
      const empty = document.createElement("div");
      empty.className = "empty-slot";
      empty.innerHTML = `No <strong>${side.toUpperCase()}</strong> photo assigned.<br/>Drop a photo file here, drag from tray, or upload manually.`;

      const actions = document.createElement("div");
      actions.className = "empty-slot-actions";

      const hiddenInput = document.createElement("input");
      hiddenInput.type = "file";
      hiddenInput.accept = "image/*";
      hiddenInput.hidden = true;
      hiddenInput.addEventListener("change", (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) uploadPhotoToSlot(f, coin.uid, side);
        e.target.value = "";
      });

      const btnUploadMissing = document.createElement("button");
      btnUploadMissing.type = "button";
      btnUploadMissing.className = "btn btn-gold btn-sm";
      btnUploadMissing.textContent = `+ Upload ${side === "front" ? "Front" : "Back"} Photo`;
      btnUploadMissing.addEventListener("click", () => hiddenInput.click());
      actions.append(hiddenInput, btnUploadMissing);

      if (state.trayIds.length > 0) {
        const firstTrayId = state.trayIds[0];
        const firstTrayPhoto = state.photosById.get(firstTrayId);
        const btnUseTray = document.createElement("button");
        btnUseTray.type = "button";
        btnUseTray.className = "btn btn-outline btn-sm";
        btnUseTray.textContent = `Assign ${firstTrayPhoto ? firstTrayPhoto.name : "from tray"}`;
        btnUseTray.addEventListener("click", () => assignPhotoToSlot(firstTrayId, coin.uid, side));
        actions.appendChild(btnUseTray);
      }

      empty.appendChild(actions);
      slot.appendChild(empty);
      return slot;
    }

    const body = document.createElement("div");
    body.className = "side-body";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "thumb-wrap";
    thumbWrap.draggable = true;
    thumbWrap.addEventListener("dragstart", () => {
      state.dragPayload = { photoId: photo.id };
    });

    const img = document.createElement("img");
    img.src = photo.objectUrl;
    img.alt = `${coin.coinId} ${side}`;
    img.style.transform = `rotate(${photo.rotationDeg}deg)`;
    img.addEventListener("click", () => openLightbox(photo.id));
    thumbWrap.appendChild(img);

    const meta = document.createElement("div");
    meta.className = "photo-meta";

    const fname = document.createElement("div");
    fname.className = "photo-filename";
    fname.textContent = photo.name;

    const time = document.createElement("div");
    time.className = "photo-time";
    time.textContent = `Captured: ${photo.timeLabel} (${photo.timeSource})`;

    const actions = document.createElement("div");
    actions.className = "photo-actions";

    const btnZoom = document.createElement("button");
    btnZoom.type = "button";
    btnZoom.className = "btn btn-outline btn-sm";
    btnZoom.textContent = "Zoom";
    btnZoom.addEventListener("click", () => openLightbox(photo.id));

    const btnRotate = document.createElement("button");
    btnRotate.type = "button";
    btnRotate.className = "btn btn-outline btn-sm";
    btnRotate.textContent = "Rotate";
    btnRotate.addEventListener("click", () => {
      photo.rotationDeg = (photo.rotationDeg + 90) % 360;
      render();
    });

    const btnTray = document.createElement("button");
    btnTray.type = "button";
    btnTray.className = "btn btn-ghost btn-sm";
    btnTray.textContent = "Move to Tray";
    btnTray.addEventListener("click", () => {
      removePhotoEverywhere(photo.id, false);
      render();
    });

    const btnDelete = document.createElement("button");
    btnDelete.type = "button";
    btnDelete.className = "btn btn-danger-ghost btn-sm";
    btnDelete.textContent = "Remove";
    btnDelete.addEventListener("click", () => {
      removePhotoEverywhere(photo.id, true);
      render();
    });

    actions.append(btnZoom, btnRotate, btnTray, btnDelete);
    meta.append(fname, time, actions);

    if (photo.qrText) {
      const qrNote = document.createElement("div");
      qrNote.className = "photo-time";
      qrNote.textContent = `QR Payload: ${photo.qrText}`;
      meta.appendChild(qrNote);
    }

    body.append(thumbWrap, meta);
    slot.appendChild(body);
    return slot;
  }

  // ---- Lightbox ----
  function openLightbox(photoId) {
    const photo = state.photosById.get(photoId);
    if (!photo) return;
    state.lightboxPhotoId = photoId;
    els.lightboxTitle.textContent = photo.name;
    els.lightboxMeta.textContent = `Captured: ${photo.timeLabel} • Detected side: ${photo.side.toUpperCase()}`;
    els.lightboxImg.src = photo.objectUrl;
    els.lightboxImg.style.transform = `rotate(${photo.rotationDeg}deg)`;
    els.lightbox.classList.remove("hidden");
  }

  els.lightboxRotate.addEventListener("click", () => {
    const photo = state.photosById.get(state.lightboxPhotoId);
    if (!photo) return;
    photo.rotationDeg = (photo.rotationDeg + 90) % 360;
    els.lightboxImg.style.transform = `rotate(${photo.rotationDeg}deg)`;
    render();
  });

  // ---- Upload / Export Modal ----
  function formatSideSizeNote(prep) {
    if (!prep) return "";
    const orig = DarMint.utils.formatBytes(prep.originalSize);
    const fin = DarMint.utils.formatBytes(prep.finalSize);
    if (prep.compressed && prep.finalSize < prep.originalSize) {
      const pct = Math.round((1 - prep.finalSize / Math.max(1, prep.originalSize)) * 100);
      return `<span class="file-size-note file-size-saved">${orig} &rarr; ${fin} (-${pct}%)</span>`;
    }
    return `<span class="file-size-note">${fin} (${escapeHtml(prep.note)})</span>`;
  }

  async function openUploadModal() {
    const { compressionMode } = getSettings();
    const duplicateSet = getDuplicateCoinIds();
    els.uploadSummaryBody.innerHTML = "";
    els.uploadStatusLog.classList.add("hidden");
    els.uploadStatusLog.textContent = "";
    els.uploadSizeSummary.classList.remove("hidden");
    els.uploadSizeSummary.textContent = "Calculating optimized file sizes...";
    els.uploadModal.classList.remove("hidden");

    let issuesTotal = 0;
    let unverifiedTotal = 0;
    let totalOriginalBytes = 0;
    let totalFinalBytes = 0;

    for (let idx = 0; idx < state.coins.length; idx++) {
      const coin = state.coins[idx];
      const issues = getCoinIssues(coin, duplicateSet);
      if (issues.length > 0) issuesTotal++;
      if (!coin.verified) unverifiedTotal++;

      const safeId = DarMint.utils.sanitizeFilenamePart(coin.coinId);
      const frontPhoto = coin.frontPhotoId ? state.photosById.get(coin.frontPhotoId) : null;
      const backPhoto = coin.backPhotoId ? state.photosById.get(coin.backPhotoId) : null;

      const frontPrep = frontPhoto ? await DarMint.utils.prepareCoinImageForOutput(frontPhoto, compressionMode) : null;
      const backPrep = backPhoto ? await DarMint.utils.prepareCoinImageForOutput(backPhoto, compressionMode) : null;

      if (frontPrep) {
        totalOriginalBytes += frontPrep.originalSize;
        totalFinalBytes += frontPrep.finalSize;
      }
      if (backPrep) {
        totalOriginalBytes += backPrep.originalSize;
        totalFinalBytes += backPrep.finalSize;
      }

      const frontRenamed = frontPrep ? `${safeId}_front${frontPrep.ext}` : "— Missing —";
      const backRenamed = backPrep ? `${safeId}_back${backPrep.ext}` : "— Missing —";

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${idx + 1}</td>
        <td><code>${escapeHtml(coin.coinId || "—")}</code></td>
        <td>${escapeHtml(frontRenamed)}${formatSideSizeNote(frontPrep)}</td>
        <td>${escapeHtml(backRenamed)}${formatSideSizeNote(backPrep)}</td>
        <td>${
          issues.length > 0
            ? `<span class="badge badge-warn">${escapeHtml(issues.join(", "))}</span>`
            : coin.verified
              ? `<span class="badge badge-ok">Verified</span>`
              : `<span class="badge badge-neutral">Not verified yet</span>`
        }</td>
      `;
      els.uploadSummaryBody.appendChild(tr);
    }

    if (totalOriginalBytes > 0) {
      const savedBytes = Math.max(0, totalOriginalBytes - totalFinalBytes);
      const savedPct = Math.round((savedBytes / totalOriginalBytes) * 100);
      els.uploadSizeSummary.innerHTML =
        `Batch Size (${escapeHtml(compressionMode.toUpperCase())}): <strong>${DarMint.utils.formatBytes(totalOriginalBytes)}</strong> &rarr; <strong>${DarMint.utils.formatBytes(totalFinalBytes)}</strong>` +
        (savedBytes > 0 ? ` (saved ${DarMint.utils.formatBytes(savedBytes)} / ${savedPct}%)` : " (original quality preserved)");
    } else {
      els.uploadSizeSummary.classList.add("hidden");
    }

    if (issuesTotal > 0 || unverifiedTotal > 0 || state.trayIds.length > 0) {
      const parts = [];
      if (issuesTotal > 0) parts.push(`${issuesTotal} coin(s) have missing photos or duplicate IDs`);
      if (unverifiedTotal > 0) parts.push(`${unverifiedTotal} coin(s) are not marked Verified yet`);
      if (state.trayIds.length > 0) parts.push(`${state.trayIds.length} photo(s) remain in the unassigned tray`);
      els.uploadWarningsBanner.textContent = `Review notice: ${parts.join("; ")}.`;
      els.uploadWarningsBanner.classList.remove("hidden");
    } else {
      els.uploadWarningsBanner.classList.add("hidden");
    }
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function buildPreparedBatch() {
    const { compressionMode } = getSettings();
    const preparedCoins = [];

    for (let index = 0; index < state.coins.length; index++) {
      const coin = state.coins[index];
      const safeId = DarMint.utils.sanitizeFilenamePart(coin.coinId);
      const frontPhoto = coin.frontPhotoId ? state.photosById.get(coin.frontPhotoId) : null;
      const backPhoto = coin.backPhotoId ? state.photosById.get(coin.backPhotoId) : null;

      const frontPrep = frontPhoto ? await DarMint.utils.prepareCoinImageForOutput(frontPhoto, compressionMode) : null;
      const backPrep = backPhoto ? await DarMint.utils.prepareCoinImageForOutput(backPhoto, compressionMode) : null;

      preparedCoins.push({
        order: index + 1,
        coinId: coin.coinId.trim(),
        verified: coin.verified,
        front: frontPhoto && frontPrep
          ? {
              originalName: frontPhoto.name,
              uploadName: `${safeId}_front${frontPrep.ext}`,
              capturedAt: frontPhoto.timeLabel,
              rotationDeg: frontPhoto.rotationDeg,
              qrText: frontPhoto.qrText,
              originalSize: frontPrep.originalSize,
              finalSize: frontPrep.finalSize,
              compressed: frontPrep.compressed,
              blob: frontPrep.blob
            }
          : null,
        back: backPhoto && backPrep
          ? {
              originalName: backPhoto.name,
              uploadName: `${safeId}_back${backPrep.ext}`,
              capturedAt: backPhoto.timeLabel,
              rotationDeg: backPhoto.rotationDeg,
              originalSize: backPrep.originalSize,
              finalSize: backPrep.finalSize,
              compressed: backPrep.compressed,
              blob: backPrep.blob
            }
          : null
      });
    }

    const manifest = {
      company: "DAR Mint",
      generatedAt: new Date().toISOString(),
      compressionMode,
      totalCoins: preparedCoins.length,
      coins: preparedCoins.map((c) => ({
        order: c.order,
        coinId: c.coinId,
        verified: c.verified,
        front: c.front ? { ...c.front, blob: undefined } : null,
        back: c.back ? { ...c.back, blob: undefined } : null
      }))
    };

    return { manifest, preparedCoins };
  }

  async function downloadOrganizedZip() {
    els.btnDownloadZip.disabled = true;
    els.uploadStatusLog.classList.remove("hidden");
    els.uploadStatusLog.textContent = "Preparing photos and building organized ZIP archive...";

    try {
      const { manifest, preparedCoins } = await buildPreparedBatch();
      const entries = [
        {
          name: "manifest.json",
          data: new TextEncoder().encode(JSON.stringify(manifest, null, 2))
        }
      ];

      for (const item of preparedCoins) {
        const folder = DarMint.utils.sanitizeFilenamePart(item.coinId);
        if (item.front) {
          entries.push({
            name: `${folder}/${item.front.uploadName}`,
            data: new Uint8Array(await item.front.blob.arrayBuffer())
          });
        }
        if (item.back) {
          entries.push({
            name: `${folder}/${item.back.uploadName}`,
            data: new Uint8Array(await item.back.blob.arrayBuffer())
          });
        }
      }

      const zipBlob = DarMint.utils.buildZipBlob(entries);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dar-mint-coins-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      els.uploadStatusLog.textContent = `ZIP downloaded with ${manifest.totalCoins} coin(s) and manifest.json.`;
    } catch (err) {
      els.uploadStatusLog.textContent = `ZIP export failed: ${err.message}`;
    } finally {
      els.btnDownloadZip.disabled = false;
    }
  }

  async function uploadBatchToEndpoint() {
    const { endpoint } = getSettings();
    els.btnConfirmUpload.disabled = true;
    els.uploadStatusLog.classList.remove("hidden");

    try {
      const { manifest, preparedCoins } = await buildPreparedBatch();

      if (!endpoint) {
        els.uploadStatusLog.innerHTML =
          `No backend Upload Endpoint URL is set above. Ready payload preview: <strong>${manifest.totalCoins} coin(s)</strong> structured in <code>FormData</code>. Enter your server API URL or click <strong>Download Organized ZIP + JSON</strong>.`;
        return;
      }

      els.uploadStatusLog.textContent = `Uploading ${manifest.totalCoins} coin(s) to ${endpoint}...`;

      const formData = new FormData();
      formData.append("manifest", JSON.stringify(manifest));

      for (const item of preparedCoins) {
        if (item.front) {
          formData.append("files", item.front.blob, item.front.uploadName);
        }
        if (item.back) {
          formData.append("files", item.back.blob, item.back.uploadName);
        }
      }

      const resp = await fetch(endpoint, { method: "POST", body: formData });
      if (!resp.ok) {
        throw new Error(`Server responded with HTTP ${resp.status}`);
      }
      els.uploadStatusLog.textContent = `Upload complete! Server accepted ${manifest.totalCoins} coin(s) (HTTP ${resp.status}).`;
    } catch (err) {
      els.uploadStatusLog.textContent = `Upload failed: ${err.message}`;
    } finally {
      els.btnConfirmUpload.disabled = false;
    }
  }

  // ---- Wire Events ----
  els.btnSelectFiles.addEventListener("click", (e) => {
    e.stopPropagation();
    els.fileInput.click();
  });

  els.btnSelectFolder.addEventListener("click", (e) => {
    e.stopPropagation();
    els.folderInput.click();
  });

  els.dropZone.addEventListener("click", () => els.fileInput.click());
  els.dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      els.fileInput.click();
    }
  });

  els.fileInput.addEventListener("change", (e) => {
    handleIncomingFiles(e.target.files);
    e.target.value = "";
  });

  els.folderInput.addEventListener("change", (e) => {
    handleIncomingFiles(e.target.files);
    e.target.value = "";
  });

  ["dragenter", "dragover"].forEach((ev) => {
    els.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropZone.classList.add("drag-over");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    els.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropZone.classList.remove("drag-over");
    });
  });

  els.dropZone.addEventListener("drop", (e) => {
    if (e.dataTransfer && e.dataTransfer.files) {
      handleIncomingFiles(e.dataTransfer.files);
    }
  });

  [els.prefixInput, els.startInput, els.padInput].forEach((inp) => {
    inp.addEventListener("input", refreshAutoCoinIds);
  });

  if (els.pairingModeInput) {
    els.pairingModeInput.addEventListener("change", () => {
      if (state.photosById.size > 0) {
        pairAllPhotosChronologically();
        render();
      }
    });
  }

  els.btnClearAll.addEventListener("click", clearAll);

  els.btnVerifyAll.addEventListener("click", () => {
    const duplicateSet = getDuplicateCoinIds();
    for (const coin of state.coins) {
      if (getCoinIssues(coin, duplicateSet).length === 0) {
        coin.verified = true;
      }
    }
    render();
  });

  els.btnRePair.addEventListener("click", () => {
    pairAllPhotosChronologically();
    render();
  });

  els.filterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      els.filterBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filter = btn.dataset.filter;
      render();
    });
  });

  els.btnUpload.addEventListener("click", openUploadModal);
  els.btnDownloadZip.addEventListener("click", downloadOrganizedZip);
  els.btnConfirmUpload.addEventListener("click", uploadBatchToEndpoint);

  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => {
      const targetId = el.getAttribute("data-close");
      document.getElementById(targetId).classList.add("hidden");
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      els.lightbox.classList.add("hidden");
      els.uploadModal.classList.add("hidden");
    }
  });
})(window);
