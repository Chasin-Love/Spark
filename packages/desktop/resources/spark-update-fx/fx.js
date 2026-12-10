/*
 * Spark update animation (cut7, the approved motion), rendered in code.
 * Local files only: no network, no AI, no sign-in. Driven by real events from the main process:
 *   init {capture, current, latest, total}, progress {done,total}, verified, error {message}
 * Sends back: install | later | restart | close.
 * Layout of the virtual stage is 1200x720 (the approved cut7 frame), centre of the effect (600,504).
 */
(function () {
  "use strict";
  var W = 1200, H = 720, CX = 600, CY = 504, NCH = 40;
  var T_POP = 0.8, T_CLICK = 2.2, T_TEAR = 2.3, T_OUT = 6.0, T_OUTFULL = 10.0, T_ART = 8.8, T_DL0 = 9.5;
  var IMPLODE_LEN = 3.5, RAMP = 8.0; // seconds the progress ring needs at the very least (as in cut7: 9.5 to 17.5)
  var KANJI = "符札印封咒陣法術結界聖光氣道玄天地人火水木金土";
  var EZ = function (x) { return x * x * (3 - 2 * x); };
  var cl = function (x, a, b) { a = a === undefined ? 0 : a; b = b === undefined ? 1 : b; return Math.max(a, Math.min(b, x)); };
  var q = new URLSearchParams(location.search);
  var TEST = q.get("test") === "1";

  var glc = document.getElementById("gl"), hud = document.getElementById("hud");
  var hx = hud.getContext("2d");
  var gl = glc.getContext("webgl2", { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: TEST });
  var bridge = window.sparkFx || null;

  // ---------- state ----------
  var S = {
    phase: "wait", // wait | toast | main | implode | black | error
    t0Toast: 0, tClick: 0, Tc: 0, toastT: 0,
    realDone: 0, realTotal: 0, verified: false, dispP: 0, completeAt: -1, stage: "download",
    errMsg: "", tStart: [], implT: 0, current: "", latest: "", frozenTc: 0, rippleAt: -1, errAt: -1
  };
  for (var i = 0; i < NCH; i++) S.tStart.push(null);

  // ---------- 2D sources ----------
  var capCanvas = document.createElement("canvas"); capCanvas.width = W; capCanvas.height = H;
  var capCtx = capCanvas.getContext("2d");
  var chipCanvas = document.createElement("canvas"); chipCanvas.width = W; chipCanvas.height = H;
  var chipCtx = chipCanvas.getContext("2d");
  var capImg = null;

  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

  function drawToast(c, sc, glow, alpha) {
    var w = 380 * sc, h = 96 * sc, x = CX - w / 2, y = CY - h / 2;
    c.save(); c.globalAlpha = alpha;
    if (glow > 0) { c.shadowColor = "rgba(80,220,255," + (0.8 * glow) + ")"; c.shadowBlur = 30; rr(c, x, y, w, h, 16 * sc); c.fillStyle = "rgba(8,26,38,0.96)"; c.fill(); c.shadowBlur = 0; }
    rr(c, x, y, w, h, 16 * sc); c.fillStyle = "rgba(8,26,38,0.96)"; c.fill();
    c.lineWidth = Math.max(1, 2 * sc); c.strokeStyle = "rgb(255,200,90)"; c.stroke();
    rr(c, x + 4, y + 4, w - 8, h - 8, 13 * sc); c.lineWidth = 1; c.strokeStyle = "rgba(80,224,255,0.8)"; c.stroke();
    var cx = x + 48 * sc, cy = y + h / 2, k, j, a;
    for (k = 0; k < 2; k++) for (j = 0; j < 6; j++) {
      a = j / 6 * Math.PI * 2 + k * Math.PI / 6 + 0.3;
      c.beginPath(); c.arc(cx + Math.cos(a) * 22 * sc, cy + Math.sin(a) * 22 * sc, 8 * sc, 0, 7);
      c.fillStyle = k ? "rgba(255,190,70,0.8)" : "rgba(80,224,255,0.8)"; c.fill();
    }
    c.beginPath(); c.arc(cx, cy, 6 * sc, 0, 7); c.fillStyle = "rgb(255,250,225)"; c.fill();
    c.fillStyle = "rgb(240,252,255)"; c.font = "bold " + Math.round(20 * sc) + "px 'Segoe UI','DejaVu Sans',sans-serif"; c.textBaseline = "top";
    c.fillText("Spark update ready", x + 96 * sc, y + 14 * sc);
    c.fillStyle = "rgb(150,200,215)"; c.font = Math.round(15 * sc) + "px 'Segoe UI','DejaVu Sans',sans-serif";
    c.fillText("Version " + (S.latest || "") + " - tap to install", x + 96 * sc, y + 46 * sc);
    c.restore();
  }
  function drawSource(withToast, toastT) {
    capCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (capImg) capCtx.drawImage(capImg, 0, 0, W, H); else { capCtx.fillStyle = "#16181e"; capCtx.fillRect(0, 0, W, H); }
    if (withToast) {
      var sc = 0.8 + 0.2 * EZ(cl((toastT) / 0.4)), al = cl(toastT / 0.3);
      drawToast(capCtx, sc, 0.3 * (0.5 + 0.5 * Math.sin((toastT + T_POP) * 5)) * al, al);
    }
  }

  // ---------- chips ----------
  function drawChips(tc, doneAt) {
    var c = chipCtx; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, H);
    if (tc < T_DL0 - 1.5) return;
    var rot = 0.09 * (tc - T_DL0), k;
    c.textAlign = "center"; c.textBaseline = "middle"; c.font = "30px 'Noto Serif SC','Yu Mincho','Microsoft YaHei','SimSun',serif";
    for (var pass = 0; pass < 2; pass++) {
      for (k = 0; k < NCH; k++) {
        var tb = S.tStart[k]; if (tb === null || tc < tb) continue;
        var slot = k / NCH * Math.PI * 2 + rot, e = EZ(cl((tc - tb) / 1.5));
        var r = 900 + (470 - 900) * e, an = slot + (1 - e) * 1.6;
        var x = CX + Math.cos(an) * r, y = CY + Math.sin(an) * r * 0.47;
        if (!(x > -40 && x < W + 40 && y > -40 && y < H + 40)) continue;
        var g = 0.5 + 0.5 * e;
        c.save();
        if (pass === 0) { c.shadowColor = "rgba(90,255,150," + g + ")"; c.shadowBlur = 14; }
        c.fillStyle = "rgba(90,255,150," + g + ")"; c.fillText(KANJI[k % KANJI.length], x, y);
        c.beginPath(); c.arc(x, y, 24, 0, 7); c.lineWidth = 2; c.strokeStyle = "rgba(90,255,150," + (g * 0.7) + ")"; c.stroke();
        c.restore();
      }
    }
    if (doneAt >= 0 && tc >= doneAt && tc < doneAt + 1.1) {
      var u = (tc - doneAt) / 1.1, rad = 470 + u * 420;
      c.beginPath(); c.ellipse(CX, CY, rad, rad * 0.47, 0, 0, 7); c.lineWidth = 6; c.strokeStyle = "rgba(120,255,170," + (0.86 * (1 - u)) + ")"; c.stroke();
    }
  }

  // ---------- HUD (text, ripple) ----------
  function spaced(s) { return s.split("").join(" "); }
  function drawHud(alpha, lab, title, sub, lcol) {
    var cw = hud.width, ch = hud.height, s = Math.min(cw / W, ch / H);
    hx.setTransform(1, 0, 0, 1, 0, 0); hx.clearRect(0, 0, cw, ch);
    if (alpha <= 0.01) return;
    hx.setTransform(s, 0, 0, s, 0, 0); hx.globalAlpha = alpha; hx.textBaseline = "alphabetic";
    hx.font = "14px 'Segoe UI','DejaVu Sans',sans-serif"; hx.fillStyle = lcol || "rgb(80,224,255)"; hx.fillText(spaced(lab), 72, 96);
    hx.font = "bold 46px 'Segoe UI','DejaVu Sans',sans-serif"; hx.fillStyle = "rgb(234,252,255)"; hx.fillText(title, 72, 146);
    hx.font = "17px 'Segoe UI','DejaVu Sans',sans-serif"; hx.fillStyle = "rgb(150,190,205)"; hx.fillText(sub, 72, 184);
    hx.globalAlpha = 1;
  }
  function drawRipple(tn) {
    var u = tn / 0.5; if (u < 0 || u > 1) return;
    var cw = hud.width, ch = hud.height, s = Math.min(cw / W, ch / H);
    hx.setTransform(cw / W, 0, 0, ch / H, 0, 0);
    for (var k = 0; k < 2; k++) { var r = 30 + u * 120 + k * 30; hx.beginPath(); hx.arc(CX, CY, r, 0, 7); hx.lineWidth = 3; hx.strokeStyle = "rgba(120,235,255," + (0.86 * (1 - u)) + ")"; hx.stroke(); }
  }

  // ---------- WebGL ----------
  var VS = "#version 300 es\nin vec2 p;out vec2 uv;void main(){uv=p*0.5+0.5;uv.y=1.0-uv.y;gl_Position=vec4(p,0.,1.);}";
  var VSF = "#version 300 es\nin vec2 p;out vec2 uv;void main(){uv=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}";
  var COMMON = "#version 300 es\nprecision highp float;in vec2 uv;out vec4 o;\n" +
    "const vec2 SZ=vec2(1200.,720.);const vec2 C=vec2(600.,504.);\n" +
    "vec3 samp(sampler2D a,vec2 s){vec2 t=1.0-abs(mod(s/(SZ-1.0),2.0)-1.0);return texture(a,(t*(SZ-1.0)+0.5)/SZ).rgb;}\n" +
    "vec3 warp(sampler2D a,vec2 P0,float u,float Rt,float Rext,float Om,float Pk,float spin,bool fade){\n" +
    " vec2 d=P0-C;float RR=length(d)+1e-3;float TH=atan(d.y,d.x);float L=1.2;\n" +
    " float v=clamp(u*(1.0+L)-L*RR/Rext,0.,1.);float ev=v*v*(3.-2.*v);float w=1./(1.+pow(RR/Rt,1.6));\n" +
    " float phi0=Om*pow(ev,1.2)*w+spin*w*w;float P=Pk*ev*w;vec3 acc=vec3(0.);\n" +
    " for(int k=0;k<4;k++){float off=((float(k)/3.)-.5)*0.18*ev;float phi=phi0+off;float rs=RR*(1.+P);\n" +
    "  vec2 s=C+rs*vec2(cos(TH+phi),sin(TH+phi));acc+=samp(a,s);}\n" +
    " vec3 outc=acc/4.;if(fade){outc*=(1.-0.4*ev*w)*(1.-0.35*ev*(1.-w));}return outc;}\n";
  var FS1 = COMMON +
    "uniform sampler2D src,bg,art;uniform float uArt,uMode,uT,uU,uRt,uOm,uPk,uSpin,uRo,uProg,uTau,uFE;\n" +
    "void main(){vec2 P0=uv*SZ;vec3 base;\n" +
    " if(uMode>0.5){base=texture(bg,uv).rgb;vec4 A=texture(art,uv);if(uArt>0.5)base=A.rgb+base*(1.-A.a);o=vec4(base,1.);return;}\n" +
    " vec3 inw=warp(src,P0,uU,uRt,620.,uOm,uPk,uSpin,true);\n" +
    " if(uT<6.0){o=vec4(inw,1.);return;}\n" +
    " vec2 d=P0-C;float RR=length(d)+1e-3;float TH=atan(d.y,d.x);float t=uT;\n" +
    " float r=RR*(1.+0.35*(1.-uProg)*sin(3.*TH-4.*t));float th=TH+(1.2*(1.-uProg))*sin(2.*TH+2.2*t)-0.9*log(RR/40.+1.)*(1.-0.5*uProg);\n" +
    " float spin=-(2.*uTau+0.3*uTau*uTau);float ph=5.*th+r/42.-3.*t+spin;\n" +
    " float a1=pow(clamp(sin(ph),0.,1.),3.);float a2=pow(clamp(sin(ph+3.14159+0.7),0.,1.),4.);float g=0.45+0.8*exp(-RR/450.);\n" +
    " vec3 col=vec3(3.,20.,32.)+a1*vec3(40.,200.,255.)*g*0.75+a2*vec3(255.,196.,80.)*g*0.65;\n" +
    " float m=1.-clamp((RR-(uRo-60.))/60.,0.,1.);m=m*m*(3.-2.*m);\n" +
    " float ring=exp(-pow((RR-uRo)/9.,2.))*clamp(1.-uTau/8.,0.,1.);col+=ring*vec3(255.,236.,170.)*0.7;col/=255.;\n" +
    " vec3 U=texture(bg,uv).rgb*(1.-uFE)+col*uFE;\n" +
    " if(uArt>0.5){vec4 A=texture(art,uv);U=A.rgb+U*(1.-A.a);}\n" +
    " vec3 comp=(uT<10.2)?(inw*(1.-m)+U*m):U;o=vec4(comp,1.);}";
  var FS2 = "#version 300 es\nprecision highp float;in vec2 uv;out vec4 o;uniform sampler2D a,chips;\n" +
    "void main(){vec3 c=texture(a,uv).rgb;vec4 h=texture(chips,uv);o=vec4(h.rgb+c*(1.-h.a),1.);}";
  var FS3 = COMMON + "uniform sampler2D a;uniform float uMode,uU,uFade;\n" +
    "void main(){vec2 P0=uv*SZ;if(uMode<0.5){o=vec4(texture(a,uv).rgb,1.);return;}\n" +
    " float u=uU;vec3 c=warp(a,P0,u,420.+900.*(u*u*(3.-2.*u)),1300.,11.,2.6+14.*smoothstep(0.,1.,clamp((u-.65)/.35,0.,1.)),9.*pow(u,2.2),true);\n" +
    " o=vec4(c*uFade,1.);}";

  function sh(t, s) { var x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; }
  function prog(fs, vs) { var p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs || VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(p, 0, "p"); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }
  var P1, P2, P3, U1 = {}, U2 = {}, U3 = {}, buf, texSrc, texBg, texArt, texChip, fbo = [], ftex = [];
  function uni(p, names) { var r = {}; names.forEach(function (n) { r[n] = gl.getUniformLocation(p, n); }); return r; }
  function mkTex(filter) { var t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; }
  function initGL() {
    P1 = prog(FS1, VSF); P2 = prog(FS2, VSF); P3 = prog(FS3, VS);
    U1 = uni(P1, ["src", "bg", "art", "uArt", "uMode", "uT", "uU", "uRt", "uOm", "uPk", "uSpin", "uRo", "uProg", "uTau", "uFE"]);
    U2 = uni(P2, ["a", "chips"]); U3 = uni(P3, ["a", "uMode", "uU", "uFade"]);
    buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    texSrc = mkTex(); texBg = mkTex(); texArt = mkTex(); texChip = mkTex();
    for (var i = 0; i < 2; i++) { var t = mkTex(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); var f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); ftex.push(t); fbo.push(f); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // a clear 1x1 for art before the first video frame
    gl.bindTexture(gl.TEXTURE_2D, texArt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  }
  function upload(tex, src, premul) {
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!premul);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }
  function bind(unit, tex, loc) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc, unit); }

  var bgImg = new Image(); var bgReady = false; bgImg.onload = function () { bgReady = true; if (gl) upload(texBg, bgImg, false); }; bgImg.src = "bg.jpg";

  // ---------- art video ----------
  var vB = document.getElementById("vBuild"), vH = document.getElementById("vHold"), vI = document.getElementById("vImpl");
  var artEl = null; // the element whose frame is shown
  function artFor(phase, Tc, implT) {
    if (phase === "implode") { artEl = vI; return vI; }
    if (Tc < T_ART) { artEl = null; return null; }
    if (Tc < T_ART + 6.2) { artEl = vB; return vB; }
    artEl = vH; return vH;
  }

  // ---------- audio ----------
  var AC = null, buffers = {}, nodes = {};
  function loadAudio(name, file) {
    return new Promise(function (res) {
      var x = new XMLHttpRequest(); x.open("GET", file); x.responseType = "arraybuffer";
      x.onload = function () { AC.decodeAudioData(x.response, function (b) { buffers[name] = b; res(); }, function () { res(); }); };
      x.onerror = function () { res(); }; x.send();
    });
  }
  function initAudio() {
    try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; return Promise.resolve(); }
    return Promise.all([loadAudio("pop", "sfx-pop.ogg"), loadAudio("a", "sfx-a.ogg"), loadAudio("loop", "sfx-loop.ogg"), loadAudio("done", "sfx-done.ogg"), loadAudio("impl", "sfx-implode.ogg")]);
  }
  function play(name, when, offset, loop) {
    if (!AC || !buffers[name]) return null;
    var s = AC.createBufferSource(), g = AC.createGain(); s.buffer = buffers[name]; s.loop = !!loop; s.connect(g); g.connect(AC.destination);
    s.start(when || AC.currentTime, offset || 0); return { s: s, g: g };
  }
  function fadeStop(n, sec) { if (!n) return; try { n.g.gain.setTargetAtTime(0, AC.currentTime, sec / 3); n.s.stop(AC.currentTime + sec + 0.1); } catch (e) { /* already stopped */ } }

  // ---------- flow ----------
  function send(type, payload) { if (bridge && bridge.send) bridge.send(type, payload || {}); }
  var el = function (id) { return document.getElementById(id); };
  var bInstall = el("bInstall"), bLater = el("bLater"), bRestart = el("bRestart"), bClose = el("bClose");
  function show(b, on, x, y) { b.style.display = on ? "block" : "none"; if (on) { b.style.left = x + "px"; b.style.top = y + "px"; } }
  function layoutButtons() {
    var cw = window.innerWidth, ch = window.innerHeight, sx = cw / W, sy = ch / H;
    if (S.phase === "toast") { show(bInstall, true, CX * sx - 150, (CY + 60) * sy); show(bLater, true, CX * sx + 20, (CY + 66) * sy); } else { show(bInstall, false); show(bLater, false); }
    if (S.phase === "main" && S.stage === "complete") { show(bRestart, true, 72 * Math.min(sx, sy), 210 * Math.min(sx, sy)); show(bClose, true, 72 * Math.min(sx, sy) + 230, 216 * Math.min(sx, sy)); } else { show(bRestart, false); show(bClose, S.phase === "error", 72 * Math.min(sx, sy), 210 * Math.min(sx, sy)); }
  }
  function now() { return performance.now() / 1000; }

  function onInit(info) {
    S.current = info.current || ""; S.latest = info.latest || ""; S.realTotal = info.total || 0;
    var done = function () { startToast(); };
    if (info.capture) { capImg = new Image(); capImg.onload = done; capImg.onerror = done; capImg.src = info.capture; } else done();
  }
  var audioReady = null, popNode = null;
  function startToast() {
    audioReady = initAudio();
    S.phase = "toast"; S.t0Toast = now();
    audioReady.then(function () { if (S.phase === "toast") popNode = play("pop"); });
    send("shown");
  }
  function doInstall() {
    if (S.phase !== "toast") return;
    S.phase = "main"; S.tClick = now(); S.rippleAt = S.tClick;
    drawSource(true, now() - S.t0Toast); // freeze: window plus the fully shown card
    upload(texSrc, capCanvas, false);
    if (AC) { if (AC.state === "suspended") AC.resume(); fadeStop(popNode, 0.05); nodes.a = play("a"); nodes.loop = play("loop", AC.currentTime + (12.0 - 2.2), 0, true); }
    send("install");
  }
  function doRestart() {
    if (S.phase !== "main" || S.stage !== "complete") return;
    S.frozenTc = S.Tc; S.phase = "implode"; S.implStart = now(); S.implT = 0;
    if (AC) { fadeStop(nodes.loop, 0.15); nodes.impl = play("impl"); }
    vI.currentTime = 0; try { vI.play(); } catch (e) { /* ignore */ }
    send("restart");
  }
  function doLater() { send("later"); }
  bInstall.onclick = doInstall; bLater.onclick = doLater; bRestart.onclick = doRestart; bClose.onclick = function () { send("close"); };
  window.addEventListener("keydown", function (e) { if (e.key === "Escape" && (S.phase === "toast" || S.phase === "error" || (S.phase === "main" && S.stage === "complete"))) send(S.phase === "toast" ? "later" : "close"); });

  function onEvent(ev) {
    if (ev.type === "progress") { S.realDone = ev.done; if (ev.total) S.realTotal = ev.total; }
    else if (ev.type === "verified") { S.verified = true; if (!S.realTotal) S.realTotal = 1; S.realDone = S.realTotal; }
    else if (ev.type === "error") { S.errMsg = ev.message || "The update download failed."; S.phase = "error"; S.errAt = now(); if (AC) { fadeStop(nodes.loop, 0.3); } }
  }

  // ---------- frame ----------
  function setSize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2), cw = Math.max(2, Math.round(window.innerWidth * dpr)), ch = Math.max(2, Math.round(window.innerHeight * dpr));
    if (glc.width !== cw || glc.height !== ch) { glc.width = cw; glc.height = ch; }
    if (hud.width !== cw || hud.height !== ch) { hud.width = cw; hud.height = ch; }
  }
  var lastNow = 0;
  function step(dt) {
    if (S.phase === "main" || S.phase === "error") {
      if (S.phase === "main") S.Tc = T_CLICK + (now() - S.tClick);
      if (S.Tc >= T_DL0 && S.stage === "download") {
        var real = S.realTotal > 0 ? cl(S.realDone / S.realTotal) : 0;
        S.dispP = Math.min(real, S.dispP + dt / RAMP);
      }
    }
    if (S.stage === "download" && S.dispP >= 0.9999 && S.Tc >= T_DL0) { S.stage = S.verified ? "complete" : "verify"; if (S.stage === "complete") onComplete(); }
    if (S.stage === "verify" && S.verified) { S.stage = "complete"; onComplete(); }
  }
  function onComplete() {
    S.completeAt = S.Tc; send("complete");
    if (AC) { fadeStop(nodes.loop, 0.2); nodes.done = play("done"); }
  }
  function chipStarts() {
    if (S.Tc < T_DL0 - 1.5) return;
    for (var k = 0; k < NCH; k++) if (S.tStart[k] === null && (S.dispP * NCH >= k - 6 || k < 7)) S.tStart[k] = S.Tc;
  }

  function render(state) {
    // state: {phase, Tc, implT, dispP, stage, completeAt, toastT}
    var ph = state.phase; setSize();
    gl.viewport(0, 0, W, H);
    var Tc = state.Tc, u, mode = 0;
    var ev = artFor(ph === "error" ? "main" : ph, Tc, state.implT);
    var haveArt = false;
    if (ev && ev.readyState >= 2 && ev.videoWidth > 0) { upload(texArt, ev, true); haveArt = true; }
    if (ph === "toast" || ph === "wait") { drawSource(true, state.toastT); upload(texSrc, capCanvas, false); }
    // pass 1
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[0]); gl.useProgram(P1);
    bind(0, texSrc, U1.src); bind(1, texBg, U1.bg); bind(2, texArt, U1.art);
    u = cl((Tc - T_TEAR) / 5.2);
    var tau = Tc - T_OUT, fE = 1 - EZ(cl((Tc - 11.5) / 3.0)), prog1 = EZ(cl((Tc - T_OUT) / 6.0)), Ro = 30 + 1700 * EZ(cl((Tc - T_OUT) / 4.2));
    mode = ph === "implode" ? 1 : 0;
    gl.uniform1f(U1.uMode, mode); gl.uniform1f(U1.uArt, haveArt ? 1 : 0); gl.uniform1f(U1.uT, ph === "toast" || ph === "wait" ? 0 : Tc);
    gl.uniform1f(U1.uU, ph === "toast" || ph === "wait" ? 0 : u);
    gl.uniform1f(U1.uRt, 40 + 540 * EZ(u)); gl.uniform1f(U1.uOm, 18); gl.uniform1f(U1.uPk, 2.4); gl.uniform1f(U1.uSpin, 18 * Math.pow(u, 2.0));
    gl.uniform1f(U1.uRo, Ro); gl.uniform1f(U1.uProg, prog1); gl.uniform1f(U1.uTau, tau); gl.uniform1f(U1.uFE, fE);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // chips
    var showChips = ph === "main" || ph === "implode" || ph === "error";
    drawChips(ph === "implode" ? state.frozenTc : Tc, state.completeAt);
    if (!showChips) chipCtx.clearRect(0, 0, W, H);
    upload(texChip, chipCanvas, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[1]); gl.useProgram(P2); bind(0, ftex[0], U2.a); bind(1, texChip, U2.chips); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // pass 3 to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, glc.width, glc.height); gl.useProgram(P3); bind(0, ftex[1], U3.a);
    var iu = cl(state.implT / IMPLODE_LEN), fadeOut = 1;
    if (ph === "implode") fadeOut = 1 - EZ(cl((iu - 0.88) / 0.12));
    if (ph === "black") fadeOut = 0;
    gl.uniform1f(U3.uMode, ph === "implode" || ph === "black" ? 1 : 0); gl.uniform1f(U3.uU, iu); gl.uniform1f(U3.uFade, fadeOut);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // hud
    var s = state;
    if (ph === "main" || ph === "error") {
      var al = EZ(cl((Tc - 9.8) / 0.6)), mb;
      if (ph === "error") { drawHud(1, "UPDATE FAILED", "Not installed", s.errMsg || "", "rgb(255,150,120)"); }
      else if (s.stage === "download") { var p = Math.floor(100 * s.dispP), mbDone = (S.realTotal * s.dispP) / 1048576, mbTot = S.realTotal / 1048576; drawHud(al, "DOWNLOADING", p + "%", "Spark " + S.latest + "  -  " + Math.round(mbDone) + " of " + Math.round(mbTot) + " MB"); }
      else if (s.stage === "verify") drawHud(1, "VERIFYING", "Checking file", "Comparing the download with its sha256 checksum");
      else drawHud(1, "UPDATE COMPLETE", "Restart to finish", "Spark " + S.latest + " is ready - Restart opens the installer folder", "rgb(255,214,120)");
    } else drawHud(0, "", "", "", null);
    if (state.rippleT !== undefined) drawRipple(state.rippleT);
  }
  window.__sparkFxRender = render; window.__sparkFxState = S;

  function loop() {
    var t = now(), dt = Math.min(0.5, t - lastNow); lastNow = t;
    if (S.phase !== "wait") {
      if (S.phase === "toast") S.toastT = t - S.t0Toast;
      step(dt); chipStarts();
      if (S.phase === "implode") {
        S.implT = t - S.implStart;
        if (S.implT >= IMPLODE_LEN + 0.6) { S.phase = "black"; send("imploded"); }
      }
      // keep the videos in step with the clock
      if (S.phase === "main" || S.phase === "error") {
        if (S.Tc >= T_ART && S.Tc < T_ART + 6.2) { if (Math.abs(vB.currentTime - (S.Tc - T_ART)) > 0.2) vB.currentTime = S.Tc - T_ART; if (vB.paused) vB.play().catch(function () { }); }
        else if (S.Tc >= T_ART + 6.2) { if (vH.paused) vH.play().catch(function () { }); }
      }
      var rt = S.rippleAt >= 0 ? t - S.rippleAt : undefined;
      render({ phase: S.phase, Tc: S.Tc, implT: S.implT, dispP: S.dispP, stage: S.stage, completeAt: S.completeAt, toastT: S.toastT, frozenTc: S.frozenTc, rippleT: rt });
      if (rt === undefined) { /* nothing */ }
      layoutButtons();
    }
    requestAnimationFrame(loop);
  }

  initGL();
  if (bridge && bridge.on) bridge.on(function (msg) { if (msg.type === "init") onInit(msg); else onEvent(msg); });
  if (!TEST) requestAnimationFrame(loop);
  window.__sparkFx = { initGL: initGL, onInit: onInit, drawChips: drawChips, chipStarts: chipStarts, S: S, doInstall: doInstall, setCapture: function (img) { capImg = img; } };
  send("ready");
})();
