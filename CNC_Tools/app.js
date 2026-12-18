"use strict";
/* CNC Workbench Local — 介面與監督播放。所有檔案只在本機處理。 */
const C = CORE, $ = (id) => document.getElementById(id), num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : NaN; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clone = (o) => JSON.parse(JSON.stringify(o)), f3 = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3), clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const SAMPLE = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n8\nOUTLINE\n90\n8\n70\n1\n" + [[5, 0], [75, 0], [80, 5], [80, 55], [75, 60], [5, 60], [0, 55], [0, 5]].map((p) => `10\n${p[0]}\n20\n${p[1]}\n`).join("") + [[20, 4.3], [60, 4.3], [20, 7.5], [60, 7.5]].map((c) => `0\nCIRCLE\n8\nHOLE\n10\n${c[0]}\n20\n40\n40\n${c[1]}\n`).join("") + "0\nENDSEC\n0\nEOF\n";
const defOps = () => Object.fromEntries(C.OPS.map((o) => [o.id, clone(o.def)]));
const SETUP = { thick: 12, allow: 0.5, safeZ: 20, clearZ: 2, origin: "topRight", wcs: "G54", prog: "A603213K113", material: "Aluminum", coolant: true, m01: true };

const st = { files: [], cur: -1, dxf: null, loop: 0, setup: { ...SETUP }, tools: C.TOOLS(), ops: defOps(), ext: null, manual: null, confirmed: "", auto: "", view: "both" };
// dxf:{name,entities,report,A}  ext:外部 NC {name}  manual:手動修改的 NC 文字
let R = null; // 目前結果：{part,pl,text,map,prog,T,S,run,ver,checks}

/* ================= 計算 ================= */
function compute() {
  stop();
  const s = st.setup, part = st.dxf ? C.buildPart(st.dxf.A, st.loop, s.origin) : null;
  let pl = { jobs: [], issues: [], info: [] }, map = null; st.auto = "";
  if (!st.ext) {
    pl = C.plan(part, s, st.tools, st.ops);
    if (part && pl.jobs.length && !pl.issues.some((i) => i.lv === "err" && /高度必須|必須大於 0|不可為負/.test(i.text))) {
      const o = C.post(part, s, pl.jobs, { name: s.prog || "PROGRAM", material: s.material, coolant: s.coolant, m01: s.m01, faceDepth: st.ops.face.depth, faceStep: st.ops.face.step, peck: st.ops.drill.step });
      st.auto = o.text; map = o.map;
    }
  }
  const text = st.manual !== null ? st.manual : st.auto, r = R = { part, pl, text, map: st.manual === null ? map : null, prog: null, checks: [] };
  if (text.trim()) {
    const g = r.prog = C.parseNC(text), T = r.T = C.ncTools(g, st.tools);
    if (g.mv.some((m) => m.g)) {
      if (part) r.ver = C.verify(part, s, pl.info, g, T, null, st.ext ? null : st.ops);
      const box = r.stock = stockFor(r); r.S = C.Sim(box); const ev = Math.max(8, Math.ceil(g.mv.length / 24)); r.snaps = []; r.run = C.run(r.S, g, T, (i) => { if (i && i % ev === 0) r.snaps.push({ i, H: r.S.H.slice(), v: r.S.vol }); }); r.final = r.S.H.slice(); r.vol = r.S.vol;
      if (part) r.ver = C.verify(part, s, pl.info, g, T, r.S, st.ext ? null : st.ops);
    } else r.checks.push({ lv: "err", s: "程式沒有任何切削動作。" });
  }
  collect(r); timeline(r); resetPlay();
}
function stockFor(r) { // 素材：自家程式＝圖面外形；外部 NC＝圖面外形＋原點偏移量，或由路徑推算
  const s = st.setup, p = r.part;
  if (p && !st.ext) return { x0: p.b.x0, y0: p.b.y0, x1: p.b.x1, y1: p.b.y1, zt: s.allow, zb: -s.thick, P: p.P };
  const hit = p && r.ver && r.ver.rows.some((q) => q.nx !== undefined);
  if (hit) { const [dx, dy] = r.ver.shift, m = Math.min(10, Math.max(Math.abs(dx), Math.abs(dy))); r.stockNote = `素材依圖面外形${m ? `單邊加 ${C.D3(m)} mm` : ""}、厚度 ${s.thick} mm 顯示。`; return { x0: p.b.x0 + dx - m, y0: p.b.y0 + dy - m, x1: p.b.x1 + dx + m, y1: p.b.y1 + dy + m, zt: s.allow, zb: -s.thick }; }
  const h = /PART ([\d.]+)X([\d.]+)X([\d.]+) - TOP STOCK ([\d.]+)/.exec(r.text), o = /ORIGIN G5\d (TOPRIGHT|BOTTOMLEFT|CENTER)/.exec(r.text);
  if (h && o) { const [w, d, t, a] = h.slice(1).map(Number), [x, y] = { TOPRIGHT: [-w, -d], BOTTOMLEFT: [0, 0], CENTER: [-w / 2, -d / 2] }[o[1]]; r.stockNote = "素材依程式標頭尺寸顯示，未含外形倒角。"; return { x0: x, y0: y, x1: x + w, y1: y + d, zt: a, zb: -t }; }
  const P = []; let zs = 0, zd = 0;
  r.prog.mv.forEach((m) => { const t = r.T[m.t]; if (!m.g || (t && t.type === "face")) return; if (t && t.type === "em") zs = Math.min(zs, m.b[2]); else zd = Math.min(zd, m.b[2]); if (m.cyc || (m.len >= 5 && flat(m))) [0, 0.25, 0.5, 0.75, 1].forEach((f) => { const q = C.pointAt(m, f); P.push({ x: q[0], y: q[1] }); }); });
  if (!P.length) r.prog.mv.forEach((m) => { if (m.g) P.push({ x: m.b[0], y: m.b[1] }); });
  const b = C.bbox(P), e = r.prog.mv.some((m) => m.g && !m.cyc && m.len > 30 && r.T[m.t] && r.T[m.t].type === "em") ? 0 : 10;
  r.stockNote = "素材範圍由刀具路徑推算。同時匯入對應 DXF 才能核對尺寸。";
  return { x0: b.x0 - e, y0: b.y0 - e, x1: Math.max(b.x1 + e, b.x0 - e + 5), y1: Math.max(b.y1 + e, b.y0 - e + 5), zt: 0, zb: Math.min(zs || zd, -1) };
}
function collect(r) {
  const c = r.checks, add = (lv, s, x) => c.push({ lv, s, ...x });
  if (st.dxf) {
    const q = st.dxf.report, A = st.dxf.A;
    if (!A.loops.length) add("err", "圖面找不到封閉外形。請在 CAD 確認外框線段端點相接（容差 0.01 mm）。");
    q.warnings.forEach((w) => add("warn", w));
    const un = Object.entries(q.unsupported); if (un.length) add("warn", `未支援物件未納入：${un.map(([k, v]) => `${k}×${v}`).join("、")}。`);
    if (A.loops.filter((l) => !l.frame).length > 1) add("info", "圖面有多個輪廓，請確認「加工外形」選到正確視圖。");
  } else if (!st.ext) add("err", "尚未匯入 DXF 圖面。");
  if (st.ext) {
    if (r.stockNote) add("info", r.stockNote);
    if (r.ver) { const [x, y] = r.ver.shift; if (x || y) add("warn", `NC 原點與圖面${{ topRight: "右上角", bottomLeft: "左下角", center: "中心", asis: "原始座標" }[st.setup.origin]}相差 X${C.fmt(x)} Y${C.fmt(y)}，已平移後比對，請確認機台原點位置。`); }
  }
  r.pl.issues.forEach((i) => add(i.lv, i.text, { fix: i.fix }));
  if (r.prog) {
    const by = {}; r.prog.warn.forEach((w) => { const k = w.lv + w.s.replace(/[\d.-]+/g, "#"); (by[k] = by[k] || { ...w, n: 0 }).n++; });
    Object.values(by).forEach((w) => add(w.lv, `第 ${w.line + 1} 行：${w.s}${w.n > 1 ? `（同類共 ${w.n} 處）` : ""}`, { line: w.line }));
    Object.values(r.T).forEach((t) => { if (t.mismatch) add("warn", `T${t.t}：NC 註解為 Ø${t.dia}，刀具庫為 Ø${t.mismatch}，模擬採用 NC 註解。`); });
  }
  if (r.run) r.run.issues.forEach((i) => add(i.lv, `第 ${i.line + 1} 行：${i.s}`, { line: i.line }));
  if (r.ver) {
    r.ver.rows.forEach((q) => { if (q.lv !== "ok") add(q.lv, `孔 ${q.id}：${q.notes.join("、")}。`); });
    if (r.ver.extra.length) add(st.ext ? "warn" : "err", `NC 在圖面沒有孔的位置加工：${r.ver.extra.slice(0, 4).map((n) => `X${C.fmt(n.x)} Y${C.fmt(n.y)}`).join("；")}。`);
  }
  if (st.manual !== null && !st.ext) add("warn", "NC 已手動修改；左側設定的變更不會寫入程式，直到按「還原自動產生」。");
  const L = { err: 0, warn: 1, info: 2 }; c.sort((a, b) => L[a.lv] - L[b.lv]); r.errs = c.filter((i) => i.lv === "err").length;
}
function timeline(r) { // 活動紀錄 = NC 事件 + 異常
  r.log = []; if (!r.prog) return; const g = r.prog, at = (i) => (i < g.mv.length ? g.mv[i].t0 : g.time);
  g.ev.forEach((e) => r.log.push({ ...e, t: at(e.i) }));
  r.checks.forEach((c) => { if (c.line === undefined || c.lv === "info") return; const i = g.mv.findIndex((m) => m.line >= c.line); r.log.push({ i: i < 0 ? g.mv.length : i, line: c.line, k: c.lv, s: c.s.replace(/^第 \d+ 行：/, ""), t: at(i < 0 ? g.mv.length : i) }); });
  r.log.sort((a, b) => a.i - b.i || a.line - b.line);
}

/* ================= 播放 ================= */
const pl = { i: 0, fr: 0, on: false, raf: 0, snaps: [], done: 0, doneFr: 0 };
const nMv = () => (R && R.S ? R.prog.mv.length : 0);
function resetPlay() { pl.snaps = (R && R.snaps) || []; pl.i = pl.done = nMv(); pl.fr = pl.doneFr = 0; if (R && R.S) v3 && v3.set(R.S); else v3 && v3.set(null); buildPaths(); renderAll(); if (fitNext) { fitNext = false; fit(); } }
function seek(i, fr) { // 重建第 i 個動作 fr 比例時的素材
  const n = nMv(); if (!n) return; const S = R.S, mv = R.prog.mv; i = Math.max(0, Math.min(n, i)); fr = i >= n ? 0 : fr || 0;
  if (i >= n) { S.H.set(R.final); S.vol = R.vol; pl.done = n; pl.doneFr = 0; }
  else {
    if (i < pl.done || (i === pl.done && fr < pl.doneFr) || pl.done >= n) { let s = null; pl.snaps.forEach((q) => { if (q.i <= i && (!s || q.i > s.i)) s = q; }); if (s) { S.H.set(s.H); S.vol = s.v; pl.done = s.i; } else { S.reset(); pl.done = 0; } pl.doneFr = 0; }
    while (pl.done < i) { const m = mv[pl.done]; S.cut(R.T[m.t], m, pl.doneFr, 1); pl.done++; pl.doneFr = 0; }
    if (fr > pl.doneFr) { S.cut(R.T[mv[i].t], mv[i], pl.doneFr, fr); pl.doneFr = fr; }
  }
  pl.i = i; pl.fr = fr; if (v3) v3.dirty = true; live(); draw();
}
const curMove = () => { const n = nMv(); return n ? R.prog.mv[pl.fr > 0 ? pl.i : Math.max(0, Math.min(n, pl.i) - 1)] : null; };
const curPos = () => { const m = curMove(); if (!m) return [0, 0, C.HOME]; if (!pl.i && !pl.fr) return m.a; return pl.fr > 0 ? C.pointAt(m, pl.fr) : m.b; };
const elapsed = () => { const g = R.prog; return pl.i >= g.mv.length ? g.time : g.mv[pl.i].t0 + g.mv[pl.i].dt * pl.fr; };
function seekTime(t) { const mv = R.prog.mv; let a = 0, b = mv.length; while (a < b) { const m = (a + b) >> 1; mv[m].t0 + mv[m].dt <= t ? a = m + 1 : b = m; } seek(a, a < mv.length && mv[a].dt ? Math.max(0, (t - mv[a].t0) / mv[a].dt) : 0); }
function stop() { pl.on = false; cancelAnimationFrame(pl.raf); $("pPlay").textContent = "播放"; }
function play() {
  if (!nMv()) return; if (pl.on) { stop(); live(); draw(); return; } if (pl.i >= nMv()) seek(0, 0);
  pl.on = true; $("pPlay").textContent = "暫停"; let t0 = performance.now();
  const step = (t) => { if (!pl.on) return; const d = Math.min(0.1, Math.max(0, (t - t0) / 1000)) * +$("pSpeed").value; t0 = t; const T = elapsed() + d; if (T >= R.prog.time) { stop(); seek(nMv(), 0); return; } seekTime(T); pl.raf = requestAnimationFrame(step); };
  pl.raf = requestAnimationFrame(step);
}
function block(dir) { // 單節前進／後退
  const n = nMv(); if (!n) return; stop(); const mv = R.prog.mv; let i = pl.i;
  if (dir > 0) { if (i >= n) return; const l = mv[i].line; while (i < n && mv[i].line === l) i++; } else { if (!pl.fr) i--; if (i < 0) return; const l = mv[i].line; while (i > 0 && mv[i - 1].line === l) i--; } seek(i, 0);
}
function toLine(l) { const n = nMv(); if (!n) return; stop(); const mv = R.prog.mv; let i = mv.findIndex((m) => m.line >= l); if (i < 0) { seek(n, 0); return; } const q = mv[i].line; while (i < n && mv[i].line === q) i++; seek(i, 0); }

/* ================= 2D 刀具畫面 ================= */
const c2 = $("c2"), g2 = c2.getContext("2d"), V = { s: 4, x: 0, y: 0 }; let v3 = null, P2 = null, fitNext = true, fast = false;
try { v3 = View3D($("c3")); } catch (e) { console.error(e); } if (!v3) $("glErr").hidden = false; else v3.onmove = (b) => { fast = b; draw(); };
const addMove = (p, m, first) => { if (first) p.moveTo(m.a[0], m.a[1]); else p.moveTo(m.a[0], m.a[1]); if (m.arc) p.arc(m.arc.cx, m.arc.cy, m.arc.r, m.arc.a0, m.arc.a1, m.arc.a1 < m.arc.a0); else p.lineTo(m.b[0], m.b[1]); };
const flat = (m) => m.arc || Math.hypot(m.a[0] - m.b[0], m.a[1] - m.b[1]) > 1e-6;
function buildPaths() {
  P2 = null; if (!nMv()) return; P2 = { feed: new Path2D(), rapid: new Path2D(), did: new Path2D(), n: 0 }; const a = [], b = [];
  R.prog.mv.forEach((m) => { if (m.home) return; if (flat(m)) addMove(m.g ? P2.feed : P2.rapid, m); const n = m.arc ? Math.max(6, Math.ceil(Math.abs(m.arc.a1 - m.arc.a0) / 0.12)) : 1, o = m.g ? a : b; if (Math.max(m.a[2], m.b[2]) >= C.HOME - 1 || m.first) return; let p = m.a; for (let i = 1; i <= n; i++) { const q = C.pointAt(m, i / n); o.push(...p, ...q); p = q; } });
  if (v3) v3.setPath({ feed: new Float32Array(a), rapid: new Float32Array(b) });
}
function fit() {
  if (v3) v3.fit(); if (!R) return; const W = c2.clientWidth, H = c2.clientHeight, P = [{ x: 0, y: 0 }];
  if (R.part) P.push(...partPts()); if (nMv()) R.prog.mv.forEach((m) => { if (!m.home && m.g) P.push({ x: m.a[0], y: m.a[1] }, { x: m.b[0], y: m.b[1] }); });
  const b = C.bbox(P); V.s = Math.max(0.01, Math.min((W - 60) / Math.max(b.w, 1), (H - 90) / Math.max(b.h, 1))); V.x = (b.x0 + b.x1) / 2; V.y = (b.y0 + b.y1) / 2; draw();
}
const shift = () => (st.ext && R.ver ? R.ver.shift : [0, 0]);
const partPts = () => { const [x, y] = shift(); return R.part.P.map((p) => ({ x: p.x + x, y: p.y + y })); };
let want = false; function draw() { if (want) return; want = true; requestAnimationFrame(() => { want = false; if (st.view !== "2d" && v3) draw3(); if (st.view !== "3d") draw2(); }); }
function size(cv) { const d = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * d), h = Math.round(cv.clientHeight * d); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } return d; }
function draw3() { size($("c3")); const m = curMove(); v3.draw(m && R.T[m.t], curPos(), fast || pl.on); }
function draw2() {
  const d = size(c2), W = c2.width, H = c2.height, k = V.s * d, g = g2; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#0f171a"; g.fillRect(0, 0, W, H); if (!R || (!R.part && !nMv())) return;
  const ox = W / 2 - V.x * k, oy = H / 2 + V.y * k, X = (x) => ox + x * k, Y = (y) => oy - y * k, world = () => g.setTransform(k, 0, 0, -k, ox, oy), px = (n) => n * d / k, [sx, sy] = shift();
  if (R.stock) { const b = R.stock; g.fillStyle = "#2c3b43"; g.strokeStyle = "#a3b3ba"; g.lineWidth = d; g.setLineDash([7 * d, 5 * d]); const q = [X(b.x0), Y(b.y1), (b.x1 - b.x0) * k, (b.y1 - b.y0) * k]; g.fillRect(...q); g.strokeRect(...q); g.setLineDash([]); }
  if (R.part) {
    g.beginPath(); partPts().forEach((p, i) => (i ? g.lineTo(X(p.x), Y(p.y)) : g.moveTo(X(p.x), Y(p.y)))); g.closePath(); g.fillStyle = "#50616c"; g.fill(); g.strokeStyle = "#fff"; g.lineWidth = 1.6 * d; g.stroke();
    R.part.holes.concat(R.part.bad).forEach((h) => { h.d.slice().reverse().forEach((D, i) => { g.beginPath(); g.arc(X(h.x + sx), Y(h.y + sy), D / 2 * k, 0, 7); g.fillStyle = "#303f47"; if (!i) g.fill(); g.strokeStyle = h.id ? (i || h.d.length < 2 ? "#b9c3c8" : "#fff") : "#ff7d72"; g.stroke(); }); if (h.id) { g.fillStyle = "#e9eef0"; g.font = `${12 * d}px system-ui`; g.fillText(h.id, X(h.x + sx + h.d[h.d.length - 1] / 2) + 4 * d, Y(h.y + sy + h.d[h.d.length - 1] / 2)); } });
  }
  g.strokeStyle = "#f0814a"; g.lineWidth = d; g.beginPath(); g.moveTo(X(0), 0); g.lineTo(X(0), H); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke(); g.fillStyle = "#f5a27a"; g.font = `600 ${12.5 * d}px system-ui`; g.fillText(`${nMv() ? R.prog.mv[R.prog.mv.length - 1].wcs : st.setup.wcs} X0 Y0`, X(0) + 8 * d, Y(0) - 8 * d);
  if (!P2) return; const mv = R.prog.mv;
  if (pl.i < P2.n) { P2.did = new Path2D(); P2.n = 0; } for (; P2.n < pl.i; P2.n++) { const m = mv[P2.n]; if (m.g && flat(m)) addMove(P2.did, m); }
  world(); g.lineWidth = px(1); g.strokeStyle = "#b5a253"; g.setLineDash([px(6), px(5)]); g.stroke(P2.rapid); g.setLineDash([]); g.strokeStyle = "#39717f"; g.stroke(P2.feed); g.lineWidth = px(1.8); g.strokeStyle = "#6fd0f0"; g.stroke(P2.did);
  const m = curMove(), p = curPos(); if (pl.fr > 0 && m.g && flat(m)) { const q = new Path2D(); if (m.arc) q.arc(m.arc.cx, m.arc.cy, m.arc.r, m.arc.a0, m.arc.a0 + (m.arc.a1 - m.arc.a0) * pl.fr, m.arc.a1 < m.arc.a0); else { q.moveTo(m.a[0], m.a[1]); q.lineTo(p[0], p[1]); } g.stroke(q); }
  g.setTransform(1, 0, 0, 1, 0, 0); const t = R.T[m.t]; if (t) { g.beginPath(); g.arc(X(p[0]), Y(p[1]), Math.max(2 * d, t.dia / 2 * k), 0, 7); g.fillStyle = "rgba(240,129,74,.25)"; g.fill(); g.strokeStyle = "#f0814a"; g.lineWidth = 2 * d; g.stroke(); g.beginPath(); g.arc(X(p[0]), Y(p[1]), 2 * d, 0, 7); g.fillStyle = "#f0814a"; g.fill(); }
}
{ const pts = new Map(); let pinch = 0; const at = (e) => { const b = c2.getBoundingClientRect(); return [V.x + (e.clientX - b.left - b.width / 2) / V.s, V.y - (e.clientY - b.top - b.height / 2) / V.s]; };
  const zoom = (f, p) => { const s = Math.max(0.02, Math.min(2000, V.s * f)), k = V.s / s; V.x = p[0] + (V.x - p[0]) * k; V.y = p[1] + (V.y - p[1]) * k; V.s = s; draw(); };
  c2.addEventListener("pointerdown", (e) => { c2.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
  c2.addEventListener("pointermove", (e) => { const q = at(e); $("mouse").textContent = `X${f3(q[0])} Y${f3(q[1])}`; const o = pts.get(e.pointerId); if (!o) return; pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size > 1) { const [a, b] = [...pts.values()], l = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(l / pinch, q); pinch = l; return; } V.x -= (e.clientX - o[0]) / V.s; V.y += (e.clientY - o[1]) / V.s; draw(); });
  for (const n of ["pointerup", "pointercancel"]) c2.addEventListener(n, (e) => { pts.delete(e.pointerId); pinch = 0; });
  c2.addEventListener("pointerleave", () => { $("mouse").textContent = ""; }); c2.addEventListener("wheel", (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0015), at(e)); }, { passive: false }); }

/* ================= NC 資料活動 ================= */
let ncLine = -1, logNow = -2;
function live() {
  const n = nMv(), box = $("live"); $("pPos").value = n ? elapsed() / R.prog.time * 1000 : 0;
  for (const b of ["pStart", "pPrev", "pPlay", "pNext", "pEnd", "pPos"]) $(b).disabled = !n;
  if (!n) { box.innerHTML = '<div class="wide"><dd class="info">沒有可監督的 NC 程式</dd></div>'; $("hud").textContent = ""; $("runState").textContent = ""; return; }
  const g = R.prog, m = curMove(), p = curPos(), t = R.T[m.t], home = p[2] >= C.HOME - 1e-6, Z = home ? "回原點" : f3(p[2]), end = pl.i >= n, start = !pl.i && !pl.fr, rest = pl.fr > 0 ? m.len * (1 - pl.fr) : 0;
  const state = pl.on ? "執行中" : end ? "完成" : start ? "就緒" : "暫停", gm = m.cyc ? "G" + m.cyc : "G" + m.g, op = R.map && C.OPS.find((o) => o.id === R.map[m.line]);
  $("runState").textContent = `模擬 · ${state}`;
  $("hud").textContent = `${t ? `T${t.t} ${t.name} D${C.D3(t.dia)}` : "—"}\nX${f3(p[0])}  Y${f3(p[1])}  Z ${Z}\nS${m.s}  F${C.D3(m.f)}  ${gm}`;
  const cell = (k, v, c) => `<div${c ? ` class="${c}"` : ""}><dt>${k}</dt><dd title="${esc(v)}">${esc(v)}</dd></div>`, sp = m.sp && !home;
  box.innerHTML = cell("X", f3(p[0]), "big") + cell("Y", f3(p[1]), "big") + cell("Z", Z, "big") + cell("單節", `${m.line + 1}／${g.lines.length}`) + cell("時間", `${clock(elapsed())}／${clock(g.time)}`) + cell("剩餘距離", f3(rest)) + cell("刀具", t ? `T${t.t} Ø${C.D3(t.dia)}` : "—") + cell("主軸", sp ? `S${m.s}` : "停止") + cell("進給", m.g ? `F${C.D3(m.f)}` : "快速") + cell("模式", `${m.wcs} ${gm}`) + cell("切削液", m.cool && !home ? "開" : "關") + cell("移除量", `${(R.S.vol / 1000).toFixed(2)} cm³`) + cell("工序", op ? op.name : t ? t.name : "—", "wide");
  const l = end ? g.lines.length - 1 : m.line; if (l !== ncLine) { ncLine = l; const b = $("ncList"), y = l * 20; $("ncInner").style.height = g.lines.length * 20 + "px"; if (y < b.scrollTop + 40 || y > b.scrollTop + b.clientHeight - 60) b.scrollTop = Math.max(0, y - b.clientHeight / 2); ncRows(); }
  let k = -1; R.log.forEach((e, i) => { if (e.i < pl.i || (e.i === pl.i && (pl.fr > 0 || end))) k = i; });
  if (k !== logNow) { logNow = k; const li = $("log").children; for (let i = 0; i < li.length; i++) li[i].firstChild.className = i > k ? "todo" : i === k ? "now" : ""; if (li[k]) { const o = $("log"), y = li[k].offsetTop; if (y < o.scrollTop || y > o.scrollTop + o.clientHeight - 30) o.scrollTop = y - o.clientHeight / 2; } }
}
function ncRows() { // 只畫可見的行，數萬行程式也順暢
  const b = $("ncList"), L = R && R.prog ? R.prog.lines : [], a = Math.max(0, Math.floor(b.scrollTop / 20) - 5), z = Math.min(L.length, a + Math.ceil(b.clientHeight / 20) + 12), bad = R && R.badLines || {}; let h = "";
  for (let i = a; i < z; i++) h += `<div class="ln${i === ncLine ? " cur" : ""}${bad[i] ? " " + bad[i] : ""}" data-l="${i}" style="top:${i * 20}px"><i>${i + 1}</i>${esc(L[i])}</div>`;
  $("ncInner").style.height = L.length * 20 + "px"; $("ncInner").innerHTML = h;
}

/* ================= 畫面更新 ================= */
const signature = () => JSON.stringify([st.setup.origin, st.setup.wcs, st.setup.thick, st.setup.allow, st.loop, st.dxf && st.dxf.name, st.ext && st.ext.name]);
function renderAll() {
  const r = R, s = st.setup;
  $("jobName").textContent = st.ext ? st.ext.name + (st.dxf ? `（對照 ${st.dxf.name}）` : "") : st.dxf ? st.dxf.name : "尚未載入"; $("empty").hidden = !!(r.part || nMv());
  const lp = st.dxf ? st.dxf.A.loops : []; $("loopRow").hidden = lp.length < 2; $("loopSel").innerHTML = lp.map((l, i) => `<option value="${i}" ${i === st.loop ? "selected" : ""}>${f3(l.b.w)} × ${f3(l.b.h)}，${l.n} 個圓${l.frame ? "（圖框）" : ""}</option>`).join("");
  $("partInfo").innerHTML = r.part ? `外形 <b>${f3(r.part.b.w)} × ${f3(r.part.b.h)}</b> mm，${r.part.holes.length} 個孔${st.dxf.report.nocut ? `；已排除中心線與虛線 ${st.dxf.report.nocut} 筆` : ""}${st.dxf.report.hidden ? `；已排除隱藏物件 ${st.dxf.report.hidden} 筆` : ""}` : "匯入 DXF 後自動取得外形尺寸。";
  $("checks").innerHTML = r.checks.map((c) => `<li><b class="${c.lv}">${{ err: "錯誤", warn: "注意", info: "說明" }[c.lv]}</b><span>${esc(c.s)}</span>${c.line !== undefined ? `<button data-line="${c.line}" type="button">檢視</button>` : ""}${c.fix ? `<button data-drill="${c.fix.drill}" type="button">加入 Ø${c.fix.drill} 鑽頭</button>` : ""}</li>`).join("") || '<li><b class="ok">通過</b><span>NC 回讀、試切與尺寸核對均無問題。</span></li>';
  const v = r.ver; $("precision").innerHTML = v && v.rows.length ? `<table><thead><tr><th>孔</th><th>X</th><th>Y</th><th>位置誤差</th><th>圖面 Ø</th><th>NC Ø</th><th>鑽尖深</th><th>沉孔 Ø</th><th>NC Ø</th><th>沉孔深</th><th class="l">結果</th></tr></thead><tbody>${v.rows.map((q) => `<tr><td>${q.id}</td><td>${f3(q.x)}</td><td>${f3(q.y)}</td>${[q.pos, q.d, q.nd, q.z, q.cd, q.ncd, q.cz].map((n) => `<td>${n === undefined || (n === 0 && n !== q.pos) ? "—" : f3(n)}</td>`).join("")}<td class="l ${q.lv}">${q.lv === "ok" ? "相符" : esc(q.notes.join("、"))}</td></tr>`).join("")}</tbody></table>` : `<p class="note">${r.part ? "此外形內沒有孔。" : "需要 DXF 圖面與 NC 程式才能核對。"}</p>`;
  $("log").innerHTML = r.log.map((e, i) => `<li><button type="button" data-ev="${i}"><span class="t">${clock(e.t)}</span><span class="${e.k === "err" || e.k === "warn" ? e.k : ""}">${esc(e.s)}</span><span class="n">${e.line + 1} 行</span></button></li>`).join(""); logNow = -2;
  $("stats").innerHTML = r.run ? `<table><thead><tr><th>刀具</th><th>時間</th><th>切削 mm</th><th>最深 Z</th><th>cm³</th></tr></thead><tbody>${r.run.stat.map((q) => `<tr><td>T${q.t} Ø${C.D3(r.T[q.t].dia)}</td><td>${clock(q.time)}</td><td>${Math.round(q.cut)}</td><td>${f3(q.zmin)}</td><td>${(q.vol / 1000).toFixed(2)}</td></tr>`).join("")}</tbody></table>` : '<p class="note">尚無資料。</p>';
  document.body.classList.toggle("ext", !!st.ext); const dj = r.pl.jobs.find((j) => j.op === "drill"), di = $("opList").querySelector('[data-op="drill"][data-k="depth"]'); if (di && di.disabled && dj) di.value = C.D3(dj.z);
  r.badLines = {}; r.checks.forEach((c) => { if (c.line !== undefined && r.badLines[c.line] !== "bad") r.badLines[c.line] = c.lv === "err" ? "bad" : "wrn"; });
  $("ncMeta").textContent = r.prog ? `${r.prog.lines.length} 行${st.manual !== null && !st.ext ? " · 已手動修改" : ""}` : ""; $("btnRevert").hidden = st.manual === null || !!st.ext; if (!$("ncText").hidden && document.activeElement !== $("ncText")) $("ncText").value = r.text;
  ncLine = -1; live(); ncRows(); gate(); draw();
}
function gate() {
  const ok = st.confirmed === signature(), s = st.setup, g = $("gate"); $("confirm").checked = ok; $("confirm").disabled = !R.text;
  $("confirmText").textContent = `已在機台核對 ${s.wcs} 原點${st.ext ? "" : `（工件${{ topRight: "右上角", bottomLeft: "左下角", center: "中心", asis: "依 DXF 座標" }[s.origin]}）、厚度 ${s.thick} mm`}、刀長 H 與夾持`;
  const why = !R.text ? "尚無 NC 程式" : R.errs ? `${R.errs} 項錯誤待處理` : !ok ? "請勾選原點與夾持確認" : ""; g.textContent = why || "檢查通過，可下載"; g.className = "gate " + (why ? (R.errs ? "err" : "") : "ok"); $("btnDownload").disabled = !!why;
}
function renderForms() {
  const s = st.setup; for (const k of ["thick", "allow", "safeZ", "clearZ", "origin", "wcs", "prog", "material"]) $(k).value = s[k]; $("coolant").checked = s.coolant; $("m01").checked = s.m01;
  const inp = (a, l, v, x) => `<label>${l}<input ${a} type="number" step="any" min="0" value="${v}" ${x || ""}></label>`;
  $("opList").innerHTML = C.OPS.map((o) => { const q = st.ops[o.id], T = st.tools.filter((t) => t.type === o.type); return `<div class="op ${q.on ? "" : "off"}"><label class="check"><input type="checkbox" data-op="${o.id}" data-k="on" ${q.on ? "checked" : ""}><span>${o.name}</span></label><div class="grid"><label>刀具<select data-op="${o.id}" data-k="tool">${T.some((t) => t.t === q.tool) ? "" : `<option value="${q.tool}">T${q.tool}（無效）</option>`}${T.map((t) => `<option value="${t.t}" ${t.t === q.tool ? "selected" : ""}>T${t.t} Ø${C.D3(t.dia)} ${esc(t.name)}</option>`).join("")}</select></label>${Object.entries(o.f).map(([k, l]) => inp(`data-op="${o.id}" data-k="${k}"`, l, q[k], o.id === "drill" && k === "depth" && q.through ? "disabled" : "")).join("")}${o.id === "drill" ? `<label class="check"><input type="checkbox" data-op="drill" data-k="through" ${q.through ? "checked" : ""}><span>通孔：自動加鑽尖</span></label>` : ""}${o.id === "tap" ? `<label class="check"><input type="checkbox" data-op="tap" data-k="left" ${q.left ? "checked" : ""}><span>左牙 G74</span></label>` : ""}</div></div>`; }).join("");
  $("toolList").innerHTML = st.tools.map((t, i) => { const a = (k) => `data-tool="${i}" data-k="${k}"`; return `<div class="tool"><div class="head">${inp(a("t"), "T", t.t)}<label>類型<select ${a("type")}>${Object.entries(C.TYPES).map(([k, n]) => `<option value="${k}" ${k === t.type ? "selected" : ""}>${n}</option>`).join("")}</select></label><button data-deltool="${i}" type="button" aria-label="刪除 T${t.t}">刪除</button></div><label>名稱<input ${a("name")} value="${esc(t.name)}"></label><div class="grid">${inp(a("dia"), "直徑 Ø", t.dia)}${inp(a("rpm"), "轉速 S", t.rpm)}${inp(a("hd"), "H 號", t.hd)}${inp(a("feedXY"), "F XY", t.feedXY)}${inp(a("feedZ"), "F Z", t.feedZ)}${t.type === "drill" || t.type === "spot" ? inp(a("ang"), "尖角 °", t.ang || (t.type === "spot" ? 90 : 118)) : ""}</div></div>`; }).join("");
}
function renderFiles() { $("fileList").innerHTML = st.files.map((f, i) => `<div class="file ${f.bad ? "bad" : ""}"><div><b>${esc(f.name)}</b><small>${esc(f.note)}</small></div>${f.bad ? "<span></span>" : `<button data-use="${i}" type="button" aria-pressed="${f === (st.ext || st.dxf) || f === st.dxf}">${f === st.ext || (f === st.dxf && !st.ext) ? "使用中" : f === st.dxf ? "對照中" : "使用"}</button>`}<button data-del="${i}" type="button" aria-label="移除 ${esc(f.name)}">移除</button></div>`).join(""); }
let tmr = 0; const later = () => { clearTimeout(tmr); tmr = setTimeout(compute, 220); };
function flush() { if (tmr) { clearTimeout(tmr); tmr = 0; compute(); } }

/* ================= 檔案 ================= */
function useDxf(f) { st.dxf = f; st.ext = null; st.manual = null; st.loop = 0; st.confirmed = ""; const n = C.readNotes(f.report.notes), ds = new Set(f.A.circles.map((c) => C.D3(2 * c.r))); f.hint = ""; const q = n.filter((k) => ds.has(C.D3(k.d))); if (q.length && q.every((k) => k.z === q[0].z)) { st.ops.counterbore.depth = q[0].z; f.report.warnings = f.report.warnings.filter((w) => !w.startsWith("沉孔深度")).concat(`沉孔深度 ${q[0].z} mm 由圖面註記「Ø${q[0].d} 深 ${q[0].z}」讀取，請核對。`); } fitNext = true; }
function useNc(f) { st.ext = f; st.manual = f.text; st.confirmed = ""; fitNext = true; }
async function addFiles(list) {
  for (const f of list) {
    const ext = f.name.split(".").pop().toLowerCase(), it = { name: f.name, note: "", bad: false };
    try {
      const buf = await f.arrayBuffer();
      if (ext === "dxf") { const d = C.parseDXF(buf); Object.assign(it, { kind: "dxf", entities: d.entities, report: d.report, A: C.analyze(d.entities) }); if (!d.entities.length) { it.bad = true; it.note = d.report.warnings.filter((w) => !w.includes("單位")).join(" ") || "讀不到幾何物件。"; } else { it.note = `${d.entities.length} 個物件，單位 ${d.report.units}${d.report.blocksExpanded ? `，展開圖塊 ${d.report.blocksExpanded}` : ""}`; useDxf(it); } }
      else if (["nc", "tap", "txt", "cnc"].includes(ext)) { it.kind = "nc"; it.text = C.decodeText(buf).replace(/\r\n?/g, "\n"); it.note = `${it.text.split("\n").length} 行 NC`; if (!/[GM]\d/i.test(it.text)) { it.bad = true; it.note = "內容不是 NC 程式。"; } else useNc(it); }
      else if (ext === "json") { loadProject(JSON.parse(C.decodeText(buf))); continue; }
      else { it.bad = true; it.note = ext === "dwg" ? "DWG 無法直接讀取，請在 AutoCAD 另存為 DXF。" : "不支援此格式，請匯入 DXF 或 NC。"; }
    } catch (e) { it.bad = true; it.note = "無法讀取：" + e.message; }
    st.files.push(it);
  }
  renderForms(); renderFiles(); compute();
}
const FORMAT = "cnc-workbench-local";
function projectData() { return { app: FORMAT, version: 2, setup: st.setup, tools: st.tools, ops: st.ops, loop: st.loop, dxf: st.dxf && { name: st.dxf.name, entities: st.dxf.entities, report: st.dxf.report }, ext: st.ext && { name: st.ext.name }, manual: st.manual }; }
function loadProject(d) {
  if (!d || d.app !== FORMAT) throw new Error("不是 CNC Workbench 專案");
  const pick = (base, src) => { const o = { ...base }; for (const k in base) if (src && typeof src[k] === typeof base[k] && (typeof src[k] !== "number" || Number.isFinite(src[k]))) o[k] = src[k]; return o; };
  let { setup, tools, ops } = d, ent = d.dxf, warn = [];
  if (d.version !== 2) { // 舊版 v1 專案
    const q = d.setup || {}; setup = { thick: num(q.stockZ), safeZ: num(q.safeZ), clearZ: num(q.clearZ), allow: 0, origin: q.originMode, wcs: q.workOffset, prog: q.programName, material: q.material, coolant: !!d.coolant, m01: !!d.optionalStop };
    const o = d.opState || {}, ty = {}; C.OPS.forEach((p) => { if (o[p.id]) ty[o[p.id].tool] = p.type; }); tools = (d.tools || []).map((t) => ({ ...t, type: ty[t.t] || (/面銑/.test(t.name) ? "face" : /中心/.test(t.name) ? "spot" : /鑽/.test(t.name) ? "drill" : /鉸/.test(t.name) ? "ream" : /絲攻/.test(t.name) ? "tap" : "em") }));
    ops = {}; for (const k in o) ops[k] = { on: o[k].enabled, tool: o[k].tool, depth: o[k].depth, step: o[k].step }; if (ops.face) ops.face.depth = 1; if (ops.drill) ops.drill.through = o.drill.depth >= num(q.stockZ); if (ops.tap) { ops.tap.pitch = o.tap.extra; ops.tap.left = Math.round(o.tap.step) === 74; }
    if (Array.isArray(d.rawEntities)) ent = { name: d.geometryLabel || "舊版專案", entities: d.rawEntities.map((e) => (e.type === "arc" ? { ...e, a0: e.a0 * Math.PI / 180, a1: (e.a1 < e.a0 ? e.a1 + 360 : e.a1) * Math.PI / 180 } : e)), report: null };
    warn.push("由舊版專案轉換，請重新核對設定。"); if (num(q.topZ)) warn.push(`舊專案的工件上表面 Z${q.topZ} 已改為 Z0，請重新對刀。`);
  }
  st.setup = pick(SETUP, setup); const base = defOps(); C.OPS.forEach((o) => { base[o.id] = pick(base[o.id], ops && ops[o.id]); }); st.ops = base;
  if (Array.isArray(tools) && tools.length) st.tools = tools.filter((t) => t && C.TYPES[t.type]).map((t) => ({ ...pick({ t: 1, type: "em", name: "", dia: 0, hd: t.t, rpm: 0, feedXY: 0, feedZ: 0 }, t), ...(t.type === "drill" || t.type === "spot" ? { ang: +t.ang || (t.type === "spot" ? 90 : 118) } : {}) }));
  st.dxf = st.ext = null; st.manual = null; st.files = []; st.confirmed = ""; st.loop = 0;
  if (ent && Array.isArray(ent.entities)) { const rep = { units: "mm", blocksExpanded: 0, hidden: 0, nocut: 0, unsupported: {}, warnings: [], notes: [], ...(ent.report && ent.report.notes ? ent.report : {}) }; rep.warnings = rep.warnings.concat(warn); const f = { kind: "dxf", name: String(ent.name), entities: ent.entities, report: rep, A: C.analyze(ent.entities), note: `專案內圖面，${ent.entities.length} 個物件` }; st.files.push(f); st.dxf = f; if (f.A.loops[d.loop]) st.loop = d.loop; }
  if (typeof d.manual === "string") { st.manual = d.manual; if (d.ext) { st.ext = { kind: "nc", name: String(d.ext.name), text: d.manual, note: "專案內 NC" }; st.files.push(st.ext); } } fitNext = true;
}
function save(name, text, type) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: type || "text/plain;charset=utf-8" })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
const baseName = () => (st.ext ? st.ext.name.replace(/\.[^.]+$/, "") : st.setup.prog).toUpperCase().replace(/[^A-Z0-9_-]/g, "") || "PROGRAM";
function sheet() {
  const s = st.setup, r = R, L = [`加工設定單  ${baseName()}`, `圖面：${st.dxf ? st.dxf.name : "—"}`]; if (st.ext) L.push(`NC：${st.ext.name}`); if (r.part) L.push(`工件：${f3(r.part.b.w)} × ${f3(r.part.b.h)} × ${s.thick} mm，頂面預留 ${s.allow} mm，材料 ${s.material}`); if (!st.ext) L.push(`原點：${s.wcs}，${$("origin").selectedOptions[0].text}，Z0 = 面銑後頂面`);
  if (r.run) { L.push("", "刀具："); r.run.stat.forEach((q) => { const t = r.T[q.t], m = r.prog.mv.find((k) => k.t === q.t && k.g); L.push(`  T${q.t}  ${t.name} Ø${C.D3(t.dia)}  S${m ? m.s : "—"}  最深 Z${f3(q.zmin)}  ${clock(q.time)}`); }); L.push(`  預估時間 ${clock(r.prog.time)}（不含 M01 停留）`); }
  if (r.ver) { L.push("", "精度核對（圖面 ↔ NC）："); r.ver.rows.forEach((q) => L.push(`  孔 ${q.id}  X${f3(q.x)} Y${f3(q.y)}  Ø${f3(q.d)}${q.cd ? `  沉孔 Ø${f3(q.cd)}${q.cz ? ` 深 ${f3(q.cz)}` : ""}` : ""}  ${q.lv === "ok" ? "相符" : q.notes.join("、")}`)); }
  L.push("", "檢查："); L.push(...(r.checks.map((c) => `  [${{ err: "錯誤", warn: "注意", info: "說明" }[c.lv]}] ${c.s}`))); L.push("", "現場確認：□ 原點  □ 刀長 H  □ 夾持與鑽穿避空  □ 空跑單節執行"); return L.join("\r\n") + "\r\n";
}

/* ================= 事件 ================= */
$("fileInput").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; addFiles(f); };
["dragover", "drop"].forEach((n) => window.addEventListener(n, (e) => e.preventDefault())); window.addEventListener("dragover", () => $("drop").classList.add("over")); window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").classList.remove("over"); }); window.addEventListener("drop", (e) => { $("drop").classList.remove("over"); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
$("drop").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); } };
$("btnSample").onclick = () => { st.setup.thick = 12; addFiles([new File([SAMPLE], "範例 80x60x12.dxf")]); };
$("fileList").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.use) { const f = st.files[+b.dataset.use]; f.kind === "nc" ? useNc(f) : useDxf(f); } else { const f = st.files.splice(+b.dataset.del, 1)[0]; if (f === st.ext) { st.ext = null; st.manual = null; } if (f === st.dxf) { st.dxf = null; if (!st.ext) st.manual = null; } st.confirmed = ""; } renderForms(); renderFiles(); compute(); };
$("loopSel").onchange = (e) => { st.loop = +e.target.value; fitNext = true; compute(); };
for (const k of ["thick", "allow", "safeZ", "clearZ"]) $(k).oninput = (e) => { st.setup[k] = num(e.target.value); later(); };
for (const k of ["origin", "wcs", "prog", "material"]) $(k).oninput = (e) => { st.setup[k] = e.target.value; if (k === "origin") fitNext = true; later(); };
for (const k of ["coolant", "m01"]) $(k).onchange = (e) => { st.setup[k] = e.target.checked; later(); };
$("opList").oninput = (e) => { const d = e.target.dataset; if (!d.op) return; const box = e.target.type === "checkbox"; st.ops[d.op][d.k] = box ? e.target.checked : num(e.target.value); if (box) { renderForms(); const q = $("opList").querySelector(`[data-op="${d.op}"][data-k="${d.k}"]`); q && q.focus(); } later(); };
$("toolList").oninput = (e) => { const d = e.target.dataset; if (d.tool === undefined) return; const t = st.tools[+d.tool]; if (d.k === "name") t.name = e.target.value; else if (d.k === "type") { t.type = e.target.value; delete t.ang; if (t.type === "drill") t.ang = 118; if (t.type === "spot") t.ang = 90; } else t[d.k] = num(e.target.value); later(); };
$("toolList").onchange = () => renderForms();
$("toolList").onclick = (e) => { const b = e.target.closest("[data-deltool]"); if (b) { st.tools.splice(+b.dataset.deltool, 1); renderForms(); compute(); } };
const freeT = () => { let n = 1; while (st.tools.some((t) => t.t === n)) n++; return n; };
$("btnAddTool").onclick = () => { const n = freeT(); st.tools.push({ t: n, type: "em", name: "新刀具", dia: 10, hd: n, rpm: 2000, feedXY: 500, feedZ: 200 }); renderForms(); compute(); };
$("checks").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return; if (b.dataset.line) { toLine(+b.dataset.line); $("monitor").scrollIntoView({ block: "nearest" }); return; }
  const D = +b.dataset.drill, n = freeT(), q = st.tools.find((t) => t.type === "drill") || { dia: 8.6, rpm: 1000, feedZ: 80 }, rpm = Math.round(q.rpm * q.dia / D / 10) * 10, F = Math.round(q.feedZ * Math.min(1, D / q.dia) * 1); // 同切削速度；進給不高於現有鑽頭
  st.tools.push({ t: n, type: "drill", name: "鑽頭（請核對刀位）", dia: D, ang: 118, hd: n, rpm, feedXY: F, feedZ: F }); renderForms(); compute();
};
$("confirm").onchange = (e) => { st.confirmed = e.target.checked ? signature() : ""; gate(); };
$("btnFit").onclick = fit; $("show3dPath").onchange = (e) => { if (v3) v3.showPath = e.target.checked; draw(); };
function setView(v) { st.view = v; $("views").className = "views" + (v === "3d" ? " only3" : v === "2d" ? " only2" : ""); document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === v)); draw(); }
document.querySelectorAll("[data-view]").forEach((b) => { b.onclick = () => { setView(b.dataset.view); fit(); }; });
$("pStart").onclick = () => { stop(); seek(0, 0); }; $("pEnd").onclick = () => { stop(); seek(nMv(), 0); }; $("pPlay").onclick = play; $("pPrev").onclick = () => block(-1); $("pNext").onclick = () => block(1);
$("pPos").oninput = (e) => { if (!nMv()) return; stop(); const v = +e.target.value; v >= 1000 ? seek(nMv(), 0) : seekTime(v / 1000 * R.prog.time); };
document.addEventListener("keydown", (e) => { if (/INPUT|SELECT|TEXTAREA|BUTTON|SUMMARY|LABEL/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return; if (e.key === " ") { e.preventDefault(); play(); } else if (e.key === "ArrowRight") { e.preventDefault(); block(1); } else if (e.key === "ArrowLeft") { e.preventDefault(); block(-1); } });
$("ncList").onscroll = ncRows; $("ncInner").onclick = (e) => { const l = e.target.closest(".ln"); if (l) toLine(+l.dataset.l); };
$("log").onclick = (e) => { const b = e.target.closest("[data-ev]"); if (b) { const q = R.log[+b.dataset.ev]; stop(); seek(Math.min(nMv(), q.i + 1), 0); } };
$("btnEdit").onclick = () => { const ed = $("ncText").hidden; if (ed) $("ncText").value = R.text; else flush(); $("ncText").hidden = !ed; $("ncList").hidden = ed; $("btnEdit").textContent = ed ? "完成編輯" : "編輯"; if (ed) $("ncText").focus(); else ncRows(); };
$("ncText").oninput = (e) => { st.manual = e.target.value; if (st.ext) st.ext.text = st.manual; st.confirmed = ""; later(); };
$("btnRevert").onclick = () => { st.manual = null; compute(); $("ncText").value = R.text; };
$("btnCopy").onclick = async () => { flush(); let ok = true; try { await navigator.clipboard.writeText(R.text); } catch (x) { const a = document.createElement("textarea"); a.value = R.text; document.body.appendChild(a); a.select(); ok = document.execCommand("copy"); a.remove(); } $("btnCopy").textContent = ok ? "已複製" : "複製失敗"; setTimeout(() => { $("btnCopy").textContent = "複製"; }, 1500); };
$("btnDownload").onclick = () => { flush(); if ($("btnDownload").disabled) return; save(baseName() + ".NC", R.text.replace(/\r?\n/g, "\r\n")); };
$("btnSave").onclick = () => { flush(); save(baseName() + ".cnc.json", JSON.stringify(projectData(), null, 1), "application/json"); };
$("btnSheet").onclick = () => { flush(); save(baseName() + "-加工設定單.txt", "\ufeff" + sheet()); };
new ResizeObserver(() => draw()).observe($("views"));

renderForms(); renderFiles(); setView("both"); compute();
