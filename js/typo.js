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
  var writeBtn = document.getElementById('writeBtn');
  var nextBtn = document.getElementById('nextBtn');
  var nightBtn = document.getElementById('nightBtn');
  var resetBtn = document.getElementById('resetBtn');
  var infoBtn = document.getElementById('infoBtn');
  var infoCard = document.getElementById('infoCard');
  var infoClose = document.getElementById('infoClose');
  var hintEl = document.getElementById('hint');
  var modeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-mode]'));

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isSmall = Math.min(window.innerWidth, window.innerHeight) < 700;

  // ---------- shared state ----------
  var state = {
    text: (typebox.value || ''),
    prevTextLen: (typebox.value || '').length,
    lastChar: '',
    layoutRef: '',
    author: '',
    authorAlpha: 0,
    mode: 'moss',
    night: document.documentElement.classList.contains('night'),
    playing: false,
    w: 0, h: 0, dpr: 1, kb: 0,
    time: 0,
    pointer: { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, down: false, shift: false, inside: false, tapFrames: 0 }
  };

  var HINTS = {
    moss: 'Watch it write · Drag to bloom flowers · Tap Write to compose',
    ink: 'Watch it write · Sweep for wind · Tap Write to compose',
    chime: 'Watch it sing · Tap for marbles · Tap Write to compose'
  };

  function markPlaying() {
    if (state.playing) return;
    state.playing = true;
    document.body.classList.add('playing');
  }

  // ---------- procedural WebAudio Foley (soothing warm acoustic palette, zero audio files) ----------
  var sound = (function () {
    var ac = null;
    var master = null;
    var noiseBuf = null;
    var lastChimeAt = 0;
    var lastBrushAt = 0;
    var lastKeyAt = 0;
    var lastRainAt = 0;
    // Warm intimate D-major pentatonic (D3–A4): zero shrill highs, singing-bowl / felt-kalimba warmth
    var SCALE = [146.83, 164.81, 185.00, 220.00, 246.94, 293.66, 329.63, 369.99, 440.00];

    function unlock() {
      if (ac) {
        if (ac.state === 'suspended') ac.resume().catch(function () {});
        return;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ac = new AC();
        // Warm room master bus: gently rolls off harsh highs + soft limiter to prevent clipping
        var lpf = ac.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(2200, ac.currentTime);
        lpf.Q.setValueAtTime(0.5, ac.currentTime);
        var mg = ac.createGain();
        mg.gain.setValueAtTime(1.0, ac.currentTime);
        if (ac.createDynamicsCompressor) {
          var comp = ac.createDynamicsCompressor();
          comp.threshold.setValueAtTime(-10, ac.currentTime);
          comp.knee.setValueAtTime(12, ac.currentTime);
          comp.ratio.setValueAtTime(4, ac.currentTime);
          comp.attack.setValueAtTime(0.005, ac.currentTime);
          comp.release.setValueAtTime(0.15, ac.currentTime);
          lpf.connect(mg).connect(comp).connect(ac.destination);
        } else {
          lpf.connect(mg).connect(ac.destination);
        }
        master = lpf;

        // Soft pink-tinted noise (organic air/paper/rain warmth instead of harsh white static)
        var len = Math.floor(ac.sampleRate * 1.2);
        noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
        var data = noiseBuf.getChannelData(0);
        var b0 = 0, b1 = 0, b2 = 0;
        for (var i = 0; i < len; i++) {
          var white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.950 * b2 + white * 0.048;
          data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.08) * 1.4));
        }
      } catch (e) { ac = null; master = null; }
    }

    function ready() { return ac && master && ac.state === 'running'; }

    function noiseBurst(freq, q, vol, dur, filterType) {
      if (!ready() || !noiseBuf) return;
      var now = ac.currentTime;
      var src = ac.createBufferSource();
      src.buffer = noiseBuf;
      var flt = ac.createBiquadFilter();
      flt.type = filterType || 'lowpass';
      flt.frequency.setValueAtTime(freq, now);
      flt.Q.setValueAtTime(q, now);
      var g = ac.createGain();
      var atk = Math.min(0.035, dur * 0.35);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), now + atk);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(flt).connect(g).connect(master);
      src.start(now, Math.random() * 0.5, dur + 0.04);
    }

    function chimeNote(idxOrNorm, energy, isIndex, pitchScale) {
      if (!ready()) return;
      var now = ac.currentTime;
      var minGap = isIndex ? 0.18 : 0.38;
      if (now - lastChimeAt < minGap) return;
      lastChimeAt = now;
      var idx = isIndex
        ? ((idxOrNorm % SCALE.length) + SCALE.length) % SCALE.length
        : Math.max(0, Math.min(SCALE.length - 1, Math.floor(idxOrNorm * SCALE.length)));
      var freq = Math.min(520, SCALE[idx] * (pitchScale || 1));
      var vol = Math.min(0.28, 0.09 + energy * 0.18);

      var osc = ac.createOscillator();
      var over = ac.createOscillator();
      var g = ac.createGain();
      var g2 = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      over.type = 'sine';
      over.frequency.setValueAtTime(freq * 2.0, now);

      // Soft felt-hammer attack (32ms) and long soothing decay (1.45s)
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(vol, now + 0.032);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.45);
      g2.gain.setValueAtTime(0.0001, now);
      g2.gain.exponentialRampToValueAtTime(vol * 0.16, now + 0.028);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);

      osc.connect(g).connect(master);
      over.connect(g2).connect(master);
      osc.start(now); over.start(now);
      osc.stop(now + 1.50); over.stop(now + 0.48);
    }

    function arpeggio(indices, pitchScale) {
      if (!ready()) return;
      for (var i = 0; i < indices.length; i++) {
        (function (noteIdx, delayMs) {
          setTimeout(function () { chimeNote(noteIdx, 0.45, true, pitchScale || 1); }, delayMs);
        })(indices[i], i * 220);
      }
    }

    function shockwave() {
      if (!ready()) return;
      var now = ac.currentTime;
      var osc = ac.createOscillator();
      var g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(115, now);
      osc.frequency.exponentialRampToValueAtTime(48, now + 0.36);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.26, now + 0.024);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      osc.connect(g).connect(master);
      osc.start(now); osc.stop(now + 0.46);
      noiseBurst(520, 0.7, 0.14, 0.24, 'lowpass');
    }

    function rainPatter() {
      if (!ready()) return;
      var now = ac.currentTime;
      if (now - lastRainAt < 0.36) return;
      lastRainAt = now;
      noiseBurst(1100 + Math.random() * 500, 1.2, 0.055, 0.085, 'bandpass');
    }

    function mossKey(isDelete) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (now - lastKeyAt < (isDelete ? 0.28 : 0.22)) return;
      lastKeyAt = now;
      if (isDelete) {
        noiseBurst(520, 0.7, 0.085, 0.14, 'lowpass');
        return;
      }
      // Warm wooden tap + paper breath (audible on phone speakers, no harsh chirps)
      var osc = ac.createOscillator();
      var g = ac.createGain();
      var base = SCALE[2 + ((Math.random() * 5) | 0)];
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.095, now + 0.022);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(g).connect(master);
      osc.start(now); osc.stop(now + 0.25);
      noiseBurst(620, 0.8, 0.065, 0.09, 'lowpass');
    }

    function mossBrush(speed, scrape) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (now - lastBrushAt < 0.16) return;
      lastBrushAt = now;
      var s = Math.min(1, speed / 30);
      if (scrape) {
        noiseBurst(760 + s * 340, 0.8, 0.075 + s * 0.095, 0.16, 'lowpass');
      } else {
        noiseBurst(540 + s * 280, 0.8, 0.060 + s * 0.080, 0.18, 'lowpass');
      }
    }

    function inkKey(isDelete) {
      if (!ready()) return;
      var now = ac.currentTime;
      if (now - lastKeyAt < (isDelete ? 0.28 : 0.22)) return;
      lastKeyAt = now;
      if (isDelete) {
        noiseBurst(420, 0.7, 0.090, 0.16, 'lowpass');
        return;
      }
      // Soft calligraphy brush stroke on cotton paper
      noiseBurst(680 + Math.random() * 200, 0.8, 0.090, 0.11, 'lowpass');
    }

    function inkSwoosh(speed) {
      if (!ready() || speed < 7) return;
      var now = ac.currentTime;
      if (now - lastBrushAt < 0.16) return;
      lastBrushAt = now;
      var s = Math.min(1, speed / 36);
      noiseBurst(420 + s * 320, 0.8, 0.060 + s * 0.095, 0.19, 'lowpass');
    }

    return {
      unlock: unlock,
      chimeNote: chimeNote,
      arpeggio: arpeggio,
      shockwave: shockwave,
      rainPatter: rainPatter,
      mossKey: mossKey,
      mossBrush: mossBrush,
      inkKey: inkKey,
      inkSwoosh: inkSwoosh
    };
  })();

  // ---------- semantic concrete-poetry engine + typing cadence + weather overlay ----------
  var world = (function () {
    var LEX = {
      rain: ['RAIN', 'MONSOON', 'STORM', 'WATER', 'DRIZZLE', 'WET', 'MIST', 'TEAR', 'CLOUD', 'THUNDER', 'SHOWER', 'POUR', 'DEW', 'POND'],
      wind: ['WIND', 'BREEZE', 'GUST', 'BLOW', 'AIR', 'BREATH', 'GALE', 'HURRICANE', 'SWEEP', 'DRAFT', 'TREMBLE'],
      fire: ['FIRE', 'BURN', 'FLAME', 'SUN', 'DRY', 'HEAT', 'EMBER', 'ASH', 'SUMMER', 'DESERT', 'WARM', 'SCORCH', 'BLAZE', 'SPARK'],
      float: ['FLOAT', 'SKY', 'SPACE', 'ZERO', 'FLY', 'DRIFT', 'WEIGHTLESS', 'ORBIT', 'LEVITATE', 'RISE', 'UP', 'FEATHER'],
      bloom: ['BLOOM', 'GROW', 'FOREST', 'WILD', 'JUNGLE', 'GARDEN', 'SPRING', 'LIFE', 'LUSH', 'MOSS', 'GREEN', 'VINE', 'FERN', 'FLOWER', 'TREE', 'LEAVES'],
      heavy: ['HEAVY', 'FALL', 'DROP', 'GRAVITY', 'STONE', 'SINK', 'DEEP', 'WEIGHT', 'EARTH', 'DOWN', 'LEAD', 'IRON'],
      quiet: ['QUIET', 'STILL', 'CALM', 'HUSH', 'PEACE', 'SILENT', 'SILENCE', 'SLEEP', 'SOFT', 'SLOW', 'PAUSE', 'REST', 'SOLITUDE', 'SORROW'],
      pulse: ['PULSE', 'HEART', 'BEAT', 'ALIVE', 'LOVE', 'THROB', 'RHYTHM', 'SOUL', 'BREATHE'],
      echo: ['ECHO', 'SING', 'SONG', 'MUSIC', 'MELODY', 'RING', 'BELL', 'CHIME', 'NOTE', 'HUM'],
      night: ['NIGHT', 'MOON', 'DARK', 'STAR', 'MIDNIGHT', 'SHADOW', 'DUSK', 'DREAM', 'FIREFLY', 'EVENING'],
      day: ['DAY', 'LIGHT', 'DAWN', 'MORNING', 'BRIGHT', 'NOON'],
      shatter: ['SHATTER', 'BOOM', 'BREAK', 'CHAOS', 'EXPLODE', 'BANG', 'CRACK', 'BURST', 'CRASH']
    };

    var targets = { rain: 0, wind: 0, fire: 0, float: 0, bloom: 0, heavy: 0, quiet: 0, pulse: 0, echo: 0 };
    var prevMatched = { night: false, day: false, shatter: false, echo: false, rain: false, fire: false, wind: false };
    var lastKeyAt = 0;

    // Lightweight weather overlay pools
    var raindrops = [];
    var splashes = [];
    var embers = [];
    var gusts = [];

    var api = {
      rain: 0, wind: 0, fire: 0, float: 0, bloom: 0, heavy: 0, quiet: 0, pulse: 0, echo: 0,
      energy: 0.35,
      beat: 0,
      onText: onText,
      step: step,
      renderOverlay: renderOverlay
    };

    function matchesList(tokens, list) {
      for (var t = 0; t < tokens.length; t++) {
        var w = tokens[t];
        if (!w) continue;
        for (var i = 0; i < list.length; i++) {
          var stem = list[i];
          if (w === stem || (stem.length >= 4 && w.indexOf(stem) === 0)) return true;
        }
      }
      return false;
    }

    function triggerImpulse(kind) {
      if (kind === 'shock') {
        sound.shockwave();
      } else if (kind === 'question') {
        sound.arpeggio([2, 4, 6], 1.0);
      } else if (kind === 'echo') {
        sound.arpeggio([0, 2, 4, 7], 1.0);
      }
      if (MODES[state.mode] && MODES[state.mode].onImpulse) {
        MODES[state.mode].onImpulse(kind);
      }
    }

    function seedWeatherBurst(kind) {
      if (reduceMotion) return;
      if (kind === 'rain') {
        for (var r = 0; r < 22; r++) {
          raindrops.push({
            x: Math.random() * 1.1 - 0.05,
            y: Math.random() * 0.9,
            vx: -0.0035 - api.wind * 0.012,
            vy: 0.025 + Math.random() * 0.018,
            len: 0.028 + Math.random() * 0.024
          });
        }
        sound.rainPatter();
      } else if (kind === 'fire') {
        for (var e = 0; e < 16; e++) {
          embers.push({
            x: 0.12 + Math.random() * 0.76,
            y: 0.32 + Math.random() * 0.65,
            vx: (Math.random() - 0.5) * 0.002 + api.wind * 0.008,
            vy: -0.0035 - Math.random() * 0.0045,
            r: 1.5 + Math.random() * 2.2,
            life: 0.65 + Math.random() * 0.35,
            phase: Math.random() * 6.28
          });
        }
      } else if (kind === 'wind') {
        for (var g = 0; g < 6; g++) {
          gusts.push({
            x: Math.random() * 0.7,
            y: 0.14 + Math.random() * 0.72,
            vx: 0.018 + Math.random() * 0.018,
            len: 0.10 + Math.random() * 0.16,
            amp: 0.008 + Math.random() * 0.014,
            phase: Math.random() * 6.28,
            life: 0.75 + Math.random() * 0.25
          });
        }
      }
    }

    function onText(text, fromTyping, lastChar) {
      var str = (text || '').toUpperCase();
      var tokens = str.replace(/[^A-Z0-9\s]/g, ' ').split(/\s+/);

      // Cadence energy: fast typing raises energy, slow deliberate typing calms it
      if (fromTyping) {
        var now = Date.now();
        if (lastKeyAt > 0) {
          var dt = now - lastKeyAt;
          var instant = dt < 160 ? 1.0 : dt < 320 ? 0.68 : dt < 550 ? 0.38 : 0.14;
          api.energy = api.energy * 0.55 + instant * 0.45;
        }
        lastKeyAt = now;
      }

      var keys = ['rain', 'wind', 'fire', 'float', 'bloom', 'heavy', 'quiet', 'pulse', 'echo'];
      for (var i = 0; i < keys.length; i++) {
        targets[keys[i]] = matchesList(tokens, LEX[keys[i]]) ? 1 : 0;
      }
      if (str.indexOf('..') !== -1) targets.quiet = 1;

      var hasNight = matchesList(tokens, LEX.night);
      var hasDay = matchesList(tokens, LEX.day);
      var hasShatter = matchesList(tokens, LEX.shatter);
      var hasEcho = targets.echo > 0.5;
      var hasRain = targets.rain > 0.5;
      var hasFire = targets.fire > 0.5;
      var hasWind = targets.wind > 0.5;

      if (fromTyping) {
        if (hasRain && !prevMatched.rain) { api.rain = Math.max(api.rain, 0.45); seedWeatherBurst('rain'); }
        if (hasFire && !prevMatched.fire) { api.fire = Math.max(api.fire, 0.45); seedWeatherBurst('fire'); }
        if (hasWind && !prevMatched.wind) { api.wind = Math.max(api.wind, 0.45); seedWeatherBurst('wind'); }
        if (hasNight && !prevMatched.night && !state.night) setNight(true);
        if (hasDay && !hasNight && !prevMatched.day && state.night) setNight(false);
        if ((hasShatter && !prevMatched.shatter) || lastChar === '!') triggerImpulse('shock');
        else if (lastChar === '?') triggerImpulse('question');
        else if (hasEcho && !prevMatched.echo) triggerImpulse('echo');
      }

      prevMatched.night = hasNight;
      prevMatched.day = hasDay;
      prevMatched.shatter = hasShatter;
      prevMatched.echo = hasEcho;
      prevMatched.rain = hasRain;
      prevMatched.fire = hasFire;
      prevMatched.wind = hasWind;
    }

    function step() {
      var keys = ['rain', 'wind', 'fire', 'float', 'bloom', 'heavy', 'quiet', 'pulse', 'echo'];
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        api[k] += (targets[k] - api[k]) * 0.12;
        if (api[k] < 0.002 && targets[k] === 0) api[k] = 0;
      }
      // Gently relax typing cadence energy back to baseline
      api.energy += (0.35 - api.energy) * 0.008;

      // Rhythmic double-thump heartbeat envelope when PULSE/HEART/ALIVE is active
      var ph = (state.time * 1.15) % 1;
      var b1 = Math.exp(-Math.pow((ph - 0.12) / 0.045, 2));
      var b2 = Math.exp(-Math.pow((ph - 0.27) / 0.055, 2)) * 0.65;
      api.beat = api.pulse * Math.min(1, b1 + b2);

      if (reduceMotion) return;

      // Rain streaks
      var maxRain = isSmall ? 30 : 52;
      if (api.rain > 0.08 && raindrops.length < maxRain && Math.random() < 0.72 * api.rain) {
        raindrops.push({
          x: Math.random() * 1.15 - 0.05,
          y: -0.05 - Math.random() * 0.12,
          vx: -0.0035 - api.wind * 0.012,
          vy: 0.025 + Math.random() * 0.018,
          len: 0.028 + Math.random() * 0.024
        });
        if (Math.random() < 0.14) sound.rainPatter();
      }
      for (var r = raindrops.length - 1; r >= 0; r--) {
        var rd = raindrops[r];
        rd.x += rd.vx; rd.y += rd.vy;
        if (rd.y > 0.96 || rd.x < -0.1 || rd.x > 1.1) {
          if (rd.y > 0.96 && splashes.length < 20 && api.rain > 0.2) {
            splashes.push({ x: rd.x, y: 0.96 - Math.random() * 0.05, r: 1, life: 1 });
          }
          raindrops.splice(r, 1);
        }
      }
      for (var s = splashes.length - 1; s >= 0; s--) {
        splashes[s].r += 0.75;
        splashes[s].life -= 0.055;
        if (splashes[s].life <= 0) splashes.splice(s, 1);
      }

      // Rising fire embers
      var maxEmbers = isSmall ? 22 : 34;
      if (api.fire > 0.08 && embers.length < maxEmbers && Math.random() < 0.48 * api.fire) {
        embers.push({
          x: 0.08 + Math.random() * 0.84,
          y: 0.62 + Math.random() * 0.38,
          vx: (Math.random() - 0.5) * 0.0022 + api.wind * 0.008,
          vy: -0.0035 - Math.random() * 0.0045,
          r: 1.5 + Math.random() * 2.2,
          life: 1,
          phase: Math.random() * 6.28
        });
      }
      for (var e = embers.length - 1; e >= 0; e--) {
        var em = embers[e];
        em.x += em.vx + Math.sin(state.time * 4 + em.phase) * 0.0008;
        em.y += em.vy;
        em.life -= 0.011;
        if (em.life <= 0 || em.y < -0.05) embers.splice(e, 1);
      }

      // Translucent wind streamlines
      var maxGusts = isSmall ? 9 : 16;
      if (api.wind > 0.08 && gusts.length < maxGusts && Math.random() < 0.22 * api.wind) {
        gusts.push({
          x: -0.15,
          y: 0.12 + Math.random() * 0.76,
          vx: 0.018 + Math.random() * 0.018,
          len: 0.10 + Math.random() * 0.16,
          amp: 0.008 + Math.random() * 0.014,
          phase: Math.random() * 6.28,
          life: 1
        });
      }
      for (var g = gusts.length - 1; g >= 0; g--) {
        var gu = gusts[g];
        gu.x += gu.vx;
        gu.life -= 0.01;
        if (gu.x > 1.2 || gu.life <= 0) gusts.splice(g, 1);
      }
    }

    function renderOverlay() {
      var w = state.w, h = state.h, night = state.night;
      if (api.fire > 0.04) {
        var fg = ctx.createLinearGradient(0, h, 0, h * 0.35);
        fg.addColorStop(0, 'rgba(238, 114, 30, ' + (api.fire * (night ? 0.28 : 0.18)) + ')');
        fg.addColorStop(1, 'rgba(238, 114, 30, 0)');
        ctx.fillStyle = fg;
        ctx.fillRect(0, h * 0.35, w, h * 0.65);
      }
      if (raindrops.length) {
        ctx.strokeStyle = night ? 'rgba(188, 220, 242, 0.44)' : 'rgba(54, 82, 98, 0.40)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        for (var r = 0; r < raindrops.length; r++) {
          var rd = raindrops[r];
          var rx = rd.x * w, ry = rd.y * h;
          ctx.moveTo(rx, ry);
          ctx.lineTo(rx - rd.vx * w * 1.8, ry - rd.len * h);
        }
        ctx.stroke();
      }
      if (splashes.length) {
        ctx.strokeStyle = night ? 'rgba(188, 220, 242, 0.34)' : 'rgba(54, 82, 98, 0.30)';
        ctx.lineWidth = 1.0;
        for (var s = 0; s < splashes.length; s++) {
          var sp = splashes[s];
          ctx.globalAlpha = sp.life;
          ctx.beginPath();
          ctx.ellipse(sp.x * w, sp.y * h, sp.r * 1.5, sp.r * 0.44, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      if (gusts.length) {
        ctx.strokeStyle = night ? 'rgba(236, 234, 224, 0.22)' : 'rgba(38, 52, 46, 0.18)';
        ctx.lineWidth = 1.3;
        for (var g = 0; g < gusts.length; g++) {
          var gu = gusts[g];
          ctx.globalAlpha = Math.sin(gu.life * Math.PI) * api.wind;
          var gx0 = gu.x * w, gy0 = gu.y * h;
          var gx1 = (gu.x + gu.len) * w;
          var midY = gy0 + Math.sin(state.time * 4 + gu.phase) * gu.amp * h;
          ctx.beginPath();
          ctx.moveTo(gx0, gy0);
          ctx.quadraticCurveTo((gx0 + gx1) * 0.5, midY, gx1, gy0);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      if (embers.length) {
        for (var e = 0; e < embers.length; e++) {
          var em = embers[e];
          var ex = em.x * w, ey = em.y * h;
          ctx.globalAlpha = em.life * 0.28;
          ctx.fillStyle = '#ff8c32';
          ctx.beginPath();
          ctx.arc(ex, ey, em.r * 3.0, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = em.life * 0.92;
          ctx.fillStyle = em.life > 0.5 ? '#ffe08a' : '#ef6d24';
          ctx.beginPath();
          ctx.arc(ex, ey, em.r * (0.45 + em.life * 0.55), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    return api;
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

  var FONT_FAMILY = 'Fraunces, Georgia, "Iowan Old Style", "Palatino Linotype", serif';
  // One family, three voices: heavy carved roman for moss to grow into, a flowing
  // italic for ink, a lighter upright for chime so the marbles ring off clean lines.
  var FACE = { moss: '800 ', ink: 'italic 700 ', chime: '560 ' };
  function face() { return FACE[state.mode] || FACE.moss; }

  function getLines(str) {
    var raw = (str || '').replace(/\r/g, '').split('\n').slice(0, 4);
    if (!raw.length || raw.every(function (l) { return !l.trim(); })) return [''];
    return raw;
  }

  function computeTypeLayout(targetCtx, w, h, text) {
    var lines = getLines(text);
    var refLines = state.layoutRef ? getLines(state.layoutRef) : lines;
    var kbFrac = state.h > 0 ? Math.min(0.54, state.kb / state.h) : 0;
    var usableH = h * (1 - kbFrac);

    var probe = 100;
    targetCtx.font = face() + probe + 'px ' + FONT_FAMILY;
    var maxMeasured = 0;
    for (var i = 0; i < refLines.length; i++) {
      var mw = targetCtx.measureText(refLines[i]).width;
      if (mw > maxMeasured) maxMeasured = mw;
    }
    if (maxMeasured < 1) {
      return { lines: lines, refLines: refLines, fontSize: 96, lineHeight: 112, startY: usableH * 0.5, bottomY: usableH * 0.56 };
    }

    var maxW = w * 0.82;
    var maxH = usableH * (refLines.length <= 2 ? 0.48 : 0.54);
    var leading = refLines.length >= 3 ? 1.24 : 1.16;
    var byW = (maxW / maxMeasured) * probe;
    var byH = maxH / (refLines.length * leading);
    var capFrac = refLines.length >= 3 ? 0.14 : (refLines.length === 2 ? 0.22 : 0.30);
    var fontSize = Math.max(10, Math.min(byW, byH, Math.min(w, usableH) * capFrac));
    targetCtx.font = face() + fontSize + 'px ' + FONT_FAMILY;
    var actualMax = 0;
    for (var k = 0; k < refLines.length; k++) {
      var amw = targetCtx.measureText(refLines[k]).width;
      if (amw > actualMax) actualMax = amw;
    }
    if (actualMax > maxW) {
      fontSize = Math.max(8, fontSize * (maxW / actualMax));
    }
    var lineHeight = fontSize * leading;
    var totalH = lineHeight * refLines.length;
    var attrShift = state.author ? Math.min(usableH * 0.028, fontSize * 0.32) : 0;
    var startY = (usableH - totalH) * 0.5 + lineHeight * 0.5 - attrShift;
    var bottomY = startY + (refLines.length - 1) * lineHeight + fontSize * 0.65;
    return { lines: lines, refLines: refLines, fontSize: fontSize, lineHeight: lineHeight, startY: startY, bottomY: bottomY };
  }

  function drawTypography(targetCtx, w, h, text, fillStyle) {
    var layout = computeTypeLayout(targetCtx, w, h, text);
    if (!text || !text.trim()) return layout;
    targetCtx.save();
    targetCtx.fillStyle = fillStyle;
    targetCtx.textBaseline = 'middle';
    targetCtx.font = face() + layout.fontSize + 'px ' + FONT_FAMILY;
    if (state.layoutRef) {
      targetCtx.textAlign = 'left';
      for (var i = 0; i < layout.lines.length; i++) {
        var refLine = layout.refLines[i] || layout.lines[i];
        var fullW = targetCtx.measureText(refLine).width;
        targetCtx.fillText(layout.lines[i], (w - fullW) * 0.5, layout.startY + i * layout.lineHeight);
      }
    } else {
      targetCtx.textAlign = 'center';
      for (var j = 0; j < layout.lines.length; j++) {
        targetCtx.fillText(layout.lines[j], w * 0.5, layout.startY + j * layout.lineHeight);
      }
    }
    targetCtx.restore();
    return layout;
  }

  function drawAttribution() {
    var targetA = (state.author && !state.erasing && state.text.trim().length > 0 && state.layoutRef && state.text.length >= state.layoutRef.length * 0.55) ? 1 : 0;
    state.authorAlpha += (targetA - state.authorAlpha) * (targetA ? 0.085 : 0.16);
    if (state.authorAlpha < 0.01 || !state.author) return;
    var layout = computeTypeLayout(ctx, state.w, state.h, state.text);
    var attrSize = Math.max(14, Math.min(19, Math.round(layout.fontSize * 0.34)));
    var y = Math.min(state.h - 92, layout.bottomY + Math.max(22, layout.fontSize * 0.44));
    ctx.save();
    ctx.globalAlpha = state.authorAlpha * 0.74;
    ctx.fillStyle = state.night ? '#efe8d8' : '#1d241e';
    ctx.font = 'italic 400 ' + attrSize + 'px ' + FONT_FAMILY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('— ' + state.author, state.w * 0.5, y);
    ctx.restore();
  }

  // Gallery-grade archival cotton paper (day) / moonlit slate (night) backdrop with cached micro-grain
  var paperGrainPattern = null;
  function getPaperGrain(targetCtx) {
    if (paperGrainPattern) return paperGrainPattern;
    var gc = document.createElement('canvas');
    gc.width = 128; gc.height = 128;
    var gctx = gc.getContext('2d');
    var img = gctx.createImageData(128, 128);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var n = (Math.random() * 255) | 0;
      d[i] = n; d[i + 1] = n; d[i + 2] = n; d[i + 3] = 18;
    }
    gctx.putImageData(img, 0, 0);
    paperGrainPattern = targetCtx.createPattern(gc, 'repeat');
    return paperGrainPattern;
  }

  function drawGround(targetCtx, w, h, night) {
    var cx = w * 0.36, cy = h * 0.28;
    var rad = Math.max(w, h) * 0.92;
    var g = targetCtx.createRadialGradient(cx, cy, rad * 0.04, w * 0.5, h * 0.5, rad);
    if (night) {
      g.addColorStop(0, world.fire > 0.25 ? '#1c1512' : (world.rain > 0.25 ? '#101820' : '#131820'));
      g.addColorStop(1, '#07090d');
    } else {
      g.addColorStop(0, world.fire > 0.25 ? '#faf1e2' : (world.rain > 0.25 ? '#eef2f2' : '#f8f4eb'));
      g.addColorStop(1, world.fire > 0.25 ? '#ead8be' : (world.rain > 0.25 ? '#dde3e4' : '#e9e2d3'));
    }
    targetCtx.fillStyle = g;
    targetCtx.fillRect(0, 0, w, h);
    var pat = getPaperGrain(targetCtx);
    if (pat) {
      targetCtx.save();
      targetCtx.globalAlpha = night ? 0.32 : 0.45;
      targetCtx.fillStyle = pat;
      targetCtx.fillRect(0, 0, w, h);
      targetCtx.restore();
    }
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
    maskCtx.setTransform(1, 0, 0, 1, 0, 0);
    maskCtx.clearRect(0, 0, simW, simH);
    if (state.w > 0 && state.h > 0) {
      maskCtx.save();
      maskCtx.scale(simW / state.w, simH / state.h);
      drawTypography(maskCtx, state.w, state.h, state.text, '#ffffff');
      maskCtx.restore();
    } else {
      drawTypography(maskCtx, simW, simH, state.text, '#ffffff');
    }
    var data = maskCtx.getImageData(0, 0, simW, simH).data;

    var added = [];
    var removed = [];
    for (var i = 0, n = simW * simH; i < n; i++) {
      var occ = data[i * 4 + 3] > 84 ? 1 : 0;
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
    var haloR = Math.max(6, Math.round(simW * 0.026));
    boxBlurHalo(halo, halo, haloTmp, simW, simH, haloR);
    boxBlurHalo(halo, halo, haloTmp, simW, simH, haloR);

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
    var flowers = [];
    var MAX_STALKS = isSmall ? 95 : 165;
    var MAX_FLOWERS = isSmall ? 46 : 74;
    var lightX = -0.54, lightY = 0.62;
    var prevBrushX = -1, prevBrushY = -1;
    var lastFlowerX = -999, lastFlowerY = -999;

    var FLOWER_PALETTES = [
      { day: '#fffcf2', dayEdge: '#cfc4aa', night: '#f6efda', centerDay: '#d99a26', centerNight: '#f0c862', petals: 8 }, // chamomile
      { day: '#8eb1d4', dayEdge: '#688eb4', night: '#94bee6', centerDay: '#e5b83e', centerNight: '#f5d272', petals: 5 }, // forget-me-not
      { day: '#e29d93', dayEdge: '#bf796f', night: '#e8aba2', centerDay: '#c78328', centerNight: '#edc264', petals: 5 }, // wild rose
      { day: '#efc95a', dayEdge: '#c9a136', night: '#f5d874', centerDay: '#9e6218', centerNight: '#fff2be', petals: 6 }, // buttercup
      { day: '#b8a5d6', dayEdge: '#927eb3', night: '#c4b3e4', centerDay: '#e2b648', centerNight: '#f4d272', petals: 6 }  // meadow clover
    ];

    function spawnFlower(nx, ny, autoBloom) {
      var activeCount = 0;
      for (var i = 0; i < flowers.length; i++) if (!flowers[i].fading) activeCount++;
      if (activeCount >= MAX_FLOWERS) {
        for (var j = 0; j < flowers.length; j++) {
          if (!flowers[j].fading) { flowers[j].fading = true; break; }
        }
      }
      var specIdx = (Math.random() * FLOWER_PALETTES.length) | 0;
      var spec = FLOWER_PALETTES[specIdx];
      var baseR = autoBloom ? (6.5 + Math.random() * 4.5) : (isSmall ? (8.5 + Math.random() * 6.0) : (10.0 + Math.random() * 7.5));
      flowers.push({
        x: nx, y: ny,
        r: baseR,
        species: specIdx,
        petals: spec.petals,
        rot: Math.random() * Math.PI * 2,
        leafA: Math.random() * Math.PI * 2,
        twoLeaves: Math.random() < 0.68,
        age: 0.08,
        hold: autoBloom ? 99999 : (260 + Math.random() * 140),
        alpha: 1,
        fading: false,
        auto: !!autoBloom,
        phase: Math.random() * Math.PI * 2,
        sway: 0, swayV: 0
      });
    }

    function onTrace(px, py, isStart) {
      if (state.pointer.shift || state.w < 1 || state.h < 1) return;
      var spacing = isSmall ? 34 : 44;
      if (isStart || lastFlowerX < -500 || Math.hypot(px - lastFlowerX, py - lastFlowerY) >= spacing) {
        var jx = isStart ? 0 : (Math.random() - 0.5) * 14;
        var jy = isStart ? 0 : (Math.random() - 0.5) * 14;
        spawnFlower(
          Math.max(0.03, Math.min(0.97, (px + jx) / state.w)),
          Math.max(0.04, Math.min(0.96, (py + jy) / state.h)),
          false
        );
        lastFlowerX = px;
        lastFlowerY = py;
      }
    }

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
      'uniform vec4 uBrush, uClimate;\n' +
      BASE_NOISE +
      'void main(){\n' +
      '  vec4 s = texture(uSim, vUv);\n' +
      '  float R = s.r, G = s.g, B = s.b, P = s.a;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  float host = max(txt, P);\n' +
      '  float cRain = uClimate.x, cFire = uClimate.y, cBloom = uClimate.z;\n' +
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
      '  float wick = 0.85 + 0.055 * smoothstep(0.48, 0.80, hab) + (cRain + cBloom) * 0.04 - cFire * 0.14;\n' +
      '  float targetR = max(rBlur * wick, max(txt * (0.92 + cRain * 0.05 - cFire * 0.55), P * 0.62));\n' +
      '  R = mix(R, targetR, 0.56);\n' +
      '  if(host < 0.05 && R > 0.0) R = max(0.0, R - 0.020 - cFire * 0.025);\n' +
      '  if(cFire > 0.1) R = max(0.0, R - 0.018 * cFire);\n' +
      '  float boost = 1.0 + (cRain * 0.75 + cBloom * 0.95);\n' +
      '  float seedProb = (contour * 0.30 + txt * 0.028) * smoothstep(0.38, 0.74, hab) * boost;\n' +
      '  if(uWarmup > 0.5) seedProb *= (1.42 - vUv.x * 0.60);\n' +
      '  float creepProb = smoothstep(0.32, 0.66, R) * smoothstep(0.015, 0.24, maxG) * smoothstep(0.36, 0.72, hab) * 0.44 * boost;\n' +
      '  float thickProb = smoothstep(0.02, 0.28, G) * smoothstep(0.34, 0.72, R) * (0.22 + 0.20 * hab) * boost;\n' +
      '  float growRate = max(seedProb, max(creepProb, thickProb)) * (1.0 - cFire * 0.85);\n' +
      '  float onText = txt * (0.12 + 0.64 * smoothstep(0.38, 0.74, hab) + cBloom * 0.18);\n' +
      '  float onPaint = P * (0.12 + 0.34 * smoothstep(0.46, 0.82, hab));\n' +
      '  float onHost = max(onText, onPaint);\n' +
      '  float tinyFringe = (1.0 - host) * smoothstep(0.48, 0.80, R) * smoothstep(0.56, 0.84, hab) * (0.38 + (cRain + cBloom) * 0.18);\n' +
      '  float maxCap = clamp((onHost + tinyFringe) * (1.0 - cFire * 0.62), 0.0, 0.86);\n' +
      '  if(G < maxCap && dither < growRate) G = min(maxCap, G + (G < 0.06 ? 0.055 : 0.022));\n' +
      '  if(avgG > G + 0.04 && R > 0.38 && dither < 0.24) G = min(maxCap, G + 0.013);\n' +
      '  if(G > maxCap + 0.02 && (host < 0.05 || cFire > 0.15)) G = max(maxCap, G - (R < 0.25 ? 0.06 : 0.024));\n' +
      '  // Fresh typed letters soak the stone with a damp rain stain first before moss creeps in\n' +
      '  B = max(B - (dither < 0.14 ? 0.006 : 0.0) - cFire * 0.01, max(R * 0.38, max(G * 0.50, txt * (0.68 - cFire * 0.5))));\n' +
      '  if(abs(uBrush.w) > 0.5){\n' +
      '    // Continuous capsule distance between previous and current touch/cursor point\n' +
      '    vec2 pa = (vUv - uBrushPrev) * vec2(uAspect, 1.0);\n' +
      '    vec2 ba = (uBrush.xy - uBrushPrev) * vec2(uAspect, 1.0);\n' +
      '    float seg = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);\n' +
      '    float bd = length(pa - ba * seg) * (0.76 + 0.52 * hab);\n' +
      '    if(bd < uBrush.z){\n' +
      '      float fall = smoothstep(uBrush.z, 0.0, bd);\n' +
      '      if(uBrush.w > 0.0){\n' +
      '        // Sparse organic spore-wisp tracing instead of a thick solid carpet\n' +
      '        float wisp = smoothstep(0.46, 0.82, fbm3(p * 26.0 + 4.1));\n' +
      '        float paintMask = smoothstep(0.32, 0.92, fall) * wisp;\n' +
      '        P = max(P, paintMask * 0.48);\n' +
      '        R = max(R, paintMask * 0.55);\n' +
      '        G = max(G, paintMask * (0.14 + 0.16 * hab));\n' +
      '        if(dither < paintMask * 0.32) G = min(0.42, G + 0.024);\n' +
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
    // early-out on empty paper + hardware dFdx/dFdy normals + live raking light + semantic climate
    var DISPLAY_FS = '#version 300 es\nprecision highp float;\n' +
      'in vec2 vUv; out vec4 o;\n' +
      'uniform sampler2D uSim, uText;\n' +
      'uniform vec2 uRes, uLight;\n' +
      'uniform vec4 uClimate;\n' +
      'uniform float uAspect, uNight;\n' +
      BASE_NOISE +
      MOSS_GEO +
      'void main(){\n' +
      '  vec4 sim = texture(uSim, vUv);\n' +
      '  float damp = sim.r, thick = sim.g, stain = sim.b;\n' +
      '  float txt = texture(uText, vUv).a;\n' +
      '  float cRain = uClimate.x, cFire = uClimate.y, cBloom = uClimate.z, cBeat = uClimate.w;\n' +
      '  vec2 p = vec2(vUv.x * uAspect, vUv.y);\n' +
      '  // 1. Tactile raw cotton-stone paper (day) or wet dark basalt (night)\n' +
      '  float grainFine = vnoise(p * 260.0);\n' +
      '  float grainMed = fbm3(p * 20.0);\n' +
      '  float speck = smoothstep(0.86, 0.99, hash12(floor(vUv * uRes * 0.5)));\n' +
      '  vec3 stoneDay = vec3(0.952, 0.938, 0.904) - (grainMed - 0.5) * 0.052 - (grainFine - 0.5) * 0.030 - speck * 0.022;\n' +
      '  vec3 stoneNight = vec3(0.050, 0.060, 0.070) + (grainMed - 0.5) * 0.025 + (grainFine - 0.5) * 0.016;\n' +
      '  vec3 ground = mix(stoneDay, stoneNight, uNight);\n' +
      '  // Subtle climate tint on stone: cool slate in rain, warm amber hearth in fire\n' +
      '  ground = mix(ground, ground * mix(vec3(0.92, 0.95, 0.98), vec3(0.84, 0.94, 1.06), uNight), cRain * 0.45);\n' +
      '  ground = mix(ground, ground * mix(vec3(1.04, 0.96, 0.86), vec3(1.22, 0.88, 0.66), uNight), cFire * 0.55);\n' +
      '  vec2 lightSpot = vec2(0.5 + uLight.x * 0.32, 0.5 + uLight.y * 0.32);\n' +
      '  ground *= 1.0 - length((vUv - lightSpot) * vec2(0.72, 0.85)) * 0.17;\n' +
      '  float wet = clamp(damp * 0.65 + stain * 0.38 + cRain * 0.22, 0.0, 1.0);\n' +
      '  ground = mix(ground, ground * mix(vec3(0.75, 0.76, 0.70), vec3(0.52, 0.59, 0.57), uNight), wet * 0.58);\n' +
      '  // 2. Weathered carved slate/basalt typography\n' +
      '  vec2 px = 1.0 / uRes;\n' +
      '  vec3 baseCol = ground;\n' +
      '  if(txt > 0.005){\n' +
      '    float txtUL = texture(uText, vUv + vec2(-px.x * 1.8, px.y * 1.8)).a;\n' +
      '    float txtDR = texture(uText, vUv + vec2(px.x * 1.8, -px.y * 1.8)).a;\n' +
      '    vec3 inkDay = (vec3(0.145, 0.162, 0.148) + (grainMed - 0.5) * 0.065 + (grainFine - 0.5) * 0.03) * (1.0 - damp * 0.25);\n' +
      '    vec3 inkNight = vec3(0.845, 0.825, 0.775) - (grainMed - 0.5) * 0.045 - (grainFine - 0.5) * 0.022;\n' +
      '    baseCol = mix(ground, mix(inkDay, inkNight, uNight), txt);\n' +
      '    baseCol -= clamp(txt - txtUL, 0.0, 1.0) * mix(0.11, 0.09, uNight);\n' +
      '    baseCol += clamp(txt - txtDR, 0.0, 1.0) * mix(0.05, 0.07, uNight);\n' +
      '    baseCol += vec3(0.14, 0.05, 0.01) * cFire * txt * (0.4 + 0.6 * grainMed);\n' +
      '  }\n' +
      '  // 3. Soft 3-tap directional cast shadow pivoting smoothly with live light\n' +
      '  vec2 sunUV = vec2(uLight.x / uAspect, uLight.y);\n' +
      '  float sh = texture(uSim, vUv + sunUV * 0.0045).g * 0.45 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0110).g * 0.35 +\n' +
      '             texture(uSim, vUv + sunUV * 0.0195).g * 0.20;\n' +
      '  baseCol *= (1.0 - smoothstep(0.04, 0.58, sh) * mix(0.24, 0.12, uNight));\n' +
      '  // 4. Macro Botanical Moss (early-out skips cellular geometry on ~85% empty screen pixels!)\n' +
      '  float cov = 0.0, rosette = 0.0, pillow = 0.0, hC = 0.0;\n' +
      '  if(thick > 0.012){\n' +
      '    vec2 warp = vec2(vnoise(p * 12.0), vnoise(p * 12.0 + 7.3)) * 0.08;\n' +
      '    vec2 pil = softPillows((p + warp) * 14.0);\n' +
      '    float clumps = fbm3((p + warp) * 38.0);\n' +
      '    float ros = leafRosettes((p + warp * 0.25) * 112.0);\n' +
      '    rosette = ros * 0.72 + grainFine * 0.28;\n' +
      '    pillow = pil.x * (0.42 + 0.58 * pil.y);\n' +
      '    float edgeNoise = (clumps - 0.5) * 0.19 + (rosette - 0.5) * 0.21;\n' +
      '    cov = smoothstep(0.11, 0.25, thick + edgeNoise);\n' +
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
      '    vec3 cPeat = mix(vec3(0.145, 0.105, 0.048), vec3(0.28, 0.38, 0.32), uNight);\n' +
      '    vec3 cDeep = mix(vec3(0.048, 0.112, 0.042), vec3(0.32, 0.46, 0.37), uNight);\n' +
      '    vec3 cMid = mix(mix(vec3(0.155, 0.305, 0.088), vec3(0.245, 0.365, 0.102), species), mix(vec3(0.42, 0.58, 0.45), vec3(0.49, 0.63, 0.47), species), uNight);\n' +
      '    vec3 cCrown = mix(mix(vec3(0.425, 0.575, 0.165), vec3(0.545, 0.655, 0.205), species), vec3(0.62, 0.75, 0.58), uNight);\n' +
      '    vec3 cYoung = mix(vec3(0.645, 0.745, 0.245), vec3(0.73, 0.82, 0.66), uNight);\n' +
      '    vec3 cTip = mix(vec3(0.795, 0.835, 0.425), vec3(0.88, 0.90, 0.78), uNight);\n' +
      '    vec3 creviceCol = mix(cPeat, cDeep, smoothstep(0.15, 0.55, species));\n' +
      '    float lush = clamp(wrap * ao * (0.68 + 0.48 * thick + cBloom * 0.25), 0.0, 1.0);\n' +
      '    vec3 mossCol = mix(creviceCol, cMid, smoothstep(0.04, 0.44, lush));\n' +
      '    mossCol = mix(mossCol, cCrown, smoothstep(0.38, 0.76, lush));\n' +
      '    mossCol = mix(mossCol, cYoung, youngEdge * wrap * (0.52 + cBloom * 0.28));\n' +
      '    float tipMask = smoothstep(0.46, 0.92, rosette) * (0.35 + 0.65 * pillow);\n' +
      '    float velvetSheen = pow(1.0 - clamp(N.z, 0.0, 1.0), 2.0) * wrap;\n' +
      '    mossCol = mix(mossCol, cTip, clamp(tipMask * diff * 0.72 + velvetSheen * 0.42, 0.0, 0.85));\n' +
      '    // Fire/Sun parches moss toward golden ochre; Pulse adds a living heartbeat glow\n' +
      '    mossCol = mix(mossCol, vec3(0.62, 0.42, 0.14) * (0.5 + 0.65 * wrap), cFire * 0.68);\n' +
      '    mossCol *= (1.0 + cBeat * 0.28);\n' +
      '    float lichen = smoothstep(0.76, 0.88, vnoise(p * 44.0 + 19.3)) * smoothstep(0.42, 0.78, thick) * (0.5 + 0.5 * diff);\n' +
      '    mossCol = mix(mossCol, mix(vec3(0.71, 0.75, 0.63), vec3(0.74, 0.80, 0.72), uNight), lichen * 0.55);\n' +
      '    float dew = pow(clamp(dot(N, H), 0.0, 1.0), 34.0) * smoothstep(0.60, 0.95, rosette) * (0.35 + 0.65 * damp + cRain * 0.65);\n' +
      '    mossCol += mix(vec3(0.88, 0.90, 0.72), vec3(0.95, 0.92, 0.76), uNight) * dew * (0.68 + cRain * 0.55 + cBeat * 0.35);\n' +
      '    mossCol *= mix(0.52 + 0.48 * smoothstep(0.0, 0.36, cov), 0.86 + 0.14 * smoothstep(0.0, 0.36, cov), uNight);\n' +
      '    baseCol = mix(baseCol, mossCol, cov * mix(1.0, 0.78, uNight * txt));\n' +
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
        uBrushPrev: gl.getUniformLocation(growProg, 'uBrushPrev'),
        uClimate: gl.getUniformLocation(growProg, 'uClimate')
      };
      dispLoc = {
        uSim: gl.getUniformLocation(displayProg, 'uSim'),
        uText: gl.getUniformLocation(displayProg, 'uText'),
        uRes: gl.getUniformLocation(displayProg, 'uRes'),
        uLight: gl.getUniformLocation(displayProg, 'uLight'),
        uClimate: gl.getUniformLocation(displayProg, 'uClimate'),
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
      gl.uniform4f(growLoc.uClimate, world.rain, world.fire, world.bloom, world.beat);

      var painting = allowBrush && state.pointer.shift && state.pointer.down;
      if (painting) {
        var cw = canvas.clientWidth || state.w;
        var ch = canvas.clientHeight || state.h;
        var bx = state.pointer.x / Math.max(1, cw);
        var by = 1 - state.pointer.y / Math.max(1, ch);
        var px = prevBrushX < 0 ? (downX / Math.max(1, cw)) : prevBrushX;
        var py = prevBrushY < 0 ? (1 - downY / Math.max(1, ch)) : prevBrushY;
        gl.uniform2f(growLoc.uBrushPrev, px, py);
        gl.uniform4f(growLoc.uBrush, bx, by, 0.065, -1);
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
            x: bx + (Math.random() - 0.5) * (isSmall ? 0.005 : 0.010),
            y: by + (Math.random() - 0.5) * (isSmall ? 0.004 : 0.010),
            len: isSmall ? (4 + Math.random() * 6.5) : (6 + Math.random() * 12),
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
      var savedFlowers = flowers.slice();
      reset();
      flowers = savedFlowers;
    }

    function reset() {
      uploadTypographyTexture();
      clearSim();
      stalks.length = 0;
      spores.length = 0;
      flowers.length = 0;
      prevBrushX = -1;
      prevBrushY = -1;
      lastFlowerX = -999;
      lastFlowerY = -999;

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

    function onImpulse(kind) {
      if (kind === 'shock') {
        for (var i = 0; i < stalks.length; i++) {
          stalks[i].bendV += (Math.random() - 0.5) * 0.9;
        }
        var spots = [];
        for (var j = 0, n = simW * simH; j < n; j++) if (edge[j]) spots.push(j);
        var count = Math.min(48, spots.length);
        for (var k = 0; k < count; k++) {
          var ri = spots[(Math.random() * spots.length) | 0];
          var rx = (ri % simW) / simW, ry = ((ri / simW) | 0) / simH;
          var ang = Math.atan2(ry - 0.5, rx - 0.5) + (Math.random() - 0.5) * 0.8;
          var spd = 0.002 + Math.random() * 0.004;
          spores.push({ x: rx, y: ry, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, life: 1.1 });
        }
      } else if (kind === 'question') {
        for (var q = 0; q < stalks.length; q++) stalks[q].bendV += 0.22;
      }
    }

    function step() {
      if (hasGL) {
        if (warmupLeft > 0) {
          var wp = isSmall ? 2 : 3;
          for (var w = 0; w < wp && warmupLeft > 0; w++, warmupLeft--) runGrowPass(true, true);
        } else {
          var extraRain = (world.rain > 0.4 || world.bloom > 0.4) ? 1 : 0;
          var passes = reduceMotion ? 1 : (isSmall ? (1 + extraRain) : (2 + extraRain));
          if (world.quiet > 0.6 && Math.random() < 0.5) passes = 1;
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

      if (state.pointer.tapFrames > 0) state.pointer.tapFrames--;
      if (!state.pointer.down) {
        lastFlowerX = -999;
        lastFlowerY = -999;
      }

      // BLOOM sprouts extra golden fruiting stalks + occasional tiny wildflower buds along letter contours
      if (world.bloom > 0.35 && stalks.length < MAX_STALKS && Math.random() < 0.20 * world.bloom) {
        for (var tries = 0; tries < 8; tries++) {
          var bi = (Math.random() * simW * simH) | 0;
          if (edge[bi]) {
            stalks.push({
              x: (bi % simW) / simW, y: ((bi / simW) | 0) / simH,
              len: 7 + Math.random() * 13, age: 0.04,
              lean: (Math.random() - 0.5) * 0.7, bend: 0, bendV: 0,
              phase: Math.random() * Math.PI * 2, hasCapsule: true
            });
            break;
          }
        }
      }
      if (world.bloom > 0.55 && Math.random() < 0.035 * world.bloom) {
        var autoCount = 0;
        for (var ac = 0; ac < flowers.length; ac++) if (flowers[ac].auto && !flowers[ac].fading) autoCount++;
        if (autoCount < 7) {
          for (var bt = 0; bt < 8; bt++) {
            var ei = (Math.random() * simW * simH) | 0;
            if (edge[ei]) {
              spawnFlower((ei % simW) / simW, ((ei / simW) | 0) / simH, true);
              break;
            }
          }
        }
      }

      // FLOAT drifts buoyant golden spores gently off moss
      if (world.float > 0.25 && spores.length < 70 && Math.random() < 0.28 * world.float) {
        var fi = stalks.length ? stalks[(Math.random() * stalks.length) | 0] : null;
        if (fi) {
          spores.push({
            x: fi.x, y: fi.y,
            vx: (Math.random() - 0.5) * 0.001 + world.wind * 0.003,
            vy: -0.0012 - Math.random() * 0.0018,
            life: 1.1
          });
        }
      }

      var windPush = world.wind * (0.065 + 0.045 * Math.sin(t * 3.1));
      var cadenceGust = Math.max(0, world.energy - 0.55) * 0.025 * Math.sin(t * 5.2);
      var quietScale = 1 - world.quiet * 0.55;

      for (var fl = flowers.length - 1; fl >= 0; fl--) {
        var bw = flowers[fl];
        if (bw.age < 1) {
          bw.age = Math.min(1, bw.age + (reduceMotion ? 0.35 : 0.068) * quietScale);
        } else if (!bw.fading && bw.hold > 0) {
          bw.hold -= 1;
          if (bw.hold <= 0) bw.fading = true;
        }
        if (bw.fading) {
          bw.alpha -= 0.0045;
          if (bw.alpha <= 0) { flowers.splice(fl, 1); continue; }
        }
        var fx = bw.x * w, fy = bw.y * h;
        if (activeBrush) {
          var fdx = fx - mx, fdy = fy - my;
          var fd2 = fdx * fdx + fdy * fdy;
          if (state.pointer.down && state.pointer.shift && fd2 < 2400) {
            flowers.splice(fl, 1);
            continue;
          }
          if (fd2 < 3600) {
            bw.swayV += (mvx * 0.004) * (1 - Math.sqrt(fd2) / 60);
          }
        }
        bw.swayV += windPush * 0.25 - bw.sway * 0.09;
        bw.swayV *= 0.86;
        bw.sway = Math.max(-0.45, Math.min(0.45, bw.sway + bw.swayV * quietScale));
      }

      for (var i = stalks.length - 1; i >= 0; i--) {
        var st = stalks[i];
        var ageRate = (0.005 + world.bloom * 0.012) * quietScale;
        if (st.age < 1) st.age = Math.min(1, st.age + ageRate);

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
        st.bendV += windPush + cadenceGust;
        st.bendV += -st.bend * 0.08;
        st.bendV *= 0.86;
        st.bend = Math.max(-1.4, Math.min(1.4, st.bend + st.bendV * quietScale));
      }

      for (var j = spores.length - 1; j >= 0; j--) {
        var sp = spores[j];
        sp.vx += world.wind * 0.00022;
        if (world.float > 0.1) sp.vy -= world.float * 0.00008;
        if (world.heavy > 0.1) sp.vy += world.heavy * 0.00012;
        sp.x += sp.vx * quietScale;
        sp.y += sp.vy * quietScale;
        sp.vx *= 0.985;
        sp.life -= 0.016 * quietScale;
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
        gl.uniform4f(dispLoc.uClimate, world.rain, world.fire, world.bloom, world.beat);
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

      var t = reduceMotion ? 0 : state.time * (1 - world.quiet * 0.55);
      var stemColor = night ? 'rgba(166,192,160,0.44)' : 'rgba(116,78,34,0.58)';
      var shadowColor = night ? 'rgba(0,0,0,0.22)' : 'rgba(18,28,12,0.22)';
      var capColor = night ? '#cfc49b' : '#c68a2c';
      var shDx = -lightX * 2.4, shDy = lightY * 2.4;
      ctx.lineWidth = 0.85;
      ctx.lineCap = 'round';

      for (var i = 0; i < stalks.length; i++) {
        var st = stalks[i];
        if (st.age < 0.12) continue;
        var sx = st.x * w, sy = st.y * h;
        var len = st.len * st.age * (1 + world.bloom * 0.28 + world.beat * 0.12);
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

      // Pressed botanical wildflowers bloomed by screen tracing or BLOOM poems
      if (flowers.length) {
        var leafCol = night ? '#527858' : '#5e7a42';
        for (var fl = 0; fl < flowers.length; fl++) {
          var bw = flowers[fl];
          var open = 1 - Math.pow(1 - bw.age, 3);
          var r = bw.r * (0.25 + 0.75 * open) * (0.86 + 0.14 * bw.alpha);
          if (r < 0.8) continue;
          var fx = bw.x * w, fy = bw.y * h;
          var spec = FLOWER_PALETTES[bw.species];
          var drift = Math.sin(t * 1.1 + bw.phase) * 0.08 + bw.sway;
          var rot = bw.rot + drift;

          ctx.save();
          ctx.translate(fx, fy);
          ctx.globalAlpha = bw.alpha * Math.min(1, bw.age * 2.2);

          // Soft directional drop shadow matching live raking light
          ctx.fillStyle = night ? 'rgba(0,0,0,0.34)' : 'rgba(24,32,20,0.14)';
          ctx.beginPath();
          ctx.arc(shDx * 0.85, shDy * 0.85, r * 0.92, 0, Math.PI * 2);
          ctx.fill();

          // Tiny sage-olive botanical leaves tucked behind petals
          ctx.fillStyle = leafCol;
          var leafCount = bw.twoLeaves ? 2 : 1;
          for (var lv = 0; lv < leafCount; lv++) {
            var la = bw.leafA + drift * 0.6 + lv * 2.15;
            ctx.save();
            ctx.rotate(la);
            ctx.beginPath();
            ctx.ellipse(r * 0.95, 0, r * 0.56, r * 0.24, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          // Delicate layered petals
          ctx.fillStyle = night ? spec.night : spec.day;
          ctx.strokeStyle = night ? 'rgba(255,250,235,0.22)' : spec.dayEdge;
          ctx.lineWidth = 0.65;
          var pLen = bw.petals >= 8 ? r * 0.54 : r * 0.50;
          var pWid = bw.petals >= 8 ? r * 0.21 : r * 0.30;
          var pOff = r * 0.54;
          for (var pt = 0; pt < bw.petals; pt++) {
            var pa = rot + (pt * Math.PI * 2) / bw.petals;
            ctx.save();
            ctx.rotate(pa);
            ctx.beginPath();
            ctx.ellipse(pOff, 0, pLen, pWid, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }

          // Golden stamen center + micro-pollen ring
          ctx.fillStyle = night ? spec.centerNight : spec.centerDay;
          ctx.beginPath();
          ctx.arc(0, 0, Math.max(1.6, r * 0.27), 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = night ? 'rgba(255,248,214,0.75)' : 'rgba(130,82,22,0.45)';
          for (var d = 0; d < 3; d++) {
            var da = rot + d * 2.09;
            ctx.beginPath();
            ctx.arc(Math.cos(da) * r * 0.13, Math.sin(da) * r * 0.13, Math.max(0.55, r * 0.065), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
        ctx.globalAlpha = 1;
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
          var fy = (ff.ay + Math.cos(t * ff.sy + ff.phase * 1.3) * ff.ry - world.float * 0.05) * h;
          var gr = 10 + glow * 7 + world.beat * 4;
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

    return { alloc: alloc, reset: reset, onMaskChange: onMaskChange, onImpulse: onImpulse, onTrace: onTrace, step: step, render: render };
  })();

  // =========================================================================
  // MODE 2: INK (Morph) — Elastic India-Ink Particle Swarm
  // =========================================================================
  var ink = (function () {
    var MAX = isSmall ? 6800 : 10800;
    var px = new Float32Array(MAX);
    var py = new Float32Array(MAX);
    var vx = new Float32Array(MAX);
    var vy = new Float32Array(MAX);
    var tx = new Float32Array(MAX);
    var ty = new Float32Array(MAX);
    var bound = new Uint8Array(MAX);
    var vis = new Float32Array(MAX);
    var sz = new Float32Array(MAX);
    var splashes = [];
    var maskPtsCount = 1;

    function alloc() {
      splashes.length = 0;
      for (var i = 0; i < MAX; i++) {
        px[i] = 0.5;
        py[i] = 0.5;
        vx[i] = 0; vy[i] = 0;
        bound[i] = 0;
        vis[i] = 0;
        sz[i] = 0.72 + Math.random() * 0.68;
      }
      assignTargets(true);
    }

    function assignTargets(snap, added, isDelete) {
      var pts = [];
      for (var y = 0; y < simH; y++) {
        var r = y * simW;
        for (var x = 0; x < simW; x++) {
          if (mask[r + x]) pts.push(r + x);
        }
      }
      maskPtsCount = Math.max(1, pts.length);
      if (!pts.length) {
        for (var i = 0; i < MAX; i++) {
          if (bound[i]) {
            vx[i] += (Math.random() - 0.5) * 0.004;
            vy[i] -= 0.001 + Math.random() * 0.004;
          }
          bound[i] = 0;
        }
        return;
      }

      var targetActive = Math.min(MAX, pts.length * 2);

      if (snap) {
        var step = pts.length / Math.max(1, targetActive);
        for (var k = 0; k < MAX; k++) {
          if (k < targetActive) {
            var pIdx = pts[Math.min(pts.length - 1, Math.floor(k * step))];
            var nx = ((pIdx % simW) + 0.15 + Math.random() * 0.7) / simW;
            var ny = (((pIdx / simW) | 0) + 0.15 + Math.random() * 0.7) / simH;
            px[k] = nx + (Math.random() - 0.5) * 0.002;
            py[k] = ny + (Math.random() - 0.5) * 0.002;
            vx[k] = 0; vy[k] = 0;
            tx[k] = nx; ty[k] = ny;
            bound[k] = 1;
            vis[k] = 1;
          } else {
            bound[k] = 0;
            vis[k] = 0;
            vx[k] = 0; vy[k] = 0;
          }
        }
        return;
      }

      // Preserve settled particles whose target is still inside the mask (zero chaos on typing!)
      var freeIdx = [];
      var keptIdx = [];
      for (var m = 0; m < MAX; m++) {
        if (!bound[m]) {
          freeIdx.push(m);
        } else {
          var gx = Math.max(0, Math.min(simW - 1, (tx[m] * simW) | 0));
          var gy = Math.max(0, Math.min(simH - 1, (ty[m] * simH) | 0));
          if (mask[gy * simW + gx]) {
            keptIdx.push(m);
          } else {
            // Release deleted-letter particles gently into fading mist instead of teleporting them
            bound[m] = 0;
            vx[m] += (Math.random() - 0.5) * 0.006;
            vy[m] += (Math.random() - 0.5) * 0.004 - 0.002;
            freeIdx.push(m);
          }
        }
      }

      // If deleting characters (without adding new ones), let deleted ink dissolve quietly
      if (isDelete && (!added || !added.length)) return;

      // Route dormant free particles first into newly typed pixels; only borrow uniformly if full
      if (added && added.length) {
        var desired = Math.min(MAX, Math.max(24, Math.round(targetActive * (added.length / pts.length))));
        var pool = [];
        // Prefer completely invisible dormant particles first
        for (var fi = freeIdx.length - 1; fi >= 0 && pool.length < desired; fi--) {
          if (vis[freeIdx[fi]] < 0.05) {
            pool.push(freeIdx[fi]);
            freeIdx.splice(fi, 1);
          }
        }
        while (pool.length < desired && freeIdx.length) pool.push(freeIdx.pop());
        if (pool.length < desired && keptIdx.length) {
          var need = desired - pool.length;
          var fracStep = keptIdx.length / need;
          var offset = Math.random() * fracStep;
          for (var b = 0; b < need; b++) {
            var pick = Math.min(keptIdx.length - 1, Math.floor(offset + b * fracStep));
            pool.push(keptIdx[pick]);
          }
        }
        for (var a = 0; a < pool.length; a++) {
          var id = pool[a];
          var aIdx = added[Math.min(added.length - 1, Math.floor((a * added.length) / pool.length))];
          var ax = ((aIdx % simW) + 0.15 + Math.random() * 0.7) / simW;
          var ay = (((aIdx / simW) | 0) + 0.15 + Math.random() * 0.7) / simH;
          px[id] = ax + (Math.random() - 0.5) * 0.0025;
          py[id] = ay + (Math.random() - 0.5) * 0.0025;
          vx[id] = 0; vy[id] = 0;
          tx[id] = ax;
          ty[id] = ay;
          bound[id] = 1;
          vis[id] = Math.max(vis[id], 0.35);
        }
      }
    }

    function snap() { assignTargets(true, null, false); }

    function onMaskChange(added, removed, isDelete, fromTyping) {
      if (fromTyping && (added.length || removed.length)) {
        sound.inkKey(isDelete);
      }
      assignTargets(false, added, isDelete);
      // Subtle calligraphy droplet settle near the newly written letter
      if (fromTyping && !isDelete && added.length) {
        var ai = added[(Math.random() * added.length) | 0];
        var cx = (ai % simW) / simW;
        var cy = ((ai / simW) | 0) / simH;
        for (var s = 0; s < 3; s++) {
          var sa = Math.random() * Math.PI * 2;
          var sd = 0.001 + Math.random() * 0.0025;
          if (splashes.length > 22) splashes.shift();
          splashes.push({
            x: cx, y: cy,
            vx: Math.cos(sa) * sd, vy: Math.sin(sa) * sd,
            r: 0.9 + Math.random() * 1.2,
            life: 0.78
          });
        }
      }
    }

    function reset() {
      splashes.length = 0;
      assignTargets(true, null, false);
      for (var i = 0; i < MAX; i++) {
        if (!bound[i]) continue;
        var ang = Math.random() * Math.PI * 2;
        var spd = 0.009 + Math.random() * 0.022;
        vx[i] += Math.cos(ang) * spd;
        vy[i] += Math.sin(ang) * spd;
      }
    }

    function onImpulse(kind) {
      if (kind === 'shock') {
        for (var i = 0; i < MAX; i++) {
          if (!bound[i]) continue;
          var dx = px[i] - 0.5, dy = py[i] - 0.5;
          var d = Math.hypot(dx, dy) + 0.01;
          var spd = 0.012 + Math.random() * 0.016;
          vx[i] += (dx / d) * spd;
          vy[i] += (dy / d) * spd;
        }
      } else if (kind === 'question') {
        for (var q = 0; q < MAX; q++) {
          if (!bound[q]) continue;
          var qx = px[q] - 0.5, qy = py[q] - 0.5;
          vx[q] += -qy * 0.010;
          vy[q] += qx * 0.010 - 0.003;
        }
      }
    }

    function step() {
      var mx = state.pointer.x / Math.max(1, state.w);
      var my = state.pointer.y / Math.max(1, state.h);
      var mvx = state.pointer.vx / Math.max(1, state.w);
      var mvy = state.pointer.vy / Math.max(1, state.h);
      var activeWind = state.pointer.inside || state.pointer.down;
      var windR2 = state.pointer.down ? 0.042 : 0.020;
      var quietScale = 1 - world.quiet * 0.30;
      var spring = (reduceMotion ? 0.25 : 0.18) * (1 - world.float * 0.25) * (1 - world.quiet * 0.12) * (1 + world.heavy * 0.18);
      var damp = 0.72 + world.quiet * 0.05 - world.heavy * 0.02;
      var gustX = world.wind * (0.00034 + 0.00026 * Math.sin(state.time * 2.6));
      var beatPush = world.beat * 0.0016;
      var fireLift = world.fire * 0.00030;
      var floatWave = world.float * 0.00022;
      var heavyPull = world.heavy * 0.00032;

      if (activeWind) {
        sound.inkSwoosh(Math.hypot(state.pointer.vx, state.pointer.vy));
      }

      for (var i = 0; i < MAX; i++) {
        if (bound[i]) {
          if (vis[i] < 1) vis[i] = Math.min(1, vis[i] + 0.18);
          var offY = world.float > 0.05 ? Math.sin(state.time * 1.6 + tx[i] * 6.0) * 0.012 * world.float : 0;
          vx[i] += (tx[i] - px[i]) * spring;
          vy[i] += (ty[i] + offY - py[i]) * spring;
        } else {
          if (vis[i] <= 0.01) continue;
          vis[i] = Math.max(0, vis[i] - 0.045);
          vy[i] -= 0.00005 + world.float * 0.00010;
        }

        if (gustX > 0.00003) {
          vx[i] += gustX * (0.55 + (i % 7) * 0.10);
          vy[i] += Math.sin(state.time * 3.4 + py[i] * 8.0) * world.wind * 0.00014;
        }
        if (fireLift > 0.00003) {
          vy[i] -= fireLift * (0.4 + (i % 5) * 0.16);
          vx[i] += Math.sin(state.time * 5.0 + py[i] * 12.0 + i) * world.fire * 0.00014;
        }
        if (floatWave > 0.00003) {
          vy[i] -= floatWave * (0.3 + Math.sin(state.time * 1.5 + i * 0.13) * 0.45);
        }
        if (heavyPull > 0.00003) {
          vy[i] += heavyPull;
        }
        if (beatPush > 0.00005) {
          vx[i] += (px[i] - 0.5) * beatPush;
          vy[i] += (py[i] - 0.5) * beatPush;
        }

        if (activeWind) {
          var dx = px[i] - mx;
          var dy = py[i] - my;
          var d2 = dx * dx + dy * dy;
          if (d2 < windR2 && d2 > 1e-6) {
            var falloff = 1 - d2 / windR2;
            var d = Math.sqrt(d2);
            var swirl = (state.pointer.down ? 0.0065 : 0.0024) * falloff;
            vx[i] += (-dy / d) * swirl + (dx / d) * swirl * 0.35 + mvx * falloff * 0.55;
            vy[i] += (dx / d) * swirl + (dy / d) * swirl * 0.35 + mvy * falloff * 0.55;
          }
        }

        vx[i] *= damp;
        vy[i] *= damp;
        px[i] += vx[i] * quietScale;
        py[i] += vy[i] * quietScale;
      }

      for (var s = splashes.length - 1; s >= 0; s--) {
        var sp = splashes[s];
        sp.x += sp.vx * quietScale;
        sp.y += sp.vy * quietScale;
        sp.vx *= 0.84;
        sp.vy *= 0.84;
        sp.life -= 0.025 * quietScale;
        if (sp.life <= 0) splashes.splice(s, 1);
      }
    }

    function render() {
      var night = state.night;
      drawGround(ctx, state.w, state.h, night);

      if (world.fire > 0.25) {
        ctx.strokeStyle = night ? 'rgba(248,176,92,0.88)' : 'rgba(138,44,18,0.88)';
        ctx.fillStyle = night ? '#f7d5a8' : '#2a1610';
      } else {
        ctx.strokeStyle = night ? 'rgba(239,232,216,0.9)' : 'rgba(22,25,23,0.9)';
        ctx.fillStyle = night ? '#efe8d8' : '#161917';
      }

      var w = state.w, h = state.h;
      var cell = w / Math.max(1, simW);
      var densityBoost = Math.max(0.95, Math.min(1.45, Math.sqrt(maskPtsCount / MAX) * 1.25));
      var sizeScale = Math.max(1.35, cell * 0.8 * densityBoost);
      ctx.beginPath();
      for (var i = 0; i < MAX; i++) {
        var v = vis[i];
        if (v < 0.03) continue;
        var x = px[i] * w, y = py[i] * h;
        var spx = vx[i] * w, spy = vy[i] * h;
        var speed2 = spx * spx + spy * spy;
        if (speed2 > 4) {
          ctx.moveTo(x, y);
          ctx.lineTo(x - spx * 2.1, y - spy * 2.1);
        } else {
          var s = sz[i] * sizeScale * v;
          ctx.fillRect(x - s * 0.5, y - s * 0.5, s, s);
        }
      }
      ctx.lineWidth = Math.max(1.25, sizeScale * 0.45);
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

    return { alloc: alloc, reset: reset, snap: snap, onMaskChange: onMaskChange, onImpulse: onImpulse, step: step, render: render };
  })();

  // =========================================================================
  // MODE 3: CHIME — Typographic Acoustic Terrain + WebAudio Marimba Chimes
  // =========================================================================
  var chime = (function () {
    var balls = [];
    var ripples = [];
    var spawnTick = 0;
    var ring = 0;   // how brightly the letters are still ringing from the last strikes

    function unlockAudio() { sound.unlock(); }
    function pitchFactor() {
      var base = world.heavy > 0.3 ? (1 - world.heavy * 0.48) : 1;
      var bright = 1 + Math.max(0, world.energy - 0.55) * 0.25 + world.float * 0.16;
      return base * bright;
    }
    function playChime(xNorm, energy) { sound.chimeNote(xNorm, energy, false, pitchFactor()); }

    function spawnBall(xNorm, yNorm, forceBrass) {
      if (balls.length >= 16) balls.shift();
      var floating = world.float > 0.45;
      balls.push({
        x: xNorm != null ? xNorm : 0.16 + Math.random() * 0.68,
        y: yNorm != null ? yNorm : (floating ? 0.96 : 0.04),
        vx: (Math.random() - 0.5) * 0.0018 + world.wind * 0.0026,
        vy: floating ? (-0.0018 - Math.random() * 0.0012) : (0.001 + Math.random() * 0.0012),
        brass: forceBrass != null ? !!forceBrass : Math.random() < 0.55,
        age: 0,
        hits: 0,
        maxHits: 4,
        maxAge: 420,
        alpha: 1,
        trail: []
      });
    }

    function alloc() { reset(); }
    function reset() {
      balls.length = 0;
      ripples.length = 0;
      for (var i = 0; i < 4; i++) spawnBall(0.24 + i * 0.17, 0.05 + Math.random() * 0.10);
    }

    function onImpulse(kind) {
      if (kind === 'shock') {
        for (var i = 0; i < balls.length; i++) {
          balls[i].vx += (Math.random() - 0.5) * 0.011;
          balls[i].vy -= 0.006 + Math.random() * 0.006;
        }
        for (var k = 0; k < 3; k++) spawnBall(0.28 + k * 0.22, 0.06, true);
        ripples.push({ x: 0.5, y: 0.5, r: 0, maxR: 0.24, life: 1, brass: true });
      } else if (kind === 'question') {
        for (var q = 0; q < balls.length; q++) balls[q].vy -= 0.006;
      } else if (kind === 'echo') {
        for (var e = 0; e < 2; e++) spawnBall(0.34 + e * 0.32, 0.06, true);
      }
    }

    function onMaskChange(added, removed, isDelete, fromTyping) {
      if (!fromTyping) return;
      sound.unlock();
      if (isDelete) return;
      var ch = state.lastChar || '';
      var isPause = ch === ' ' || ch === '\n' || ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '?' || ch === '!' || ch === '—';
      if (!isPause && state.text.length % 5 !== 1) return;
      var code = ch ? ch.charCodeAt(0) : state.text.length;
      sound.chimeNote(code, isPause ? 0.52 : 0.36, true, pitchFactor());
      if (added.length && balls.length < 12) {
        var sx = 0, minY = 1, maxY = 0, count = 0;
        var sampleStep = Math.max(1, (added.length / 80) | 0);
        for (var i = 0; i < added.length; i += sampleStep) {
          var idx = added[i];
          var gx = (idx % simW) / simW;
          var gy = ((idx / simW) | 0) / simH;
          sx += gx;
          if (gy < minY) minY = gy;
          if (gy > maxY) maxY = gy;
          count++;
        }
        var cx = sx / Math.max(1, count);
        var spawnY = world.float > 0.45 ? Math.min(0.95, maxY + 0.09) : Math.max(0.04, minY - 0.09);
        spawnBall(cx, spawnY, true);
        ripples.push({ x: cx, y: world.float > 0.45 ? maxY : minY, r: 0, maxR: 0.08, life: 1, brass: true });
      }
    }

    function step() {
      spawnTick++;
      var interval = world.rain > 0.4 ? 75 : (world.quiet > 0.5 ? 175 : 115);
      var cap = world.rain > 0.4 ? 14 : (world.quiet > 0.5 ? 6 : 10);
      if (!reduceMotion && spawnTick % interval === 0 && balls.length < cap) spawnBall();
      if (state.pointer.down && spawnTick % 14 === 0 && balls.length < 16) {
        sound.unlock();
        spawnBall(state.pointer.x / Math.max(1, state.w), state.pointer.y / Math.max(1, state.h));
      }

      var quietScale = 1 - world.quiet * 0.52;
      var gravity = (0.00026 * (1 + world.heavy * 1.4 - world.float * 1.38)) * quietScale;
      var windAx = world.wind * 0.00016 * quietScale;

      for (var i = balls.length - 1; i >= 0; i--) {
        var b = balls[i];
        b.age++;
        var fading = b.hits >= b.maxHits || b.age > b.maxAge;
        if (fading) {
          b.alpha -= 0.035;
          if (b.alpha <= 0) { balls.splice(i, 1); continue; }
        }
        b.vy += gravity;
        b.vx += windAx;
        b.x += b.vx * quietScale;
        b.y += b.vy * quietScale;

        b.trail.push(b.x, b.y);
        if (b.trail.length > 32) b.trail.splice(0, 2);

        var gx = Math.round(b.x * simW);
        var gy = Math.round(b.y * simH);
        if (!fading && gx > 1 && gx < simW - 2 && gy > 1 && gy < simH - 2 && mask[gy * simW + gx]) {
          var idx = gy * simW + gx;
          var nx = halo[idx - 1] - halo[idx + 1];
          var ny = halo[idx - simW] - halo[idx + simW];
          var len = Math.hypot(nx, ny);
          if (len > 1e-4) { nx /= len; ny /= len; }
          else { nx = 0; ny = gravity >= 0 ? -1 : 1; }

          var vn = b.vx * nx + b.vy * ny;
          if (vn < 0) {
            var impact = -vn;
            b.vx = (b.vx - 1.66 * vn * nx) + (Math.random() - 0.5) * 0.00045;
            b.vy = (b.vy - 1.66 * vn * ny);
            b.x += nx * (2.2 / simW);
            b.y += ny * (2.2 / simH);

            if (impact > 0.0028) {
              b.hits++;
              ripples.push({ x: b.x, y: b.y, r: 0, maxR: 0.055 + Math.min(0.075, impact * 5.5), life: 1, brass: b.brass });
              ring = Math.min(1, ring + 0.18 + Math.min(0.5, impact * 24));
              playChime(b.x, Math.min(0.9, impact * 38));
            }
          } else {
            b.x += nx * (2 / simW);
            b.y += ny * (2 / simH);
          }
        }

        if (b.y > 1.08 || b.y < -0.10 || b.x < -0.06 || b.x > 1.06) balls.splice(i, 1);
      }

      ring *= reduceMotion ? 0.8 : 0.955;
      for (var r = ripples.length - 1; r >= 0; r--) {
        var rp = ripples[r];
        rp.r += 0.0025 * quietScale;
        rp.life = 1 - rp.r / rp.maxR;
        if (rp.life <= 0) ripples.splice(r, 1);
      }
    }

    function render() {
      var night = state.night;
      var w = state.w, h = state.h;
      drawGround(ctx, w, h, night);

      if (ring > 0.02) {
        // a struck bell: warm light around the letters, fading as the note dies
        ctx.save();
        ctx.shadowColor = night ? 'rgba(232, 188, 104, ' + (0.85 * ring) + ')' : 'rgba(176, 128, 44, ' + (0.6 * ring) + ')';
        ctx.shadowBlur = 6 + 26 * ring;
        drawTypography(ctx, w, h, state.text, night ? '#efeae0' : '#1d241e');
        ctx.restore();
      } else {
        drawTypography(ctx, w, h, state.text, night ? '#efeae0' : '#1d241e');
      }

      var minDim = Math.min(w, h);
      for (var r = 0; r < ripples.length; r++) {
        var rp = ripples[r];
        var rx = rp.x * w, ry = rp.y * h;
        var base = rp.r * minDim;
        ctx.strokeStyle = rp.brass
          ? (night ? 'rgba(218,176,92,' : 'rgba(154,112,38,') + (rp.life * 0.5) + ')'
          : (night ? 'rgba(239,234,224,' : 'rgba(46,107,70,') + (rp.life * 0.42) + ')';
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
          ctx.globalAlpha = (t / b.trail.length) * 0.42 * b.alpha;
          ctx.fillRect(b.trail[t] * w - 0.75, b.trail[t + 1] * h - 0.75, 1.5, 1.5);
        }
        ctx.globalAlpha = b.alpha;
        ctx.beginPath();
        ctx.arc(b.x * w, b.y * h, 3.5 + world.beat * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    return { alloc: alloc, reset: reset, onMaskChange: onMaskChange, onImpulse: onImpulse, step: step, render: render, unlockAudio: unlockAudio };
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
        if (state.mode === 'ink') ink.snap();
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
    var nextW = aspect >= 1 ? 400 : Math.max(260, Math.round(360 * aspect));
    var nextH = Math.max(180, Math.round(nextW / Math.max(0.38, aspect)));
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
      if (state.mode === 'ink') ink.snap();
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
    // each material has its own letterforms, so the glyph mask is redrawn
    if (simW > 0 && simH > 0) rebuildMask(false);
    if (next === 'ink') ink.snap();
    if (next === 'moss') {
      var allEdges = [];
      for (var i = 0, n = simW * simH; i < n; i++) if (edge[i]) allEdges.push(i);
      moss.onMaskChange(allEdges, [], false);
    }
  }

  // the poems are drawn into canvases, which do not redraw by themselves when a
  // web font arrives: once Fraunces is ready, redraw the letters in it
  function refreshType() {
    if (!(state.w > 0 && simW > 0 && simH > 0)) return;
    rebuildMask(false);
    if (state.mode === 'ink') ink.snap();
    if (state.mode === 'moss') {
      var allEdges = [];
      for (var i = 0, n = simW * simH; i < n; i++) if (edge[i]) allEdges.push(i);
      moss.onMaskChange(allEdges, [], false);
    }
  }
  if (document.fonts && document.fonts.load) {
    Promise.all(Object.keys(FACE).map(function (k) { return document.fonts.load(FACE[k] + '100px Fraunces'); }))
      .then(function () { refreshType(); }, function () {});
  }

  // ---------- the controls step back while someone is only watching ----------
  var idleTimer = 0;
  function wake() {
    document.documentElement.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      var infoOpen = infoCardEl && !infoCardEl.hidden;
      var writing = document.activeElement === typebox;
      var keyboardFocus = document.activeElement && document.activeElement.matches && document.activeElement.matches('button:focus-visible, a:focus-visible');
      if (infoOpen || writing || keyboardFocus) { wake(); return; }
      document.documentElement.classList.add('idle');
    }, 4000);
  }
  var infoCardEl = document.getElementById('infoCard');
  ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focusin'].forEach(function (ev) {
    window.addEventListener(ev, wake, { passive: true, capture: true });
  });
  wake();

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

  function syncWriteBtn(writing) {
    if (!writeBtn) return;
    writeBtn.classList.toggle('active', !!writing);
    writeBtn.setAttribute('aria-pressed', String(!!writing));
  }

  typebox.addEventListener('focus', function () {
    syncWriteBtn(true);
    syncKeyboardOffset();
  });
  typebox.addEventListener('blur', function () {
    if (suppressBlur) return;
    syncWriteBtn(false);
    state.kb = 0;
    document.documentElement.style.setProperty('--kb', '0px');
    if (simW > 0 && simH > 0) {
      rebuildMask(false);
      if (state.mode === 'ink') ink.snap();
      if (state.mode === 'moss') moss.onMaskChange([], [], false);
    }
  });

  // ---------- live ghost-poet & shareable poem URLs ----------
  // Micro-poems: Tagore (Stray Birds, 1916), Issa, Bashō, Dickinson, Rossetti, Chiyo.
  // The Japanese originals are public domain; some English versions here follow modern
  // translations, which may not be. Check before any commercial use.
  var POEMS = [
    { text: 'Her wistful face\nhaunts my dreams\nlike the rain at night.', author: 'Rabindranath Tagore' },
    { text: 'It is the tears\nof the earth that keep\nher smiles in bloom.', author: 'Rabindranath Tagore' },
    { text: 'The world of dew\nis the world of dew,\nand yet, and yet...', author: 'Kobayashi Issa' },
    { text: 'The dust of dead words\nclings to thee.\nWash thy soul with silence.', author: 'Rabindranath Tagore' },
    { text: 'If you shed tears\nwhen you miss the sun,\nyou also miss the stars.', author: 'Rabindranath Tagore' },
    { text: 'Who has seen the wind?\nNeither I nor you:\nbut when the leaves hang trembling,\nthe wind is passing through.', author: 'Christina Rossetti' },
    { text: 'Once we dreamt\nthat we were strangers.\nWe wake to find that we\nwere dear to each other.', author: 'Rabindranath Tagore' },
    { text: 'An old silent pond—\na frog jumps in,\nthe sound of water.', author: 'Matsuo Bashō' },
    { text: 'Hope is the thing\nwith feathers that\nperches in the soul.', author: 'Emily Dickinson' },
    { text: 'Let life be beautiful\nlike summer flowers\nand death like autumn leaves.', author: 'Rabindranath Tagore' },
    { text: 'Sorrow is hushed into peace\nin my heart like evening\namong the silent trees.', author: 'Rabindranath Tagore' },
    { text: 'The night opens\nthe flowers in secret\nand allows the day to get thanks.', author: 'Rabindranath Tagore' },
    { text: 'Winter solitude—\nin a world of one color\nthe sound of wind.', author: 'Matsuo Bashō' },
    { text: 'What is this unseen\nflame of darkness whose\nsparks are the stars?', author: 'Rabindranath Tagore' },
    { text: 'Forever is composed\nof Nows.', author: 'Emily Dickinson' },
    { text: 'On the white sand\na pillow of moonlight\nin every direction.', author: 'Kaga no Chiyo' },
    { text: 'The world has kissed\nmy soul with its pain,\nasking for its return in songs.', author: 'Rabindranath Tagore' },
    { text: 'I have dipped the vessel\nof my heart into this silent hour;\nit has filled with love.', author: 'Rabindranath Tagore' }
  ];

  var hashTimer = null;
  function syncShareHash(clear) {
    if (hashTimer) clearTimeout(hashTimer);
    hashTimer = setTimeout(function () {
      try {
        var base = window.location.pathname + window.location.search;
        if (clear || !state.text.trim()) {
          window.history.replaceState(null, '', base);
          return;
        }
        var h = '#t=' + encodeURIComponent(state.text) + '&m=' + state.mode + (state.night ? '&n=1' : '');
        window.history.replaceState(null, '', base + h);
      } catch (e) {}
    }, 260);
  }

  function readShareHash() {
    var raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return null;
    var out = { t: '', m: '', n: '' };
    raw.split('&').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq < 0) return;
      var k = pair.slice(0, eq);
      var v = pair.slice(eq + 1);
      try { out[k] = decodeURIComponent(v); } catch (e) {}
    });
    return out.t ? out : null;
  }

  var poet = (function () {
    var active = false;
    var holdOnce = false;
    var timer = null;
    var deck = [];
    var deckIdx = 0;
    var target = '';
    var phase = 'idle'; // typing | hold | erasing

    function buildDeck() {
      // Open with one of the strongest atmospheric verses, then shuffle the rest
      var openers = POEMS.slice(0, 3);
      var rest = POEMS.slice(3);
      for (var i = rest.length - 1; i > 0; i--) {
        var j = (Math.random() * (i + 1)) | 0;
        var tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp;
      }
      var first = openers[(Math.random() * openers.length) | 0];
      deck = [first].concat(openers.filter(function (p) { return p !== first; })).concat(rest);
      deckIdx = 0;
    }

    function applyText(nextStr, lastChar) {
      state.lastChar = lastChar || '';
      state.text = nextStr;
      typebox.value = nextStr;
      rebuildMask(true);
      world.onText(state.text, true, state.lastChar);
    }

    function clearTimer() {
      if (timer) { clearTimeout(timer); timer = null; }
    }

    function stepPoet() {
      if (!active) return;
      if (phase === 'typing') {
        if (state.text.length < target.length) {
          var ch = target.charAt(state.text.length);
          var next = state.text + ch;
          applyText(next, ch);
          var delay = ch === '\n' ? 380
            : (ch === '!' || ch === '?' || ch === '.' || ch === ';' || ch === '—') ? 260
            : ch === ',' ? 175
            : ch === ' ' ? (105 + Math.random() * 50)
            : (68 + Math.random() * 48);
          timer = setTimeout(stepPoet, reduceMotion ? 24 : delay);
        } else {
          phase = 'hold';
          if (holdOnce) {
            active = false;
            return;
          }
          timer = setTimeout(function () {
            if (!active) return;
            phase = 'erasing';
            state.erasing = true;
            stepPoet();
          }, 8000);
        }
      } else if (phase === 'erasing') {
        if (state.text.length > 0) {
          var cut = state.text.length > 36 ? 4 : (state.text.length > 14 ? 2 : 1);
          var shrunk = state.text.slice(0, Math.max(0, state.text.length - cut));
          applyText(shrunk, '');
          timer = setTimeout(stepPoet, 32);
        } else {
          state.erasing = false;
          timer = setTimeout(function () {
            if (!active) return;
            beginNextPoem();
          }, 550);
        }
      }
    }

    function beginPoem(entry, once) {
      clearTimer();
      active = true;
      holdOnce = !!once;
      var str = typeof entry === 'string' ? entry : (entry && entry.text) || '';
      target = str.slice(0, 120);
      state.layoutRef = target;
      state.author = (entry && typeof entry === 'object' && entry.author) ? entry.author : '';
      state.authorAlpha = 0;
      state.erasing = false;
      phase = 'typing';
      if (state.text.length > 0) {
        applyText('', '');
      }
      timer = setTimeout(stepPoet, 280);
    }

    function beginNextPoem() {
      if (!deck.length || deckIdx >= deck.length) buildDeck();
      var nextPoem = deck[deckIdx++];
      beginPoem(nextPoem, false);
    }

    function startAnthology() {
      buildDeck();
      beginNextPoem();
    }

    function skip() {
      syncShareHash(true);
      if (state.text.length > 0) {
        clearTimer();
        active = true;
        holdOnce = false;
        phase = 'erasing';
        state.erasing = true;
        stepPoet();
      } else {
        beginNextPoem();
      }
    }

    function stop() {
      clearTimer();
      active = false;
      holdOnce = false;
      phase = 'idle';
      state.erasing = false;
      state.layoutRef = '';
      state.author = '';
      state.authorAlpha = 0;
    }

    function isActive() { return active; }

    return { startAnthology: startAnthology, playOnce: function (s) { beginPoem(s, true); }, skip: skip, stop: stop, isActive: isActive };
  })();

  typebox.addEventListener('input', function () {
    poet.stop();
    markPlaying();
    sound.unlock();
    var cleaned = typebox.value.slice(0, 120);
    if (cleaned !== typebox.value) typebox.value = cleaned;
    state.lastChar = cleaned.length > state.text.length ? cleaned.charAt(cleaned.length - 1) : '';
    state.text = cleaned;
    rebuildMask(true);
    world.onText(state.text, true, state.lastChar);
    syncShareHash(false);
  });

  window.addEventListener('keydown', function (e) {
    sound.unlock();
    if (e.key === 'Escape' && document.activeElement === typebox) {
      typebox.blur();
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

  // Keep mobile keyboard open only when the user explicitly opened Write; canvas touches never pop it up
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
    if (state.mode === 'moss') moss.onTrace(e.clientX, e.clientY, true);
  });
  canvas.addEventListener('pointermove', function (e) {
    state.pointer.inside = true;
    updatePointer(e);
    if (state.pointer.down && state.mode === 'moss') moss.onTrace(e.clientX, e.clientY, false);
  });
  canvas.addEventListener('pointerup', function () { state.pointer.down = false; });
  canvas.addEventListener('pointercancel', function () { state.pointer.down = false; });
  canvas.addEventListener('pointerleave', function () { state.pointer.inside = false; state.pointer.down = false; });

  // ---------- controls ----------
  // Keep focus on #typebox when tapping pills so switching modes never dismisses an open keyboard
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
    wirePill(b, function () {
      setMode(b.dataset.mode);
      if (!poet.isActive() && state.text.trim()) syncShareHash(false);
    });
  });

  if (writeBtn) {
    var wasWritingOnDown = false;
    writeBtn.addEventListener('pointerdown', function () {
      wasWritingOnDown = document.activeElement === typebox;
    });
    writeBtn.addEventListener('click', function () {
      sound.unlock();
      markPlaying();
      if (wasWritingOnDown) {
        typebox.blur();
        return;
      }
      if (poet.isActive() || state.author) {
        poet.stop();
        state.text = '';
        state.lastChar = '';
        typebox.value = '';
        rebuildMask(true);
        world.onText('', false, '');
        syncShareHash(true);
      }
      focusTypebox(false);
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', function () {
      sound.unlock();
      markPlaying();
      if (document.activeElement === typebox) typebox.blur();
      poet.skip();
    });
  }
  wirePill(nightBtn, function () {
    setNight(!state.night);
    if (!poet.isActive() && state.text.trim()) syncShareHash(false);
  });
  wirePill(resetBtn, function () { MODES[state.mode].reset(); });

  function setInfoOpen(open) {
    if (!infoCard || !infoBtn) return;
    infoCard.hidden = !open;
    infoBtn.classList.toggle('active', !!open);
    infoBtn.setAttribute('aria-expanded', String(!!open));
  }
  if (infoBtn && infoCard) {
    wirePill(infoBtn, function () { setInfoOpen(infoCard.hidden); });
    if (infoClose) wirePill(infoClose, function () { setInfoOpen(false); });
    canvas.addEventListener('pointerdown', function () {
      if (!infoCard.hidden) setInfoOpen(false);
    });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !infoCard.hidden) setInfoOpen(false);
    });
  }

  window.addEventListener('themechange', function () {
    setNight(!document.documentElement.classList.contains('light'));
  });
  window.addEventListener('resize', resize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncKeyboardOffset);
    window.visualViewport.addEventListener('scroll', syncKeyboardOffset);
  }

  // ---------- boot ----------
  var shared = readShareHash();
  resize();
  if (shared && shared.n === '1') setNight(true);
  setMode(shared && MODES[shared.m] ? shared.m : 'moss');
  if (shared && shared.t) {
    poet.playOnce(shared.t);
  } else {
    poet.startAnthology();
  }

  function loop() {
    state.time += 0.016;
    world.step();
    MODES[state.mode].step();
    MODES[state.mode].render();
    drawAttribution();
    world.renderOverlay();
    state.pointer.vx *= 0.7;
    state.pointer.vy *= 0.7;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
