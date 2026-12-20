// Typo: words that take root as you type.
// Plain WebGL2 + Canvas2D + WebAudio, zero dependencies, no build step.
// Three independent material engines (MODES.moss, .ink, .chime) share
// one live-as-you-type glyph layout so any mode can be subtracted cleanly.
(function () {
  'use strict';

  var canvas = document.getElementById('stage');
  var ctx = canvas.getContext('2d', { alpha: false });
  var typebox = document.getElementById('typebox');
  var nightBtn = document.getElementById('nightBtn');
  var resetBtn = document.getElementById('resetBtn');
  var hintEl = document.getElementById('hint');
  var modeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-mode]'));

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- shared state ----------
  var state = {
    text: (typebox.value || 'TYPO').toUpperCase(),
    prevTextLen: (typebox.value || 'TYPO').length,
    mode: 'moss',
    night: document.documentElement.classList.contains('night'),
    playing: false,
    w: 0, h: 0, dpr: 1, kb: 0,
    time: 0,
    pointer: { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, down: false, shift: false, inside: false }
  };

  var HINTS = {
    moss: 'Type anywhere · Brush moss or drag to mist · Shift-drag to scrape · Backspace dries',
    ink: 'Type anywhere · Sweep cursor for wind · Backspace bursts to smoke',
    chime: 'Type anywhere · Click to drop marbles · Backspace frees trapped balls'
  };

  function markPlaying() {
    if (state.playing) return;
    state.playing = true;
    document.body.classList.add('playing');
  }

  // ---------- typography layout & shared glyph mask ----------
  var simW = 320, simH = 200;
  var maskCanvas = document.createElement('canvas');
  var maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
  var mask = new Uint8Array(simW * simH);
  var prevMask = new Uint8Array(simW * simH);
  var edge = new Uint8Array(simW * simH);
  var halo = new Float32Array(simW * simH);
  var haloTmp = new Float32Array(simW * simH);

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
      MODES[state.mode].onMaskChange(added, removed, isDelete);
    }
    state.prevTextLen = state.text.length;
  }

  // =========================================================================
  // MODE 1: MOSS — WebGL2 3D-Lit Velvety Monsoon Moss + Brushable Sporophytes
  // =========================================================================
  var moss = (function () {
    // shortcut: uses RGBA8 ping-pong textures with stochastic dithered growth so it works on 100% of WebGL2 GPUs without EXT_color_buffer_float; upgrade to R16F if sub-frame scientific precision is ever needed.
    var glCanvas = document.createElement('canvas');
    var gl = null;
    var textCanvas = document.createElement('canvas');
    var textCtx = textCanvas.getContext('2d');

    var growW = 512, growH = 320;
    var growProg = null, displayProg = null, clearProg = null;
    var quadVao = null;
    var simA = null, simB = null, textTex = null;
    var frameSeed = 0;
    var hasGL = false;

    // Brushable sporophyte hair-stalks & Backspace spores
    var stalks = [];
    var spores = [];
    var MAX_STALKS = 260;

    var VS = '#version 300 es\n' +
      'in vec2 aPos; out vec2 vUv;\n' +
      'void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';

    // Shared procedural botanical noise: soft overlapping pillows + 5-pointed gametophyte leaf rosettes
    var NOISE_GLSL =
      'float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }\n' +
      'vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }\n' +
      'float vnoise(vec2 p){\n' +
      '  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);\n' +
      '  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0));\n' +
      '  float c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));\n' +
      '  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n' +
      '}\n' +
      'float fbm(vec2 p){\n' +
      '  float v = 0.0, a = 0.5;\n' +
      '  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);\n' +
      '  for(int i = 0; i < 4; i++){ v += a * vnoise(p); p = rot * p * 2.03 + 17.1; a *= 0.5; }\n' +
      '  return v;\n' +
      '}\n' +
      '// Soft bulbous overlapping moss cushion pillows (no hard rock cracks)\n' +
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
      '// Tiny 5-pointed star-shaped botanical moss gametophyte leaf-rosettes\n' +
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

    // Simulation step: R = tight stroke moisture, G = pillow thickness, B = damp mineral stain
    var GROW_FS = '#version 300 es\nprecision highp float;\n' +
      'in vec2 vUv; out vec4 o;\n' +
      'uniform sampler2D uSim, uText;\n' +
      'uniform vec2 uTexel;\n' +
      'uniform float uAspect, uSeed, uWarmup;\n' +
      'uniform vec4 uBrush;\n' +
      NOISE_GLSL +
      'void main(){\n' +
      '  vec4 s = texture(uSim, vUv);\n' +
      '  float R = s.r, G = s.g, B = s.b;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  float tL = texture(uText, vUv - vec2(uTexel.x * 2.0, 0.0)).a;\n' +
      '  float tR = texture(uText, vUv + vec2(uTexel.x * 2.0, 0.0)).a;\n' +
      '  float tU = texture(uText, vUv + vec2(0.0, uTexel.y * 2.0)).a;\n' +
      '  float tD = texture(uText, vUv - vec2(0.0, uTexel.y * 2.0)).a;\n' +
      '  float contour = clamp(abs(txt - (tL + tR + tU + tD) * 0.25) * 3.8, 0.0, 1.0);\n' +
      '  vec4 nL = texture(uSim, vUv - vec2(uTexel.x, 0.0));\n' +
      '  vec4 nR = texture(uSim, vUv + vec2(uTexel.x, 0.0));\n' +
      '  vec4 nU = texture(uSim, vUv + vec2(0.0, uTexel.y));\n' +
      '  vec4 nD = texture(uSim, vUv - vec2(0.0, uTexel.y));\n' +
      '  vec4 nUL = texture(uSim, vUv + vec2(-uTexel.x, uTexel.y));\n' +
      '  vec4 nUR = texture(uSim, vUv + vec2(uTexel.x, uTexel.y));\n' +
      '  vec4 nDL = texture(uSim, vUv + vec2(-uTexel.x, -uTexel.y));\n' +
      '  vec4 nDR = texture(uSim, vUv + vec2(uTexel.x, -uTexel.y));\n' +
      '  float rBlur = (R * 3.0 + nL.r + nR.r + nU.r * 1.15 + nD.r * 0.95 + (nUL.r + nUR.r + nDL.r + nDR.r) * 0.45) / 8.9;\n' +
      '  float maxG = max(max(max(nL.g, nR.g), max(nU.g * 1.03, nD.g)), max(max(nUL.g, nUR.g), max(nDL.g, nDR.g)));\n' +
      '  float avgG = (nL.g + nR.g + nU.g + nD.g) * 0.25;\n' +
      '  // Static organic colony lobes: lush pillows crown the strokes while leaving bare carved slate & crisp counters\n' +
      '  vec2 p = vec2(vUv.x * uAspect, vUv.y);\n' +
      '  vec2 warp = vec2(fbm(p * 5.2), fbm(p * 5.2 + 9.2)) * 0.24;\n' +
      '  float hab = fbm((p + warp) * 8.2) * 0.62 + softPillows((p + warp * 0.45) * 11.0).x * 0.38;\n' +
      '  float dither = hash12(vUv * 719.0 + uSeed);\n' +
      '  // Tight moisture halo (~3-5px outside stroke) keeps counters (P, O, A, E) and kerning gaps razor-legible\n' +
      '  float wick = 0.88 + 0.055 * smoothstep(0.45, 0.78, hab);\n' +
      '  float targetR = max(rBlur * wick, txt * 0.96);\n' +
      '  R = mix(R, targetR, 0.58);\n' +
      '  if(txt < 0.05 && R > 0.0) R = max(0.0, R - 0.018);\n' +
      '  float seedProb = (contour * 0.38 + txt * 0.03) * smoothstep(0.32, 0.68, hab);\n' +
      '  if(uWarmup > 0.5) seedProb *= (1.50 - vUv.x * 0.65);\n' +
      '  float creepProb = smoothstep(0.28, 0.62, R) * smoothstep(0.015, 0.24, maxG) * smoothstep(0.28, 0.64, hab) * 0.55;\n' +
      '  float thickProb = smoothstep(0.015, 0.25, G) * smoothstep(0.30, 0.68, R) * (0.26 + 0.22 * hab);\n' +
      '  float growRate = max(seedProb, max(creepProb, thickProb));\n' +
      '  // Grow lush pillows on the letterforms + tiny subtle fringe overhang, never bridging gaps or closing counters\n' +
      '  float onLetter = txt * (0.28 + 0.70 * smoothstep(0.28, 0.66, hab));\n' +
      '  float tinyFringe = (1.0 - txt) * smoothstep(0.42, 0.76, R) * smoothstep(0.52, 0.80, hab) * 0.65;\n' +
      '  float maxCap = clamp(onLetter + tinyFringe, 0.0, 0.95);\n' +
      '  if(G < maxCap && dither < growRate) G = min(maxCap, G + (G < 0.06 ? 0.055 : 0.022));\n' +
      '  if(avgG > G + 0.04 && R > 0.34 && dither < 0.30) G = min(maxCap, G + 0.014);\n' +
      '  // Quickly clear stale moss where text shifted or was backspaced so newly typed words stay crisp\n' +
      '  if(G > maxCap + 0.02 && txt < 0.05) G = max(maxCap, G - (R < 0.25 ? 0.055 : 0.025));\n' +
      '  B = max(B - (dither < 0.14 ? 0.006 : 0.0), max(R * 0.38, G * 0.55));\n' +
      '  if(abs(uBrush.w) > 0.5){\n' +
      '    vec2 bp = (vUv - uBrush.xy) * vec2(uAspect, 1.0);\n' +
      '    float bd = length(bp);\n' +
      '    if(bd < uBrush.z){\n' +
      '      float fall = smoothstep(uBrush.z, 0.0, bd);\n' +
      '      if(uBrush.w > 0.0){\n' +
      '        R = max(R, fall * 0.96);\n' +
      '        if(dither < fall * 0.62) G = min(0.95, G + 0.055 * (0.55 + hab));\n' +
      '      } else {\n' +
      '        G *= (1.0 - fall * 0.88);\n' +
      '        R *= (1.0 - fall * 0.55);\n' +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  o = vec4(clamp(R, 0.0, 1.0), clamp(G, 0.0, 1.0), clamp(B, 0.0, 1.0), 1.0);\n' +
      '}';

    // Full-Retina Macro Photographic Moss Shader:
    // weathered stone + soft overlapping pillows + 5-pointed leaf rosettes + peat crevices + velvet sheen + wet dew glints
    var DISPLAY_FS = '#version 300 es\nprecision highp float;\n' +
      'in vec2 vUv; out vec4 o;\n' +
      'uniform sampler2D uSim, uText;\n' +
      'uniform vec2 uRes;\n' +
      'uniform float uAspect, uNight;\n' +
      NOISE_GLSL +
      'float mossHeight(vec2 uv, out float cov, out float rosette, out float pillowVal, out float youngEdge){\n' +
      '  float g = texture(uSim, uv).g;\n' +
      '  vec2 p = vec2(uv.x * uAspect, uv.y);\n' +
      '  vec2 warp = vec2(vnoise(p * 12.0), vnoise(p * 12.0 + 7.3)) * 0.085;\n' +
      '  vec2 pilA = softPillows((p + warp) * 12.5);\n' +
      '  vec2 pilB = softPillows((p + warp * 0.6) * 26.0 + 4.1);\n' +
      '  float clumps = fbm((p + warp) * 38.0);\n' +
      '  // Two scales of star-shaped botanical moss leaf-rosettes + fine velvet fuzz\n' +
      '  float rosA = leafRosettes((p + warp * 0.3) * 92.0);\n' +
      '  float rosB = leafRosettes((p + warp * 0.2) * 195.0 + 11.4);\n' +
      '  float fuzzGrain = vnoise(p * 390.0);\n' +
      '  rosette = rosA * 0.52 + rosB * 0.34 + fuzzGrain * 0.14;\n' +
      '  pillowVal = clamp(pilA.x * 0.62 + pilB.x * 0.38, 0.0, 1.0) * (0.45 + 0.55 * pilA.y);\n' +
      '  // Ragged individual leafy fringe breaking the colony silhouette\n' +
      '  float edgeNoise = (clumps - 0.5) * 0.18 + (rosette - 0.5) * 0.20;\n' +
      '  cov = smoothstep(0.07, 0.20, g + edgeNoise);\n' +
      '  youngEdge = smoothstep(0.06, 0.30, g) * (1.0 - smoothstep(0.38, 0.72, g));\n' +
      '  float domeHeight = smoothstep(0.04, 0.82, g);\n' +
      '  return cov * (0.14 + 0.86 * domeHeight) * (0.46 * pillowVal + 0.22 * clumps + 0.32 * rosette);\n' +
      '}\n' +
      'void main(){\n' +
      '  vec4 sim = texture(uSim, vUv);\n' +
      '  float damp = sim.r, thick = sim.g, stain = sim.b;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  vec2 p = vec2(vUv.x * uAspect, vUv.y);\n' +
      '  // 1. Tactile raw cotton-stone paper (day) or wet dark basalt (night)\n' +
      '  float grainFine = vnoise(p * 270.0);\n' +
      '  float grainMed = fbm(p * 20.0);\n' +
      '  float fiber = vnoise(vec2(p.x * 160.0, p.y * 42.0)) * 0.5 + vnoise(vec2(p.x * 48.0, p.y * 155.0)) * 0.5;\n' +
      '  float speck = smoothstep(0.86, 0.99, hash12(floor(vUv * uRes * 0.5)));\n' +
      '  vec3 stoneDay = vec3(0.952, 0.938, 0.904) - (grainMed - 0.5) * 0.052 - (grainFine - 0.5) * 0.026 - (fiber - 0.5) * 0.018 - speck * 0.022;\n' +
      '  vec3 stoneNight = vec3(0.050, 0.060, 0.070) + (grainMed - 0.5) * 0.025 + (grainFine - 0.5) * 0.015;\n' +
      '  vec3 ground = mix(stoneDay, stoneNight, uNight);\n' +
      '  float lightGrad = 1.0 - length((vUv - vec2(0.30, 0.74)) * vec2(0.72, 0.85)) * 0.17;\n' +
      '  ground *= lightGrad;\n' +
      '  // Organic capillary dampness & pale mineral stain halo around damp moss\n' +
      '  float wetNoise = 0.72 + 0.28 * fbm(p * 30.0);\n' +
      '  float wet = clamp((damp * 0.68 + stain * 0.34) * wetNoise, 0.0, 1.0);\n' +
      '  vec3 wetTint = mix(vec3(0.75, 0.76, 0.70), vec3(0.52, 0.58, 0.56), uNight);\n' +
      '  ground = mix(ground, ground * wetTint, wet * 0.60);\n' +
      '  // 2. Weathered carved slate/basalt typography (belongs to the same physical world as the moss)\n' +
      '  vec2 px = 1.0 / uRes;\n' +
      '  float txtUL = texture(uText, vUv + vec2(-px.x * 1.8, px.y * 1.8)).a;\n' +
      '  float txtDR = texture(uText, vUv + vec2(px.x * 1.8, -px.y * 1.8)).a;\n' +
      '  float slateTex = fbm(p * 34.0);\n' +
      '  float slateMicro = vnoise(p * 210.0);\n' +
      '  vec3 inkDay = vec3(0.145, 0.162, 0.148) + (slateTex - 0.5) * 0.075 + (slateMicro - 0.5) * 0.032;\n' +
      '  inkDay *= (1.0 - damp * 0.28); // wet slate darkens near moss\n' +
      '  vec3 inkNight = vec3(0.865, 0.842, 0.785) - (slateTex - 0.5) * 0.07 - (slateMicro - 0.5) * 0.03;\n' +
      '  vec3 inkCol = mix(inkDay, inkNight, uNight);\n' +
      '  vec3 baseCol = mix(ground, inkCol, txt);\n' +
      '  baseCol -= clamp(txt - txtUL, 0.0, 1.0) * mix(0.11, 0.16, uNight);\n' +
      '  baseCol += clamp(txt - txtDR, 0.0, 1.0) * mix(0.05, 0.07, uNight);\n' +
      '  // 3. Soft 5-tap grounded directional cast shadow thrown by overhanging pillows onto stone & letter\n' +
      '  vec2 sunUV = vec2(-0.52 / uAspect, 0.64);\n' +
      '  float sh = texture(uSim, vUv + sunUV * 0.0040).g * 0.34 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0085).g * 0.28 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0140).g * 0.20 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0205).g * 0.12 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0280).g * 0.06;\n' +
      '  baseCol *= (1.0 - smoothstep(0.04, 0.58, sh) * mix(0.44, 0.58, uNight));\n' +
      '  // 4. Macro Botanical 3D Velvety Moss Cushions\n' +
      '  float cov, rosette, pillow, youngEdge;\n' +
      '  float hC = mossHeight(vUv, cov, rosette, pillow, youngEdge);\n' +
      '  if(cov > 0.005){\n' +
      '    float d1, d2, d3, d4;\n' +
      '    vec2 stepUV = vec2(0.0011 / uAspect, 0.0011);\n' +
      '    float hX = mossHeight(vUv + vec2(stepUV.x, 0.0), d1, d2, d3, d4);\n' +
      '    float hY = mossHeight(vUv + vec2(0.0, stepUV.y), d1, d2, d3, d4);\n' +
      '    vec3 N = normalize(vec3((hC - hX) * 32.0, (hC - hY) * 32.0, 1.0));\n' +
      '    vec3 L = normalize(vec3(-0.54, 0.62, 0.57));\n' +
      '    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));\n' +
      '    float diff = clamp(dot(N, L), 0.0, 1.0);\n' +
      '    float wrap = clamp((dot(N, L) + 0.52) / 1.52, 0.0, 1.0);\n' +
      '    float ao = clamp(0.18 + 0.82 * pillow * (0.35 + 0.65 * rosette), 0.0, 1.0);\n' +
      '    // Macro botanical species variation: peat-brown root crevices + deep monsoon forest + bright young shoots\n' +
      '    float species = fbm(p * 15.0 + 3.7);\n' +
      '    vec3 peatDay = vec3(0.145, 0.105, 0.048);\n' +
      '    vec3 deepDay = vec3(0.048, 0.112, 0.042);\n' +
      '    vec3 midDay = mix(vec3(0.155, 0.305, 0.088), vec3(0.245, 0.365, 0.102), species);\n' +
      '    vec3 crownDay = mix(vec3(0.425, 0.575, 0.165), vec3(0.545, 0.655, 0.205), species);\n' +
      '    vec3 youngDay = vec3(0.645, 0.745, 0.245);\n' +
      '    vec3 tipDay = vec3(0.795, 0.835, 0.425);\n' +
      '    vec3 peatNight = vec3(0.045, 0.042, 0.025);\n' +
      '    vec3 deepNight = vec3(0.018, 0.058, 0.040);\n' +
      '    vec3 midNight = mix(vec3(0.075, 0.215, 0.142), vec3(0.125, 0.265, 0.155), species);\n' +
      '    vec3 crownNight = vec3(0.245, 0.445, 0.275);\n' +
      '    vec3 youngNight = vec3(0.385, 0.565, 0.315);\n' +
      '    vec3 tipNight = vec3(0.785, 0.725, 0.435);\n' +
      '    vec3 cPeat = mix(peatDay, peatNight, uNight);\n' +
      '    vec3 cDeep = mix(deepDay, deepNight, uNight);\n' +
      '    vec3 cMid = mix(midDay, midNight, uNight);\n' +
      '    vec3 cCrown = mix(crownDay, crownNight, uNight);\n' +
      '    vec3 cYoung = mix(youngDay, youngNight, uNight);\n' +
      '    vec3 cTip = mix(tipDay, tipNight, uNight);\n' +
      '    // Deep shadowed crevices show warm organic peat-humus undertones\n' +
      '    vec3 creviceCol = mix(cPeat, cDeep, smoothstep(0.15, 0.55, species));\n' +
      '    float lush = clamp(wrap * ao * (0.68 + 0.48 * thick), 0.0, 1.0);\n' +
      '    vec3 mossCol = mix(creviceCol, cMid, smoothstep(0.04, 0.44, lush));\n' +
      '    mossCol = mix(mossCol, cCrown, smoothstep(0.38, 0.76, lush));\n' +
      '    // Outer advancing colony edges are brighter, fresher young spring shoots\n' +
      '    mossCol = mix(mossCol, cYoung, youngEdge * wrap * 0.52);\n' +
      '    // Individual star-rosette sunlit tips + velvety grazing pile sheen\n' +
      '    float tipMask = smoothstep(0.46, 0.92, rosette) * (0.35 + 0.65 * pillow);\n' +
      '    float velvetSheen = pow(1.0 - clamp(N.z, 0.0, 1.0), 2.0) * wrap;\n' +
      '    mossCol = mix(mossCol, cTip, clamp(tipMask * diff * 0.72 + velvetSheen * 0.38, 0.0, 0.85));\n' +
      '    // Tiny pale silver-sage lichen flecks on rare dry crests\n' +
      '    float lichen = smoothstep(0.78, 0.88, fbm(p * 44.0 + 19.3)) * smoothstep(0.42, 0.78, thick) * (0.5 + 0.5 * diff);\n' +
      '    mossCol = mix(mossCol, mix(vec3(0.71, 0.75, 0.63), vec3(0.48, 0.56, 0.50), uNight), lichen * 0.55);\n' +
      '    // Subtle morning dew specular micro-glints on wet sunlit leaf-tips\n' +
      '    float dew = pow(clamp(dot(N, H), 0.0, 1.0), 42.0) * smoothstep(0.62, 0.95, rosette) * (0.3 + 0.7 * damp);\n' +
      '    mossCol += mix(vec3(0.85, 0.88, 0.68), vec3(0.95, 0.90, 0.65), uNight) * dew * 0.55;\n' +
      '    // Grounded dark contact rim where cushion tufts grip the stone\n' +
      '    mossCol *= (0.52 + 0.48 * smoothstep(0.0, 0.36, cov));\n' +
      '    baseCol = mix(baseCol, mossCol, cov);\n' +
      '  }\n' +
      '  o = vec4(clamp(baseCol, 0.0, 1.0), 1.0);\n' +
      '}';

    var CLEAR_FS = '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(0.0, 0.0, 0.0, 1.0); }';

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
      gl = glCanvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
      if (!gl) return false;
      growProg = link(GROW_FS);
      displayProg = link(DISPLAY_FS);
      clearProg = link(CLEAR_FS);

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

    function uploadTypographyTexture() {
      if (!hasGL) return;
      var tw = Math.max(1, Math.round(state.w * state.dpr));
      var th = Math.max(1, Math.round(state.h * state.dpr));
      if (textCanvas.width !== tw || textCanvas.height !== th) {
        textCanvas.width = tw;
        textCanvas.height = th;
      }
      textCtx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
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

    function runGrowPass(warmup) {
      if (!hasGL || !simA) return;
      frameSeed = (frameSeed + 1.3713) % 997.0;
      gl.useProgram(growProg);
      gl.bindVertexArray(quadVao);
      gl.viewport(0, 0, growW, growH);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, simA.tex);
      gl.uniform1i(gl.getUniformLocation(growProg, 'uSim'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textTex);
      gl.uniform1i(gl.getUniformLocation(growProg, 'uText'), 1);

      gl.uniform2f(gl.getUniformLocation(growProg, 'uTexel'), 1 / growW, 1 / growH);
      gl.uniform1f(gl.getUniformLocation(growProg, 'uAspect'), state.w / Math.max(1, state.h));
      gl.uniform1f(gl.getUniformLocation(growProg, 'uSeed'), frameSeed);
      gl.uniform1f(gl.getUniformLocation(growProg, 'uWarmup'), warmup ? 1 : 0);

      if (!warmup && state.pointer.down) {
        var bx = state.pointer.x / Math.max(1, state.w);
        var by = 1 - state.pointer.y / Math.max(1, state.h);
        var br = state.pointer.shift ? 0.085 : 0.055;
        gl.uniform4f(gl.getUniformLocation(growProg, 'uBrush'), bx, by, br, state.pointer.shift ? -1 : 1);
      } else {
        gl.uniform4f(gl.getUniformLocation(growProg, 'uBrush'), 0, 0, 0, 0);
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
        // Real sporophytes sprout in tiny organic tufts of 2-4 curved stalks
        var n = 2 + ((Math.random() * 3) | 0);
        for (var k = 0; k < n; k++) {
          if (stalks.length >= MAX_STALKS) stalks.shift();
          stalks.push({
            x: bx + (Math.random() - 0.5) * 0.012,
            y: by + (Math.random() - 0.5) * 0.012,
            len: 6 + Math.random() * 14,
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

    function mossDpr() {
      return Math.min(state.w, state.h) < 700 ? Math.min(state.dpr, 1.5) : state.dpr;
    }

    function alloc() {
      var mdpr = mossDpr();
      var cw = Math.max(1, Math.round(state.w * mdpr));
      var ch = Math.max(1, Math.round(state.h * mdpr));
      glCanvas.width = cw;
      glCanvas.height = ch;

      if (initGL()) {
        var aspect = state.w / Math.max(1, state.h);
        growW = aspect >= 1 ? 576 : Math.max(320, Math.round(512 * aspect));
        growH = Math.max(280, Math.round(growW / Math.max(0.45, aspect)));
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

      var spots = [];
      for (var i = 0, n = simW * simH; i < n; i++) {
        if (edge[i] || (mask[i] && Math.random() < 0.14)) spots.push(i);
      }
      spawnStalksFromPool(spots, Math.min(72, spots.length), true);

      // Warm up initial cushions so "TYPO" opens already lushly colonizing
      if (hasGL) {
        for (var t = 0; t < 110; t++) runGrowPass(true);
      }
    }

    function onMaskChange(added, removed, isDelete) {
      uploadTypographyTexture();
      if (added.length) {
        var addedEdges = added.filter(function (i) { return edge[i]; });
        if (addedEdges.length) spawnStalksFromPool(addedEdges, Math.min(18, addedEdges.length), false);
      }
      if (removed.length) {
        // Remove stalks that are no longer anchored to a letter after typing/re-centering
        for (var i = stalks.length - 1; i >= 0; i--) {
          var st = stalks[i];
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
          var extra = Math.min(55, removed.length);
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
        var passes = reduceMotion ? 1 : 2;
        for (var p = 0; p < passes; p++) runGrowPass(false);
      }

      // Brushable sporophyte stalk spring physics
      var mx = state.pointer.x, my = state.pointer.y;
      var mvx = state.pointer.vx;
      var activeBrush = state.pointer.inside || state.pointer.down;
      var w = state.w, h = state.h;

      if (state.pointer.down && !state.pointer.shift && Math.random() < 0.35 && stalks.length < MAX_STALKS) {
        stalks.push({
          x: mx / Math.max(1, w), y: my / Math.max(1, h),
          len: 6 + Math.random() * 11, age: 0.05,
          lean: (Math.random() - 0.5) * 0.6, bend: 0, bendV: 0,
          phase: Math.random() * Math.PI * 2, hasCapsule: Math.random() < 0.7
        });
      }

      for (var i = stalks.length - 1; i >= 0; i--) {
        var st = stalks[i];
        if (st.age < 1) st.age = Math.min(1, st.age + 0.0045);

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
        sp.life -= 0.015;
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
        gl.uniform1i(gl.getUniformLocation(displayProg, 'uSim'), 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, textTex);
        gl.uniform1i(gl.getUniformLocation(displayProg, 'uText'), 1);

        gl.uniform2f(gl.getUniformLocation(displayProg, 'uRes'), cw, ch);
        gl.uniform1f(gl.getUniformLocation(displayProg, 'uAspect'), w / Math.max(1, h));
        gl.uniform1f(gl.getUniformLocation(displayProg, 'uNight'), night ? 1 : 0);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        ctx.drawImage(glCanvas, 0, 0, w, h);
      } else {
        // Clean non-WebGL2 fallback so the canvas never fails blank
        ctx.fillStyle = night ? '#0c0f12' : '#f4f0e7';
        ctx.fillRect(0, 0, w, h);
        drawTypography(ctx, w, h, state.text, night ? '#ebe4d6' : '#1d241e');
      }

      // Delicate hair-thin sporophyte stalks & warm amber spore capsules swaying on top
      var t = reduceMotion ? 0 : state.time;
      var stemColor = night ? 'rgba(170,186,112,0.52)' : 'rgba(116,78,34,0.58)';
      var shadowColor = night ? 'rgba(0,0,0,0.38)' : 'rgba(18,28,12,0.22)';
      var capColor = night ? '#ebd074' : '#c68a2c';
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

        // Subtle cast micro-shadow toward bottom-right matching sunlight
        ctx.strokeStyle = shadowColor;
        ctx.beginPath();
        ctx.moveTo(sx + 1.2, sy + 1.4);
        ctx.quadraticCurveTo(ctrlX + 2.0, ctrlY + 2.2, tipX + 2.6, tipY + 2.8);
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

      // Drifting Backspace spores
      if (spores.length) {
        ctx.fillStyle = night ? '#dfc06a' : '#65853b';
        for (var k = 0; k < spores.length; k++) {
          var sp = spores[k];
          ctx.globalAlpha = sp.life * 0.72;
          ctx.beginPath();
          ctx.arc(sp.x * w, sp.y * h, 1.6 * sp.life + 0.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    return {
      alloc: alloc, reset: reset, onMaskChange: onMaskChange,
      step: step, render: render,
      __shaders: { VS: VS, GROW_FS: GROW_FS, DISPLAY_FS: DISPLAY_FS }
    };
  })();

  // =========================================================================
  // MODE 2: INK (Morph) — Elastic India-Ink Particle Swarm
  // =========================================================================
  var ink = (function () {
    var MAX = 6200;
    var px = new Float32Array(MAX);
    var py = new Float32Array(MAX);
    var vx = new Float32Array(MAX);
    var vy = new Float32Array(MAX);
    var tx = new Float32Array(MAX);
    var ty = new Float32Array(MAX);
    var bound = new Uint8Array(MAX);
    var sz = new Float32Array(MAX);

    function alloc() {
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

    function onMaskChange(added, removed, isDelete) {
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
    }

    function reset() {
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
    var ac = null;
    var lastChimeAt = 0;
    var SCALE = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0, 987.77];

    function unlockAudio() {
      if (ac) {
        if (ac.state === 'suspended') ac.resume().catch(function () {});
        return;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ac = new AC();
    }

    function playChime(xNorm, energy) {
      if (!ac || ac.state !== 'running') return;
      var now = ac.currentTime;
      if (now - lastChimeAt < 0.032) return;
      lastChimeAt = now;

      var idx = Math.max(0, Math.min(SCALE.length - 1, Math.floor(xNorm * SCALE.length)));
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
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);

      g2.gain.setValueAtTime(0.0001, now);
      g2.gain.exponentialRampToValueAtTime(vol * 0.25, now + 0.006);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      osc.connect(g).connect(ac.destination);
      over.connect(g2).connect(ac.destination);
      osc.start(now); over.start(now);
      osc.stop(now + 0.58); over.stop(now + 0.16);
    }

    function spawnBall(xNorm, yNorm) {
      if (balls.length >= 44) balls.shift();
      balls.push({
        x: xNorm != null ? xNorm : 0.16 + Math.random() * 0.68,
        y: yNorm != null ? yNorm : 0.04,
        vx: (Math.random() - 0.5) * 0.0022,
        vy: 0.001 + Math.random() * 0.0015,
        brass: Math.random() < 0.6,
        trail: []
      });
    }

    function alloc() { reset(); }
    function reset() {
      balls.length = 0;
      ripples.length = 0;
      for (var i = 0; i < 10; i++) spawnBall(0.2 + i * 0.065, 0.06 + Math.random() * 0.12);
    }
    function onMaskChange() {}

    function step() {
      spawnTick++;
      if (!reduceMotion && spawnTick % 16 === 0 && balls.length < 32) spawnBall();
      if (state.pointer.down && spawnTick % 5 === 0) {
        unlockAudio();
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
    var kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    kb = kb > 40 ? kb : 0;
    document.documentElement.style.setProperty('--kb', kb + 'px');
    if (Math.abs(kb - state.kb) > 12) {
      state.kb = kb;
      if (state.w > 0 && state.h > 0) {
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
    syncKeyboardOffset();
    var nextCssW = window.innerWidth;
    var nextCssH = window.innerHeight;
    // On mobile, opening the software keyboard shrinks innerHeight without changing width;
    // skip reallocating/resetting simulations when only keyboard height changed while typing.
    if (state.w === nextCssW && document.activeElement === typebox && Math.abs(state.h - nextCssH) > 80) {
      return;
    }

    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.w = nextCssW;
    state.h = nextCssH;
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
    state.mode = next;
    modeBtns.forEach(function (b) {
      var active = b.dataset.mode === next;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    hintEl.textContent = HINTS[next];
    resetBtn.textContent = next === 'moss' ? 'Regrow' : next === 'ink' ? 'Shatter' : 'Clear';
    if (next === 'chime') chime.unlockAudio();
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
  function focusTypebox() {
    typebox.focus({ preventScroll: true });
    var end = typebox.value.length;
    try { typebox.setSelectionRange(end, end); } catch (e) {}
  }

  typebox.addEventListener('focus', syncKeyboardOffset);
  typebox.addEventListener('blur', function () {
    state.kb = 0;
    document.documentElement.style.setProperty('--kb', '0px');
    rebuildMask(false);
    if (state.mode === 'ink') ink.onMaskChange([], [], false);
    if (state.mode === 'moss') moss.onMaskChange([], [], false);
  });

  typebox.addEventListener('input', function () {
    markPlaying();
    var cleaned = typebox.value.toUpperCase().slice(0, 42);
    if (cleaned !== typebox.value) typebox.value = cleaned;
    state.text = cleaned;
    rebuildMask(true);
    if (state.mode === 'chime') chime.unlockAudio();
  });

  window.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.activeElement === typebox) return;
    if (e.key === 'Backspace' || e.key === 'Enter' || e.key.length === 1) {
      focusTypebox();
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

  // Prevent touch/mouse on canvas from blurring #typebox so the mobile keyboard stays up while playing
  function keepKeyboardOpen(e) {
    if (document.activeElement === typebox) e.preventDefault();
  }
  canvas.addEventListener('touchstart', keepKeyboardOpen, { passive: false });
  canvas.addEventListener('mousedown', keepKeyboardOpen);

  canvas.addEventListener('pointerdown', function (e) {
    if (document.activeElement === typebox) e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    state.pointer.down = true;
    state.pointer.inside = true;
    state.pointer.x = e.clientX;
    state.pointer.y = e.clientY;
    state.pointer.vx = 0; state.pointer.vy = 0;
    state.pointer.shift = !!e.shiftKey;
    markPlaying();
    if (document.activeElement !== typebox) focusTypebox();
    if (state.mode === 'chime') chime.unlockAudio();
  });
  // Reliable iOS Safari fallback: bring keyboard up on click if first pointerdown didn't open it
  canvas.addEventListener('click', function () {
    if (document.activeElement !== typebox) focusTypebox();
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
    btn.addEventListener('click', fn);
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
  maskCanvas.width = simW;
  maskCanvas.height = simH;
  resize();
  rebuildMask(false);
  Object.keys(MODES).forEach(function (k) { MODES[k].alloc(); });
  setMode('moss');
  focusTypebox();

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
