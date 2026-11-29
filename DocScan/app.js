let cvReady = false;

function onOpenCvReady() {
  if (typeof cv !== "undefined") {
    cv["onRuntimeInitialized"] = () => {
      cvReady = true;
      const status = document.getElementById("cvStatus");
      status.textContent = "✅ OpenCV.js Sẵn sàng";
      status.classList.add("ready");
    };
  }
}

// Trạng thái ứng dụng
const state = {
  mode: "single", // "single" | "duplex"
  activeSide: "front", // "front" | "back"
  single: { img: null, corners: [] },
  front: { img: null, corners: [] },
  back: { img: null, corners: [] },
  draggingIdx: -1,
  scale: 1,
  batch: [] // { id, name, widthMm, heightMm, dataUrl }
};

const sourceCanvas = document.getElementById("sourceCanvas");
const sourceCtx = sourceCanvas.getContext("2d");
const previewCanvas = document.getElementById("previewCanvas");
const previewCtx = previewCanvas.getContext("2d");

// Khởi tạo sự kiện UI
document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.mode = btn.dataset.mode;

    const isDuplex = state.mode === "duplex";
    document.getElementById("singleTemplateBox").classList.toggle("hidden", isDuplex);
    document.getElementById("duplexOptionsBox").classList.toggle("hidden", !isDuplex);
    document.getElementById("singleUploadGroup").classList.toggle("hidden", isDuplex);
    document.getElementById("duplexUploadGroup").classList.toggle("hidden", !isDuplex);

    renderAll();
  });
});

document.querySelectorAll(".sub-tab").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".sub-tab").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    state.activeSide = btn.dataset.side;

    document.getElementById("dropFront").classList.toggle("hidden", state.activeSide !== "front");
    document.getElementById("dropBack").classList.toggle("hidden", state.activeSide !== "back");
    renderAll();
  });
});

document.getElementById("fileSingle").addEventListener("change", e => handleImageUpload(e, "single"));
document.getElementById("fileFront").addEventListener("change", e => handleImageUpload(e, "front"));
document.getElementById("fileBack").addEventListener("change", e => handleImageUpload(e, "back"));

["templateSelect", "duplexLayout", "drawCardBorder", "filterMode"].forEach(id => {
  document.getElementById(id).addEventListener("change", renderPreview);
});

document.getElementById("brightnessRange").addEventListener("input", e => {
  document.getElementById("brightnessVal").textContent = e.target.value;
  renderPreview();
});

document.getElementById("contrastRange").addEventListener("input", e => {
  document.getElementById("contrastVal").textContent = e.target.value;
  renderPreview();
});

document.getElementById("btnAutoDetect").addEventListener("click", () => {
  const target = getCurrentSlot();
  if (!target.img) return;
  target.corners = detectCornersWithOpenCV(target.img);
  renderAll();
});

document.getElementById("btnResetCorners").addEventListener("click", () => {
  const target = getCurrentSlot();
  if (!target.img) return;
  target.corners = getDefaultCorners(target.img.width, target.img.height);
  renderAll();
});

document.getElementById("btnRotate90").addEventListener("click", () => {
  const target = getCurrentSlot();
  if (!target.img) return;
  rotateSlotImage90(target);
});

document.getElementById("btnAddToBatch").addEventListener("click", addCurrentToBatch);
document.getElementById("btnClearBatch").addEventListener("click", () => {
  state.batch = [];
  renderBatchList();
});
document.getElementById("btnExportPdf").addEventListener("click", exportBatchToPdf);
document.getElementById("btnExportZip").addEventListener("click", exportBatchToZip);

function getCurrentSlot() {
  if (state.mode === "single") return state.single;
  return state.activeSide === "front" ? state.front : state.back;
}

function getDefaultCorners(w, h) {
  const padX = Math.round(w * 0.06);
  const padY = Math.round(h * 0.06);
  return [
    { x: padX, y: padY },
    { x: w - padX, y: padY },
    { x: w - padX, y: h - padY },
    { x: padX, y: h - padY }
  ];
}

function handleImageUpload(event, slotKey) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      state[slotKey].img = img;
      state[slotKey].corners = detectCornersWithOpenCV(img);
      renderAll();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function rotateSlotImage90(slot) {
  const off = document.createElement("canvas");
  off.width = slot.img.height;
  off.height = slot.img.width;
  const ctx = off.getContext("2d");
  ctx.translate(off.width / 2, off.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(slot.img, -slot.img.width / 2, -slot.img.height / 2);

  const rotatedImg = new Image();
  rotatedImg.onload = () => {
    slot.img = rotatedImg;
    slot.corners = detectCornersWithOpenCV(rotatedImg);
    renderAll();
  };
  rotatedImg.src = off.toDataURL("image/png");
}

// Tự động tìm 4 góc bằng OpenCV.js
function detectCornersWithOpenCV(img) {
  const fallback = getDefaultCorners(img.width, img.height);
  if (!cvReady || typeof cv === "undefined") return fallback;

  try {
    const maxDim = 600;
    const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
    const sw = Math.round(img.width * ratio);
    const sh = Math.round(img.height * ratio);

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = sw;
    tempCanvas.height = sh;
    tempCanvas.getContext("2d").drawImage(img, 0, 0, sw, sh);

    let src = cv.imread(tempCanvas);
    let gray = new cv.Mat();
    let blurred = new cv.Mat();
    let edged = new cv.Mat();
    let closed = new cv.Mat();

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
    cv.Canny(blurred, edged, 50, 150);

    let kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(edged, closed, cv.MORPH_CLOSE, kernel);

    let contours = new cv.MatVector();
    let hierarchy = new cv.Mat();
    cv.findContours(closed, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let bestPts = null;
    let maxArea = sw * sh * 0.12;

    for (let i = 0; i < contours.size(); ++i) {
      let cnt = contours.get(i);
      let area = cv.contourArea(cnt);
      if (area > maxArea) {
        let peri = cv.arcLength(cnt, true);
        let approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4) {
          maxArea = area;
          bestPts = [];
          for (let j = 0; j < 4; j++) {
            bestPts.push({
              x: Math.round(approx.data32S[j * 2] / ratio),
              y: Math.round(approx.data32S[j * 2 + 1] / ratio)
            });
          }
        }
        approx.delete();
      }
      cnt.delete();
    }

    src.delete(); gray.delete(); blurred.delete(); edged.delete();
    closed.delete(); kernel.delete(); contours.delete(); hierarchy.delete();

    if (bestPts && bestPts.length === 4) {
      return orderPoints(bestPts);
    }
  } catch (err) {
    console.warn("OpenCV detect fallback:", err);
  }
  return fallback;
}

// Sắp xếp 4 điểm theo thứ tự: Trên-Trái, Trên-Phải, Dưới-Phải, Dưới-Trái
function orderPoints(pts) {
  const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const tl = sortedBySum[0];
  const br = sortedBySum[3];
  const remaining = [sortedBySum[1], sortedBySum[2]];
  const sortedByDiff = remaining.sort((a, b) => (a.y - a.x) - (b.y - b.x));
  const tr = sortedByDiff[0];
  const bl = sortedByDiff[1];
  return [tl, tr, br, bl];
}

// Vẽ ảnh gốc + 4 điểm điều khiển
function renderSourceEditor() {
  const slot = getCurrentSlot();
  const titleEl = document.getElementById("editorTitle");
  if (state.mode === "single") {
    titleEl.textContent = "Ảnh gốc & Khung 4 góc";
  } else {
    titleEl.textContent = state.activeSide === "front"
      ? "Chỉnh 4 góc: MẶT TRƯỚC"
      : "Chỉnh 4 góc: MẶT SAU";
  }

  if (!slot.img) {
    sourceCanvas.width = 500;
    sourceCanvas.height = 340;
    sourceCtx.fillStyle = "#0f172a";
    sourceCtx.fillRect(0, 0, sourceCanvas.width, sourceCanvas.height);
    sourceCtx.fillStyle = "#94a3b8";
    sourceCtx.font = "14px sans-serif";
    sourceCtx.textAlign = "center";
    sourceCtx.fillText("Vui lòng tải ảnh giấy tờ lên ở cột bên trái", 250, 170);
    return;
  }

  const maxW = 640;
  const maxH = 440;
  state.scale = Math.min(1, maxW / slot.img.width, maxH / slot.img.height);
  sourceCanvas.width = Math.round(slot.img.width * state.scale);
  sourceCanvas.height = Math.round(slot.img.height * state.scale);

  sourceCtx.drawImage(slot.img, 0, 0, sourceCanvas.width, sourceCanvas.height);

  // Vẽ vùng đa giác 4 góc
  const pts = slot.corners.map(p => ({ x: p.x * state.scale, y: p.y * state.scale }));
  sourceCtx.save();
  sourceCtx.strokeStyle = "#10b981";
  sourceCtx.lineWidth = 2.5;
  sourceCtx.fillStyle = "rgba(16, 185, 129, 0.16)";
  sourceCtx.beginPath();
  sourceCtx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 4; i++) sourceCtx.lineTo(pts[i].x, pts[i].y);
  sourceCtx.closePath();
  sourceCtx.fill();
  sourceCtx.stroke();

  const labels = ["TL", "TR", "BR", "BL"];
  pts.forEach((p, idx) => {
    sourceCtx.beginPath();
    sourceCtx.arc(p.x, p.y, 9, 0, Math.PI * 2);
    sourceCtx.fillStyle = "#2563eb";
    sourceCtx.fill();
    sourceCtx.lineWidth = 2;
    sourceCtx.strokeStyle = "#ffffff";
    sourceCtx.stroke();

    sourceCtx.fillStyle = "#ffffff";
    sourceCtx.font = "bold 9px sans-serif";
    sourceCtx.textAlign = "center";
    sourceCtx.textBaseline = "middle";
    sourceCtx.fillText(labels[idx], p.x, p.y);
  });
  sourceCtx.restore();
}

// Kéo thả 4 góc trên Canvas (Chuột & Cảm ứng)
function getPointerPos(evt) {
  const rect = sourceCanvas.getBoundingClientRect();
  const clientX = evt.touches ? evt.touches[0].clientX : evt.clientX;
  const clientY = evt.touches ? evt.touches[0].clientY : evt.clientY;
  return {
    x: (clientX - rect.left) * (sourceCanvas.width / rect.width),
    y: (clientY - rect.top) * (sourceCanvas.height / rect.height)
  };
}

function onPointerDown(evt) {
  const slot = getCurrentSlot();
  if (!slot.img) return;
  const pos = getPointerPos(evt);
  let minDist = 28;
  state.draggingIdx = -1;
  slot.corners.forEach((p, idx) => {
    const dx = p.x * state.scale - pos.x;
    const dy = p.y * state.scale - pos.y;
    const d = Math.hypot(dx, dy);
    if (d < minDist) {
      minDist = d;
      state.draggingIdx = idx;
    }
  });
  if (state.draggingIdx !== -1) evt.preventDefault();
}

function onPointerMove(evt) {
  if (state.draggingIdx === -1) return;
  const slot = getCurrentSlot();
  if (!slot.img) return;
  evt.preventDefault();
  const pos = getPointerPos(evt);
  const nx = Math.max(0, Math.min(slot.img.width, Math.round(pos.x / state.scale)));
  const ny = Math.max(0, Math.min(slot.img.height, Math.round(pos.y / state.scale)));
  slot.corners[state.draggingIdx] = { x: nx, y: ny };
  renderSourceEditor();
}

function onPointerUp() {
  if (state.draggingIdx !== -1) {
    state.draggingIdx = -1;
    renderPreview();
  }
}

sourceCanvas.addEventListener("mousedown", onPointerDown);
window.addEventListener("mousemove", onPointerMove);
window.addEventListener("mouseup", onPointerUp);
sourceCanvas.addEventListener("touchstart", onPointerDown, { passive: false });
window.addEventListener("touchmove", onPointerMove, { passive: false });
window.addEventListener("touchend", onPointerUp);

// Duỗi thẳng phối cảnh (Perspective Transform) cho 1 slot
function warpSlotToCanvas(slot, targetW, targetH) {
  const pts = orderPoints(slot.corners);
  if (!targetW || !targetH) {
    const wTop = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const wBot = Math.hypot(pts[2].x - pts[3].x, pts[2].y - pts[3].y);
    const hLeft = Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y);
    const hRight = Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y);
    targetW = Math.max(200, Math.round(Math.max(wTop, wBot)));
    targetH = Math.max(200, Math.round(Math.max(hLeft, hRight)));
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = targetW;
  outCanvas.height = targetH;

  if (cvReady && typeof cv !== "undefined") {
    try {
      const srcCanvas = document.createElement("canvas");
      srcCanvas.width = slot.img.width;
      srcCanvas.height = slot.img.height;
      srcCanvas.getContext("2d").drawImage(slot.img, 0, 0);

      let srcMat = cv.imread(srcCanvas);
      let dstMat = new cv.Mat();
      let srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
        pts[0].x, pts[0].y,
        pts[1].x, pts[1].y,
        pts[2].x, pts[2].y,
        pts[3].x, pts[3].y
      ]);
      let dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
        0, 0,
        targetW, 0,
        targetW, targetH,
        0, targetH
      ]);

      let M = cv.getPerspectiveTransform(srcTri, dstTri);
      cv.warpPerspective(srcMat, dstMat, M, new cv.Size(targetW, targetH), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar());
      cv.imshow(outCanvas, dstMat);

      srcMat.delete(); dstMat.delete(); srcTri.delete(); dstTri.delete(); M.delete();
      applyImageFilters(outCanvas);
      return outCanvas;
    } catch (e) {
      console.warn("Warp OpenCV error, fallback bounding box:", e);
    }
  }

  // Fallback nếu OpenCV chưa tải xong: Cắt theo khung bao ngoài
  const xs = pts.map(p => p.x);
  const ys = pts.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  outCanvas.getContext("2d").drawImage(
    slot.img,
    minX, minY, Math.max(1, maxX - minX), Math.max(1, maxY - minY),
    0, 0, targetW, targetH
  );
  applyImageFilters(outCanvas);
  return outCanvas;
}

// Bộ lọc Scan: Magic Color, B&W, Grayscale, Sáng & Tương phản
function applyImageFilters(canvas) {
  const mode = document.getElementById("filterMode").value;
  const brightness = parseInt(document.getElementById("brightnessRange").value, 10);
  const contrast = parseInt(document.getElementById("contrastRange").value, 10);

  if (mode === "original" && brightness === 0 && contrast === 0) return;

  const ctx = canvas.getContext("2d");
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;

  const cFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];

    if (mode === "magic") {
      // Tăng độ trong trẻo & đẩy nền sáng trắng
      r = cFactor * (r - 128) + 128 + brightness + 12;
      g = cFactor * (g - 128) + 128 + brightness + 12;
      b = cFactor * (b - 128) + 128 + brightness + 12;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 215) {
        r = Math.min(255, r + (lum - 215) * 0.7);
        g = Math.min(255, g + (lum - 215) * 0.7);
        b = Math.min(255, b + (lum - 215) * 0.7);
      }
    } else if (mode === "bw") {
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = cFactor * (lum - 128) + 128 + brightness;
      const val = lum > 145 ? 255 : (lum < 85 ? 0 : lum);
      r = g = b = val;
    } else if (mode === "gray") {
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = cFactor * (lum - 128) + 128 + brightness;
      r = g = b = lum;
    } else {
      r = cFactor * (r - 128) + 128 + brightness;
      g = cFactor * (g - 128) + 128 + brightness;
      b = cFactor * (b - 128) + 128 + brightness;
    }

    data[i] = Math.max(0, Math.min(255, r));
    data[i + 1] = Math.max(0, Math.min(255, g));
    data[i + 2] = Math.max(0, Math.min(255, b));
  }

  ctx.putImageData(imgData, 0, 0);
}

// Tạo ảnh đầu ra chất lượng cao (150 DPI chuẩn in ấn web nhanh & sắc nét)
function generateOutputCanvas() {
  const DPI = 150;
  const mmToPx = mm => Math.round((mm / 25.4) * DPI);

  if (state.mode === "single") {
    if (!state.single.img) return null;
    const sel = document.getElementById("templateSelect");
    const opt = sel.options[sel.selectedIndex];
    const wMm = parseFloat(opt.dataset.w);
    const hMm = parseFloat(opt.dataset.h);

    const targetW = wMm > 0 ? mmToPx(wMm) : 0;
    const targetH = hMm > 0 ? mmToPx(hMm) : 0;
    const resultCanvas = warpSlotToCanvas(state.single, targetW, targetH);

    return {
      canvas: resultCanvas,
      widthMm: wMm > 0 ? wMm : Math.round((resultCanvas.width / DPI) * 25.4),
      heightMm: hMm > 0 ? hMm : Math.round((resultCanvas.height / DPI) * 25.4),
      label: opt.text.split("(")[0].trim()
    };
  } else {
    // Chế độ ghép 2 mặt lên A4 (210 x 297 mm)
    if (!state.front.img && !state.back.img) return null;

    const a4W = mmToPx(210);
    const a4H = mmToPx(297);
    const cardW = mmToPx(85.6);
    const cardH = mmToPx(53.98);

    const a4Canvas = document.createElement("canvas");
    a4Canvas.width = a4W;
    a4Canvas.height = a4H;
    const ctx = a4Canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, a4W, a4H);

    const layout = document.getElementById("duplexLayout").value;
    const drawBorder = document.getElementById("drawCardBorder").checked;
    const gap = mmToPx(14);

    let frontPos, backPos;
    if (layout === "vertical") {
      const startX = Math.round((a4W - cardW) / 2);
      const totalH = cardH * 2 + gap;
      const startY = Math.round((a4H - totalH) / 2);
      frontPos = { x: startX, y: startY };
      backPos = { x: startX, y: startY + cardH + gap };
    } else {
      const totalW = cardW * 2 + gap;
      const startX = Math.round((a4W - totalW) / 2);
      const startY = Math.round((a4H - cardH) / 2);
      frontPos = { x: startX, y: startY };
      backPos = { x: startX + cardW + gap, y: startY };
    }

    if (state.front.img) {
      const frontWarped = warpSlotToCanvas(state.front, cardW, cardH);
      ctx.drawImage(frontWarped, frontPos.x, frontPos.y);
      if (drawBorder) {
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(frontPos.x, frontPos.y, cardW, cardH);
      }
    }

    if (state.back.img) {
      const backWarped = warpSlotToCanvas(state.back, cardW, cardH);
      ctx.drawImage(backWarped, backPos.x, backPos.y);
      if (drawBorder) {
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(backPos.x, backPos.y, cardW, cardH);
      }
    }

    return {
      canvas: a4Canvas,
      widthMm: 210,
      heightMm: 297,
      label: "CCCD/BLX 2 Mặt (A4)"
    };
  }
}

function renderPreview() {
  const badge = document.getElementById("outputDimBadge");
  const out = generateOutputCanvas();
  if (!out) {
    previewCanvas.width = 500;
    previewCanvas.height = 340;
    previewCtx.fillStyle = "#0f172a";
    previewCtx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
    previewCtx.fillStyle = "#94a3b8";
    previewCtx.font = "14px sans-serif";
    previewCtx.textAlign = "center";
    previewCtx.fillText("Bản xem trước kết quả scan sẽ hiển thị tại đây", 250, 170);
    badge.textContent = "Chưa có ảnh";
    return;
  }

  previewCanvas.width = out.canvas.width;
  previewCanvas.height = out.canvas.height;
  previewCtx.drawImage(out.canvas, 0, 0);
  badge.textContent = `${out.widthMm} x ${out.heightMm} mm`;
}

function renderAll() {
  renderSourceEditor();
  renderPreview();
}

// Quản lý danh sách hồ sơ
function addCurrentToBatch() {
  const out = generateOutputCanvas();
  if (!out) {
    alert("Vui lòng tải ảnh lên trước khi thêm vào bộ hồ sơ!");
    return;
  }
  state.batch.push({
    id: Date.now() + Math.random(),
    name: `${out.label} - Trang ${state.batch.length + 1}`,
    widthMm: out.widthMm,
    heightMm: out.heightMm,
    dataUrl: out.canvas.toDataURL("image/jpeg", 0.95)
  });
  renderBatchList();
}

function renderBatchList() {
  const listEl = document.getElementById("batchList");
  document.getElementById("batchCount").textContent = state.batch.length;

  if (state.batch.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Chưa có trang nào trong bộ hồ sơ. Hãy tải ảnh lên và nhấn <strong>"Thêm vào danh sách hồ sơ"</strong>.</div>`;
    return;
  }

  listEl.innerHTML = "";
  state.batch.forEach((item, index) => {
    const card = document.createElement("div");
    card.className = "batch-item";
    card.innerHTML = `
      <img src="${item.dataUrl}" alt="${item.name}" />
      <div class="batch-meta">
        <strong>#${index + 1}. ${item.name}</strong>
        <span>Kích thước chuẩn: ${item.widthMm} x ${item.heightMm} mm</span>
        <div class="batch-item-actions">
          <button class="btn secondary" onclick="moveBatchItem(${index}, -1)">⬆️</button>
          <button class="btn secondary" onclick="moveBatchItem(${index}, 1)">⬇️</button>
          <button class="btn secondary" onclick="removeBatchItem(${index})">🗑️</button>
        </div>
      </div>
    `;
    listEl.appendChild(card);
  });
}

window.moveBatchItem = function(idx, dir) {
  const target = idx + dir;
  if (target < 0 || target >= state.batch.length) return;
  const temp = state.batch[idx];
  state.batch[idx] = state.batch[target];
  state.batch[target] = temp;
  renderBatchList();
};

window.removeBatchItem = function(idx) {
  state.batch.splice(idx, 1);
  renderBatchList();
};

// Tạo đối tượng jsPDF đúng kích thước vật lý từng trang
function buildJsPdfDocument(items) {
  const { jsPDF } = window.jspdf;
  const first = items[0];
  const doc = new jsPDF({
    orientation: first.widthMm > first.heightMm ? "landscape" : "portrait",
    unit: "mm",
    format: [first.widthMm, first.heightMm]
  });

  items.forEach((item, idx) => {
    if (idx > 0) {
      doc.addPage([item.widthMm, item.heightMm], item.widthMm > item.heightMm ? "landscape" : "portrait");
    }
    doc.addImage(item.dataUrl, "JPEG", 0, 0, item.widthMm, item.heightMm);
  });

  return doc;
}

function getItemsForExport() {
  if (state.batch.length > 0) return state.batch;
  const current = generateOutputCanvas();
  if (!current) return [];
  return [{
    id: Date.now(),
    name: current.label,
    widthMm: current.widthMm,
    heightMm: current.heightMm,
    dataUrl: current.canvas.toDataURL("image/jpeg", 0.95)
  }];
}

function exportBatchToPdf() {
  const items = getItemsForExport();
  if (items.length === 0) {
    alert("Chưa có trang giấy tờ nào để xuất PDF!");
    return;
  }
  const doc = buildJsPdfDocument(items);
  doc.save("Ho_So_Scan_Chuan.pdf");
}

async function exportBatchToZip() {
  const items = getItemsForExport();
  if (items.length === 0) {
    alert("Chưa có trang giấy tờ nào để đóng gói ZIP!");
    return;
  }

  const zip = new JSZip();

  // 1. File PDF tổng hợp tất cả các trang
  const mergedDoc = buildJsPdfDocument(items);
  zip.file("00_Bo_Ho_So_Tong_Hop.pdf", mergedDoc.output("blob"));

  // 2. Từng file PDF lẻ và ảnh JPG chuẩn từng trang
  const pdfFolder = zip.folder("PDF_Tung_Trang");
  const imgFolder = zip.folder("Anh_Scan_Chuan");

  items.forEach((item, idx) => {
    const safeName = `Trang_${String(idx + 1).padStart(2, "0")}_${item.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const singleDoc = buildJsPdfDocument([item]);
    pdfFolder.file(`${safeName}.pdf`, singleDoc.output("blob"));

    const base64Data = item.dataUrl.split(",")[1];
    imgFolder.file(`${safeName}.jpg`, base64Data, { base64: true });
  });

  const zipBlob = await zip.generateAsync({ type: "blob" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(zipBlob);
  link.download = "Ho_So_Scan_Tron_Bo.zip";
  link.click();
}

// Khởi chạy màn hình ban đầu
renderAll();
