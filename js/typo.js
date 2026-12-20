// Typo: words that take root as you type.
// Plain WebGL2 + Canvas2D + WebAudio, zero dependencies, no build step.
// Three independent material engines (MODES.moss, .ink, .chime) share
// one live-as-you-type glyph layout so any mode can be subtracted cleanly.
(function () {
  'use strict';

  var canvas = document.getElementById('stage');
  var ctx = canvas.getContext('2d', { alpha: true });
  var glstage = document.getElementById('glstage');
  var typebox = document.getElementById('typebox');
  var nightBtn = document.getElementById('nightBtn');
  var resetBtn = document.getElementById('resetBtn');
  var hintEl = document.getElementById('hint');
  var modeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-mode]'));

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isSmall = Math.min(window.innerWidth, window.innerHeight) < 700;

  // ---------- shared state ----------
  var state = {
    text: (typebox.value || 'TYPO').toUpperCase(),
    prevTextLen: (typebox.value || 'TYPO').length,
    lastChar: '',
    mode: 'moss',
    night: document.documentElement.classList.contains('night'),
    playing: false,
    w: 0, h: 0, dpr: 1, kb: 0,
    time: 0,
    pointer: { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, down: false, shift: false, inside: false, tapFrames: 0 }
  };

  var HINTS = {
    moss: 'Type anywhere · Drag to paint moss · Move to shift light · Shift-drag to scrape',
    ink: 'Type anywhere · Sweep cursor for wind · Backspace bursts to smoke',
    chime: 'Type to play notes · Click to drop marbles · Backspace frees trapped balls'
  };

  function markPlaying() {
    if (state.playing) return;
    state.playing = true;
    document.body.classList.add('playing');
  }

  // ---------- procedural WebAudio Foley (zero audio files, shared by all 3 modes) ----------
  var sound = (function () {
    var ac = null;
    var noiseBuf = null;
    var lastChimeAt = 0;
    var lastBrushAt = 0;
    var SCALE = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0, 987.77];

    function unlock() {
      if (ac) {
        if (ac.state === 'suspended') ac.resume().catch(function () {});
        return;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ac = new AC();
        var len = Math.floor(ac.sampleRate * 0.8);
        noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
        var data = noiseBuf.getChannelData(0);
        for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      } catch (e) { ac = null; }
    }

    function ready() { return ac && ac.state === 'running'; }

    function noiseBurst(freq, q, vol, dur, filterType) {
      if (!ready() || !noiseBuf) return;
      var now = ac.currentTime;
      var src = ac.createBufferSource();
      src.buffer = noiseBuf;
      var flt = ac.createBiquadFilter();
      flt.type = filterType || 'bandpass';
      flt.frequency.setValueAtTime(freq, now);
      flt.Q.setValueAtTime(q, now);
      var g = ac.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), now + Math.min(0.015, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(flt).connect(g).connect(ac.destination);
      src.start(now, Math.random() * 0.4, dur + 0.02);
    }

    function chimeNote(idxOrNorm, energy, isIndex) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (!isIndex && now - lastChimeAt < 0.032) return;
      lastChimeAt = now;
      var idx = isIndex
        ? ((idxOrNorm % SCALE.length) + SCALE.length) % SCALE.length
        : Math.max(0, Math.min(SCALE.length - 1, Math.floor(idxOrNorm * SCALE.length)));
      var freq = SCALE[idx];
      var vol = Math.min(0.11, 0.02 + energy * 0.09);

      var osc = ac.createOscillator();
      var over = ac.createOscillator();
      var g = ac.createGain();
      var g2 = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      over.type = 'triangle';
      over.frequency.setValueAtTime(freq * 2.756, now);

      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(vol, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
      g2.gain.setValueAtTime(0.0001, now);
      g2.gain.exponentialRampToValueAtTime(vol * 0.24, now + 0.006);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      osc.connect(g).connect(ac.destination);
      over.connect(g2).connect(ac.destination);
      osc.start(now); over.start(now);
      osc.stop(now + 0.58); over.stop(now + 0.16);
    }

    function mossKey(isDelete) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (isDelete) {
        noiseBurst(1900 + Math.random() * 500, 1.4, 0.028, 0.085, 'highpass');
        return;
      }
      // Damp raindrop-on-stone organic bloop + tiny earth tap
      var osc = ac.createOscillator();
      var g = ac.createGain();
      var base = 240 + Math.random() * 140;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base, now);
      osc.frequency.exponentialRampToValueAtTime(base * 1.55, now + 0.065);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.036, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      osc.connect(g).connect(ac.destination);
      osc.start(now); osc.stop(now + 0.11);
      noiseBurst(900, 1.2, 0.012, 0.05, 'bandpass');
    }

    function mossBrush(speed, scrape) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (now - lastBrushAt < 0.065) return;
      lastBrushAt = now;
      var s = Math.min(1, speed / 26);
      if (scrape) {
        noiseBurst(1600 + s * 900, 1.8, 0.012 + s * 0.026, 0.09, 'bandpass');
      } else {
        noiseBurst(680 + s * 520, 1.1, 0.008 + s * 0.022, 0.10, 'bandpass');
      }
    }

    function inkKey(isDelete) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (isDelete) {
        noiseBurst(460, 0.9, 0.042, 0.15, 'lowpass');
        return;
      }
      // Wet calligraphy ink flick
      var osc = ac.createOscillator();
      var g = ac.createGain();
      var f = 320 + Math.random() * 120;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.52, now + 0.055);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.032, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
      osc.connect(g).connect(ac.destination);
      osc.start(now); osc.stop(now + 0.085);
      noiseBurst(1300, 1.5, 0.014, 0.045, 'bandpass');
    }

    function inkSwoosh(speed) {
      if (!ready() || speed < 5) return;
      var now = ac.currentTime;
      if (now - lastBrushAt < 0.085) return;
      lastBrushAt = now;
      var s = Math.min(1, speed / 34);
      noiseBurst(380 + s * 520, 1.3, 0.007 + s * 0.022, 0.12, 'bandpass');
    }

    return {
      unlock: unlock,
      chimeNote: chimeNote,
      mossKey: mossKey,
      mossBrush: mossBrush,
      inkKey: inkKey,
      inkSwoosh: inkSwoosh
    };
  })();

  // ---------- typography layout & shared glyph mask ----------
  var simW = 0, simH = 0;
  var maskCanvas = document.createElement('canvas');
  var maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
  var mask = new Uint8Array(1);
  var prevMask = new Uint8Array(1);
  var edge = new Uint8Array(1);
  var halo = new Float32Array(1);
  var haloTmp = new Float32Array(1);

  function getLines(str) {
    var raw = (str || '').replace(/\r/g, '').split('\n').slice(0, 3);
    if (!raw.length || raw.every(function (l) { return !l.trim(); })) return [''];
    return raw;
  }

  function computeTypeLayout(targetCtx, w, h, text) {
    var lines = getLines(text);
    var longest = '';
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].length > longest.length) longest = lines[i];
    }
    var kbFrac = state.h > 0 ? Math.min(0.54, state.kb / state.h) : 0;
    var usableH = h * (1 - kbFrac);
    if (!longest) return { lines: lines, fontSize: 120, lineHeight: 120, startY: usableH * 0.5 };

    var maxW = w * 0.80;
    var maxH = usableH * (lines.length === 1 ? 0.54 : 0.60);
    var probe = 100;
    targetCtx.font = '900 ' + probe + 'px "Helvetica Neue", Inter, system-ui, -apple-system, sans-serif';
    var measured = Math.max(1, targetCtx.measureText(longest).width);
    var byW = (maxW / measured) * probe;
    var byH = maxH / (lines.length * 0.94);
    var fontSize = Math.max(24, Math.min(byW, byH, Math.min(w, usableH) * 0.44));
    var lineHeight = fontSize * 0.94;
    var totalH = lineHeight * lines.length;
    var startY = (usableH - totalH) * 0.5 + lineHeight * 0.52;
    return { lines: lines, fontSize: fontSize, lineHeight: lineHeight, startY: startY };
  }

  function drawTypography(targetCtx, w, h, text, fillStyle) {
    var layout = computeTypeLayout(targetCtx, w, h, text);
    targetCtx.save();
    targetCtx.fillStyle = fillStyle;
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.font = '900 ' + layout.fontSize + 'px "Helvetica Neue", Inter, system-ui, -apple-system, sans-serif';
    for (var i = 0; i < layout.lines.length; i++) {
      targetCtx.fillText(layout.lines[i], w * 0.5, layout.startY + i * layout.lineHeight);
    }
    targetCtx.restore();
    return layout;
  }

  function boxBlurHalo(src, dst, tmp, w, h, r) {
    var inv = 1 / (2 * r + 1);
    for (var y = 0; y < h; y++) {
      var row = y * w;
      var sum = 0;
      for (var k = -r; k <= r; k++) sum += src[row + Math.max(0, Math.min(w - 1, k))];
      for (var x = 0; x < w; x++) {
        tmp[row + x] = sum * inv;
        var addX = Math.min(w - 1, x + r + 1);
        var remX = Math.max(0, x - r);
        sum += src[row + addX] - src[row + remX];
      }
    }
    for (var x2 = 0; x2 < w; x2++) {
      var sum2 = 0;
      for (var k2 = -r; k2 <= r; k2++) sum2 += tmp[Math.max(0, Math.min(h - 1, k2)) * w + x2];
      for (var y2 = 0; y2 < h; y2++) {
        dst[y2 * w + x2] = sum2 * inv;
        var addY = Math.min(h - 1, y2 + r + 1);
        var remY = Math.max(0, y2 - r);
        sum2 += tmp[addY * w + x2] - tmp[remY * w + x2];
      }
    }
  }

  function rebuildMask(notify) {
    prevMask.set(mask);
    maskCtx.clearRect(0, 0, simW, simH);
    drawTypography(maskCtx, simW, simH, state.text, '#ffffff');
    var data = maskCtx.getImageData(0, 0, simW, simH).data;

    var added = [];
    var removed = [];
    for (var i = 0, n = simW * simH; i < n; i++) {
      var occ = data[i * 4 + 3] > 96 ? 1 : 0;
      mask[i] = occ;
      if (occ && !prevMask[i]) added.push(i);
      else if (!occ && prevMask[i]) removed.push(i);
    }

    edge.fill(0);
    for (var y = 1; y < simH - 1; y++) {
      var r = y * simW;
      for (var x = 1; x < simW - 1; x++) {
        var idx = r + x;
        if (mask[idx]) {
          if (!mask[idx - 1] || !mask[idx + 1] || !mask[idx - simW] || !mask[idx + simW]) {
            edge[idx] = 1;
          }
        }
      }
    }

    for (var j = 0, len = simW * simH; j < len; j++) halo[j] = mask[j];
    boxBlurHalo(halo, halo, haloTmp, simW, simH, 9);
    boxBlurHalo(halo, halo, haloTmp, simW, simH, 9);

    if (notify && MODES[state.mode] && MODES[state.mode].onMaskChange) {
      var isDelete = state.text.length < state.prevTextLen;
      MODES[state.mode].onMaskChange(added, removed, isDelete, true);
    }
    state.prevTextLen = state.text.length;
  }

  // =========================================================================
  // MODE 1: MOSS — WebGL2 3D-Lit Velvety Monsoon Moss + Brushable Sporophytes
  // =========================================================================
  var moss = (function () {
    // shortcut: uses RGBA8 ping-pong textures with stochastic dithered growth so it works on 100% of WebGL2 GPUs without EXT_color_buffer_float; upgrade to R16F if sub-frame scientific precision is ever needed.
    var glCanvas = glstage || document.createElement('canvas');
    var gl = null;
    var textCanvas = document.createElement('canvas');
    var textCtx = textCanvas.getContext('2d');

    var growW = 320, growH = 200;
    var growProg = null, displayProg = null, clearProg = null;
    var growLoc = null, dispLoc = null;
    var quadVao = null;
    var simA = null, simB = null, textTex = null;
    var frameSeed = 0;
    var warmupLeft = 0;
    var hasGL = false;

    var stalks = [];
    var spores = [];
    var fireflies = [];
    var MAX_STALKS = isSmall ? 140 : 240;
    var lightX = -0.54, lightY = 0.62;
    var prevBrushX = -1, prevBrushY = -1;

    var VS = '#version 300 es\n' +
      'in vec2 aPos; out vec2 vUv;\n' +
      'void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';

    // Lightweight procedural noise shared between growth & display passes
    var BASE_NOISE =
      'float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }\n' +
      'vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }\n' +
      'float vnoise(vec2 p){\n' +
      '  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);\n' +
      '  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0));\n' +
      '  float c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));\n' +
      '  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n' +
      '}\n' +
      'float fbm3(vec2 p){\n' +
      '  float v = 0.0, a = 0.5;\n' +
      '  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);\n' +
      '  for(int i = 0; i < 3; i++){ v += a * vnoise(p); p = rot * p * 2.03 + 17.1; a *= 0.5; }\n' +
      '  return v;\n' +
      '}\n';

    // Botanical pillow + 5-pointed leaf-rosette geometry (evaluated ONLY on moss pixels in DISPLAY_FS)
    var MOSS_GEO =
      'vec2 softPillows(vec2 p){\n' +
      '  vec2 n = floor(p), f = fract(p);\n' +
      '  float maxDome = 0.0, sumDome = 0.0;\n' +
      '  for(int j = -1; j <= 1; j++){\n' +
      '    for(int i = -1; i <= 1; i++){\n' +
      '      vec2 g = vec2(float(i), float(j));\n' +
      '      vec2 o = hash22(n + g);\n' +
      '      vec2 r = g + o - f;\n' +
      '      float d = length(r) / (0.68 + 0.35 * o.x);\n' +
      '      float dome = clamp(1.0 - d * d, 0.0, 1.0);\n' +
      '      dome = dome * dome;\n' +
      '      maxDome = max(maxDome, dome);\n' +
      '      sumDome += dome;\n' +
      '    }\n' +
      '  }\n' +
      '  float crevice = clamp(maxDome / (sumDome + 0.001), 0.0, 1.0);\n' +
      '  return vec2(maxDome, smoothstep(0.42, 0.92, crevice));\n' +
      '}\n' +
      'float leafRosettes(vec2 p){\n' +
      '  vec2 n = floor(p), f = fract(p);\n' +
      '  float best = 0.0;\n' +
      '  for(int j = -1; j <= 1; j++){\n' +
      '    for(int i = -1; i <= 1; i++){\n' +
      '      vec2 g = vec2(float(i), float(j));\n' +
      '      vec2 o = hash22(n + g);\n' +
      '      vec2 r = g + (0.15 + 0.70 * o) - f;\n' +
      '      float dist = length(r);\n' +
      '      float ang = atan(r.y, r.x);\n' +
      '      float petals = 0.68 + 0.32 * cos(ang * 5.0 + o.x * 25.0);\n' +
      '      float frond = clamp(1.0 - dist / (0.62 * petals), 0.0, 1.0);\n' +
      '      best = max(best, frond * (0.72 + 0.28 * o.y));\n' +
      '    }\n' +
      '  }\n' +
      '  return best;\n' +
      '}\n';

    // Fast mobile-friendly growth pass (zero Voronoi loops inside simulation step)
    var GROW_FS = '#version 300 es\nprecision highp float;\n' +
      'in vec2 vUv; out vec4 o;\n' +
      'uniform sampler2D uSim, uText;\n' +
      'uniform vec2 uTexel, uBrushPrev;\n' +
      'uniform float uAspect, uSeed, uWarmup;\n' +
      'uniform vec4 uBrush;\n' +
      BASE_NOISE +
      'void main(){\n' +
      '  vec4 s = texture(uSim, vUv);\n' +
      '  float R = s.r, G = s.g, B = s.b, P = s.a;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  float host = max(txt, P);\n' +
      '  float tL = texture(uText, vUv - vec2(uTexel.x * 2.0, 0.0)).a;\n' +
      '  float tR = texture(uText, vUv + vec2(uTexel.x * 2.0, 0.0)).a;\n' +
      '  float tU = texture(uText, vUv + vec2(0.0, uTexel.y * 2.0)).a;\n' +
      '  float tD = texture(uText, vUv - vec2(0.0, uTexel.y * 2.0)).a;\n' +
      '  float contour = clamp(abs(txt - (tL + tR + tU + tD) * 0.25) * 3.8, 0.0, 1.0);\n' +
      '  vec4 nL = texture(uSim, vUv - vec2(uTexel.x, 0.0));\n' +
      '  vec4 nR = texture(uSim, vUv + vec2(uTexel.x, 0.0));\n' +
      '  vec4 nU = texture(uSim, vUv + vec2(0.0, uTexel.y));\n' +
      '  vec4 nD = texture(uSim, vUv - vec2(0.0, uTexel.y));\n' +
      '  float rBlur = (R * 3.0 + nL.r + nR.r + nU.r * 1.15 + nD.r * 0.95) / 7.1;\n' +
      '  float maxG = max(max(nL.g, nR.g), max(nU.g * 1.03, nD.g));\n' +
      '  float avgG = (nL.g + nR.g + nU.g + nD.g) * 0.25;\n' +
      '  vec2 p = vec2(vUv.x * uAspect, vUv.y);\n' +
      '  vec2 warp = vec2(vnoise(p * 6.0), vnoise(p * 6.0 + 9.2)) * 0.22;\n' +
      '  float hab = fbm3((p + warp) * 8.5);\n' +
      '  float dither = hash12(vUv * 719.0 + uSeed);\n' +
      '  float wick = 0.87 + 0.06 * smoothstep(0.45, 0.78, hab);\n' +
      '  float targetR = max(rBlur * wick, host * 0.96);\n' +
      '  R = mix(R, targetR, 0.58);\n' +
      '  if(host < 0.05 && R > 0.0) R = max(0.0, R - 0.018);\n' +
      '  float seedProb = (contour * 0.42 + host * 0.045) * smoothstep(0.30, 0.66, hab);\n' +
      '  if(uWarmup > 0.5) seedProb *= (1.50 - vUv.x * 0.65);\n' +
      '  float creepProb = smoothstep(0.28, 0.62, R) * smoothstep(0.015, 0.24, maxG) * smoothstep(0.28, 0.64, hab) * 0.62;\n' +
      '  float thickProb = smoothstep(0.015, 0.25, G) * smoothstep(0.30, 0.68, R) * (0.30 + 0.24 * hab);\n' +
      '  float growRate = max(seedProb, max(creepProb, thickProb));\n' +
      '  float onHost = host * (0.28 + 0.70 * smoothstep(0.28, 0.66, hab));\n' +
      '  float tinyFringe = (1.0 - host) * smoothstep(0.42, 0.76, R) * smoothstep(0.52, 0.80, hab) * 0.65;\n' +
      '  float maxCap = clamp(onHost + tinyFringe, 0.0, 0.95);\n' +
      '  if(G < maxCap && dither < growRate) G = min(maxCap, G + (G < 0.06 ? 0.065 : 0.028));\n' +
      '  if(avgG > G + 0.04 && R > 0.34 && dither < 0.32) G = min(maxCap, G + 0.016);\n' +
      '  if(G > maxCap + 0.02 && host < 0.05) G = max(maxCap, G - (R < 0.25 ? 0.06 : 0.028));\n' +
      '  // Fresh typed letters soak the stone with a damp rain stain first before moss creeps in\n' +
      '  B = max(B - (dither < 0.14 ? 0.006 : 0.0), max(R * 0.42, max(G * 0.55, txt * 0.74)));\n' +
      '  if(abs(uBrush.w) > 0.5){\n' +
      '    // Continuous capsule distance between previous and current touch/cursor point\n' +
      '    vec2 pa = (vUv - uBrushPrev) * vec2(uAspect, 1.0);\n' +
      '    vec2 ba = (uBrush.xy - uBrushPrev) * vec2(uAspect, 1.0);\n' +
      '    float seg = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);\n' +
      '    float bd = length(pa - ba * seg) * (0.72 + 0.56 * hab);\n' +
      '    if(bd < uBrush.z){\n' +
      '      float fall = smoothstep(uBrush.z, 0.0, bd);\n' +
      '      if(uBrush.w > 0.0){\n' +
      '        P = max(P, smoothstep(0.22, 0.88, fall) * (0.58 + 0.42 * hab));\n' +
      '        R = max(R, fall * 0.92);\n' +
      '        G = max(G, fall * (0.20 + 0.36 * hab));\n' +
      '        if(dither < fall * 0.72) G = min(0.95, G + 0.065 * (0.55 + hab));\n' +
      '      } else {\n' +
      '        P *= (1.0 - fall * 0.92);\n' +
      '        G *= (1.0 - fall * 0.88);\n' +
      '        R *= (1.0 - fall * 0.55);\n' +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  o = vec4(clamp(R, 0.0, 1.0), clamp(G, 0.0, 1.0), clamp(B, 0.0, 1.0), clamp(P, 0.0, 1.0));\n' +
      '}';

    // Macro Velvet Moss Display Shader:
    // early-out on empty paper + hardware dFdx/dFdy normals + live raking light
    var DISPLAY_FS = '#version 300 es\nprecision highp float;\n' +
      'in vec2 vUv; out vec4 o;\n' +
      'uniform sampler2D uSim, uText;\n' +
      'uniform vec2 uRes, uLight;\n' +
      'uniform float uAspect, uNight;\n' +
      BASE_NOISE +
      MOSS_GEO +
      'void main(){\n' +
      '  vec4 sim = texture(uSim, vUv);\n' +
      '  float damp = sim.r, thick = sim.g, stain = sim.b;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  vec2 p = vec2(vUv.x * uAspect, vUv.y);\n' +
      '  // 1. Tactile raw cotton-stone paper (day) or wet dark basalt (night)\n' +
      '  float grainFine = vnoise(p * 260.0);\n' +
      '  float grainMed = fbm3(p * 20.0);\n' +
      '  float speck = smoothstep(0.86, 0.99, hash12(floor(vUv * uRes * 0.5)));\n' +
      '  vec3 stoneDay = vec3(0.952, 0.938, 0.904) - (grainMed - 0.5) * 0.052 - (grainFine - 0.5) * 0.030 - speck * 0.022;\n' +
      '  vec3 stoneNight = vec3(0.050, 0.060, 0.070) + (grainMed - 0.5) * 0.025 + (grainFine - 0.5) * 0.016;\n' +
      '  vec3 ground = mix(stoneDay, stoneNight, uNight);\n' +
      '  vec2 lightSpot = vec2(0.5 + uLight.x * 0.32, 0.5 + uLight.y * 0.32);\n' +
      '  ground *= 1.0 - length((vUv - lightSpot) * vec2(0.72, 0.85)) * 0.17;\n' +
      '  float wet = clamp(damp * 0.65 + stain * 0.38, 0.0, 1.0);\n' +
      '  ground = mix(ground, ground * mix(vec3(0.75, 0.76, 0.70), vec3(0.52, 0.59, 0.57), uNight), wet * 0.58);\n' +
      '  // 2. Weathered carved slate/basalt typography\n' +
      '  vec2 px = 1.0 / uRes;\n' +
      '  vec3 baseCol = ground;\n' +
      '  if(txt > 0.005){\n' +
      '    float txtUL = texture(uText, vUv + vec2(-px.x * 1.8, px.y * 1.8)).a;\n' +
      '    float txtDR = texture(uText, vUv + vec2(px.x * 1.8, -px.y * 1.8)).a;\n' +
      '    vec3 inkDay = (vec3(0.145, 0.162, 0.148) + (grainMed - 0.5) * 0.065 + (grainFine - 0.5) * 0.03) * (1.0 - damp * 0.25);\n' +
      '    vec3 inkNight = vec3(0.865, 0.842, 0.785) - (grainMed - 0.5) * 0.065 - (grainFine - 0.5) * 0.028;\n' +
      '    baseCol = mix(ground, mix(inkDay, inkNight, uNight), txt);\n' +
      '    baseCol -= clamp(txt - txtUL, 0.0, 1.0) * mix(0.11, 0.16, uNight);\n' +
      '    baseCol += clamp(txt - txtDR, 0.0, 1.0) * mix(0.05, 0.07, uNight);\n' +
      '  }\n' +
      '  // 3. Soft 3-tap directional cast shadow pivoting smoothly with live light\n' +
      '  vec2 sunUV = vec2(uLight.x / uAspect, uLight.y);\n' +
      '  float sh = texture(uSim, vUv + sunUV * 0.0045).g * 0.45 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0110).g * 0.35 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0195).g * 0.20;\n' +
      '  baseCol *= (1.0 - smoothstep(0.04, 0.58, sh) * mix(0.42, 0.56, uNight));\n' +
      '  // 4. Macro Botanical Moss (early-out skips cellular geometry on ~85% empty screen pixels!)\n' +
      '  float cov = 0.0, rosette = 0.0, pillow = 0.0, hC = 0.0;\n' +
      '  if(thick > 0.012){\n' +
      '    vec2 warp = vec2(vnoise(p * 12.0), vnoise(p * 12.0 + 7.3)) * 0.08;\n' +
      '    vec2 pil = softPillows((p + warp) * 14.0);\n' +
      '    float clumps = fbm3((p + warp) * 38.0);\n' +
      '    float ros = leafRosettes((p + warp * 0.25) * 112.0);\n' +
      '    rosette = ros * 0.72 + grainFine * 0.28;\n' +
      '    pillow = pil.x * (0.42 + 0.58 * pil.y);\n' +
      '    float edgeNoise = (clumps - 0.5) * 0.17 + (rosette - 0.5) * 0.19;\n' +
      '    cov = smoothstep(0.07, 0.20, thick + edgeNoise);\n' +
      '    float domeH = smoothstep(0.04, 0.82, thick);\n' +
      '    hC = cov * (0.14 + 0.86 * domeH) * (0.46 * pillow + 0.22 * clumps + 0.32 * rosette);\n' +
      '  }\n' +
      '  // Hardware screen-space derivatives in uniform control flow -> 3x faster crisp micro-normals\n' +
      '  vec2 dH = vec2(dFdx(hC), dFdy(hC));\n' +
      '  if(cov > 0.005){\n' +
      '    float youngEdge = smoothstep(0.06, 0.30, thick) * (1.0 - smoothstep(0.38, 0.72, thick));\n' +
      '    vec3 N = normalize(vec3(-dH.x * 22.0, -dH.y * 22.0, 1.0));\n' +
      '    vec3 L = normalize(vec3(uLight.x, uLight.y, 0.58));\n' +
      '    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));\n' +
      '    float diff = clamp(dot(N, L), 0.0, 1.0);\n' +
      '    float wrap = clamp((dot(N, L) + 0.52) / 1.52, 0.0, 1.0);\n' +
      '    float ao = clamp(0.18 + 0.82 * pillow * (0.35 + 0.65 * rosette), 0.0, 1.0);\n' +
      '    float species = grainMed;\n' +
      '    vec3 cPeat = mix(vec3(0.145, 0.105, 0.048), vec3(0.045, 0.042, 0.025), uNight);\n' +
      '    vec3 cDeep = mix(vec3(0.048, 0.112, 0.042), vec3(0.018, 0.058, 0.040), uNight);\n' +
      '    vec3 cMid = mix(mix(vec3(0.155, 0.305, 0.088), vec3(0.245, 0.365, 0.102), species), mix(vec3(0.075, 0.215, 0.142), vec3(0.125, 0.265, 0.155), species), uNight);\n' +
      '    vec3 cCrown = mix(mix(vec3(0.425, 0.575, 0.165), vec3(0.545, 0.655, 0.205), species), vec3(0.245, 0.445, 0.275), uNight);\n' +
      '    vec3 cYoung = mix(vec3(0.645, 0.745, 0.245), vec3(0.385, 0.565, 0.315), uNight);\n' +
      '    vec3 cTip = mix(vec3(0.795, 0.835, 0.425), vec3(0.785, 0.725, 0.435), uNight);\n' +
      '    vec3 creviceCol = mix(cPeat, cDeep, smoothstep(0.15, 0.55, species));\n' +
      '    float lush = clamp(wrap * ao * (0.68 + 0.48 * thick), 0.0, 1.0);\n' +
      '    vec3 mossCol = mix(creviceCol, cMid, smoothstep(0.04, 0.44, lush));\n' +
      '    mossCol = mix(mossCol, cCrown, smoothstep(0.38, 0.76, lush));\n' +
      '    mossCol = mix(mossCol, cYoung, youngEdge * wrap * 0.52);\n' +
      '    float tipMask = smoothstep(0.46, 0.92, rosette) * (0.35 + 0.65 * pillow);\n' +
      '    float velvetSheen = pow(1.0 - clamp(N.z, 0.0, 1.0), 2.0) * wrap;\n' +
      '    mossCol = mix(mossCol, cTip, clamp(tipMask * diff * 0.72 + velvetSheen * 0.42, 0.0, 0.85));\n' +
      '    float lichen = smoothstep(0.76, 0.88, vnoise(p * 44.0 + 19.3)) * smoothstep(0.42, 0.78, thick) * (0.5 + 0.5 * diff);\n' +
      '    mossCol = mix(mossCol, mix(vec3(0.71, 0.75, 0.63), vec3(0.48, 0.56, 0.50), uNight), lichen * 0.55);\n' +
      '    float dew = pow(clamp(dot(N, H), 0.0, 1.0), 34.0) * smoothstep(0.60, 0.95, rosette) * (0.35 + 0.65 * damp);\n' +
      '    mossCol += mix(vec3(0.88, 0.90, 0.72), vec3(0.95, 0.90, 0.65), uNight) * dew * 0.68;\n' +
      '    mossCol *= (0.52 + 0.48 * smoothstep(0.0, 0.36, cov));\n' +
      '    baseCol = mix(baseCol, mossCol, cov);\n' +
      '  }\n' +
      '  o = vec4(clamp(baseCol, 0.0, 1.0), 1.0);\n' +
      '}';

    var CLEAR_FS = '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(0.0, 0.0, 0.0, 0.0); }';

    function compile(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('Moss shader error: ' + gl.getShaderInfoLog(sh));
      }
      return sh;
    }

    function link(fsSrc) {
      var p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error('Moss program error: ' + gl.getProgramInfoLog(p));
      }
      return p;
    }

    function makeFBO(w, h) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      var fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex: tex, fbo: fbo, w: w, h: h };
    }

    function initGL() {
      if (hasGL) return true;
      gl = glCanvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'default' });
      if (!gl) return false;
      growProg = link(GROW_FS);
      displayProg = link(DISPLAY_FS);
      clearProg = link(CLEAR_FS);

      growLoc = {
        uSim: gl.getUniformLocation(growProg, 'uSim'),
        uText: gl.getUniformLocation(growProg, 'uText'),
        uTexel: gl.getUniformLocation(growProg, 'uTexel'),
        uAspect: gl.getUniformLocation(growProg, 'uAspect'),
        uSeed: gl.getUniformLocation(growProg, 'uSeed'),
        uWarmup: gl.getUniformLocation(growProg, 'uWarmup'),
        uBrush: gl.getUniformLocation(growProg, 'uBrush'),
        uBrushPrev: gl.getUniformLocation(growProg, 'uBrushPrev')
      };
      dispLoc = {
        uSim: gl.getUniformLocation(displayProg, 'uSim'),
        uText: gl.getUniformLocation(displayProg, 'uText'),
        uRes: gl.getUniformLocation(displayProg, 'uRes'),
        uLight: gl.getUniformLocation(displayProg, 'uLight'),
        uAspect: gl.getUniformLocation(displayProg, 'uAspect'),
        uNight: gl.getUniformLocation(displayProg, 'uNight')
      };

      quadVao = gl.createVertexArray();
      gl.bindVertexArray(quadVao);
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      textTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, textTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      hasGL = true;
      return true;
    }

    function mossDpr() {
      return isSmall ? 1 : Math.min(state.dpr, 1.75);
    }

    function uploadTypographyTexture() {
      if (!hasGL) return;
      var mdpr = mossDpr();
      var tw = Math.max(1, Math.round(state.w * mdpr));
      var th = Math.max(1, Math.round(state.h * mdpr));
      if (textCanvas.width !== tw || textCanvas.height !== th) {
        textCanvas.width = tw;
        textCanvas.height = th;
      }
      textCtx.setTransform(mdpr, 0, 0, mdpr, 0, 0);
      textCtx.clearRect(0, 0, state.w, state.h);
      drawTypography(textCtx, state.w, state.h, state.text, '#ffffff');

      gl.bindTexture(gl.TEXTURE_2D, textTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textCanvas);
    }

    function clearSim() {
      if (!hasGL || !simA || !simB) return;
      gl.useProgram(clearProg);
      gl.bindVertexArray(quadVao);
      gl.viewport(0, 0, growW, growH);
      gl.bindFramebuffer(gl.FRAMEBUFFER, simA.fbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, simB.fbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function runGrowPass(warmup, allowBrush) {
      if (!hasGL || !simA) return;
      frameSeed = (frameSeed + 1.3713) % 997.0;
      gl.useProgram(growProg);
      gl.bindVertexArray(quadVao);
      gl.viewport(0, 0, growW, growH);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, simA.tex);
      gl.uniform1i(growLoc.uSim, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textTex);
      gl.uniform1i(growLoc.uText, 1);

      gl.uniform2f(growLoc.uTexel, 1 / growW, 1 / growH);
      gl.uniform1f(growLoc.uAspect, state.w / Math.max(1, state.h));
      gl.uniform1f(growLoc.uSeed, frameSeed);
      gl.uniform1f(growLoc.uWarmup, warmup ? 1 : 0);

      var painting = allowBrush && (state.pointer.down || state.pointer.tapFrames > 0);
      if (painting) {
        var cw = canvas.clientWidth || state.w;
        var ch = canvas.clientHeight || state.h;
        var bx = state.pointer.x / Math.max(1, cw);
        var by = 1 - state.pointer.y / Math.max(1, ch);
        var px = prevBrushX < 0 ? (downX / Math.max(1, cw)) : prevBrushX;
        var py = prevBrushY < 0 ? (1 - downY / Math.max(1, ch)) : prevBrushY;
        var br = state.pointer.shift ? 0.065 : (isSmall ? 0.022 : 0.028);
        gl.uniform2f(growLoc.uBrushPrev, px, py);
        gl.uniform4f(growLoc.uBrush, bx, by, br, state.pointer.shift ? -1 : 1);
      } else {
        gl.uniform2f(growLoc.uBrushPrev, 0, 0);
        gl.uniform4f(growLoc.uBrush, 0, 0, 0, 0);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, simB.fbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      var tmp = simA; simA = simB; simB = tmp;
    }

    function spawnStalksFromPool(pool, clusters, mature) {
      if (!pool.length) return;
      for (var c = 0; c < clusters; c++) {
        var idx = pool[(Math.random() * pool.length) | 0];
        var bx = (idx % simW) / simW;
        var by = ((idx / simW) | 0) / simH;
        var n = 2 + ((Math.random() * 2) | 0);
        for (var k = 0; k < n; k++) {
          if (stalks.length >= MAX_STALKS) stalks.shift();
          stalks.push({
            x: bx + (Math.random() - 0.5) * 0.012,
            y: by + (Math.random() - 0.5) * 0.012,
            len: 6 + Math.random() * 13,
            age: mature ? (0.35 + Math.random() * 0.65) : 0.0,
            lean: (Math.random() - 0.5) * 0.72,
            bend: 0,
            bendV: 0,
            phase: Math.random() * Math.PI * 2,
            hasCapsule: Math.random() < 0.78
          });
        }
      }
    }

    function seedFireflies(pool) {
      fireflies.length = 0;
      if (!pool.length) return;
      var count = isSmall ? 10 : 15;
      for (var i = 0; i < count; i++) {
        var idx = pool[(Math.random() * pool.length) | 0];
        fireflies.push({
          ax: (idx % simW) / simW,
          ay: ((idx / simW) | 0) / simH,
          rx: 0.015 + Math.random() * 0.045,
          ry: 0.015 + Math.random() * 0.055,
          sx: 0.35 + Math.random() * 0.55,
          sy: 0.28 + Math.random() * 0.45,
          phase: Math.random() * Math.PI * 2,
          pulse: 1.2 + Math.random() * 1.6,
          warm: Math.random() < 0.55
        });
      }
    }

    function alloc() {
      var mdpr = mossDpr();
      var cw = Math.max(1, Math.round(state.w * mdpr));
      var ch = Math.max(1, Math.round(state.h * mdpr));
      glCanvas.width = cw;
      glCanvas.height = ch;

      if (initGL()) {
        var aspect = state.w / Math.max(1, state.h);
        var base = isSmall ? 300 : 480;
        growW = aspect >= 1 ? base : Math.max(200, Math.round(base * aspect));
        growH = Math.max(180, Math.round(growW / Math.max(0.45, aspect)));
        if (simA) { gl.deleteTexture(simA.tex); gl.deleteFramebuffer(simA.fbo); }
        if (simB) { gl.deleteTexture(simB.tex); gl.deleteFramebuffer(simB.fbo); }
        simA = makeFBO(growW, growH);
        simB = makeFBO(growW, growH);
      }
      reset();
    }

    function reset() {
      uploadTypographyTexture();
      clearSim();
      stalks.length = 0;
      spores.length = 0;
      prevBrushX = -1;
      prevBrushY = -1;

      var spots = [];
      for (var i = 0, n = simW * simH; i < n; i++) {
        if (edge[i] || (mask[i] && Math.random() < 0.14)) spots.push(i);
      }
      spawnStalksFromPool(spots, Math.min(isSmall ? 45 : 68, spots.length), true);
      seedFireflies(spots);

      // Keep boot instant on phones: only 12 fast passes upfront, rest blooms smoothly over ~1.5s
      if (hasGL) {
        for (var t = 0; t < 12; t++) runGrowPass(true, false);
        warmupLeft = 60;
      }
    }

    function onMaskChange(added, removed, isDelete, fromTyping) {
      uploadTypographyTexture();
      if (fromTyping && (added.length || removed.length)) {
        sound.mossKey(isDelete);
      }
      if (added.length) {
        var addedEdges = added.filter(function (i) { return edge[i]; });
        if (addedEdges.length) {
          spawnStalksFromPool(addedEdges, Math.min(14, addedEdges.length), false);
          if (fromTyping) {
            var mistCount = Math.min(14, addedEdges.length);
            for (var m = 0; m < mistCount; m++) {
              var mi = addedEdges[(Math.random() * addedEdges.length) | 0];
              spores.push({
                x: (mi % simW) / simW,
                y: ((mi / simW) | 0) / simH,
                vx: (Math.random() - 0.5) * 0.0014,
                vy: -0.0004 - Math.random() * 0.0012,
                life: 0.85,
                mist: true
              });
            }
          }
        }
        if (fireflies.length < 10) seedFireflies(addedEdges.length ? addedEdges : added);
      }
      if (removed.length) {
        for (var i = stalks.length - 1; i >= 0; i--) {
          var st = stalks[i];
          if (st.painted) continue;
          var gx = Math.max(0, Math.min(simW - 1, (st.x * simW) | 0));
          var gy = Math.max(0, Math.min(simH - 1, (st.y * simH) | 0));
          if (!mask[gy * simW + gx] && halo[gy * simW + gx] < 0.35) {
            if (isDelete) {
              spores.push({
                x: st.x, y: st.y,
                vx: (Math.random() - 0.5) * 0.0018,
                vy: -0.0006 - Math.random() * 0.0016,
                life: 1
              });
            }
            stalks.splice(i, 1);
          }
        }
        if (isDelete) {
          var extra = Math.min(45, removed.length);
          for (var k = 0; k < extra; k++) {
            var ri = removed[(Math.random() * removed.length) | 0];
            spores.push({
              x: (ri % simW) / simW,
              y: ((ri / simW) | 0) / simH,
              vx: (Math.random() - 0.5) * 0.002,
              vy: -0.0005 - Math.random() * 0.0018,
              life: 1
            });
          }
        }
      }
    }

    function step() {
      if (hasGL) {
        if (warmupLeft > 0) {
          var wp = isSmall ? 2 : 3;
          for (var w = 0; w < wp && warmupLeft > 0; w++, warmupLeft--) runGrowPass(true, true);
        } else {
          var passes = (reduceMotion || isSmall) ? 1 : 2;
          for (var p = 0; p < passes; p++) runGrowPass(false, true);
        }
        if (state.pointer.down || state.pointer.tapFrames > 0) {
          var bcw = canvas.clientWidth || state.w;
          var bch = canvas.clientHeight || state.h;
          prevBrushX = state.pointer.x / Math.max(1, bcw);
          prevBrushY = 1 - state.pointer.y / Math.max(1, bch);
        } else {
          prevBrushX = -1;
          prevBrushY = -1;
        }
      }

      var mx = state.pointer.x, my = state.pointer.y;
      var mvx = state.pointer.vx, mvy = state.pointer.vy;
      var activeBrush = state.pointer.inside || state.pointer.down;
      var w = state.w, h = state.h;

      // Smooth live raking light: gentle sunlight drift + subtle cursor/touch response
      var t = reduceMotion ? 0 : state.time;
      var targetLx = -0.52 + Math.sin(t * 0.32) * 0.16;
      var targetLy = 0.62 + Math.cos(t * 0.24) * 0.10;
      if (activeBrush && w > 0 && h > 0) {
        var nx = (mx / w - 0.5) * 2;
        var ny = (0.5 - my / h) * 2;
        targetLx = Math.max(-0.85, Math.min(0.85, -0.35 + nx * 0.55));
        targetLy = Math.max(0.18, Math.min(0.88, 0.56 + ny * 0.34));
      }
      lightX += (targetLx - lightX) * 0.06;
      lightY += (targetLy - lightY) * 0.06;

      var speed = Math.hypot(mvx, mvy);
      if (state.pointer.down && speed > 1.8) {
        sound.mossBrush(speed, state.pointer.shift);
      }

      var isPaintFrame = (state.pointer.down || state.pointer.tapFrames > 0) && !state.pointer.shift;
      if (state.pointer.tapFrames > 0) state.pointer.tapFrames--;

      if (isPaintFrame && Math.random() < 0.36 && stalks.length < MAX_STALKS) {
        stalks.push({
          x: mx / Math.max(1, w), y: my / Math.max(1, h),
          len: 6 + Math.random() * 11, age: 0.08,
          lean: (Math.random() - 0.5) * 0.6, bend: 0, bendV: 0,
          phase: Math.random() * Math.PI * 2, hasCapsule: Math.random() < 0.7,
          painted: true
        });
      }

      for (var i = stalks.length - 1; i >= 0; i--) {
        var st = stalks[i];
        if (st.age < 1) st.age = Math.min(1, st.age + 0.005);

        var sx = st.x * w, sy = st.y * h;
        if (activeBrush) {
          var dx = sx - mx, dy = sy - my;
          var d2 = dx * dx + dy * dy;
          if (state.pointer.down && state.pointer.shift && d2 < 2400) {
            stalks.splice(i, 1);
            continue;
          }
          if (d2 < 3600) {
            var fall = 1 - Math.sqrt(d2) / 60;
            st.bendV += (mvx * 0.014 + (dx >= 0 ? 0.04 : -0.04)) * fall;
          }
        }
        st.bendV += -st.bend * 0.08;
        st.bendV *= 0.86;
        st.bend = Math.max(-1.35, Math.min(1.35, st.bend + st.bendV));
      }

      for (var j = spores.length - 1; j >= 0; j--) {
        var sp = spores[j];
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vx *= 0.985;
        sp.life -= 0.016;
        if (sp.life <= 0) spores.splice(j, 1);
      }
    }

    function render() {
      var w = state.w, h = state.h, night = state.night;

      if (hasGL && simA) {
        var mdpr = mossDpr();
        var cw = Math.max(1, Math.round(w * mdpr));
        var ch = Math.max(1, Math.round(h * mdpr));
        if (glCanvas.width !== cw || glCanvas.height !== ch) {
          glCanvas.width = cw;
          glCanvas.height = ch;
        }
        gl.useProgram(displayProg);
        gl.bindVertexArray(quadVao);
        gl.viewport(0, 0, cw, ch);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, simA.tex);
        gl.uniform1i(dispLoc.uSim, 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, textTex);
        gl.uniform1i(dispLoc.uText, 1);

        gl.uniform2f(dispLoc.uRes, cw, ch);
        gl.uniform2f(dispLoc.uLight, lightX, lightY);
        gl.uniform1f(dispLoc.uAspect, w / Math.max(1, h));
        gl.uniform1f(dispLoc.uNight, night ? 1 : 0);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        // Clear transparent overlay canvas (zero GPU-to-Canvas2D readback stall!)
        ctx.clearRect(0, 0, w, h);
      } else {
        ctx.fillStyle = night ? '#0c0f12' : '#f4f0e7';
        ctx.fillRect(0, 0, w, h);
        drawTypography(ctx, w, h, state.text, night ? '#ebe4d6' : '#1d241e');
      }

      var t = reduceMotion ? 0 : state.time;
      var stemColor = night ? 'rgba(170,186,112,0.52)' : 'rgba(116,78,34,0.58)';
      var shadowColor = night ? 'rgba(0,0,0,0.38)' : 'rgba(18,28,12,0.22)';
      var capColor = night ? '#ebd074' : '#c68a2c';
      var shDx = -lightX * 2.4, shDy = lightY * 2.4;
      ctx.lineWidth = 0.85;
      ctx.lineCap = 'round';

      for (var i = 0; i < stalks.length; i++) {
        var st = stalks[i];
        if (st.age < 0.12) continue;
        var sx = st.x * w, sy = st.y * h;
        var len = st.len * st.age;
        var sway = Math.sin(t * 1.4 + st.phase) * 0.14 + st.lean + st.bend;
        var tipX = sx + Math.sin(sway) * len;
        var tipY = sy - Math.cos(sway * 0.6) * len;
        var ctrlX = sx + Math.sin(sway * 0.4) * len * 0.5;
        var ctrlY = sy - len * 0.62;

        ctx.strokeStyle = shadowColor;
        ctx.beginPath();
        ctx.moveTo(sx + shDx * 0.6, sy + shDy * 0.6);
        ctx.quadraticCurveTo(ctrlX + shDx, ctrlY + shDy, tipX + shDx * 1.3, tipY + shDy * 1.3);
        ctx.stroke();

        ctx.strokeStyle = stemColor;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
        ctx.stroke();

        if (st.hasCapsule && st.age > 0.45) {
          ctx.fillStyle = capColor;
          ctx.beginPath();
          ctx.ellipse(tipX, tipY, 1.65, 1.0, sway + 0.55, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (spores.length) {
        for (var k = 0; k < spores.length; k++) {
          var sp = spores[k];
          ctx.fillStyle = sp.mist
            ? (night ? '#9ad8b0' : '#4f7a44')
            : (night ? '#dfc06a' : '#65853b');
          ctx.globalAlpha = sp.life * (sp.mist ? 0.5 : 0.72);
          ctx.beginPath();
          ctx.arc(sp.x * w, sp.y * h, 1.6 * sp.life + 0.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      // Bioluminescent drifting fireflies around overgrown letters in Night mode
      if (night && fireflies.length && !reduceMotion) {
        for (var f = 0; f < fireflies.length; f++) {
          var ff = fireflies[f];
          var glow = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * ff.pulse + ff.phase));
          var fx = (ff.ax + Math.sin(t * ff.sx + ff.phase) * ff.rx) * w;
          var fy = (ff.ay + Math.cos(t * ff.sy + ff.phase * 1.3) * ff.ry) * h;
          var gr = 10 + glow * 7;
          var grad = ctx.createRadialGradient(fx, fy, 0, fx, fy, gr);
          var rgb = ff.warm ? '248,224,132' : '178,242,134';
          grad.addColorStop(0, 'rgba(' + rgb + ',' + (glow * 0.42) + ')');
          grad.addColorStop(0.4, 'rgba(' + rgb + ',' + (glow * 0.14) + ')');
          grad.addColorStop(1, 'rgba(' + rgb + ',0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(fx, fy, gr, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = ff.warm ? 'rgba(255,246,195,' + (glow * 0.92) + ')' : 'rgba(220,255,180,' + (glow * 0.9) + ')';
          ctx.beginPath();
          ctx.arc(fx, fy, 1.15 + glow * 0.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    return { alloc: alloc, reset: reset, onMaskChange: onMaskChange, step: step, render: render };
  })();

  // =========================================================================
  // MODE 2: INK (Morph) — Elastic India-Ink Particle Swarm
  // =========================================================================
  var ink = (function () {
    var MAX = isSmall ? 3400 : 6200;
    var px = new Float32Array(MAX);
    var py = new Float32Array(MAX);
    var vx = new Float32Array(MAX);
    var vy = new Float32Array(MAX);
    var tx = new Float32Array(MAX);
    var ty = new Float32Array(MAX);
    var bound = new Uint8Array(MAX);
    var sz = new Float32Array(MAX);
    var splashes = [];

    function alloc() {
      splashes.length = 0;
      for (var i = 0; i < MAX; i++) {
        px[i] = Math.random();
        py[i] = Math.random();
        sz[i] = 1.0 + Math.random() * 1.4;
      }
      assignTargets(true);
    }

    function assignTargets(snap) {
      var pts = [];
      for (var y = 0; y < simH; y++) {
        var r = y * simW;
        for (var x = 0; x < simW; x++) {
          if (mask[r + x]) pts.push(r + x);
        }
      }
      if (!pts.length) {
        for (var i = 0; i < MAX; i++) {
          if (bound[i]) {
            vx[i] += (Math.random() - 0.5) * 0.015;
            vy[i] -= Math.random() * 0.012;
          }
          bound[i] = 0;
        }
        return;
      }

      var step = Math.max(1, pts.length / MAX);
      for (var k = 0; k < MAX; k++) {
        var pIdx = pts[Math.min(pts.length - 1, Math.floor(k * step))];
        var nx = ((pIdx % simW) + Math.random()) / simW;
        var ny = (((pIdx / simW) | 0) + Math.random()) / simH;
        if (!bound[k] || snap) {
          if (snap) {
            px[k] = nx + (Math.random() - 0.5) * 0.06;
            py[k] = ny + (Math.random() - 0.5) * 0.06;
            vx[k] = 0; vy[k] = 0;
          } else {
            vx[k] += (Math.random() - 0.5) * 0.01;
            vy[k] += (Math.random() - 0.5) * 0.01;
          }
        }
        tx[k] = nx;
        ty[k] = ny;
        bound[k] = 1;
      }
    }

    function onMaskChange(added, removed, isDelete, fromTyping) {
      if (fromTyping && (added.length || removed.length || state.lastChar === ' ' || state.lastChar === '\n')) {
        sound.inkKey(isDelete);
      }
      if (isDelete) {
        for (var i = 0; i < MAX; i++) {
          var gx = Math.max(0, Math.min(simW - 1, (px[i] * simW) | 0));
          var gy = Math.max(0, Math.min(simH - 1, (py[i] * simH) | 0));
          if (!mask[gy * simW + gx]) {
            vx[i] += (Math.random() - 0.5) * 0.022;
            vy[i] += (Math.random() - 0.5) * 0.022 - 0.005;
          }
        }
      }
      assignTargets(false);
      // Keystroke birth: ink splatter pop around newly typed glyph, or gentle breeze on Space/Enter
      if (fromTyping && !isDelete) {
        if (added.length) {
          var sx = 0, sy = 0;
          var sampleStep = Math.max(1, (added.length / 120) | 0);
          var count = 0;
          for (var a = 0; a < added.length; a += sampleStep) {
            var ai = added[a];
            sx += (ai % simW) / simW;
            sy += ((ai / simW) | 0) / simH;
            count++;
          }
          var cx = sx / Math.max(1, count);
          var cy = sy / Math.max(1, count);
          for (var p = 0; p < MAX; p++) {
            var dtx = tx[p] - cx, dty = ty[p] - cy;
            if (dtx * dtx + dty * dty < 0.014) {
              var ang = Math.random() * Math.PI * 2;
              var sp = 0.006 + Math.random() * 0.018;
              px[p] = cx + Math.cos(ang) * 0.012;
              py[p] = cy + Math.sin(ang) * 0.012;
              vx[p] = Math.cos(ang) * sp;
              vy[p] = Math.sin(ang) * sp;
            }
          }
          for (var s = 0; s < 10; s++) {
            var sa = Math.random() * Math.PI * 2;
            var sd = 0.004 + Math.random() * 0.014;
            if (splashes.length > 60) splashes.shift();
            splashes.push({
              x: cx, y: cy,
              vx: Math.cos(sa) * sd, vy: Math.sin(sa) * sd,
              r: 1.0 + Math.random() * 2.2,
              life: 1
            });
          }
        } else if (state.lastChar === ' ' || state.lastChar === '\n') {
          for (var b = 0; b < MAX; b++) {
            vx[b] += 0.004 + Math.random() * 0.004;
            vy[b] += (Math.random() - 0.5) * 0.003;
          }
        }
      }
    }

    function reset() {
      splashes.length = 0;
      assignTargets(false);
      for (var i = 0; i < MAX; i++) {
        var ang = Math.random() * Math.PI * 2;
        var spd = 0.012 + Math.random() * 0.032;
        vx[i] += Math.cos(ang) * spd;
        vy[i] += Math.sin(ang) * spd;
      }
    }

    function step() {
      var mx = state.pointer.x / Math.max(1, state.w);
      var my = state.pointer.y / Math.max(1, state.h);
      var mvx = state.pointer.vx / Math.max(1, state.w);
      var mvy = state.pointer.vy / Math.max(1, state.h);
      var activeWind = state.pointer.inside || state.pointer.down;
      var windR2 = state.pointer.down ? 0.045 : 0.022;
      var spring = reduceMotion ? 0.14 : 0.075;

      if (activeWind) {
        sound.inkSwoosh(Math.hypot(state.pointer.vx, state.pointer.vy));
      }

      for (var i = 0; i < MAX; i++) {
        if (bound[i]) {
          vx[i] += (tx[i] - px[i]) * spring;
          vy[i] += (ty[i] - py[i]) * spring;
        } else {
          vy[i] -= 0.00004;
        }

        if (activeWind) {
          var dx = px[i] - mx;
          var dy = py[i] - my;
          var d2 = dx * dx + dy * dy;
          if (d2 < windR2 && d2 > 1e-6) {
            var falloff = 1 - d2 / windR2;
            var d = Math.sqrt(d2);
            var swirl = (state.pointer.down ? 0.0075 : 0.0028) * falloff;
            vx[i] += (-dy / d) * swirl + (dx / d) * swirl * 0.35 + mvx * falloff * 0.65;
            vy[i] += (dx / d) * swirl + (dy / d) * swirl * 0.35 + mvy * falloff * 0.65;
          }
        }

        vx[i] *= 0.86;
        vy[i] *= 0.86;
        px[i] += vx[i];
        py[i] += vy[i];
      }

      for (var s = splashes.length - 1; s >= 0; s--) {
        var sp = splashes[s];
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vx *= 0.84;
        sp.vy *= 0.84;
        sp.life -= 0.022;
        if (sp.life <= 0) splashes.splice(s, 1);
      }
    }

    function render() {
      var night = state.night;
      ctx.fillStyle = night ? '#0b0d10' : '#f5f2ea';
      ctx.fillRect(0, 0, state.w, state.h);

      ctx.strokeStyle = night ? 'rgba(239,232,216,0.88)' : 'rgba(22,25,23,0.88)';
      ctx.fillStyle = night ? '#efe8d8' : '#161917';

      var w = state.w, h = state.h;
      ctx.beginPath();
      for (var i = 0; i < MAX; i++) {
        var x = px[i] * w, y = py[i] * h;
        var spx = vx[i] * w, spy = vy[i] * h;
        var speed2 = spx * spx + spy * spy;
        if (speed2 > 4) {
          ctx.moveTo(x, y);
          ctx.lineTo(x - spx * 2.1, y - spy * 2.1);
        } else {
          var s = sz[i];
          ctx.fillRect(x, y, s, s);
        }
      }
      ctx.lineWidth = 1.25;
      ctx.stroke();

      if (splashes.length) {
        for (var k = 0; k < splashes.length; k++) {
          var sp = splashes[k];
          ctx.globalAlpha = sp.life * 0.72;
          ctx.beginPath();
          ctx.arc(sp.x * w, sp.y * h, sp.r * (0.5 + sp.life * 0.5), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    return { alloc: alloc, reset: reset, onMaskChange: onMaskChange, step: step, render: render };
  })();

  // =========================================================================
  // MODE 3: CHIME — Typographic Acoustic Terrain + WebAudio Marimba Chimes
  // =========================================================================
  var chime = (function () {
    var balls = [];
    var ripples = [];
    var spawnTick = 0;

    function unlockAudio() { sound.unlock(); }
    function playChime(xNorm, energy) { sound.chimeNote(xNorm, energy, false); }

    function spawnBall(xNorm, yNorm, forceBrass) {
      if (balls.length >= 44) balls.shift();
      balls.push({
        x: xNorm != null ? xNorm : 0.16 + Math.random() * 0.68,
        y: yNorm != null ? yNorm : 0.04,
        vx: (Math.random() - 0.5) * 0.0022,
        vy: 0.001 + Math.random() * 0.0015,
        brass: forceBrass != null ? !!forceBrass : Math.random() < 0.6,
        trail: []
      });
    }

    function alloc() { reset(); }
    function reset() {
      balls.length = 0;
      ripples.length = 0;
      for (var i = 0; i < 10; i++) spawnBall(0.2 + i * 0.065, 0.06 + Math.random() * 0.12);
    }

    function onMaskChange(added, removed, isDelete, fromTyping) {
      if (!fromTyping) return;
      sound.unlock();
      if (isDelete) {
        sound.chimeNote(0, 0.32, true);
        return;
      }
      var code = state.lastChar ? state.lastChar.charCodeAt(0) : state.text.length;
      sound.chimeNote(code, 0.72, true);
      if (added.length) {
        var sx = 0, minY = 1, count = 0;
        var sampleStep = Math.max(1, (added.length / 100) | 0);
        for (var i = 0; i < added.length; i += sampleStep) {
          var idx = added[i];
          var gx = (idx % simW) / simW;
          var gy = ((idx / simW) | 0) / simH;
          sx += gx;
          if (gy < minY) minY = gy;
          count++;
        }
        var cx = sx / Math.max(1, count);
        spawnBall(cx, Math.max(0.04, minY - 0.09), true);
        ripples.push({ x: cx, y: minY, r: 0, maxR: 0.09, life: 1, brass: true });
      }
    }

    function step() {
      spawnTick++;
      if (!reduceMotion && spawnTick % 16 === 0 && balls.length < 32) spawnBall();
      if (state.pointer.down && spawnTick % 5 === 0) {
        sound.unlock();
        spawnBall(state.pointer.x / Math.max(1, state.w), state.pointer.y / Math.max(1, state.h));
      }

      var gravity = 0.00028;
      for (var i = balls.length - 1; i >= 0; i--) {
        var b = balls[i];
        b.vy += gravity;
        b.x += b.vx;
        b.y += b.vy;

        b.trail.push(b.x, b.y);
        if (b.trail.length > 36) b.trail.splice(0, 2);

        var gx = Math.round(b.x * simW);
        var gy = Math.round(b.y * simH);
        if (gx > 1 && gx < simW - 2 && gy > 1 && gy < simH - 2 && mask[gy * simW + gx]) {
          var idx = gy * simW + gx;
          var nx = halo[idx - 1] - halo[idx + 1];
          var ny = halo[idx - simW] - halo[idx + simW];
          var len = Math.hypot(nx, ny);
          if (len > 1e-4) { nx /= len; ny /= len; }
          else { nx = 0; ny = -1; }

          var vn = b.vx * nx + b.vy * ny;
          if (vn < 0) {
            var impact = -vn;
            b.vx = (b.vx - 1.76 * vn * nx) + (Math.random() - 0.5) * 0.0006;
            b.vy = (b.vy - 1.76 * vn * ny);
            b.x += nx * (2.2 / simW);
            b.y += ny * (2.2 / simH);

            if (impact > 0.0022) {
              ripples.push({ x: b.x, y: b.y, r: 0, maxR: 0.055 + Math.min(0.08, impact * 6), life: 1, brass: b.brass });
              playChime(b.x, Math.min(1, impact * 45));
            }
          } else {
            b.x += nx * (2 / simW);
            b.y += ny * (2 / simH);
          }
        }

        if (b.y > 1.06 || b.x < -0.05 || b.x > 1.05) balls.splice(i, 1);
      }

      for (var r = ripples.length - 1; r >= 0; r--) {
        var rp = ripples[r];
        rp.r += 0.0028;
        rp.life = 1 - rp.r / rp.maxR;
        if (rp.life <= 0) ripples.splice(r, 1);
      }
    }

    function render() {
      var night = state.night;
      var w = state.w, h = state.h;
      ctx.fillStyle = night ? '#0e1013' : '#f5f2ea';
      ctx.fillRect(0, 0, w, h);

      drawTypography(ctx, w, h, state.text, night ? '#efeae0' : '#1d241e');

      var minDim = Math.min(w, h);
      for (var r = 0; r < ripples.length; r++) {
        var rp = ripples[r];
        var rx = rp.x * w, ry = rp.y * h;
        var base = rp.r * minDim;
        ctx.strokeStyle = rp.brass
          ? (night ? 'rgba(218,176,92,' : 'rgba(154,112,38,') + (rp.life * 0.55) + ')'
          : (night ? 'rgba(239,234,224,' : 'rgba(46,107,70,') + (rp.life * 0.45) + ')';
        ctx.lineWidth = 1;
        for (var ring = 0; ring < 3; ring++) {
          var rad = base - ring * 9;
          if (rad > 1) {
            ctx.beginPath();
            ctx.arc(rx, ry, rad, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      for (var i = 0; i < balls.length; i++) {
        var b = balls[i];
        var color = b.brass ? (night ? '#e2b659' : '#9c6e22') : (night ? '#f4efe4' : '#2e6b46');
        ctx.fillStyle = color;
        for (var t = 0; t < b.trail.length; t += 2) {
          ctx.globalAlpha = (t / b.trail.length) * 0.45;
          ctx.fillRect(b.trail[t] * w - 0.75, b.trail[t + 1] * h - 0.75, 1.5, 1.5);
        }
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(b.x * w, b.y * h, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    return { alloc: alloc, reset: reset, onMaskChange: onMaskChange, step: step, render: render, unlockAudio: unlockAudio };
  })();

  var MODES = { moss: moss, ink: ink, chime: chime };

  // ---------- resize & lifecycle ----------
  function syncKeyboardOffset() {
    var vv = window.visualViewport;
    if (!vv) return;
    var sameWidth = state.w > 0 && Math.abs(window.innerWidth - state.w) < 4;
    var baseH = sameWidth ? Math.max(window.innerHeight, state.h) : window.innerHeight;
    var kb = Math.max(0, Math.round(baseH - vv.height - vv.offsetTop));
    kb = kb > 40 ? kb : 0;
    document.documentElement.style.setProperty('--kb', kb + 'px');
    if (Math.abs(kb - state.kb) > 12) {
      state.kb = kb;
      if (state.w > 0 && state.h > 0 && simW > 0 && simH > 0) {
        rebuildMask(false);
        if (state.mode === 'ink') ink.onMaskChange([], [], false);
        if (state.mode === 'moss') {
          var allEdges = [];
          for (var i = 0, n = simW * simH; i < n; i++) if (edge[i]) allEdges.push(i);
          moss.onMaskChange(allEdges, [], false);
        }
      }
    }
  }

  function resize() {
    var nextCssW = window.innerWidth;
    var nextCssH = window.innerHeight;
    // On mobile, address bar show/hide and keyboard open/close change innerHeight while width stays fixed;
    // never reallocate/wipe painted moss or running sims when only vertical chrome height shifts.
    if (state.w > 0 && Math.abs(state.w - nextCssW) < 4 && Math.min(nextCssW, nextCssH) < 700) {
      syncKeyboardOffset();
      return;
    }

    isSmall = Math.min(nextCssW, nextCssH) < 700;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.w = nextCssW;
    state.h = nextCssH;
    syncKeyboardOffset();
    canvas.width = Math.max(1, Math.round(state.w * state.dpr));
    canvas.height = Math.max(1, Math.round(state.h * state.dpr));
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    var aspect = state.w / Math.max(1, state.h);
    var nextW = aspect >= 1 ? 336 : Math.max(180, Math.round(320 * aspect));
    var nextH = Math.max(160, Math.round(nextW / Math.max(0.45, aspect)));
    if (nextW !== simW || nextH !== simH) {
      simW = nextW; simH = nextH;
      maskCanvas.width = simW; maskCanvas.height = simH;
      mask = new Uint8Array(simW * simH);
      prevMask = new Uint8Array(simW * simH);
      edge = new Uint8Array(simW * simH);
      halo = new Float32Array(simW * simH);
      haloTmp = new Float32Array(simW * simH);
      rebuildMask(false);
      Object.keys(MODES).forEach(function (k) { MODES[k].alloc(); });
    } else {
      rebuildMask(false);
      moss.onMaskChange([], [], false);
    }
  }

  function setMode(next) {
    if (!MODES[next]) return;
    var changed = state.mode !== next;
    state.mode = next;
    if (glstage) glstage.style.display = next === 'moss' ? '' : 'none';
    modeBtns.forEach(function (b) {
      var active = b.dataset.mode === next;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    hintEl.textContent = HINTS[next];
    resetBtn.textContent = next === 'moss' ? 'Regrow' : next === 'ink' ? 'Shatter' : 'Clear';
    if (changed) sound.unlock();
    if (!changed) return;
    if (next === 'ink') ink.onMaskChange([], [], false);
    if (next === 'moss') {
      var allEdges = [];
      for (var i = 0, n = simW * simH; i < n; i++) if (edge[i]) allEdges.push(i);
      moss.onMaskChange(allEdges, [], false);
    }
  }

  function setNight(on) {
    state.night = !!on;
    document.documentElement.classList.toggle('night', state.night);
    nightBtn.setAttribute('aria-pressed', String(state.night));
    nightBtn.textContent = state.night ? 'Day' : 'Night';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.night ? '#0b0d10' : '#f5f2ea');
  }

  // ---------- seamless live typing ----------
  var suppressBlur = false;
  var lastWasTouch = false;
  var downX = 0, downY = 0;

  function focusTypebox(forceReopen) {
    if (forceReopen && document.activeElement === typebox) {
      suppressBlur = true;
      typebox.blur();
      suppressBlur = false;
    }
    typebox.focus({ preventScroll: true });
    var end = typebox.value.length;
    try { typebox.setSelectionRange(end, end); } catch (e) {}
  }

  typebox.addEventListener('focus', syncKeyboardOffset);
  typebox.addEventListener('blur', function () {
    if (suppressBlur) return;
    state.kb = 0;
    document.documentElement.style.setProperty('--kb', '0px');
    if (simW > 0 && simH > 0) {
      rebuildMask(false);
      if (state.mode === 'ink') ink.onMaskChange([], [], false);
      if (state.mode === 'moss') moss.onMaskChange([], [], false);
    }
  });

  typebox.addEventListener('input', function () {
    markPlaying();
    sound.unlock();
    var cleaned = typebox.value.toUpperCase().slice(0, 42);
    if (cleaned !== typebox.value) typebox.value = cleaned;
    state.lastChar = cleaned.length > state.text.length ? cleaned.charAt(cleaned.length - 1) : '';
    state.text = cleaned;
    rebuildMask(true);
  });

  window.addEventListener('keydown', function (e) {
    sound.unlock();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.activeElement === typebox) return;
    if (e.key === 'Backspace' || e.key === 'Enter' || e.key.length === 1) {
      focusTypebox(false);
    }
  });

  // ---------- pointer interaction ----------
  function updatePointer(e) {
    var nx = e.clientX, ny = e.clientY;
    state.pointer.vx = nx - state.pointer.x;
    state.pointer.vy = ny - state.pointer.y;
    state.pointer.x = nx;
    state.pointer.y = ny;
    state.pointer.shift = !!e.shiftKey;
  }

  // Keep mobile keyboard open once it is already visible, without blocking first-tap activation
  canvas.addEventListener('touchstart', function (e) {
    lastWasTouch = true;
    sound.unlock();
    if (document.activeElement === typebox && state.kb > 0) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('mousedown', function (e) {
    if (!lastWasTouch && document.activeElement === typebox) e.preventDefault();
  });

  canvas.addEventListener('pointerdown', function (e) {
    lastWasTouch = e.pointerType === 'touch';
    sound.unlock();
    if (document.activeElement === typebox && (!lastWasTouch || state.kb > 0)) e.preventDefault();
    if (!lastWasTouch) {
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    }
    state.pointer.down = true;
    state.pointer.tapFrames = 5;
    state.pointer.inside = true;
    downX = state.pointer.x = e.clientX;
    downY = state.pointer.y = e.clientY;
    state.pointer.vx = 0; state.pointer.vy = 0;
    state.pointer.shift = !!e.shiftKey;
    markPlaying();
    if (!lastWasTouch && document.activeElement !== typebox) focusTypebox(false);
  });
  // Let clean taps go straight to click (opens keyboard in 1 tap on iOS & Android);
  // only fall back to touchend when user dragged so click won't fire.
  canvas.addEventListener('touchend', function () {
    var moved = Math.hypot(state.pointer.x - downX, state.pointer.y - downY);
    if (state.kb === 0 && moved > 12) focusTypebox(true);
  });
  canvas.addEventListener('click', function () {
    if (document.activeElement !== typebox || (lastWasTouch && state.kb === 0)) {
      focusTypebox(lastWasTouch && state.kb === 0);
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    state.pointer.inside = true;
    updatePointer(e);
  });
  canvas.addEventListener('pointerup', function () { state.pointer.down = false; });
  canvas.addEventListener('pointercancel', function () { state.pointer.down = false; });
  canvas.addEventListener('pointerleave', function () { state.pointer.inside = false; state.pointer.down = false; });

  // ---------- controls ----------
  // Keep focus on #typebox when tapping pills so switching modes never dismisses the mobile keyboard
  function wirePill(btn, fn) {
    btn.addEventListener('pointerdown', function (e) { e.preventDefault(); });
    btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    btn.addEventListener('click', function () {
      var keepKb = state.kb > 0 || document.activeElement === typebox;
      fn();
      if (keepKb) focusTypebox(false);
    });
  }

  modeBtns.forEach(function (b) {
    wirePill(b, function () { setMode(b.dataset.mode); });
  });
  wirePill(nightBtn, function () { setNight(!state.night); });
  wirePill(resetBtn, function () { MODES[state.mode].reset(); });

  window.addEventListener('themechange', function () {
    setNight(!document.documentElement.classList.contains('light'));
  });
  window.addEventListener('resize', resize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncKeyboardOffset);
    window.visualViewport.addEventListener('scroll', syncKeyboardOffset);
  }

  // ---------- boot ----------
  resize();
  setMode('moss');
  if (!isSmall) focusTypebox(false);

  function loop() {
    state.time += 0.016;
    MODES[state.mode].step();
    MODES[state.mode].render();
    state.pointer.vx *= 0.7;
    state.pointer.vy *= 0.7;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
