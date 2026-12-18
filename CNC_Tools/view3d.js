"use strict";
/* 3D 素材監督：以高度圖即時繪製切削中的工件（WebGL2，無外部函式庫） */
function View3D(cv) {
  const gl = cv.getContext("webgl2", { antialias: true, preserveDrawingBuffer: false }); if (!gl) return null;
  const prog = (v, f) => { const p = gl.createProgram(); [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].forEach(([t, s]) => { const o = gl.createShader(t); gl.shaderSource(o, "#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;" + s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); gl.attachShader(p, o); }); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); } return { p, u }; };
  // 每格畫一個頂面與兩道牆；牆的法向由附近格點在同一高度的有無材料求得，圓孔壁因此平順
  const P1 = prog(`uniform mat4 M;uniform sampler2D H;uniform ivec2 N;uniform int s;uniform float c,zb;uniform vec2 O;flat out int k;out vec3 w;
   float h(ivec2 q){q=q*s+s/2;if(q.x<0||q.y<0||q.x>=N.x||q.y>=N.y)return zb;return texelFetch(H,q,0).r;}
   void main(){int W=(N.x+s-1)/s+1,id=gl_VertexID/18,v=gl_VertexID%18,f=v/6;ivec2 q=ivec2(id%W-1,id/W-1);int a=int[6](0,1,2,2,1,3)[v%6];float u=float(a&1),t=float(a>>1),h0=h(q),e=1e-4;vec3 p;k=f;bool ok;
   if(f==0){ok=h0>zb+e;p=vec3(vec2(q)+vec2(u,t),h0);}else if(f==1){float g=h(q+ivec2(1,0));ok=abs(g-h0)>e;p=vec3(float(q.x+1),float(q.y)+u,mix(min(g,h0),max(g,h0),t));}else{float g=h(q+ivec2(0,1));ok=abs(g-h0)>e;p=vec3(float(q.x)+u,float(q.y+1),mix(min(g,h0),max(g,h0),t));}
   w=vec3(min(p.xy*float(s),vec2(N))*c+O,p.z);gl_Position=ok?M*vec4(w,1.):vec4(2.,2.,2.,1.);}`,
  `uniform sampler2D H;uniform ivec2 N;uniform int s;uniform float c,zb,zt;uniform vec2 O;flat in int k;in vec3 w;out vec4 o;
   float h(ivec2 q){if(q.x<0||q.y<0||q.x>=N.x||q.y>=N.y)return zb;return texelFetch(H,q,0).r;}
   void main(){vec2 g=(w.xy-O)/c;vec3 n=vec3(0,0,1),b;
   if(k==0){ivec2 q=clamp(ivec2(floor(g)),ivec2(0),N-1);float z=h(q),x1=h(q+ivec2(1,0))-z,x0=z-h(q-ivec2(1,0)),y1=h(q+ivec2(0,1))-z,y0=z-h(q-ivec2(0,1)),L=c*1.6;vec2 d=vec2(abs(x1)<L?(abs(x0)<L?(x1+x0)*.5:x1):abs(x0)<L?x0:0.,abs(y1)<L?(abs(y0)<L?(y1+y0)*.5:y1):abs(y0)<L?y0:0.);n=normalize(vec3(-d/c,1.));b=w.z>.005?vec3(.50,.57,.62):w.z>-.005?vec3(.76,.80,.84):vec3(.88,.73,.60);}
   else{vec2 d=vec2(0);ivec2 q=ivec2(floor(g+.5));for(int j=-4;j<4;j++)for(int i=-4;i<4;i++){vec2 r=vec2(float(i)+.5,float(j)+.5);if(dot(r,r)<16.&&h(q+ivec2(i,j)*s)>w.z-1e-4)d-=r;}n=vec3(length(d)>1e-3?normalize(d):(k==1?vec2(1,0):vec2(0,1)),0.);b=vec3(.72,.60,.49);}
   float l=.42+.46*max(0.,dot(n,normalize(vec3(-.35,-.55,.85))))+.22*max(0.,dot(n,normalize(vec3(.8,.25,.35))));o=vec4(b*l*1.08,1.);}`);
  const P2 = prog(`uniform mat4 M;uniform vec3 T;in vec3 a;void main(){gl_Position=M*vec4(a+T,1.);}`, `uniform vec4 C;out vec4 o;void main(){o=C;}`);
  const tex = gl.createTexture(), vb = gl.createBuffer(), v0 = gl.createVertexArray(), v1 = gl.createVertexArray(), loc = gl.getAttribLocation(P2.p, "a"), cam = { a: -0.62, e: 0.82, d: 0, x: 0, y: 0 };
  gl.bindVertexArray(v1); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  let S = null, size = "", path = null, busy = 0;
  const norm = (v) => { const l = Math.hypot(...v); return v.map((q) => q / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const basis = () => { const ce = Math.cos(cam.e), z = [Math.sin(cam.a) * ce, -Math.cos(cam.a) * ce, Math.sin(cam.e)], x = norm(cross([0, 0, 1], z)); return { x, y: cross(z, x), z }; };
  function matrix(W, H) {
    const D = Math.hypot(S.x1 - S.x0, S.y1 - S.y0, S.zt - S.zb), fv = 1 / Math.tan(0.28), asp = W / H; if (!cam.d) cam.d = D * 0.56 * fv * Math.max(1, 1 / asp) * 1.02;
    const b = basis(), t = [(S.x0 + S.x1) / 2 + cam.x, (S.y0 + S.y1) / 2 + cam.y, (S.zt + S.zb) / 2], e = t.map((v, i) => v + b.z[i] * cam.d), n = Math.max(cam.d - D * 3, cam.d * 0.02), f = cam.d + D * 4;
    const V = [b.x[0], b.y[0], b.z[0], 0, b.x[1], b.y[1], b.z[1], 0, b.x[2], b.y[2], b.z[2], 0, -dot(b.x, e), -dot(b.y, e), -dot(b.z, e), 1], Q = [fv / asp, 0, 0, 0, 0, fv, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0], R = [];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) R.push(Q[r] * V[c * 4] + Q[4 + r] * V[c * 4 + 1] + Q[8 + r] * V[c * 4 + 2] + Q[12 + r] * V[c * 4 + 3]); return R;
  }
  const shape = (arr, mode, col, T) => { gl.bufferData(gl.ARRAY_BUFFER, arr instanceof Float32Array ? arr : new Float32Array(arr), gl.DYNAMIC_DRAW); gl.uniform4fv(P2.u.C, col); gl.uniform3fv(P2.u.T, T || [0, 0, 0]); gl.drawArrays(mode, 0, arr.length / 3); };
  const api = {
    cam, set(sim) { if (sim !== S) size = ""; S = sim; api.dirty = true; }, setPath(p) { path = p; }, fit() { cam.d = 0; cam.x = cam.y = 0; cam.a = -0.62; cam.e = 0.82; }, dirty: true, showPath: false,
    draw(tool, pos, fast) {
      const W = cv.width, H = cv.height; gl.viewport(0, 0, W, H); gl.clearColor(0.059, 0.09, 0.102, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); if (!S || !W || !H) return;
      gl.enable(gl.DEPTH_TEST); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      if (api.dirty) { const k = S.nx + "x" + S.ny; gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); if (k !== size) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, S.nx, S.ny, 0, gl.RED, gl.FLOAT, S.H); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); size = k; } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, S.nx, S.ny, gl.RED, gl.FLOAT, S.H); api.dirty = false; }
      const M = matrix(W, H), s = Math.max(1, Math.ceil(Math.sqrt(S.nx * S.ny / (fast ? 130000 : 520000)))), nw = Math.ceil(S.nx / s) + 1, nh = Math.ceil(S.ny / s) + 1;
      gl.useProgram(P1.p); gl.bindVertexArray(v0); gl.uniformMatrix4fv(P1.u.M, false, M); gl.uniform1i(P1.u.H, 0); gl.uniform2i(P1.u.N, S.nx, S.ny); gl.uniform1i(P1.u.s, s); gl.uniform1f(P1.u.c, S.c); gl.uniform1f(P1.u.zb, S.zb); gl.uniform2f(P1.u.O, S.x0, S.y0); gl.drawArrays(gl.TRIANGLES, 0, 18 * nw * nh);
      gl.useProgram(P2.p); gl.bindVertexArray(v1); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.uniformMatrix4fv(P2.u.M, false, M);
      const L = Math.max(S.x1 - S.x0, S.y1 - S.y0) * 0.22; shape([0, 0, 0, L, 0, 0], gl.LINES, [1, 0.42, 0.36, 1]); shape([0, 0, 0, 0, L, 0], gl.LINES, [0.52, 0.85, 0.42, 1]); shape([0, 0, 0, 0, 0, L], gl.LINES, [0.45, 0.62, 1, 1]);
      if (api.showPath && path) { shape(path.rapid, gl.LINES, [0.72, 0.64, 0.33, 1]); shape(path.feed, gl.LINES, [0.37, 0.75, 0.88, 1]); }
      if (tool && tool.dia > 0 && pos[2] < CORE.HOME - 1) {
        const r = tool.dia / 2, k = CORE.tipLen(tool), h = Math.max(k + 6, Math.min(40, 14 + r)), A = [];
        for (let i = 0; i < 40; i++) { const a = i / 40 * 2 * Math.PI, b = (i + 1) / 40 * 2 * Math.PI, p = (R, g, z) => [R * Math.cos(g), R * Math.sin(g), z]; for (const [q, y, t, z] of [[0, 0, r, k], [r, k, r, h], [r, h, 0, h]]) A.push(...p(q, a, y), ...p(q, b, y), ...p(t, a, z), ...p(t, a, z), ...p(q, b, y), ...p(t, b, z)); }
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); shape(A, gl.TRIANGLES, [0.94, 0.5, 0.28, 0.24], pos); gl.depthMask(true); gl.disable(gl.BLEND);
        const C = []; for (const z of [k, h]) for (let i = 0; i < 40; i++) for (const j of [i, i + 1]) C.push(r * Math.cos(j / 40 * 2 * Math.PI), r * Math.sin(j / 40 * 2 * Math.PI), z); shape(C, gl.LINES, [0.94, 0.5, 0.28, 1], pos);
      }
    },
  };
  let d = null; const moved = () => { busy = 1; api.onmove && api.onmove(true); clearTimeout(api.tm); api.tm = setTimeout(() => { busy = 0; api.onmove && api.onmove(false); }, 160); };
  const pts = new Map(); let pinch = 0;
  cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); d = { pan: e.button > 0 || e.shiftKey }; pinch = 0; });
  cv.addEventListener("pointermove", (e) => {
    const o = pts.get(e.pointerId); if (!o || !S) return; const x = e.clientX - o[0], y = e.clientY - o[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size > 1) { const [a, b] = [...pts.values()], l = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) cam.d *= pinch / l; pinch = l; }
    else if (d.pan) { const b = basis(), k = cam.d * 0.575 / cv.clientHeight, f = Math.max(0.25, Math.sin(cam.e)); const px = b.x[0] * x * k + Math.sin(cam.a) * y * k / f, py = b.x[1] * x * k - Math.cos(cam.a) * y * k / f; cam.x -= px; cam.y -= py; }
    else { cam.a -= x * 0.008; cam.e = Math.max(0.08, Math.min(1.55, cam.e + y * 0.008)); } moved();
  });
  for (const n of ["pointerup", "pointercancel"]) cv.addEventListener(n, (e) => { pts.delete(e.pointerId); pinch = 0; });
  cv.addEventListener("contextmenu", (e) => e.preventDefault());
  cv.addEventListener("wheel", (e) => { e.preventDefault(); if (!S) return; const D = Math.hypot(S.x1 - S.x0, S.y1 - S.y0); cam.d = Math.max(D * 0.15, Math.min(D * 12, cam.d * Math.exp(e.deltaY * 0.0012))); moved(); }, { passive: false });
  return api;
}
