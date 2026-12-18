"use strict";
/* CNC Workbench Local — 計算核心（不碰畫面，可用 Node 單獨測試）
   1 DXF 精確解析  2 外形與孔辨識  3 工序規劃  4 後處理 .NC
   5 獨立回讀 NC   6 高度圖切削模擬  7 圖面 ↔ NC 精度核對 */
(function (root) {
const TAU = Math.PI * 2, RAD = Math.PI / 180, hyp = Math.hypot;
const r3 = (v) => { const n = Math.round((v + Math.sign(v) * 1e-9) * 1000) / 1000; return n === 0 ? 0 : n; };
const fmt = (v) => { // Mastercam 式座標（解析度 0.001 mm）：48.  -23.5  -.956  0.
  const s = r3(v).toFixed(3).replace(/0+$/, "");
  return s === "0." ? s : s.replace(/^(-?)0\./, "$1.");
};
const ascii = (s) => String(s).normalize("NFD").replace(/[()]/g, " ").replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().toUpperCase();

/* ================= 1. DXF ================= */
const CHORD = 0.001; // 圓弧細分弦高誤差上限 (mm)，僅用於外形與顯示；孔一律保留真圓
function arcPts(cx, cy, r, a0, a1, tol) { // 弧度；含象限點，外形尺寸不因細分而縮小
  const sweep = a1 - a0, step = Math.min(0.2, 2 * Math.acos(Math.max(0.5, 1 - (tol || CHORD) / Math.max(r, 1e-6))));
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / step)), ang = [];
  for (let i = 0; i <= n; i++) ang.push(a0 + sweep * i / n);
  const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
  for (let q = Math.ceil(lo / (Math.PI / 2)); q * Math.PI / 2 < hi; q++) ang.push(q * Math.PI / 2);
  ang.sort((p, q) => (sweep >= 0 ? p - q : q - p));
  return ang.map((a) => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }));
}
function expandBulges(v, closed) {
  const out = [{ x: v[0].x, y: v[0].y }], n = closed ? v.length : v.length - 1;
  for (let i = 0; i < n; i++) {
    const a = v[i], b = v[(i + 1) % v.length], k = a.bulge || 0, d = hyp(b.x - a.x, b.y - a.y);
    if (Math.abs(k) > 1e-9 && d > 1e-9) {
      const off = (1 - k * k) / (4 * k), cx = (a.x + b.x) / 2 - (b.y - a.y) * off, cy = (a.y + b.y) / 2 + (b.x - a.x) * off;
      const r = hyp(a.x - cx, a.y - cy), a0 = Math.atan2(a.y - cy, a.x - cx);
      arcPts(cx, cy, r, a0, a0 + 4 * Math.atan(k)).slice(1, -1).forEach((p) => out.push(p));
    }
    out.push({ x: b.x, y: b.y });
  }
  if (closed) out.pop();
  return out;
}
function splinePts(deg, knots, ctrl, w) { // de Boor，實際曲線上的點
  const n = ctrl.length - 1, out = [];
  if (knots.length !== n + deg + 2) return null;
  const at = (t) => {
    let k = deg; while (k < n && t >= knots[k + 1]) k++;
    const d = []; for (let j = 0; j <= deg; j++) { const c = ctrl[j + k - deg], q = w[j + k - deg]; d.push([c.x * q, c.y * q, q]); }
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const a0 = knots[j + k - deg], den = knots[j + 1 + k - r] - a0, al = den ? (t - a0) / den : 0;
      for (let m = 0; m < 3; m++) d[j][m] = (1 - al) * d[j - 1][m] + al * d[j][m];
    }
    return { x: d[deg][0] / d[deg][2], y: d[deg][1] / d[deg][2] };
  };
  for (let i = deg; i <= n; i++) if (knots[i + 1] > knots[i]) for (let s = 0; s < 32; s++) out.push(at(knots[i] + (knots[i + 1] - knots[i]) * s / 32));
  out.push(at(knots[n + 1] - 1e-12));
  return out;
}
const CODEPAGE = { ANSI_950: "big5", ANSI_936: "gbk", ANSI_932: "shift_jis", ANSI_949: "euc-kr", ANSI_1252: "windows-1252", ANSI_1258: "windows-1258" };
function decodeText(data) {
  if (typeof data === "string") return data;
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(u8); } catch (e) { /* 非 UTF-8 */ }
  const head = new TextDecoder("latin1").decode(u8.subarray(0, 20000)), m = /\$DWGCODEPAGE\s+3\s+(\S+)/.exec(head);
  return new TextDecoder((m && CODEPAGE[m[1].toUpperCase()]) || "big5").decode(u8);
}
const NOCUT = /CENTER|CENTRE|^CEN$|HIDDEN|^HID$|DASH|PHANTOM|DIVIDE|DEFPOINTS|^DIM|TEXT|中心|隱藏|虛線|標註|尺寸|文字|圖框/i;

function parseDXF(data) {
  const report = { units: "mm", unitScale: 1, unitKnown: true, blocksExpanded: 0, hidden: 0, nocut: 0, unsupported: {}, warnings: [], notes: [] };
  const text = decodeText(data), fail = (w) => { report.warnings.push(w); return { entities: [], report }; };
  if (/^\s*AutoCAD Binary DXF/.test(text)) return fail("此為二進位 DXF，請在 AutoCAD 另存為 ASCII DXF。");
  if (/^AC10\d\d/.test(text)) return fail("此為 DWG 檔（副檔名不符），請另存為 DXF。");
  const L = text.replace(/\r\n?/g, "\n").split("\n"), sec = { HEADER: [], TABLES: [], BLOCKS: [], ENTITIES: [] };
  let cur = null, rec = null;
  for (let i = 0; i + 1 < L.length; i += 2) {
    const c = parseInt(L[i], 10), v = L[i + 1].trim();
    if (!Number.isFinite(c)) return fail(`DXF 第 ${i + 1} 行群組碼無效，檔案可能已損壞。`);
    if (c === 999) continue;
    if (c === 0) {
      rec = null;
      if (v === "SECTION") { cur = sec[(L[i + 3] || "").trim()] || null; if (cur === sec.HEADER) cur.push(rec = { type: "H", c: [] }); continue; }
      if (v === "ENDSEC") { cur = null; continue; }
      if (cur) cur.push(rec = { type: v, c: [] });
    } else if (rec) rec.c.push([c, v]);
  }
  const get = (r, k) => { const f = r.c.find((q) => q[0] === k); return f && f[1]; };
  const gn = (r, k, d) => { const v = parseFloat(get(r, k)); return Number.isFinite(v) ? v : d; };
  const flag = (r, k) => parseInt(get(r, k) || "0", 10) || 0;

  let ins = null;
  if (sec.HEADER[0]) sec.HEADER[0].c.forEach(([c, v], i, a) => { if (c === 9 && v === "$INSUNITS" && a[i + 1]) ins = parseInt(a[i + 1][1], 10); });
  const U = { 1: ["英吋", 25.4], 2: ["英呎", 304.8], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000] };
  if (U[ins]) { [report.units, report.unitScale] = U[ins]; if (ins !== 4) report.warnings.push(`圖面單位為${report.units}，已換算為 mm（×${report.unitScale}）。`); }
  else { report.unitKnown = false; report.warnings.push("圖面未標示單位，以 mm 解讀，請核對外形尺寸。"); }

  const layer = {};
  sec.TABLES.filter((r) => r.type === "LAYER").forEach((r) => { layer[get(r, 2)] = { off: !!(flag(r, 70) & 1) || flag(r, 62) < 0, lt: get(r, 6) || "" }; });
  const status = (r, parentLayer) => { // off=隱藏；nocut=中心線／虛線／標註層
    let la = get(r, 8) || "0"; if (la === "0" && parentLayer) la = parentLayer;
    const li = layer[la] || { lt: "" }, lt = get(r, 6);
    return { la, off: li.off || get(r, 60) === "1" || get(r, 67) === "1", nocut: NOCUT.test(la) || NOCUT.test(!lt || /^BY/i.test(lt) ? li.lt : lt) };
  };
  // POLYLINE + VERTEX 併成一筆
  const merge = (list) => {
    const out = []; let p = null;
    list.forEach((r) => {
      if (r.type === "POLYLINE") out.push(p = { type: "POLYLINE", c: r.c, v: [] });
      else if (r.type === "VERTEX") { if (p && !(flag(r, 70) & 16)) p.v.push({ x: gn(r, 10, 0), y: gn(r, 20, 0), bulge: gn(r, 42, 0) }); }
      else if (r.type === "SEQEND") p = null;
      else out.push(r);
    });
    return out;
  };
  const poly = (v, closed) => {
    v = v.filter((p, i) => i === 0 || hyp(p.x - v[i - 1].x, p.y - v[i - 1].y) > 1e-9 || v[i - 1].bulge);
    if (v.length < 2) return [];
    if (closed && v.length === 2 && Math.abs(Math.abs(v[0].bulge) - 1) < 1e-6 && Math.abs(Math.abs(v[1].bulge) - 1) < 1e-6)
      return [{ type: "circle", cx: (v[0].x + v[1].x) / 2, cy: (v[0].y + v[1].y) / 2, r: hyp(v[0].x - v[1].x, v[0].y - v[1].y) / 2 }];
    let pts = expandBulges(v, closed);
    if (!closed && pts.length > 3 && hyp(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-4) { pts = pts.slice(0, -1); closed = true; }
    return [{ type: "polyline", points: pts, closed }];
  };
  const shape = (r) => {
    switch (r.type) {
      case "LINE": return [{ type: "line", x1: gn(r, 10, 0), y1: gn(r, 20, 0), x2: gn(r, 11, 0), y2: gn(r, 21, 0) }];
      case "CIRCLE": return gn(r, 40, 0) > 0 ? [{ type: "circle", cx: gn(r, 10, 0), cy: gn(r, 20, 0), r: gn(r, 40) }] : [];
      case "ARC": { let a0 = gn(r, 50, 0) * RAD, a1 = gn(r, 51, 360) * RAD; while (a1 <= a0) a1 += TAU; return gn(r, 40, 0) > 0 ? [{ type: "arc", cx: gn(r, 10, 0), cy: gn(r, 20, 0), r: gn(r, 40), a0, a1 }] : []; }
      case "LWPOLYLINE": { const v = []; r.c.forEach(([c, q]) => { if (c === 10) v.push({ x: +q, y: 0, bulge: 0 }); else if (v.length && c === 20) v[v.length - 1].y = +q; else if (v.length && c === 42) v[v.length - 1].bulge = +q; }); return poly(v, !!(flag(r, 70) & 1)); }
      case "POLYLINE": return flag(r, 70) & 80 ? null : poly(r.v, !!(flag(r, 70) & 1));
      case "ELLIPSE": {
        const mx = gn(r, 11, 0), my = gn(r, 21, 0), k = gn(r, 40, 1), t0 = gn(r, 41, 0); let t1 = gn(r, 42, TAU); if (t1 <= t0) t1 += TAU;
        const cx = gn(r, 10, 0), cy = gn(r, 20, 0), full = Math.abs(t1 - t0 - TAU) < 1e-6;
        if (full && Math.abs(k - 1) < 1e-9) return [{ type: "circle", cx, cy, r: hyp(mx, my) }];
        const pts = []; for (let i = 0; i < 361 - (full ? 1 : 0); i++) { const t = t0 + (t1 - t0) * i / 360; pts.push({ x: cx + mx * Math.cos(t) - my * k * Math.sin(t), y: cy + my * Math.cos(t) + mx * k * Math.sin(t) }); }
        return [{ type: "polyline", points: pts, closed: full }];
      }
      case "SPLINE": {
        const kn = [], ct = [], w = []; r.c.forEach(([c, q]) => { if (c === 40) kn.push(+q); else if (c === 10) ct.push({ x: +q, y: 0 }); else if (c === 20 && ct.length) ct[ct.length - 1].y = +q; else if (c === 41) w.push(+q); });
        const n = flag(r, 73) || ct.length, pts = splinePts(flag(r, 71) || 3, kn, ct.slice(0, n), w.length === n ? w : Array(n).fill(1));
        if (!pts) { report.unsupported.SPLINE = (report.unsupported.SPLINE || 0) + 1; return []; }
        const cl = hyp(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-4; if (cl) pts.pop();
        return [{ type: "polyline", points: pts, closed: cl }];
      }
      default: return null;
    }
  };
  const blocks = {}; let bk = null;
  sec.BLOCKS.forEach((r) => { if (r.type === "BLOCK") blocks[get(r, 2)] = bk = { x: gn(r, 10, 0), y: gn(r, 20, 0), items: [] }; else if (r.type === "ENDBLK") bk = null; else if (bk) bk.items.push(r); });
  Object.values(blocks).forEach((b) => { b.items = merge(b.items); });

  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const xf = (e, m) => {
    const p = (x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
    if (e.type === "line") { const a = p(e.x1, e.y1), b = p(e.x2, e.y2); return { type: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y }; }
    if (e.type === "polyline") return { ...e, points: e.points.map((q) => p(q.x, q.y)) };
    const sx = hyp(m[0], m[1]), sy = hyp(m[2], m[3]), c = p(e.cx, e.cy), skew = Math.abs(m[0] * m[2] + m[1] * m[3]);
    if (Math.abs(sx - sy) > 1e-6 * sx || skew > 1e-6 * sx * sy) { // 非等比例：圓已成橢圓，不可當孔加工
      report.warnings.push("圖塊以非等比例縮放，其中的圓已變形為橢圓，不會當成孔加工。");
      const full = e.type === "circle", pts = arcPts(e.cx, e.cy, e.r, full ? 0 : e.a0, full ? TAU : e.a1); if (full) pts.pop();
      return { type: "polyline", closed: full, points: pts.map((q) => p(q.x, q.y)) };
    }
    if (e.type === "circle") return { type: "circle", cx: c.x, cy: c.y, r: e.r * sx };
    const dir = (a) => Math.atan2(m[1] * Math.cos(a) + m[3] * Math.sin(a), m[0] * Math.cos(a) + m[2] * Math.sin(a));
    const mir = m[0] * m[3] - m[1] * m[2] < 0, a0 = dir(mir ? e.a1 : e.a0);
    return { type: "arc", cx: c.x, cy: c.y, r: e.r * sx, a0, a1: a0 + (e.a1 - e.a0) };
  };
  const entities = [], MIR = [-1, 0, 0, 1, 0, 0];
  const emit = (r, m, depth, pl) => {
    const st = status(r, pl);
    if (st.off) { report.hidden++; return; }
    const ocs = gn(r, 230, 1) < 0 && r.type !== "LINE" && r.type !== "ELLIPSE" && r.type !== "SPLINE"; // 鏡射物件（擠出方向 Z-1）
    const M = ocs ? mul(m, MIR) : m;
    if (r.type === "INSERT") {
      const b = blocks[get(r, 2)]; if (!b || depth > 12) { report.unsupported.INSERT = (report.unsupported.INSERT || 0) + 1; return; }
      report.blocksExpanded++;
      const a = gn(r, 50, 0) * RAD, c = Math.cos(a), s = Math.sin(a), R = [c, s, -s, c, 0, 0], nc = Math.max(1, flag(r, 70)), nr = Math.max(1, flag(r, 71));
      for (let i = 0; i < nc; i++) for (let j = 0; j < nr; j++) {
        const w = mul(mul([1, 0, 0, 1, gn(r, 10, 0), gn(r, 20, 0)], R), mul([1, 0, 0, 1, i * gn(r, 44, 0), j * gn(r, 45, 0)], [gn(r, 41, 1) || 1, 0, 0, gn(r, 42, 1) || 1, 0, 0]));
        b.items.forEach((q) => emit(q, mul(M, mul(w, [1, 0, 0, 1, -b.x, -b.y])), depth + 1, st.la));
      }
      return;
    }
    if (r.type === "MTEXT" || r.type === "TEXT") { report.notes.push(r.c.filter((q) => q[0] === 3 || q[0] === 1).map((q) => q[1]).join("")); return; }
    const es = shape(r);
    if (!es) { if (!/^(DIMENSION|LEADER|MULTILEADER|HATCH|POINT|VIEWPORT|ATTDEF|ATTRIB|TOLERANCE|WIPEOUT|IMAGE)$/.test(r.type)) report.unsupported[r.type] = (report.unsupported[r.type] || 0) + 1; return; }
    es.forEach((e) => { const q = xf(e, M); if (st.nocut) { q.nocut = true; report.nocut++; } entities.push(q); });
  };
  const k = report.unitScale;
  merge(sec.ENTITIES).forEach((r) => emit(r, [k, 0, 0, k, 0, 0], 0, null));
  report.warnings = [...new Set(report.warnings)];
  return { entities, report };
}
/* 由註記讀取沉孔深度，例如「2x⌀9 鑽穿 ⌴⌀15 ↧8.6」或「Ø15 沉孔深 8.6」 */
function readNotes(notes) {
  const out = [];
  notes.forEach((raw) => {
    const s = raw.replace(/\\Fgdt[^;]*;([a-z])/gi, (m, c) => ({ v: "⌴", x: "↧", w: "⌵" }[c] || "")).replace(/%%c/gi, "⌀").replace(/\\[A-Za-z][^;\\]*;/g, "").replace(/\\P/g, " ").replace(/[{}]/g, "");
    let m; const a = /⌴\s*[⌀ØφΦ]?\s*([\d.]+)\s*(?:↧|深)\s*([\d.]+)/g, b = /[⌀ØφΦ]\s*([\d.]+)\s*沉(?:頭|孔)?\s*深?\s*([\d.]+)/g;
    while ((m = a.exec(s)) || (m = b.exec(s))) if (+m[1] > 0 && +m[2] > 0) out.push({ d: +m[1], z: +m[2] });
  });
  return out;
}

/* ================= 2. 外形與孔 ================= */
const bbox = (pts) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const p of pts) { if (p.x < a) a = p.x; if (p.y < b) b = p.y; if (p.x > c) c = p.x; if (p.y > d) d = p.y; } return { x0: a, y0: b, x1: c, y1: d, w: c - a, h: d - b }; };
const area = (P) => { let s = 0; for (let i = 0, j = P.length - 1; i < P.length; j = i++) s += (P[j].x - P[i].x) * (P[j].y + P[i].y); return Math.abs(s / 2); };
const inside = (x, y, P) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i].y > y) !== (P[j].y > y) && x < (P[j].x - P[i].x) * (y - P[i].y) / (P[j].y - P[i].y) + P[i].x) c = !c; return c; };
const distPoly = (x, y, P) => { let m = Infinity; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[j], dx = P[i].x - a.x, dy = P[i].y - a.y, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0; m = Math.min(m, hyp(x - a.x - t * dx, y - a.y - t * dy)); } return m; };
const JOIN = 0.01; // 端點相接容差
function chainLoops(ents) { // 線段＋圓弧＋開放聚合線 → 封閉輪廓
  const seen = new Set(); let S = [];
  ents.forEach((e) => {
    const p = e.type === "line" ? [{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }] : e.type === "arc" ? arcPts(e.cx, e.cy, e.r, e.a0, e.a1) : e.type === "polyline" && !e.closed ? e.points : null;
    if (!p) return; const a = p[0], b = p[p.length - 1]; if (hyp(a.x - b.x, a.y - b.y) < 1e-6) return;
    const m = p[p.length >> 1], k = [[a.x, a.y], [b.x, b.y]].map((q) => q.map((v) => Math.round(v / JOIN)).join()).sort().join("|") + "|" + p.length + (p.length > 2 ? Math.round(m.x / JOIN) + "," + Math.round(m.y / JOIN) : "");
    if (!seen.has(k)) { seen.add(k); S.push({ p, a, b }); }
  });
  const near = (p, q) => Math.abs(p.x - q.x) < JOIN && Math.abs(p.y - q.y) < JOIN;
  const index = () => { const M = new Map(); S.forEach((s) => [s.a, s.b].forEach((q) => { const k = Math.floor(q.x) + "," + Math.floor(q.y); M.has(k) ? M.get(k).push(s) : M.set(k, [s]); })); return (p) => { const r = new Set(); for (const i of [-JOIN, JOIN]) for (const j of [-JOIN, JOIN]) (M.get(Math.floor(p.x + i) + "," + Math.floor(p.y + j)) || []).forEach((s) => { if (!s.u && (near(s.a, p) || near(s.b, p))) r.add(s); }); return [...r]; }; };
  let at = index(), n; do { n = S.length; S = S.filter((s) => at(s.a).length > 1 && at(s.b).length > 1); at = index(); } while (S.length < n); // 去除懸空線
  const out = [];
  S.forEach((s0) => {
    if (s0.u) return; s0.u = true; let P = s0.p.slice(), end = s0.b;
    for (let g = 0; g < 1e5; g++) {
      if (near(end, s0.a)) { P.pop(); if (P.length > 2) out.push(P); return; }
      const s = at(end)[0]; if (!s) return; s.u = true;
      const f = near(s.a, end), q = f ? s.p : s.p.slice().reverse(); P = P.concat(q.slice(1)); end = f ? s.b : s.a;
    }
  });
  return out;
}
function analyze(entities) {
  const E = entities.filter((e) => !e.nocut), circles = E.filter((e) => e.type === "circle").map((c) => ({ x: c.cx, y: c.cy, r: c.r })), rest = [], arcs = new Map();
  E.forEach((e) => { if (e.type !== "arc") { rest.push(e); return; } const k = [e.cx, e.cy, e.r].map((v) => v.toFixed(3)).join(); arcs.has(k) ? arcs.get(k).push(e) : arcs.set(k, [e]); });
  arcs.forEach((a) => { if (a.length > 1 && Math.abs(a.reduce((s, e) => s + e.a1 - e.a0, 0) - TAU) < 1e-4) circles.push({ x: a[0].cx, y: a[0].cy, r: a[0].r }); else rest.push(...a); }); // 兩段以上圓弧拼成的整圓
  const loops = E.filter((e) => e.type === "polyline" && e.closed && e.points.length > 2).map((e) => e.points).concat(chainLoops(rest)).map((P) => ({ P, b: bbox(P), area: area(P) }));
  circles.forEach((c) => { if (circles.some((q) => hyp(q.x - c.x, q.y - c.y) > 0.01 && hyp(q.x - c.x, q.y - c.y) + q.r < c.r)) { const P = arcPts(c.x, c.y, c.r, 0, TAU); P.pop(); loops.push({ P, b: bbox(P), area: Math.PI * c.r * c.r, round: c }); } });
  const L = loops.filter((l) => l.b.w > 3 && l.b.h > 3);
  L.forEach((l) => { l.n = circles.filter((c) => c !== l.round && inside(c.x, c.y, l.P)).length; });
  // 圖框＝包住另一個「含孔輪廓」且大很多的輪廓
  L.forEach((l) => { l.frame = L.some((q) => q !== l && q.area < l.area * 0.6 && inside(q.P[0].x, q.P[0].y, l.P) && (q.n > 0 || l.n === 0) && q.area > 25); });
  L.sort((a, b) => (a.frame - b.frame) || ((b.n > 0) - (a.n > 0)) || b.area - a.area);
  return { circles, loops: L };
}
function buildPart(A, idx, originMode) {
  const lp = A.loops[idx]; if (!lp) return null;
  const b = lp.b, O = { topRight: [b.x1, b.y1], bottomLeft: [b.x0, b.y0], center: [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], asis: [0, 0] }[originMode] || [b.x1, b.y1];
  const P = lp.P.map((p) => ({ x: p.x - O[0], y: p.y - O[1] })), groups = [], bad = [];
  A.circles.forEach((c) => {
    if (c === lp.round || !inside(c.x, c.y, lp.P)) return;
    let g = groups.find((q) => hyp(q.x - c.x, q.y - c.y) < 0.01); if (!g) groups.push(g = { x: c.x, y: c.y, d: [] });
    if (!g.d.some((d) => Math.abs(d - 2 * c.r) < 0.005)) g.d.push(2 * c.r);
  });
  const holes = [];
  groups.forEach((g) => { g.d.sort((p, q) => p - q); g.x -= O[0]; g.y -= O[1]; g.room = distPoly(g.x, g.y, P); (g.room < g.d[0] / 2 - 1e-3 ? bad : holes).push(g); });
  holes.sort((p, q) => Math.abs(p.y - q.y) > 0.01 ? q.y - p.y : p.x - q.x);
  holes.forEach((h, i) => { h.id = i + 1; });
  const inner = A.loops.filter((l, i) => i !== idx && !l.round && inside(l.P[0].x, l.P[0].y, lp.P)).length;
  return { P, b: bbox(P), holes, bad, inner, off: O };
}

/* ================= 3. 工序 ================= */
const TYPES = { face: "面銑刀", spot: "中心鑽", drill: "鑽頭", em: "平銑刀", ream: "鉸刀", tap: "絲攻" };
const TOOLS = () => [
  { t: 24, type: "face", name: "面銑刀", dia: 80, hd: 24, rpm: 600, feedXY: 400, feedZ: 400 },
  { t: 1, type: "spot", name: "中心鑽", dia: 5, ang: 90, hd: 1, rpm: 3000, feedXY: 100, feedZ: 100 },
  { t: 8, type: "drill", name: "鑽頭", dia: 8.6, ang: 118, hd: 8, rpm: 1000, feedXY: 80, feedZ: 80 },
  { t: 16, type: "em", name: "平銑刀", dia: 6, hd: 16, rpm: 2800, feedXY: 800, feedZ: 1000 },
  { t: 19, type: "ream", name: "鉸刀 H7", dia: 9, hd: 19, rpm: 400, feedXY: 120, feedZ: 120 },
  { t: 20, type: "tap", name: "絲攻 M10x1.5", dia: 10, hd: 20, rpm: 300, feedXY: 450, feedZ: 450 },
];
const OPS = [
  { id: "face", type: "face", name: "面銑", nc: "FACE MILL", def: { on: true, tool: 24, depth: 1, step: 70 }, f: { depth: "每層切深 (mm)", step: "橫向步距（刀徑 %）" } },
  { id: "center", type: "spot", name: "中心鑽", nc: "SPOT DRILL", def: { on: true, tool: 1, depth: 1.5 }, f: { depth: "深度 (mm)" } },
  { id: "drill", type: "drill", name: "啄鑽 G83", nc: "PECK DRILL", def: { on: true, tool: 8, through: true, depth: 15.6, step: 1.5 }, f: { depth: "鑽尖深度 (mm)", step: "啄鑽量 Q (mm)" } },
  { id: "counterbore", type: "em", name: "沉孔銑削 G3", nc: "COUNTERBORE", def: { on: true, tool: 16, depth: 6, step: 0.95 }, f: { depth: "沉孔深度 (mm)", step: "每層下刀 (mm)" } },
  { id: "ream", type: "ream", name: "鉸孔 G85", nc: "REAM", def: { on: false, tool: 19, depth: 13 }, f: { depth: "深度 (mm)" } },
  { id: "tap", type: "tap", name: "剛性攻牙 M29", nc: "RIGID TAP", def: { on: false, tool: 20, depth: 13, pitch: 1.5, left: false }, f: { depth: "深度 (mm)", pitch: "螺距 (mm)" } },
];
const tipLen = (t) => (t && (t.type === "drill" || t.type === "spot") ? t.dia / 2 / Math.tan((t.ang || 118) / 2 * RAD) : 0);
const BREAK = 1; // 通孔：鑽頭全徑超出底面量 (mm)
const FIT = 0.05; // 鑽頭／鉸刀直徑與圖面孔徑容許差 (mm)
const D3 = (v) => String(Math.round(v * 1000) / 1000);

function plan(part, setup, tools, ops) { // → jobs[] + 每孔應有結果 spec[] + 問題 issues[]
  const jobs = [], issues = [], add = (lv, text, fix) => issues.push({ lv, text, fix }), T = (n) => tools.find((t) => t.t === n);
  const H = part ? part.holes : [], need = {}, info = H.map((h) => ({ h, cut: null, cb: null, final: h.d[0] }));
  OPS.forEach((o) => {
    if (!ops[o.id].on) return; const t = T(ops[o.id].tool);
    if (!t) add("err", `${o.name}：刀具庫中沒有 T${ops[o.id].tool}。`);
    else if (t.type !== o.type) add("err", `${o.name}：T${t.t} 是${TYPES[t.type]}，此工序需要${TYPES[o.type]}。`);
    else if (!(t.dia > 0 && t.rpm > 0 && t.feedXY > 0 && t.feedZ > 0)) add("err", `${o.name}：T${t.t} 的直徑、S、F 必須大於 0。`);
    else need[o.id] = t;
    for (const k of Object.keys(o.f)) if (!(ops[o.id][k] > 0)) { add("err", `${o.name}：「${o.f[k]}」必須大於 0。`); delete need[o.id]; }
  });
  const dup = new Set(); tools.forEach((t, i) => { if (tools.findIndex((q) => q.t === t.t) !== i) dup.add(t.t); });
  dup.forEach((n) => add("err", `刀具庫有重複的刀號 T${n}。`));
  if (!(setup.thick > 0)) add("err", "工件厚度必須大於 0。");
  if (!(setup.allow >= 0)) add("err", "頂面預留量不可為負值。");
  if (!(setup.safeZ > setup.clearZ && setup.clearZ > setup.allow)) add("err", "高度必須符合：安全 Z ＞ R 點 ＞ 頂面預留量。");
  if (!part) return { jobs, issues, info };

  if (need.face) jobs.push({ op: "face", tool: need.face });
  else if (setup.allow > 0 && !ops.face.on) add("err", `頂面預留 ${setup.allow} mm，但面銑已關閉：後續深度會全部偏淺。`);

  // 每個孔決定最終加工方式
  info.forEach((s) => {
    const d = s.h.d[0], tap = need.tap, ream = need.ream;
    if (tap && (Math.abs(d - tap.dia) <= FIT || Math.abs(d - (tap.dia - ops.tap.pitch)) <= 0.15)) { s.cut = "tap"; s.final = tap.dia; }
    else if (ream && Math.abs(d - ream.dia) <= FIT) { s.cut = "ream"; s.final = ream.dia; }
    const cbs = s.h.d.slice(1).filter((D) => !(s.cut === "tap" && Math.abs(D - tap.dia) <= FIT));
    if (cbs.length > 1) add("warn", `孔 ${s.h.id} 有 ${cbs.length} 個同心外圓（${cbs.map((v) => "Ø" + D3(v)).join("、")}），無法判定沉孔，該沉孔不加工。`);
    else if (cbs.length) s.cbD = cbs[0];
  });
  const best = (a, want) => a.sort((p, q) => Math.abs(p.dia - want) - Math.abs(q.dia - want))[0];
  const drillFor = (s) => { // 依孔徑選最接近的鑽頭；同徑時優先用指定刀
    const all = [need.drill, ...tools.filter((t) => t.type === "drill" && t.dia > 0 && t.rpm > 0 && t.feedZ > 0)].filter(Boolean), d = s.h.d[0];
    if (s.cut === "tap") { const g = need.tap.dia - ops.tap.pitch; return best(all.filter((t) => Math.abs(t.dia - g) <= 0.15), g); }
    if (s.cut === "ream") return best(all.filter((t) => d - t.dia >= 0.1 && d - t.dia <= 0.5), d - 0.3);
    return best(all.filter((t) => Math.abs(t.dia - d) <= FIT), d);
  };
  if (need.center && H.length) {
    const ok = info.filter((s) => { const w = 2 * ops.center.depth * Math.tan((need.center.ang || 90) / 2 * RAD); return Math.min(w, need.center.dia) < s.final; });
    if (ok.length < H.length) add("warn", `中心鑽錐孔大於 ${H.length - ok.length} 個孔的孔徑，這些孔不打中心孔。`);
    if (ok.length) jobs.push({ op: "center", tool: need.center, holes: ok.map((s) => s.h), z: ops.center.depth });
  }
  const miss = {};
  if (need.drill && H.length) {
    const by = new Map();
    info.forEach((s) => { const t = drillFor(s); if (!t) { const want = s.cut === "tap" ? need.tap.dia - ops.tap.pitch : s.cut === "ream" ? s.h.d[0] - 0.3 : s.h.d[0]; (miss[D3(want)] = miss[D3(want)] || []).push(s.h.id); return; } s.drill = t; by.has(t) ? by.get(t).push(s) : by.set(t, [s]); });
    Object.entries(miss).forEach(([d, ids]) => add("err", `孔 ${ids.join("、")} 需要 Ø${d} 鑽頭，刀具庫沒有相符的刀（容許差 ${FIT} mm）。`, { drill: +d }));
    by.forEach((ss, t) => {
      const z = ops.drill.through ? r3(setup.thick + tipLen(t) + BREAK) : ops.drill.depth; ss.forEach((s) => { s.z = z; });
      if (!ops.drill.through && z - tipLen(t) < setup.thick && z > setup.thick - 0.5) add("warn", `T${t.t}：鑽尖深 ${D3(z)} mm，但鑽尖長 ${D3(r3(tipLen(t)))} mm，全徑深度只有 ${D3(r3(z - tipLen(t)))} mm，孔未完全貫穿。`);
      if (z > setup.thick) add("info", `T${t.t} 鑽穿後低於底面 ${D3(r3(z - setup.thick))} mm，下方墊塊與鉗台需避開。`);
      jobs.push({ op: "drill", tool: t, holes: ss.map((s) => s.h), z });
    });
  } else if (!ops.drill.on && H.length) add("warn", "鑽孔已關閉：其他孔加工會假設工件已有預孔。");
  if (need.counterbore) {
    const t = need.counterbore, zc = ops.counterbore.depth, ok = info.filter((s) => {
      if (!s.cbD) return false;
      if (s.cbD <= t.dia + 0.01) { add("err", `孔 ${s.h.id}：沉孔 Ø${D3(s.cbD)} 必須大於 T${t.t} Ø${D3(t.dia)}。`); return false; }
      if (s.h.room < s.cbD / 2 - 1e-3) { add("warn", `孔 ${s.h.id}：沉孔 Ø${D3(s.cbD)} 超出工件外形，該沉孔不加工。`); return false; }
      return true;
    });
    if (zc >= setup.thick) add("err", "沉孔深度必須小於工件厚度。");
    const solid = ok.filter((s) => !(s.drill && s.drill.dia > t.dia)); if (solid.length) add("warn", `T${t.t} 在孔 ${solid.map((s) => s.h.id).join("、")} 垂直下刀時中心沒有足夠預孔，刀具須為中心切削刃。`);
    ok.forEach((s) => { s.cb = { d: s.cbD, z: zc }; });
    if (ok.length) jobs.push({ op: "counterbore", tool: t, items: ok.map((s) => ({ x: s.h.x, y: s.h.y, d: s.cbD, pre: s.drill ? s.drill.dia : 0 })), z: zc, step: ops.counterbore.step });
    else if (!info.some((s) => s.cbD)) add("info", "圖面沒有沉孔圓，沉孔工序不輸出。");
  } else if (!ops.counterbore.on && info.some((s) => s.cbD)) add("warn", "圖面有沉孔圓，但沉孔工序已關閉。");
  [["ream", "鉸孔"], ["tap", "攻牙"]].forEach(([id, nm]) => {
    const t = need[id]; if (!t) return; const ss = info.filter((s) => s.cut === id);
    if (!ss.length) { add("err", `${nm}：圖面沒有與 T${t.t} Ø${D3(t.dia)} 相符的孔。`); return; }
    const z = ops[id].depth; ss.forEach((s) => { s.fz = z; if (s.drill && s.z - tipLen(s.drill) < z) add("err", `孔 ${s.h.id}：${nm}深 ${z} mm 超過預孔全徑深度 ${D3(r3(s.z - tipLen(s.drill)))} mm，刀具會頂到孔底。`); });
    jobs.push({ op: id, tool: t, holes: ss.map((s) => s.h), z, pitch: ops.tap.pitch, left: ops.tap.left });
  });
  if (part.bad.length) add("warn", `${part.bad.length} 個圓壓到工件邊緣，不加工。`);
  if (part.inner) add("warn", `工件內有 ${part.inner} 個非圓封閉輪廓（槽或型腔），本程式不加工。`);
  if (!jobs.length) add("err", "沒有任何可輸出的工序。");
  return { jobs, issues, info };
}

/* ================= 4. 後處理 ================= */
function post(part, setup, jobs, c) {
  const L = [], map = [], n = fmt, p2 = (v) => String(v).padStart(2, "0"), b = part.b; let cur = null, N = 100;
  const put = (s) => { L.push(s); map.push(cur); };
  put("%"); put(`(${ascii(c.name)} - CNC WORKBENCH LOCAL)`);
  put(`(MATERIAL: ${ascii(c.material)} - PART ${n(b.w)}X${n(b.h)}X${n(setup.thick)} - TOP STOCK ${n(setup.allow)})`);
  put(`(ORIGIN ${setup.wcs} ${ascii(setup.origin || "")} - Z0 FINISHED TOP - SIMULATE BEFORE CUTTING)`); put("G91 G28 Z0.");
  jobs.forEach((j, ji) => {
    const t = j.tool, o = OPS.find((q) => q.id === j.op), nx = jobs[ji + 1], safe = n(setup.safeZ), R = n(setup.clearZ); cur = o.id;
    let rows, xs, xe, start;
    if (j.op === "face") { // 由工件外側空中下刀，再水平切入
      const r = t.dia / 2, ov = Math.min(2, t.dia * 0.05), y0 = b.y0 + r - ov, y1 = b.y1 - r + ov;
      if (y1 <= y0) rows = [(b.y0 + b.y1) / 2]; else { const k = Math.ceil((y1 - y0) / (t.dia * Math.min(95, c.faceStep) / 100)); rows = Array.from({ length: k + 1 }, (_, i) => y1 - (y1 - y0) * i / k); }
      xs = b.x1 + r + 5; xe = b.x0 - r - 5; start = [xs, rows[0]];
    } else start = j.items ? [j.items[0].x, j.items[0].y] : [j.holes[0].x, j.holes[0].y];
    put(`N${N} ( T=${p2(t.t)} H=${p2(t.hd)} D=${p2(t.hd)} DIA=${n(t.dia)} R=0. ${o.nc} )`); N += 2;
    put(`T${t.t} M6`); put("G0 G90 G17 G40 G49 G80");
    put(`G0 G90 ${setup.wcs} X${n(start[0])} Y${n(start[1])}${nx ? " T" + nx.tool.t : ""}`);
    if (j.op !== "tap") put(`M3 S${Math.round(t.rpm)}`);
    put(`G43 H${t.hd} Z${safe}`); if (c.coolant) put("M8");
    if (j.op === "face") {
      const k = Math.max(1, Math.ceil(setup.allow / c.faceDepth - 1e-9)); let x = xs;
      for (let i = 1; i <= k; i++) {
        if (i > 1) { put(`G0 Z${R}`); put(`X${n(xs)} Y${n(rows[0])}`); x = xs; } else put(`Z${R}`);
        put(`G1 Z${n(setup.allow * (1 - i / k))} F${n(t.feedZ)}`);
        rows.forEach((y, ri) => { if (ri) put(`Y${n(y)}`); x = x === xs ? xe : xs; put(`X${n(x)}${ri ? "" : ` F${n(t.feedXY)}`}`); });
      }
      put(`G0 Z${safe}`);
    } else if (j.op === "counterbore") {
      const k = Math.max(1, Math.ceil(j.z / j.step - 1e-9));
      j.items.forEach((h, hi) => {
        const cx = r3(h.x), cy = r3(h.y), rp = r3((h.d - t.dia) / 2), ring = [rp]; // 圓心與半徑先取 0.001，使弦長恰為 2R，避免半圓 R 格式圓心漂移
        while (ring[0] - t.dia / 2 > Math.max(0, h.pre / 2 - 0.05) && ring[0] > 0.2) ring.unshift(r3(Math.max(0.1, ring[0] - t.dia * 0.6)));
        if (hi) put(`G0 X${n(cx)} Y${n(cy)}`); put(`${hi ? "" : "G0 "}Z${R}`);
        for (let i = 1; i <= k; i++) {
          put(`G1 Z${n(-j.z * i / k)} F${n(t.feedZ)}`);
          ring.forEach((q, qi) => { put(`${qi ? "G1 " : ""}X${n(cx + q)}${qi ? "" : ` F${n(t.feedXY)}`}`); put(`G3 X${n(cx - q)} R${n(q)}`); put(`X${n(cx + q)} R${n(q)}`); });
          put(`G1 X${n(cx)}`);
        }
        put(`G0 Z${safe}`);
      });
    } else {
      const g = { center: "G81", drill: "G83", ream: "G85", tap: j.left ? "G74" : "G84" }[j.op], f = j.op === "tap" ? j.pitch * Math.round(t.rpm) : t.feedZ;
      if (j.op === "tap") put(`M29 S${Math.round(t.rpm)}`);
      put(`G98 ${g} Z${n(-j.z)} R${R}${j.op === "drill" ? ` Q${n(c.peck)}` : ""} F${n(f)}`);
      for (let i = 1; i < j.holes.length; i++) { const p = j.holes[i - 1], q = j.holes[i], w = []; if (n(p.x) !== n(q.x)) w.push("X" + n(q.x)); if (n(p.y) !== n(q.y)) w.push("Y" + n(q.y)); put(w.join(" ")); }
      put("G80"); put(`G0 Z${safe}`);
    }
    if (c.coolant) put("M9"); put("G91 G28 Z0. M5"); if (nx && c.m01) put("M01");
  });
  cur = null; put("M30"); put("%");
  return { text: L.join("\n") + "\n", map };
}

/* ================= 5. 回讀 NC（與後處理完全獨立） ================= */
const HOME = 150, RAPID = 15000;
function parseNC(text) {
  const mv = [], warn = [], ev = [], info = {}, tools = [], lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  let x = 0, y = 0, z = HOME, g = 0, abs = true, f = 0, s = 0, t = 0, tp = 0, sp = 0, cool = false, len = false, cy = null, g98 = true, rigid = false, done = false, wcs = "G54", xyKnown = false;
  const say = (line, lv, msg) => warn.push({ line, lv, s: msg }), event = (line, k, msg) => ev.push({ i: mv.length, line, k, s: msg });
  lines.forEach((raw, li) => {
    const tc = /\(\s*T\s*=\s*(\d+).*?DIA\s*=\s*([\d.]+)(?:\s+R\s*=\s*([\d.]+))?\s*([A-Z ]*)/i.exec(raw); if (tc) info[+tc[1]] = { dia: +tc[2], cr: +(tc[3] || 0), note: tc[4].trim() };
    const ln = raw.replace(/\([^)]*\)?/g, " ").replace(/;.*/, "").trim().toUpperCase();
    if (!ln || ln[0] === "%" || /^[O:]\d+$/.test(ln) || done) return;
    if (/[#[\]=]/.test(ln)) { say(li, "err", "巨集程式（#、[ ]）無法驗證"); return; }
    const A = {}, rest = ln.replace(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g, (m, k, v) => {
      if (k === "G" || k === "M") (A[k] = A[k] || []).push(+v);
      else { if (k in A) say(li, "err", `同一單節重複指令 ${k}`); A[k] = +v; if ("XYZRIJKQ".includes(k) && +v !== 0 && !v.includes(".") && k !== "Q") say(li, "warn", `${k}${v} 缺少小數點，機台可能視為 ${fmt(+v / 1000)} mm`); }
      return "";
    }).replace(/[\s/]/g, "");
    if (rest) say(li, "err", `無法辨識「${rest.slice(0, 12)}」`);
    let mot = null, cyc = null, home = false, skip = false; const G = A.G || [], M = A.M || [];
    if (A.F !== undefined) f = A.F; if (A.S !== undefined) s = A.S; if (A.T !== undefined) tp = A.T;
    for (const v of G) {
      if (v >= 0 && v <= 3) { mot = v; cy = null; } else if (v === 90) abs = true; else if (v === 91) abs = false; else if (v === 28 || v === 30) home = true; else if (v === 53) { skip = true; say(li, "warn", "G53 機械座標移動未模擬"); }
      else if (v === 80) { cy = null; rigid = false; } else if ([73, 74, 81, 82, 83, 84, 85, 86, 89].includes(v)) cyc = v; else if (v === 43) len = true; else if (v === 49) len = false;
      else if (v === 98) g98 = true; else if (v === 99) g98 = false; else if (v === 4) skip = true; else if (v >= 54 && v < 60) { if (wcs !== "G" + v || !ev.some((e) => e.k === "wcs")) event(li, "wcs", `工件座標系 G${v}`); wcs = "G" + v; }
      else if (v === 41 || v === 42) say(li, "warn", `G${v} 刀徑補正依程式路徑顯示，未計入機台 D 值`); else if (v === 20) say(li, "err", "G20 英制程式不支援"); else if (v === 18 || v === 19) say(li, "err", `G${v} 平面不支援`);
      else if (![5, 5.1, 15, 17, 21, 40, 50, 61, 64, 69, 94].includes(v)) say(li, "err", `G${v} 不支援，無法驗證`);
    }
    let m5 = false;
    for (const v of M) {
      if (v === 6) {
        event(li, "tool", `換刀 T${tp}`); t = tp; if (!tools.includes(t)) tools.push(t); len = false; cy = null; rigid = false;
        mv.push({ line: li, g: 0, a: [x, y, z], b: [x, y, HOME], tc: true, home: true, t, s, f, sp: 0, cool, wcs }); z = HOME; sp = 0;
      } else if (v === 3 || v === 4) { sp = v; event(li, "spindle", `主軸${v === 3 ? "正轉" : "反轉"} S${s}`); if (!(s > 0)) say(li, "err", "主軸啟動但沒有 S"); } else if (v === 5) m5 = true; else if (v === 7 || v === 8) { cool = true; event(li, "cool", "切削液開"); } else if (v === 9) { if (cool) event(li, "cool", "切削液關"); cool = false; }
      else if (v === 29) { rigid = true; event(li, "spindle", `剛性攻牙 S${s}`); } else if (v === 0 || v === 1) event(li, "stop", v ? "選擇停止 M01" : "程式停止 M00"); else if (v === 30 || v === 2) { event(li, "end", "程式結束 M" + v); done = true; } else if (v >= 96 && v <= 99) say(li, "err", `M${v} 副程式無法驗證`);
    }
    const off = () => { if (m5) { if (sp) event(li, "spindle", "主軸停止"); sp = 0; } };
    if (skip) { off(); return; }
    if (A.H !== undefined && t && A.H !== t) say(li, "warn", `H${A.H} 與刀號 T${t} 不同`);
    const st = { line: li, t, s, f, sp, cool, wcs };
    if (home) { if (A.Z !== undefined) { mv.push({ ...st, g: 0, a: [x, y, z], b: [x, y, HOME], home: true }); z = HOME; } off(); return; }
    if (mot !== null) g = mot;
    const nx = A.X === undefined ? x : abs ? A.X : x + A.X, ny = A.Y === undefined ? y : abs ? A.Y : y + A.Y, moved = A.X !== undefined || A.Y !== undefined;
    if (cyc || cy) {
      if (cyc) { cy = { c: cyc, zi: z }; event(li, "cycle", `G${cyc} 循環開始`); if (!len) say(li, "err", "鑽孔循環前沒有 G43 刀長補正"); }
      if (A.R !== undefined) cy.r = abs ? A.R : cy.zi + A.R; if (A.Z !== undefined) cy.z = abs ? A.Z : cy.r + A.Z; if (A.Q !== undefined) cy.q = /Q\s*\d+\.\d*|Q\s*\.\d/.test(ln) ? A.Q : A.Q / 1000;
      if (cyc || moved) {
        if (cy.z === undefined || cy.r === undefined) { say(li, "err", "鑽孔循環缺少 Z 或 R"); return; }
        if (!sp && !rigid) say(li, "err", "主軸未旋轉就執行鑽孔循環"); if (!(f > 0)) say(li, "err", "鑽孔循環沒有 F"); if (cy.z >= cy.r) say(li, "err", "循環 Z 必須低於 R 點");
        if ((cy.c === 84 || cy.c === 74) && s > 0 && rigid) cy.pitch = f / s;
        const P = (a, b, gg, e) => { if (hyp(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-9) mv.push({ ...st, sp: sp || 3, g: gg, a, b, cyc: cy.c, ...e }); };
        P([x, y, z], [nx, ny, z], 0); P([nx, ny, z], [nx, ny, cy.r], 0);
        let d = cy.r; const peck = (cy.c === 83 || cy.c === 73) && cy.q > 0;
        if (peck) while (d - cy.q > cy.z + 1e-9) { const e = d - cy.q; P([nx, ny, d], [nx, ny, e], 1); if (cy.c === 83) { P([nx, ny, e], [nx, ny, cy.r], 0, { ret: 1 }); P([nx, ny, cy.r], [nx, ny, e + Math.min(0.5, cy.q / 2)], 0); P([nx, ny, e + Math.min(0.5, cy.q / 2)], [nx, ny, e], 1); } d = e; }
        P([nx, ny, d], [nx, ny, cy.z], 1, { bottom: true, pitch: cy.pitch }); const e = g98 ? cy.zi : cy.r, slow = [74, 84, 85, 89].includes(cy.c);
        if (slow) { P([nx, ny, cy.z], [nx, ny, cy.r], 1, { ret: 1 }); P([nx, ny, cy.r], [nx, ny, e], 0, { ret: 1 }); } else P([nx, ny, cy.z], [nx, ny, e], 0, { ret: 1 });
        x = nx; y = ny; z = e; xyKnown = true;
      }
      off(); return;
    }
    if (moved || A.Z !== undefined || (g >= 2 && (A.I !== undefined || A.J !== undefined))) {
      const nz = A.Z === undefined ? z : abs ? A.Z : z + A.Z, q = { ...st, g, a: [x, y, z], b: [nx, ny, nz], first: !xyKnown }; if (moved) xyKnown = true;
      if (A.Z !== undefined && !len) say(li, "err", "尚未執行 G43 刀長補正就移動 Z 軸");
      if (g && !sp) say(li, "err", "主軸未旋轉就切削"); if (g && !(f > 0)) say(li, "err", "切削沒有指定 F");
      if (g >= 2) {
        let cx, cy2; const dx = nx - x, dy = ny - y, d = hyp(dx, dy);
        if (A.R !== undefined) {
          const r = Math.abs(A.R); if (d < 1e-6 || d / 2 > r + 0.0006) { say(li, "err", `圓弧 R${fmt(r)} 無效（弦長 ${d.toFixed(3)}）`); x = nx; y = ny; z = nz; off(); return; }
          const e = Math.sqrt(Math.max(0, r * r - d * d / 4)) * ((g === 2) === (A.R > 0) ? -1 : 1); cx = (x + nx) / 2 - dy / d * (e < 1e-6 && e > -1e-6 ? 0 : e); cy2 = (y + ny) / 2 + dx / d * (Math.abs(e) < 1e-6 ? 0 : e);
        } else if (A.I === undefined && A.J === undefined) { say(li, "err", "圓弧缺少 R 或 I/J"); off(); return; }
        else { cx = x + (A.I || 0); cy2 = y + (A.J || 0); const dr = Math.abs(hyp(nx - cx, ny - cy2) - hyp(x - cx, y - cy2)); if (dr > 0.01) say(li, "err", `圓弧起點與終點半徑相差 ${dr.toFixed(3)} mm`); }
        const r = hyp(x - cx, y - cy2), a0 = Math.atan2(y - cy2, x - cx); let a1 = Math.atan2(ny - cy2, nx - cx); if (g === 3) while (a1 <= a0 + 1e-9) a1 += TAU; else while (a1 >= a0 - 1e-9) a1 -= TAU;
        q.arc = { cx, cy: cy2, r, a0, a1 };
      }
      mv.push(q); x = nx; y = ny; z = nz;
    }
    off();
  });
  if (!done) say(lines.length - 1, "err", "程式沒有 M30／M02 結尾");
  let T = 0; mv.forEach((m) => { m.len = m.arc ? hyp((m.arc.a1 - m.arc.a0) * m.arc.r, m.b[2] - m.a[2]) : hyp(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]); m.t0 = T; m.dt = (m.g ? m.len / Math.max(m.f, 1) : m.len / RAPID) * 60 + (m.tc ? 6 : 0); T += m.dt; });
  return { mv, warn, ev, info, tools, time: T, lines };
}
const pointAt = (m, f) => { const z = m.a[2] + (m.b[2] - m.a[2]) * f; if (m.arc && f < 1 && f > 0) { const a = m.arc.a0 + (m.arc.a1 - m.arc.a0) * f; return [m.arc.cx + m.arc.r * Math.cos(a), m.arc.cy + m.arc.r * Math.sin(a), z]; } return f <= 0 ? m.a : f >= 1 ? m.b : [m.a[0] + (m.b[0] - m.a[0]) * f, m.a[1] + (m.b[1] - m.a[1]) * f, z]; };

/* NC 內的刀具：直徑以程式註解 DIA= 為準，其次刀具庫 */
function ncTools(prog, lib) {
  const out = {};
  prog.tools.forEach((n) => {
    const i = prog.info[n], l = lib.find((q) => q.t === n), cyc = new Set(prog.mv.filter((m) => m.t === n && m.cyc).map((m) => m.cyc)), side = prog.mv.some((m) => m.t === n && m.g && !m.cyc);
    const dia = i ? i.dia : l && l.dia, same = l && Math.abs(l.dia - dia) < 1e-6;
    const guess = cyc.has(84) || cyc.has(74) ? "tap" : cyc.has(85) ? "ream" : cyc.has(83) || cyc.has(73) ? "drill" : cyc.size && !side ? "spot" : dia >= 32 ? "face" : "em";
    const type = same ? l.type : guess;
    out[n] = { t: n, dia: dia || 0, type, ang: same && l.ang ? l.ang : type === "spot" ? 90 : 118, name: same ? l.name : TYPES[type], known: dia > 0, mismatch: i && l && !same ? l.dia : 0 };
  });
  return out;
}

/* ================= 6. 高度圖模擬 ================= */
function Sim(st, maxCells) { // st:{x0,y0,x1,y1,zt,zb,P?}
  const w = st.x1 - st.x0, h = st.y1 - st.y0, c = Math.max(0.1, Math.sqrt(w * h / (maxCells || 640000)), Math.max(w, h) / 4096), nx = Math.ceil(w / c), ny = Math.ceil(h / c), zb = st.zb;
  const H0 = new Float32Array(nx * ny).fill(st.zt);
  if (st.P) for (let j = 0; j < ny; j++) { // 掃描線：外形以外沒有材料
    const y = st.y0 + (j + 0.5) * c, X = []; for (let i = 0, k = st.P.length - 1; i < st.P.length; k = i++) { const a = st.P[k], b = st.P[i]; if ((a.y > y) !== (b.y > y)) X.push(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)); }
    X.sort((p, q) => p - q); let q = 0; for (let i = 0; i < nx; i++) { const x = st.x0 + (i + 0.5) * c; while (q < X.length && X[q] < x) q++; if (q % 2 === 0) H0[j * nx + i] = zb; }
  }
  const S = { nx, ny, c, x0: st.x0, y0: st.y0, x1: st.x1, y1: st.y1, zt: st.zt, zb, H: H0.slice(), H0, vol: 0 };
  function seg(r, tan, ax, ay, bx, by, z) {
    if (z >= S.zt) return 0; const H = S.H, dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, r2 = r * r; let mx = 0;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - st.x0) / c)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx) + r - st.x0) / c)), j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - st.y0) / c)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by) + r - st.y0) / c));
    for (let j = j0; j <= j1; j++) { const py = st.y0 + (j + 0.5) * c - ay; for (let i = i0, k = j * nx + i0; i <= i1; i++, k++) {
      const px = st.x0 + (i + 0.5) * c - ax; let t = l ? (px * dx + py * dy) / l : 0; t = t < 0 ? 0 : t > 1 ? 1 : t; const ex = px - t * dx, ey = py - t * dy, d2 = ex * ex + ey * ey; if (d2 > r2) continue;
      let q = tan ? z + Math.sqrt(d2) * tan : z; if (q < zb) q = zb; const e = H[k] - q; if (e > 0) { if (e > mx) mx = e; S.vol += e * c * c; H[k] = q; } } }
    return mx;
  }
  function ring(r, tan, A, a0, a1, z) { // 圓弧掃掠：以極座標精確判定，不做折線近似
    if (z >= S.zt) return 0; const H = S.H, lo = Math.min(a0, a1), span = Math.abs(a1 - a0), R = A.r + r, q0 = Math.max(0, A.r - r), px = [a0, a1]; let mx = 0;
    for (let q = Math.ceil(lo / (Math.PI / 2)); q * Math.PI / 2 < lo + span; q++) px.push(q * Math.PI / 2);
    const X = px.map((a) => A.cx + A.r * Math.cos(a)), Y = px.map((a) => A.cy + A.r * Math.sin(a)), i0 = Math.max(0, Math.floor((Math.min(...X) - r - st.x0) / c)), i1 = Math.min(nx - 1, Math.floor((Math.max(...X) + r - st.x0) / c)), j0 = Math.max(0, Math.floor((Math.min(...Y) - r - st.y0) / c)), j1 = Math.min(ny - 1, Math.floor((Math.max(...Y) + r - st.y0) / c));
    for (let j = j0; j <= j1; j++) { const y = st.y0 + (j + 0.5) * c - A.cy; for (let i = i0, k = j * nx + i0; i <= i1; i++, k++) {
      if (H[k] <= z) continue; const x = st.x0 + (i + 0.5) * c - A.cx, d2 = x * x + y * y; if (d2 > R * R || d2 < q0 * q0) continue;
      if (span < TAU - 1e-9) { let a = (Math.atan2(y, x) - lo) % TAU; if (a < 0) a += TAU; if (a > span) continue; }
      let q = tan ? z + Math.abs(Math.sqrt(d2) - A.r) * tan : z; if (q < zb) q = zb; const e = H[k] - q; if (e > 0) { if (e > mx) mx = e; S.vol += e * c * c; H[k] = q; } } }
    return mx;
  }
  S.cut = (tool, m, f0, f1) => { // 切削 m 的 f0→f1 段，回傳最大切深
    if (m.home || m.ret || !tool || !(tool.dia > 0) || Math.min(m.a[2], m.b[2]) >= S.zt) return 0;
    const r = tool.dia / 2, tan = tool.type === "drill" || tool.type === "spot" ? 1 / Math.tan(tool.ang / 2 * RAD) : 0, dz = m.b[2] - m.a[2], xy = m.arc ? Math.abs(m.arc.a1 - m.arc.a0) * m.arc.r : hyp(m.b[0] - m.a[0], m.b[1] - m.a[1]);
    const n = xy > 1e-9 && Math.abs(dz) > 1e-6 ? Math.ceil(xy * (f1 - f0) / c) : 1, ang = (f) => m.arc.a0 + (m.arc.a1 - m.arc.a0) * f;
    let mx = 0, p = pointAt(m, f0); for (let i = 1; i <= n; i++) {
      const fa = f0 + (f1 - f0) * (i - 1) / n, fb = f0 + (f1 - f0) * i / n, q = pointAt(m, fb), z = Math.min(p[2], q[2]);
      if (m.arc) { mx = Math.max(mx, ring(r, tan, m.arc, ang(fa), ang(fb), z), seg(r, tan, p[0], p[1], p[0], p[1], z), seg(r, tan, q[0], q[1], q[0], q[1], z)); }
      else mx = Math.max(mx, seg(r, tan, p[0], p[1], q[0], q[1], z)); p = q; }
    return mx;
  };
  S.reset = () => { S.H.set(H0); S.vol = 0; };
  S.at = (x, y) => { const i = Math.floor((x - st.x0) / c), j = Math.floor((y - st.y0) / c); return i < 0 || j < 0 || i >= nx || j >= ny ? null : S.H[j * nx + i]; };
  return S;
}
function run(S, prog, T, snap) { // 完整試切，回報碰撞與每把刀的統計
  const issues = [], cnt = {}, stat = {}, add = (k, lv, m, s) => { cnt[k] = (cnt[k] || 0) + 1; if (cnt[k] === 1) issues.push({ k, lv, line: m.line, s }); };
  S.reset();
  prog.tools.forEach((n) => { stat[n] = { t: n, time: 0, cut: 0, vol: 0, zmin: 0 }; if (!T[n].known) issues.push({ k: "t" + n, lv: "err", s: `T${n} 沒有直徑資料：NC 註解沒有 DIA=，刀具庫也沒有此刀`, line: prog.mv.find((m) => m.t === n).line }); });
  prog.mv.forEach((m, mi) => {
    if (snap) snap(mi);
    const t = T[m.t], v0 = S.vol, e = S.cut(t, m, 0, 1), st = stat[m.t], xy = hyp(m.b[0] - m.a[0], m.b[1] - m.a[1]) > 1e-6 || m.arc; m.eat = e;
    if (st) { st.time += m.dt; if (m.g) { st.cut += m.len; if (!m.home) st.zmin = Math.min(st.zmin, m.b[2]); } st.vol += S.vol - v0; }
    if (e > 0.02 && t) {
      if (m.g === 0) add("rapid", "err", m, `G0 快速移動撞入材料 ${e.toFixed(2)} mm`);
      else if (xy && ["spot", "drill", "ream", "tap"].includes(t.type)) add("side" + t.t, "err", m, `T${t.t} ${TYPES[t.type]}側向切削`);
      else if (!xy && t.type === "face") add("plunge", "err", m, `T${t.t} 面銑刀垂直插入材料 ${e.toFixed(2)} mm`);
      else if (!xy && t.type === "em" && e > 0.3) add("plunge" + t.t, "warn", m, `T${t.t} 垂直插入材料 ${e.toFixed(2)} mm，須為中心切削刃`);
    }
  });
  issues.forEach((i) => { if (cnt[i.k] > 1) i.s += `（共 ${cnt[i.k]} 處）`; });
  return { issues, stat: prog.tools.map((n) => stat[n]) };
}

/* ================= 7. 精度核對：圖面（未取整的原值）↔ NC 回讀 ================= */
function ncHoles(prog, T) { // 只看 NC：每個位置實際做了什麼
  const out = [], at = (x, y) => { let h = out.find((q) => hyp(q.x - x, q.y - y) < 0.05); if (!h) out.push(h = { x, y, d: 0, z: 0, full: 0, cb: [], at: [] }); h.at.push([x, y]); return h; };
  prog.mv.forEach((m) => {
    const t = T[m.t]; if (!t) return;
    if (m.bottom) { const h = at(m.b[0], m.b[1]); h.line = m.line; if (t.type === "spot") { h.spot = -m.b[2]; return; } if (t.dia >= h.d) { h.d = t.dia; h.by = t; } h.z = Math.max(h.z, -m.b[2]); const fz = -m.b[2] - tipLen(t); if (t.type === "drill") { h.full = Math.max(h.full, fz); h.drill = t.dia; } else { h.fz = -m.b[2]; h.fin = t.type; h.pitch = m.pitch; } }
    else if (m.arc && m.g && m.b[2] < 0) { const R = (m.arc.r + t.dia / 2) * 2, h = out.find((q) => hyp(q.x - m.arc.cx, q.y - m.arc.cy) < 0.05); if (!h || t.type !== "em") return; let c = h.cb.find((q) => Math.abs(q.z + m.b[2]) < 1e-6); if (!c) h.cb.push(c = { z: -m.b[2], d: 0, sweep: {} }); const k = R.toFixed(3); c.sweep[k] = (c.sweep[k] || 0) + Math.abs(m.arc.a1 - m.arc.a0); if (c.sweep[k] > TAU - 0.01 && R > c.d) { c.d = R; h.cbErr = Math.max(h.cbErr || 0, hyp(h.x - m.arc.cx, h.y - m.arc.cy)); } }
  });
  // 同孔多層：直徑 → 最大深度
  out.forEach((h) => { const M = {}; h.cb.forEach((c) => { if (c.d) { const k = c.d.toFixed(3); M[k] = Math.max(M[k] || 0, c.z); } }); h.bores = Object.entries(M).map(([d, z]) => ({ d: +d, z })).sort((a, b) => b.d - a.d); });
  return out;
}
function verify(part, setup, info, prog, T, S, ops) {
  const N = ncHoles(prog, T), used = new Set(), gen = !!ops; let sx = 0, sy = 0;
  if (!gen && N.length && part.holes.length) { // 外部 NC：原點可能不同，先求固定偏移（並明確回報）
    let best = null; N.forEach((n) => part.holes.forEach((h) => { const dx = n.x - h.x, dy = n.y - h.y, hit = part.holes.filter((q) => N.some((m) => hyp(m.x - q.x - dx, m.y - q.y - dy) < 0.02)).length; if (!best || hit > best.hit || (hit === best.hit && hyp(dx, dy) < hyp(best.dx, best.dy) - 1e-9)) best = { dx, dy, hit }; }));
    if (best.hit * 2 >= part.holes.length) { sx = r3(best.dx); sy = r3(best.dy); }
  }
  const rows = part.holes.map((h, i) => {
    const X = h.x + sx, Y = h.y + sy, s = info[i] || {}, n = N.find((q) => hyp(q.x - X, q.y - Y) < 0.5), r = { id: h.id, x: X, y: Y, d: h.d[0], notes: [], lv: "ok" };
    const bad = (lv, t) => { r.notes.push(t); if (lv === "err" || r.lv === "ok") r.lv = lv; };
    if (!n) { bad(gen && !ops.drill.on ? "warn" : "err", "NC 中沒有加工此孔"); return r; }
    used.add(n); r.nx = n.x; r.ny = n.y; r.pos = Math.max(...n.at.map((q) => hyp(q[0] - X, q[1] - Y))); // 每支刀都要對準，取最差者
    if (r.pos > 0.0011) bad("err", "位置誤差過大");
    const small = n.bores.length ? n.bores.filter((b) => b.z >= setup.thick - 0.01)[0] : null; // 以銑削擴孔到底者
    r.nd = small ? Math.max(n.d, small.d) : n.d; const want = s.final || h.d[0];
    if (!n.d) bad("warn", "未鑽孔"); else { r.dd = r.nd - want; if (Math.abs(r.dd) > FIT + 1e-9) bad("err", "孔徑不符"); }
    r.z = n.z; if (n.drill && !gen && n.full < setup.thick) bad("warn", "全徑未貫穿"); if (gen && ops.drill.on && ops.drill.through && n.full < setup.thick) bad("err", "全徑未貫穿");
    if (s.cut === "tap") { if (n.fin !== "tap") bad("err", "缺少攻牙"); else if (!n.pitch || Math.abs(n.pitch - ops.tap.pitch) > 0.0005) bad("err", "F÷S 與螺距不符"); } if (s.cut === "ream" && n.fin !== "ream") bad("err", "缺少鉸孔");
    const D = gen ? s.cb && s.cb.d : h.d.length === 2 ? h.d[1] : 0;
    if (D) { r.cd = D; const b = n.bores.find((q) => Math.abs(q.d - D) < 0.2) ; if (!b) bad("err", "沉孔未加工或直徑不符"); else { r.ncd = b.d; r.cdd = b.d - D; r.cz = b.z; r.cerr = n.cbErr; if (Math.abs(r.cdd) > 0.0021) bad("err", "沉孔直徑不符"); if (gen && Math.abs(b.z - s.cb.z) > 0.0011) bad("err", "沉孔深度不符"); if (n.cbErr > 0.0021) bad("err", "沉孔與孔不同心"); const v = S && S.at(X + (D + Math.max(want, 0)) / 4, Y); if (v !== null && v !== undefined && (D - want) / 2 > 3 * S.c && Math.abs(v + b.z) > 0.01) bad("err", "試切後沉孔底面高度不符"); } }
    else if (s.cbD && gen && ops.counterbore.on && !s.cb) bad("warn", "沉孔略過");
    return r;
  });
  const extra = N.filter((n) => !used.has(n));
  return { rows, shift: [sx, sy], extra };
}

root.CORE = { r3, fmt, ascii, D3, arcPts, parseDXF, decodeText, readNotes, analyze, buildPart, bbox, inside, distPoly, TYPES, TOOLS, OPS, tipLen, plan, post, parseNC, pointAt, ncTools, Sim, run, verify, ncHoles, HOME, BREAK };
if (typeof module !== "undefined") module.exports = root.CORE;
})(typeof window !== "undefined" ? window : globalThis);
