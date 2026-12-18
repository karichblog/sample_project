"use strict";
/* 精度與安全回歸測試：node tools/test_core.js */
const C = require("../core.js"), fs = require("fs"), path = require("path"); let n = 0, bad = 0;
const ok = (name, v, info) => { n++; if (!v) { bad++; console.log("✕ " + name, info === undefined ? "" : JSON.stringify(info)); } }, near = (a, b, t = 1e-6) => Math.abs(a - b) <= t;
const E = (t, o) => "0\n" + t + "\n" + Object.entries(o).map(([k, v]) => `${k}\n${v}\n`).join(""), circ = (x, y, r, o) => E("CIRCLE", { 8: "0", 10: x, 20: y, 40: r, ...o }), line = (a, b, c, d, o) => E("LINE", { 8: "0", 10: a, 20: b, 11: c, 21: d, ...o });
const rect = (x, y, w, h, o) => line(x, y, x + w, y, o) + line(x + w, y + h, x + w, y, o) + line(x + w, y + h, x, y + h, o) + line(x, y, x, y + h, o);
const DXF = (ent, o = {}) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${o.u || 4}\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n${o.tab || ""}0\nENDSEC\n0\nSECTION\n2\nBLOCKS\n${o.blk || ""}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${ent}0\nENDSEC\n0\nEOF\n`;
function go(dxf, mod, su) {
  const d = C.parseDXF(dxf), A = C.analyze(d.entities), s = { thick: 12, allow: 0.5, safeZ: 20, clearZ: 2, wcs: "G54", origin: "topRight", ...su }, p = C.buildPart(A, 0, s.origin), o = Object.fromEntries(C.OPS.map((q) => [q.id, { ...q.def }])), t = C.TOOLS(); if (mod) mod(o, t);
  const pl = C.plan(p, s, t, o), q = C.post(p, s, pl.jobs, { name: "T", material: "AL", coolant: true, m01: true, faceDepth: o.face.depth, faceStep: o.face.step, peck: o.drill.step }), g = C.parseNC(q.text), T = C.ncTools(g, t), S = C.Sim({ x0: p.b.x0, y0: p.b.y0, x1: p.b.x1, y1: p.b.y1, zt: s.allow, zb: -s.thick, P: p.P }), r = C.run(S, g, T), v = C.verify(p, s, pl.info, g, T, S, o);
  return { d, A, p, pl, nc: q.text, g, T, S, r, v, err: pl.issues.filter((i) => i.lv === "err").concat(g.warn, r.issues.filter((i) => i.lv === "err"), v.rows.filter((i) => i.lv === "err")) };
}
const drill = (dia, t) => ({ t, type: "drill", name: "d", dia, ang: 118, hd: t, rpm: 1000, feedXY: 80, feedZ: 80 });
// 座標格式
[[0, "0."], [-0.0004, "0."], [0.5, ".5"], [-0.5, "-.5"], [48, "48."], [-23.5, "-23.5"], [1.0005, "1.001"], [-1.0005, "-1.001"], [100, "100."]].forEach(([a, b]) => ok("fmt " + a, C.fmt(a) === b, C.fmt(a)));
// 範例
let R = go(fs.readFileSync(path.join(__dirname, "../samples/A603213K113-mau.dxf"))); ok("範例無錯誤", !R.err.length, R.err); ok("範例尺寸", near(R.p.b.w, 80) && near(R.p.b.h, 60)); ok("範例孔位", near(R.v.rows[0].x, -60) && near(R.v.rows[0].y, -20)); ok("面銑移除量", near(R.r.stat[0].vol, 2375, 5), R.r.stat[0].vol);
ok("沉孔底", near(R.S.at(-60 + 6, -20), -6, 1e-4)); ok("鑽穿全徑", R.S.at(-60 + 4.2, -20) === -12, R.S.at(-55.8, -20)); ok("孔外完整", near(R.S.at(-60 + 7.7, -20), 0, 1e-4));
ok("沉孔剖面寬度", (() => { let a = 0; for (let x = -70; x < -50; x += 0.01) if (R.S.at(x, -20) < -5.9) a += 0.01; return near(a, 15, 0.21); })());
{ const S = C.Sim({ x0: -10, y0: -10, x1: 10, y1: 10, zt: 0, zb: -5 }), g = C.parseNC("G90\nT1 M6\nM3 S1\nG43 H1 Z5.\nG1 X4.5 F100.\nZ-2.\nG3 X-4.5 R4.5\nX4.5 R4.5\nM30"), T = { dia: 6, type: "em" }; g.mv.forEach((m) => S.cut(T, m, 0, 1)); ok("圓弧切除體積", near(S.vol, Math.PI * (7.5 ** 2 - 1.5 ** 2) * 2, 2), S.vol); const a = S.H.slice(); S.reset(); g.mv.forEach((m) => { for (let i = 0; i < 7; i++) S.cut(T, m, i / 7, (i + 1) / 7); }); ok("分段不影響結果", a.every((v, i) => v === S.H[i])); }
// 圖框＋多孔徑＋非整數
const base = rect(0, 0, 297, 210) + rect(50.0125, 60.0375, 100.137, 50.053), off = [50.0125, 60.0375];
R = go(DXF(base + circ(70.3333, 80.6667, 4.3) + circ(70.3333, 80.6667, 7.55) + circ(110.1, 90.2, 2.5)), (o, t) => t.push(drill(5, 30))); ok("不選圖框", near(R.p.b.w, 100.137, 1e-9) && near(R.p.b.h, 50.053, 1e-9), R.p.b); ok("多孔徑無錯誤", !R.err.length, R.err);
ok("不同孔徑各用其鑽頭", /T30 M6/.test(R.nc) && /T8 M6/.test(R.nc) && R.pl.jobs.filter((j) => j.op === "drill").every((j) => j.holes.length === 1)); ok("無沉孔圓不沉孔", R.pl.jobs.find((j) => j.op === "counterbore").items.length === 1); ok("取整誤差 ≤ 0.71 µm", R.v.rows.every((q) => q.pos <= 0.00071), R.v.rows.map((q) => q.pos)); ok("沉孔徑誤差 ≤ 1 µm", R.v.rows.filter((q) => q.cd).every((q) => Math.abs(q.cdd) <= 0.001 + 1e-9), R.v.rows.map((q) => q.cdd));
R = go(DXF(base + circ(110.1, 90.2, 2.5))); ok("缺鑽頭要報錯", R.pl.issues.some((i) => i.fix && i.fix.drill === 5));
// 單位、鏡射、圖塊、陣列
R = go(DXF(rect(0, 0, 4, 2) + circ(1, 1, 0.16929134), { u: 1 }), (o) => { o.drill.step = 1; }); ok("英吋換算", near(R.p.b.w, 101.6, 1e-9) && near(R.p.holes[0].d[0], 8.6, 1e-5), R.p.holes); ok("英吋孔位", near(R.v.rows[0].x, 25.4 - 101.6, 1e-9));
R = go(DXF(rect(0, 0, 80, 60) + circ(-20, 40, 4.3, { 230: -1 }))); ok("鏡射圓 (extrusion -1)", R.p.holes.length === 1 && near(R.p.holes[0].x, 20 - 80), R.p.holes);
const blk = E("BLOCK", { 2: "H", 10: 1, 20: 1 }) + circ(1, 1, 4.3) + E("ENDBLK", {});
R = go(DXF(rect(0, 0, 100, 60) + E("INSERT", { 8: "0", 2: "H", 10: 20, 20: 15, 50: 90, 70: 3, 71: 2, 44: 20, 45: 30 }), { blk })); ok("陣列圖塊 3×2 旋轉 90°", R.p.holes.length === 4 || R.d.entities.filter((e) => e.type === "circle").length === 6, R.p.holes.length); { const c = R.d.entities.filter((e) => e.type === "circle").map((e) => [e.cx, e.cy].map((v) => +v.toFixed(6)).join()).sort(); ok("陣列座標", c.join(" ") === ["20,15", "20,35", "20,55", "-10,15", "-10,35", "-10,55"].sort().join(" "), c); }
R = go(DXF(rect(0, 0, 80, 60) + E("INSERT", { 8: "0", 2: "H", 10: 40, 20: 30, 41: 2, 42: 1 }), { blk })); ok("非等比圖塊不當孔", R.p.holes.length === 0 && R.d.report.warnings.length > 0);
// 外形：圓弧、bulge、橢圓、隱藏、中心線
let d = C.parseDXF(DXF(E("ARC", { 8: "0", 10: 10, 20: 10, 40: 10, 50: 90, 51: 270 }) + E("ARC", { 8: "0", 10: 50, 20: 10, 40: 10, 50: 270, 51: 90 }) + line(10, 0, 50, 0) + line(50, 20, 10, 20))), A = C.analyze(d.entities); ok("圓弧外形 60×20", A.loops.length === 1 && near(A.loops[0].b.w, 60, 1e-9) && near(A.loops[0].b.h, 20, 1e-9), A.loops[0] && A.loops[0].b); ok("跑道形面積", near(A.loops[0].area, 800 + Math.PI * 100, 0.05), A.loops[0].area);
d = C.parseDXF(DXF("0\nLWPOLYLINE\n8\n0\n90\n2\n70\n1\n10\n0\n20\n0\n42\n1\n10\n10\n20\n0\n42\n1\n")); ok("兩段 bulge 圓", d.entities[0].type === "circle" && near(d.entities[0].r, 5));
d = C.parseDXF(DXF("0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n10\n20\n0\n10\n50\n20\n0\n42\n0.41421356237\n10\n60\n20\n10\n10\n60\n20\n30\n10\n10\n20\n30\n")); { const p = d.entities[0].points; ok("bulge 圓角在圓上", p.filter((q) => q.x > 50.01 && q.y < 9.99).every((q) => near(Math.hypot(q.x - 50, q.y - 10), 10, 1e-6))); }
d = C.parseDXF(DXF(circ(5, 5, 1, { 8: "OFF" }) + circ(5, 5, 1, { 8: "CEN" }) + circ(5, 5, 1, { 6: "HIDDEN" }) + circ(5, 5, 1, { 67: 1 }), { tab: E("LAYER", { 2: "OFF", 70: 0, 62: -7 }) })); ok("隱藏／虛線／圖紙空間排除", d.report.hidden === 2 && C.analyze(d.entities).circles.length === 0, d.report);
R = go(DXF(circ(0, 0, 50) + circ(0, 0, 4.3) + circ(30, 0, 4.3))); ok("圓形工件：外圓不當沉孔", near(R.p.b.w, 100, 1e-9) && R.p.holes.length === 2 && R.p.holes.every((h) => h.d.length === 1), R.p.holes); ok("圓形工件無錯誤", !R.err.length, R.err);
d = C.parseDXF(DXF("0\nSPLINE\n8\n0\n70\n8\n71\n2\n72\n6\n73\n3\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n10\n0\n20\n0\n10\n5\n20\n10\n10\n10\n20\n0\n")); ok("SPLINE 走真曲線", near(Math.max(...d.entities[0].points.map((p) => p.y)), 5, 1e-6));
// 大沉孔多圈、無預孔、攻牙、鉸孔、左牙
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.3) + circ(40, 30, 17))); ok("大沉孔無殘留", !R.err.length && [5, 7, 9, 11, 13, 15, 16.8].every((r) => near(R.S.at(-40 + r, -30), -6, 1e-4)), R.err);
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.25)), (o, t) => { o.tap.on = true; t.push(drill(8.5, 31)); }); ok("攻牙：底孔與 F=螺距×S", !R.err.length && /M29 S300\nG98 G84 Z-13\. R2\. F450\./.test(R.nc) && /T31 M6/.test(R.nc), [R.err, R.nc.slice(-400)]);
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.25)), (o, t) => { o.tap.on = true; o.tap.left = true; t.push(drill(8.5, 31)); }); ok("左牙 G74", /G98 G74/.test(R.nc) && !R.err.length, R.err);
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.5)), (o) => { o.ream.on = true; }); ok("鉸孔 8.6→9", !R.err.length && near(R.v.rows[0].nd, 9) && /G98 G85/.test(R.nc), R.err);
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.5)), (o) => { o.ream.on = true; o.drill.through = false; o.drill.depth = 14; }); ok("鉸孔超過預孔深要報錯", R.pl.issues.some((i) => i.lv === "err" && /頂到孔底/.test(i.text)));
// 面銑：小刀多排、厚預留多層、面銑關閉
R = go(DXF(rect(0, 0, 200, 150) + circ(40, 30, 4.3)), (o, t) => { t[0].dia = 50; }, { allow: 1.7, clearZ: 3 }); ok("面銑全覆蓋", !R.err.length && (() => { for (let x = -199.5; x < 0; x += 1.3) for (let y = -149.5; y < 0; y += 1.3) if (R.S.at(x, y) > 1e-4) return false; return true; })(), R.err);
R = go(DXF(rect(0, 0, 80, 60) + circ(40, 30, 4.3)), (o) => { o.face.on = false; }); ok("有預留但關面銑要報錯", R.pl.issues.some((i) => i.lv === "err" && /面銑已關閉/.test(i.text)));
// 讀錯的 NC 必須抓出
const N = (t) => C.parseNC("G90 G54\nT1 M6\nG0 X0. Y0.\nM3 S1000\nG43 H1 Z20.\n" + t + "\nG91 G28 Z0. M5\nM30\n").warn.filter((w) => w.lv === "err").length;
ok("正確程式無誤報", N("G1 Z-1. F100.\nX10.\nG2 X20. R5.") === 0); ok("R 太小", N("G1 Z-1. F100.\nG2 X20. R5.") === 1); ok("無法辨識字元", N("G1 Z-1. F100.\nX1O.") > 0); ok("巨集", N("#1=5") > 0); ok("無 M30", C.parseNC("G0 X1.").warn.some((w) => /M30/.test(w.s))); ok("IJ 整圓", (() => { const g = C.parseNC("G90\nT1 M6\nM3 S1\nG43 H1 Z5.\nG1 X5. F100.\nG3 I-5.\nM30"), a = g.mv.filter((m) => m.arc)[0]; return a && near(a.arc.r, 5) && near(a.len, 10 * Math.PI, 1e-6); })());
{ const txt = "T2 M6\nG0 G90 G54 X0. Y0.\nM3 S1000\nG43 H2 Z20.\nG0 Z-5.\nM30\n", g = C.parseNC(txt), T = { 2: { t: 2, dia: 10, type: "em", known: true } }; ok("G0 撞料", C.run(C.Sim({ x0: -20, y0: -20, x1: 20, y1: 20, zt: 0, zb: -10 }), g, T).issues.some((i) => i.k === "rapid")); }
R = go(fs.readFileSync(path.join(__dirname, "../samples/A603213K113-mau.dxf"))); { const t2 = R.nc.replace("G98 G83 Z-15.584 R2. Q1.5 F80.\nX-20.", "G98 G83 Z-15.584 R2. Q1.5 F80.\nX-20.01"), g = C.parseNC(t2), o = Object.fromEntries(C.OPS.map((q) => [q.id, q.def])), v = C.verify(R.p, { thick: 12 }, R.pl.info, g, C.ncTools(g, C.TOOLS()), null, o); ok("孔偏 0.01 mm 要抓出", v.rows[1].lv === "err", v.rows[1]); }
// 參數亂數測試：任何合理圖面都不可產生錯誤程式
let seed = 7; const rnd = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (b - a) * seed / 2147483647; };
for (let i = 0; i < 60; i++) { const w = rnd(40, 400), h = rnd(40, 300), x0 = rnd(-500, 500), y0 = rnd(-500, 500), D = rnd(8, 30), dd = Math.round(rnd(3, 12) * 10) / 10, th = rnd(8, 40); let s = rect(x0, y0, w, h), k = 0; for (let j = 0; j < 4; j++) { const x = x0 + w * (0.25 + 0.5 * (j % 2)), y = y0 + h * (0.25 + 0.5 * (j >> 1)); s += circ(x, y, dd / 2); if (j % 2 && D > Math.max(dd + 1, 6.5) && D / 2 < Math.min(w, h) / 4) { s += circ(x, y, D / 2); k++; } }
  const Q = go(DXF(s), (o, t) => { t.push(drill(dd, 40)); t[1].dia = 2; o.center.depth = 0.5; o.counterbore.depth = th / 3; }, { thick: th, origin: ["topRight", "bottomLeft", "center", "asis"][i % 4] }); ok(`亂數圖面 ${i}`, !Q.err.length && Q.v.rows.length === 4 && Q.v.rows.filter((q) => q.ncd).length === k && Q.v.rows.every((q) => q.pos < 0.00072), [w, h, dd, D, th, Q.err.slice(0, 2)]); }
console.log(`${n - bad}／${n} 項通過`); process.exit(bad ? 1 : 0);
