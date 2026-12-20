/* --- 00_util.js --- */
/* Game factory engine. Plain JS, no modules; files are concatenated in name order by build.py. */
'use strict';
var GF = window.GF = window.GF || {};
GF.VERSION = '1.0.0';
GF.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
GF.lerp = function (a, b, t) { return a + (b - a) * t; };
GF.ease = {
  outCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
  outBack: function (t) { var c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  inOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
};
/* Seeded RNG (mulberry32) so levels and daily seeds are reproducible. */
GF.rng = function (seed) {
  var a = seed >>> 0;
  var r = function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  r.int = function (n) { return Math.floor(r() * n); };
  r.pick = function (arr) { return arr[Math.floor(r() * arr.length)]; };
  r.shuffle = function (arr) { for (var i = arr.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)); var t = arr[i]; arr[i] = arr[j]; arr[j] = t; } return arr; };
  return r;
};
GF.dailySeed = function () { var d = new Date(); return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); };
GF.now = function () { return (window.performance && performance.now) ? performance.now() : Date.now(); };
GF.log = function () { if (GF.debug) { try { console.log.apply(console, ['[GF]'].concat([].slice.call(arguments))); } catch (e) {} } };
GF.debug = /[?&]gfdebug=1/.test(location.search || '');
/* Simple event emitter used across modules. */
GF.Emitter = function () { this._h = {}; };
GF.Emitter.prototype.on = function (n, f) { (this._h[n] = this._h[n] || []).push(f); return this; };
GF.Emitter.prototype.emit = function (n, a) { (this._h[n] || []).slice().forEach(function (f) { try { f(a); } catch (e) { console.error(e); } }); };
GF.bus = new GF.Emitter();

/* --- 01_portal.js --- */
/* Portal adapter facade. Exactly one GF.PortalImpl is bundled per build (see portals/).
   Game code only ever calls GF.portal.*, never a portal SDK directly.
   Ad policy enforced here for every portal:
   - no midgame ad until the player has finished the first level (GF.portal.allowMidgame set by levels/app)
   - midgame only at breaks the game chooses (level end, game over); never during active play
   - local cooldown as a safety net; the portal SDK also paces
   - audio muted only while an ad actually plays; game paused for the whole ad call
   - rewarded reward granted only if the SDK reports success */
GF.portal = (function () {
  var impl = null, playing = false, adBusy = false, lastMidgame = 0;
  var api = {
    name: 'none',
    allowMidgame: false,
    midgameCooldownMs: 120000,
    platformMuted: false,
    init: function () {
      impl = GF.PortalImpl || { name: 'none' };
      api.name = impl.name || 'none';
      var p = impl.init ? impl.init(api) : Promise.resolve();
      return Promise.resolve(p).catch(function (e) { GF.log('portal init failed', e); });
    },
    loadingProgress: function (f) { if (impl && impl.loadingProgress) safe(function () { impl.loadingProgress(GF.clamp(f, 0, 1)); }); },
    loadingDone: function () { if (impl && impl.loadingDone) safe(function () { impl.loadingDone(); }); },
    gameplayStart: function () { if (playing || adBusy) return; playing = true; if (impl.gameplayStart) safe(function () { impl.gameplayStart(); }); },
    gameplayStop: function () { if (!playing) return; playing = false; if (impl.gameplayStop) safe(function () { impl.gameplayStop(); }); },
    isPlaying: function () { return playing; },
    happyTime: function () { if (impl.happyTime) safe(function () { impl.happyTime(); }); },
    /* Resolves when the break is over (ad shown, skipped, failed or not allowed). Never rejects. */
    showMidgameAd: function (placement) {
      if (adBusy || !api.allowMidgame || !impl.midgame) return Promise.resolve(false);
      if (GF.now() - lastMidgame < api.midgameCooldownMs && lastMidgame) return Promise.resolve(false);
      return runAd(function (h) { return impl.midgame(h, placement || 'break'); }).then(function (shown) { if (shown) lastMidgame = GF.now(); return shown; });
    },
    /* Resolves true only when the player earned the reward. */
    showRewardedAd: function (placement) {
      if (adBusy || !impl.rewarded) return Promise.resolve(false);
      return runAd(function (h) { return impl.rewarded(h, placement || 'reward'); }).then(function (ok) {
        if (ok) lastMidgame = GF.now(); /* platforms reset ad timers after rewarded */
        return !!ok;
      });
    },
    preload: function (keys) { return (impl && impl.preload) ? Promise.resolve(impl.preload(keys)).catch(function () {}) : Promise.resolve(); },
    rewardedAvailable: function () { return !!(impl && impl.rewarded && (!impl.rewardedReady || impl.rewardedReady())); },
    saveData: function (key, str) { try { if (impl.saveData) return impl.saveData(key, str); localStorage.setItem(key, str); } catch (e) { GF.log('save failed', e); } },
    loadData: function (key) { try { if (impl.loadData) return impl.loadData(key); return localStorage.getItem(key); } catch (e) { return null; } },
    /* called by impls */
    _setPlatformMuted: function (m) { api.platformMuted = !!m; GF.bus.emit('platformMute', api.platformMuted); },
    _platformPause: function (p) { GF.bus.emit(p ? 'platformPause' : 'platformResume'); }
  };
  function safe(f) { try { f(); } catch (e) { GF.log('portal call failed', e); } }
  function runAd(start) {
    adBusy = true;
    var wasPlaying = playing; api.gameplayStop();
    GF.bus.emit('adPause');
    var hooks = {
      started: function () { GF.bus.emit('adAudioOff'); },
    };
    var done = function (result) {
      adBusy = false; GF.bus.emit('adAudioOn'); GF.bus.emit('adResume');
      if (wasPlaying) api.gameplayStart();
      return result;
    };
    var p;
    try { p = Promise.resolve(start(hooks)); } catch (e) { p = Promise.resolve(false); }
    /* safety timer: never leave the game stuck if an SDK forgets to call back */
    var timeout = new Promise(function (res) { setTimeout(function () { res(false); }, 60000); });
    return Promise.race([p, timeout]).then(done, function () { return done(false); });
  }
  return api;
})();

/* --- 02_save.js --- */
/* Save system: one JSON blob per game under key "<gameId>_save", versioned, through GF.portal storage. */
GF.save = (function () {
  var key = 'gf_save', data = {}, dirty = false, timer = null;
  var api = {
    defaults: { v: 1, settings: { sound: true, music: true }, levels: {}, best: 0, coins: 0, tutorialDone: false, firstLevelDone: false, stats: { plays: 0 } },
    setup: function (gameId) { key = gameId + '_save'; },
    preload: function () { return GF.portal.preload([key]); },
    load: function () {
      var raw = GF.portal.loadData(key), parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = null; }
      data = merge(JSON.parse(JSON.stringify(api.defaults)), parsed || {});
      return data;
    },
    get: function () { return data; },
    /* Debounced write; flush() forces it (on level end and on page hide). */
    set: function (fn) { if (fn) fn(data); dirty = true; if (!timer) timer = setTimeout(api.flush, 800); },
    flush: function () { clearTimeout(timer); timer = null; if (!dirty) return; dirty = false; GF.portal.saveData(key, JSON.stringify(data)); },
    reset: function () { data = JSON.parse(JSON.stringify(api.defaults)); dirty = true; api.flush(); },
    exportString: function () { try { return btoa(unescape(encodeURIComponent(JSON.stringify(data)))); } catch (e) { return ''; } },
    importString: function (s) { try { data = merge(JSON.parse(JSON.stringify(api.defaults)), JSON.parse(decodeURIComponent(escape(atob(s.trim()))))); dirty = true; api.flush(); return true; } catch (e) { return false; } }
  };
  function merge(base, extra) {
    for (var k in extra) {
      if (extra[k] && typeof extra[k] === 'object' && !Array.isArray(extra[k]) && base[k] && typeof base[k] === 'object') merge(base[k], extra[k]);
      else base[k] = extra[k];
    }
    return base;
  }
  return api;
})();

/* --- 03_audio.js --- */
/* Sound manager: all sound is synthesised with WebAudio (no audio files, no licensing questions).
   Rules: unlock on first user gesture (iOS), mute while an ad plays, respect platform mute over in-game toggles. */
GF.audio = (function () {
  var ctx = null, master = null, sfxGain = null, musicGain = null, adMuted = false, hidden = false;
  var musicTimer = null, musicStep = 0, musicSong = null;
  var api = {
    unlock: function () {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
        try { ctx = new AC(); } catch (e) { return; }
        master = ctx.createGain(); master.connect(ctx.destination);
        sfxGain = ctx.createGain(); sfxGain.connect(master);
        musicGain = ctx.createGain(); musicGain.gain.value = 0.35; musicGain.connect(master);
      }
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      api.apply();
    },
    apply: function () {
      if (!master) return;
      var s = GF.save.get().settings || {};
      var off = adMuted || hidden || GF.portal.platformMuted;
      master.gain.value = off ? 0 : 1;
      sfxGain.gain.value = s.sound ? 1 : 0;
      musicGain.gain.value = s.music ? 0.35 : 0;
    },
    /* tone(freq, dur, type, vol, slideTo) */
    tone: function (f, d, type, vol, slide, delay) {
      if (!ctx || !sfxGain) return;
      var t = ctx.currentTime + (delay || 0), o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t + d);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol || 0.2, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(sfxGain); o.start(t); o.stop(t + d + 0.05);
    },
    noise: function (d, vol, hp) {
      if (!ctx || !sfxGain) return;
      var n = Math.floor(ctx.sampleRate * d), buf = ctx.createBuffer(1, n, ctx.sampleRate), ch = buf.getChannelData(0);
      for (var i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter();
      f.type = 'highpass'; f.frequency.value = hp || 800; g.gain.value = vol || 0.15;
      s.buffer = buf; s.connect(f); f.connect(g); g.connect(sfxGain); s.start();
    },
    /* Named effects every game can use; games may add their own to GF.sfx. */
    play: function (name) { var f = GF.sfx[name]; if (f) try { f(api); } catch (e) {} },
    /* Tiny step sequencer: song = {bpm, steps:[[midi or 0, ...per voice]], wave} */
    music: function (song) {
      musicSong = song; musicStep = 0; clearInterval(musicTimer);
      if (!song) return;
      var ms = 60000 / song.bpm / 2;
      musicTimer = setInterval(function () {
        if (!ctx || !musicGain || ctx.state !== 'running') return;
        var row = song.steps[musicStep % song.steps.length]; musicStep++;
        row.forEach(function (m, i) {
          if (!m) return;
          var t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
          o.type = (song.waves && song.waves[i]) || 'triangle';
          o.frequency.value = 440 * Math.pow(2, (m - 69) / 12);
          var v = (song.vols && song.vols[i]) || 0.12;
          g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000 * 1.8);
          o.connect(g); g.connect(musicGain); o.start(t); o.stop(t + ms / 1000 * 2);
        });
      }, ms);
    },
    stopMusic: function () { clearInterval(musicTimer); musicSong = null; }
  };
  GF.bus.on('adAudioOff', function () { adMuted = true; api.apply(); });
  GF.bus.on('adAudioOn', function () { adMuted = false; api.apply(); });
  GF.bus.on('platformMute', function () { api.apply(); });
  document.addEventListener('visibilitychange', function () { hidden = document.hidden; api.apply(); });
  return api;
})();
GF.sfx = {
  tap: function (a) { a.tone(660, 0.06, 'square', 0.08); },
  click: function (a) { a.tone(520, 0.05, 'triangle', 0.12); },
  good: function (a) { a.tone(523, 0.08, 'triangle', 0.15); a.tone(784, 0.12, 'triangle', 0.15, 0, 0.07); },
  win: function (a) { [523, 659, 784, 1047].forEach(function (f, i) { a.tone(f, 0.18, 'triangle', 0.16, 0, i * 0.09); }); },
  fail: function (a) { a.tone(300, 0.35, 'sawtooth', 0.1, 120); },
  bump: function (a) { a.tone(140, 0.12, 'sine', 0.25, 70); },
  coin: function (a) { a.tone(988, 0.05, 'square', 0.07); a.tone(1319, 0.12, 'square', 0.07, 0, 0.05); },
  whoosh: function (a) { a.noise(0.18, 0.08, 1200); },
  pop: function (a) { a.tone(400, 0.07, 'sine', 0.2, 900); }
};

/* --- 04_view.js --- */
/* View: full-window canvas, logical coordinates.
   The short screen side always maps to GF.view.unit logical units (default 720), so layouts scale on any device.
   GF.view.w/h = logical size of the whole screen. GF.view.play = the rect the game should lay out in,
   limited to the game's aspect range (portrait games get a centred column on wide screens). */
GF.view = (function () {
  var v = {
    canvas: null, g: null, w: 720, h: 1280, scale: 1, dpr: 1, unit: 720,
    play: { x: 0, y: 0, w: 720, h: 1280 }, aspect: [0.45, 2.2], portrait: true,
    safe: { top: 0, bottom: 0, left: 0, right: 0 },
    setup: function (canvas, opts) {
      v.canvas = canvas; v.g = canvas.getContext('2d');
      if (opts && opts.unit) v.unit = opts.unit;
      if (opts && opts.aspect) v.aspect = opts.aspect;
      window.addEventListener('resize', v.resize);
      window.addEventListener('orientationchange', function () { setTimeout(v.resize, 200); });
      v.resize();
    },
    resize: function () {
      var cw = window.innerWidth || 720, ch = window.innerHeight || 1280;
      var ios = /iPad|iPhone|iPod/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      var lowMem = navigator.deviceMemory && navigator.deviceMemory <= 2;
      v.dpr = (ios || lowMem) ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      v.canvas.width = Math.round(cw * v.dpr); v.canvas.height = Math.round(ch * v.dpr);
      v.canvas.style.width = cw + 'px'; v.canvas.style.height = ch + 'px';
      v.scale = Math.min(cw, ch) / v.unit;
      v.w = cw / v.scale; v.h = ch / v.scale; v.portrait = ch >= cw;
      /* aspect = width / height of the play area */
      var a = v.w / v.h, pw = v.w, ph = v.h;
      if (a > v.aspect[1]) pw = v.h * v.aspect[1];
      if (a < v.aspect[0]) ph = v.w / v.aspect[0];
      v.play = { x: (v.w - pw) / 2, y: (v.h - ph) / 2, w: pw, h: ph };
      var cs = window.getComputedStyle ? getComputedStyle(document.documentElement) : null;
      function px(n) { var x = cs ? parseFloat(cs.getPropertyValue(n)) : 0; return (x || 0) / v.scale; }
      v.safe = { top: px('--sat'), bottom: px('--sab'), left: px('--sal'), right: px('--sar') };
      GF.bus.emit('resize', v);
    },
    begin: function () { var g = v.g; g.setTransform(v.dpr * v.scale, 0, 0, v.dpr * v.scale, 0, 0); return g; },
    toLogical: function (cx, cy) { var r = v.canvas.getBoundingClientRect ? v.canvas.getBoundingClientRect() : { left: 0, top: 0 }; return { x: (cx - r.left) / v.scale, y: (cy - r.top) / v.scale }; }
  };
  return v;
})();

/* --- 05_input.js --- */
/* Input: one pointer model for mouse and touch, plus keyboard. Logical coordinates. */
GF.input = (function () {
  var api = { down: false, x: 0, y: 0, keys: {}, handlers: [] };
  function emit(type, e, p) { GF.app && GF.app.pointer(type, p.x, p.y, e); }
  function pt(e) { var t = (e.changedTouches && e.changedTouches[0]) || e; return GF.view.toLogical(t.clientX, t.clientY); }
  api.setup = function (canvas) {
    var start = function (e) { GF.audio.unlock(); var p = pt(e); api.down = true; api.x = p.x; api.y = p.y; emit('down', e, p); if (e.cancelable) e.preventDefault(); };
    var move = function (e) { var p = pt(e); api.x = p.x; api.y = p.y; emit('move', e, p); if (e.cancelable && api.down) e.preventDefault(); };
    var end = function (e) { var p = pt(e); api.down = false; emit('up', e, p); if (e.cancelable) e.preventDefault(); };
    if (window.PointerEvent) {
      canvas.addEventListener('pointerdown', function (e) { try { canvas.setPointerCapture(e.pointerId); } catch (x) {} start(e); });
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', end);
    } else {
      canvas.addEventListener('mousedown', start); window.addEventListener('mousemove', move); window.addEventListener('mouseup', end);
      canvas.addEventListener('touchstart', start, { passive: false }); canvas.addEventListener('touchmove', move, { passive: false }); canvas.addEventListener('touchend', end, { passive: false });
    }
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('keydown', function (e) {
      GF.audio.unlock();
      if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) >= 0) e.preventDefault(); /* stop page scrolling inside portal iframes */
      if (!api.keys[e.key]) { api.keys[e.key] = true; GF.app && GF.app.key('down', e.key, e); }
    });
    window.addEventListener('keyup', function (e) { api.keys[e.key] = false; GF.app && GF.app.key('up', e.key, e); });
    window.addEventListener('blur', function () { api.keys = {}; api.down = false; });
  };
  return api;
})();

/* --- 06_ui.js --- */
/* Immediate-mode canvas UI. Buttons register hit boxes each frame; a press fires when pointer goes down
   and up inside the same button. Theme comes from GF.game.theme. */
GF.ui = (function () {
  var boxes = [], prevBoxes = [], pressed = null, anims = {};
  var FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  var ui = {
    font: function (size, weight) { return (weight || 'bold') + ' ' + Math.round(size) + 'px ' + FONT; },
    theme: function () { return (GF.game && GF.game.theme) || {}; },
    frameStart: function () { prevBoxes = boxes; boxes = []; },
    hit: function (x, y) { for (var i = prevBoxes.length - 1; i >= 0; i--) { var b = prevBoxes[i]; if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b; } return null; },
    pointer: function (type, x, y) {
      var b = ui.hit(x, y);
      if (type === 'down') { pressed = b ? b.id : null; return !!b; }
      if (type === 'up') { var was = pressed; pressed = null; if (b && b.id === was) { GF.audio.play('click'); b.fn(); return true; } return !!was; }
      return !!pressed;
    },
    isPressed: function (id) { return pressed === id; },
    lastBoxes: function () { return boxes; },
    rrect: function (g, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2); g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    },
    text: function (g, s, x, y, size, color, align, weight, base) {
      g.font = ui.font(size, weight); g.fillStyle = color || ui.theme().text || '#fff';
      g.textAlign = align || 'center'; g.textBaseline = base || 'middle'; g.fillText(s, x, y);
    },
    /* Fit text into width by shrinking the font. */
    fitText: function (g, s, x, y, size, maxW, color, align, weight) {
      g.font = ui.font(size, weight); var w = g.measureText(s).width;
      if (w > maxW) size = size * maxW / w;
      ui.text(g, s, x, y, size, color, align, weight);
    },
    panel: function (g, x, y, w, h, color) {
      var t = ui.theme(); g.save(); g.shadowColor = 'rgba(0,0,0,0.25)'; g.shadowBlur = 18; g.shadowOffsetY = 6;
      g.fillStyle = color || t.panel || '#24304a'; ui.rrect(g, x, y, w, h, 28); g.fill(); g.restore();
    },
    /* opts: {color, textColor, size, icon:'video'|'pause'|'play'|'sound'|'music'|'back'|'lock', disabled, sub} */
    button: function (g, id, x, y, w, h, label, fn, opts) {
      opts = opts || {}; var t = ui.theme();
      var down = pressed === id, s = down ? 0.95 : 1;
      g.save(); g.translate(x + w / 2, y + h / 2); g.scale(s, s);
      var col = opts.disabled ? (t.disabled || '#5b6475') : (opts.color || t.button || '#ffb703');
      g.fillStyle = 'rgba(0,0,0,0.22)'; ui.rrect(g, -w / 2, -h / 2 + 6, w, h, h * 0.3); g.fill();
      g.fillStyle = col; ui.rrect(g, -w / 2, -h / 2, w, h, h * 0.3); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.18)'; ui.rrect(g, -w / 2 + 6, -h / 2 + 5, w - 12, h * 0.38, h * 0.2); g.fill();
      var tc = opts.textColor || t.buttonText || '#1b1b1b';
      var size = opts.size || Math.min(h * 0.42, 40);
      if (opts.icon && !label) { ui.icon(g, opts.icon, 0, 0, h * 0.5, tc); }
      else if (opts.icon) {
        g.font = ui.font(size); var tw = g.measureText(label).width, iw = size * 1.1, gap = size * 0.35, total = tw + iw + gap;
        ui.icon(g, opts.icon, -total / 2 + iw / 2, 0, iw, tc);
        ui.fitText(g, label, -total / 2 + iw + gap, opts.sub ? -h * 0.1 : 0, size, w - iw - 40, tc, 'left');
      } else ui.fitText(g, label, 0, opts.sub ? -h * 0.12 : 0, size, w - 30, tc);
      if (opts.sub) ui.fitText(g, opts.sub, 0, h * 0.24, size * (opts.subScale || 0.55), w - 30, tc, 'center', '600');
      g.restore();
      if (!opts.disabled && fn) boxes.push({ id: id, x: x, y: y, w: w, h: h, fn: fn });
    },
    icon: function (g, name, cx, cy, s, color) {
      g.save(); g.translate(cx, cy); g.fillStyle = color; g.strokeStyle = color; g.lineWidth = s * 0.12; g.lineCap = 'round'; g.lineJoin = 'round';
      var h = s / 2;
      if (name === 'video') { ui.rrect(g, -h, -h * 0.55, h * 1.3, h * 1.1, h * 0.25); g.fill(); g.beginPath(); g.moveTo(h * 0.4, -h * 0.1); g.lineTo(h, -h * 0.5); g.lineTo(h, h * 0.5); g.lineTo(h * 0.4, h * 0.1); g.closePath(); g.fill(); }
      else if (name === 'pause') { g.fillRect(-h * 0.6, -h * 0.7, h * 0.4, h * 1.4); g.fillRect(h * 0.2, -h * 0.7, h * 0.4, h * 1.4); }
      else if (name === 'play') { g.beginPath(); g.moveTo(-h * 0.5, -h * 0.7); g.lineTo(h * 0.7, 0); g.lineTo(-h * 0.5, h * 0.7); g.closePath(); g.fill(); }
      else if (name === 'back') { g.beginPath(); g.moveTo(h * 0.4, -h * 0.7); g.lineTo(-h * 0.4, 0); g.lineTo(h * 0.4, h * 0.7); g.stroke(); }
      else if (name === 'restart') { g.beginPath(); g.arc(0, 0, h * 0.65, -2.6, 2.0); g.stroke(); g.beginPath(); g.moveTo(-h * 0.85, -h * 0.75); g.lineTo(-h * 0.55, -h * 0.25); g.lineTo(-h * 0.05, -h * 0.55); g.closePath(); g.fill(); }
      else if (name === 'home') { g.beginPath(); g.moveTo(-h * 0.8, 0); g.lineTo(0, -h * 0.75); g.lineTo(h * 0.8, 0); g.stroke(); g.fillRect(-h * 0.5, 0, h, h * 0.7); }
      else if (name === 'lock') { g.fillRect(-h * 0.55, -h * 0.1, h * 1.1, h * 0.85); g.beginPath(); g.arc(0, -h * 0.15, h * 0.38, Math.PI, 0); g.stroke(); }
      else if (name === 'star') { ui.star(g, 0, 0, h, color); }
      else if (name === 'sound' || name === 'music') {
        if (name === 'sound') { g.beginPath(); g.moveTo(-h * 0.8, -h * 0.3); g.lineTo(-h * 0.35, -h * 0.3); g.lineTo(h * 0.1, -h * 0.75); g.lineTo(h * 0.1, h * 0.75); g.lineTo(-h * 0.35, h * 0.3); g.lineTo(-h * 0.8, h * 0.3); g.closePath(); g.fill(); g.beginPath(); g.arc(h * 0.15, 0, h * 0.55, -0.8, 0.8); g.stroke(); }
        else { g.beginPath(); g.arc(-h * 0.35, h * 0.45, h * 0.28, 0, 7); g.fill(); g.fillRect(-h * 0.12, -h * 0.75, h * 0.14, h * 1.2); g.beginPath(); g.moveTo(-h * 0.05, -h * 0.75); g.lineTo(h * 0.65, -h * 0.45); g.lineTo(h * 0.65, -h * 0.15); g.lineTo(-h * 0.05, -h * 0.45); g.fill(); }
      }
      else if (name === 'off') { g.strokeStyle = '#e63946'; g.lineWidth = s * 0.14; g.beginPath(); g.moveTo(-h * 0.85, h * 0.85); g.lineTo(h * 0.85, -h * 0.85); g.stroke(); }
      g.restore();
    },
    star: function (g, x, y, r, color, empty) {
      g.save(); g.beginPath();
      for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
      g.closePath();
      if (empty) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fill(); } else { g.fillStyle = color || '#ffd166'; g.fill(); g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = r * 0.12; g.stroke(); }
      g.restore();
    },
    /* Animated pointing hand for tutorials (drawn in code). */
    hand: function (g, x, y, t, pressing) {
      var bob = pressing ? 0 : Math.sin(t * 6) * 8, s = pressing ? 0.9 : 1;
      g.save(); g.translate(x + 18, y + 22 + bob); g.rotate(-0.35); g.scale(s, s);
      g.fillStyle = '#fff'; g.strokeStyle = '#222'; g.lineWidth = 5;
      ui.rrect(g, -14, -40, 28, 60, 14); g.fill(); g.stroke();
      ui.rrect(g, -30, 5, 66, 58, 22); g.fill(); g.stroke();
      g.restore();
      if (pressing) { g.save(); g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 26 + (t * 60 % 20), 0, 7); g.stroke(); g.restore(); }
    },
    toastMsg: null, toastT: 0,
    toast: function (msg) { ui.toastMsg = msg; ui.toastT = 2.2; },
    drawToast: function (g, dt) {
      if (!ui.toastMsg) return; ui.toastT -= dt; if (ui.toastT <= 0) { ui.toastMsg = null; return; }
      var a = Math.min(1, ui.toastT * 3), v = GF.view, w = Math.min(600, v.w - 60);
      g.save(); g.globalAlpha = a; ui.panel(g, (v.w - w) / 2, v.h * 0.14, w, 80, 'rgba(20,20,30,0.85)');
      ui.fitText(g, ui.toastMsg, v.w / 2, v.h * 0.14 + 40, 32, w - 40, '#fff'); g.restore();
    }
  };
  return ui;
})();

/* --- 07_app.js --- */
/* App: boot, main loop, scenes and the standard game flow shared by every game.
   A game registers GF.game = {
     id, title, theme:{bg, bg2, text, panel, button, buttonText, accent}, aspect:[min,max], unit,
     levelCount (number, 0 for endless-only), endless (bool), music (song for GF.audio.music),
     init(), startLevel(n) | startEndless(), update(dt), draw(g, t), pointer(type,x,y), key(type,key),
     drawBackground(g,t) (optional, used on menus), tutorial (optional: {steps:[{text, hand:{x,y} or fn}]})
   }
   The game reports results with GF.app.levelComplete({stars, score, coins}) or GF.app.levelFailed({score, reviveOffer}). */
GF.app = (function () {
  var scene = null, overlay = null, t = 0, last = 0, booted = false, paused = false, acc = 0;
  var app = {
    t: 0, level: 1, mode: 'level', /* 'level' | 'endless' */
    boot: function () {
      var canvas = document.getElementById('game');
      var game = GF.game;
      GF.view.setup(canvas, { unit: game.unit || 720, aspect: game.aspect || [0.45, 2.2] });
      GF.input.setup(canvas);
      GF.save.setup(game.id);
      app.setScene(Loading);
      requestAnimationFrame(frame);
      var prog = 0.1; GF.portal.loadingProgress(prog);
      GF.portal.init().then(function () {
        GF.portal.loadingProgress(0.5);
        return GF.save.preload();
      }).then(function () {
        GF.save.load();
        if (game.init) game.init();
        GF.portal.loadingProgress(1);
        Loading.done = true;
      });
      document.addEventListener('visibilitychange', function () { if (document.hidden) { GF.save.flush(); if (scene === Play && !overlay) app.pause(); } });
      window.addEventListener('pagehide', function () { GF.save.flush(); });
      GF.bus.on('platformPause', function () { if (scene === Play && !overlay) app.pause(); });
      GF.bus.on('adPause', function () { paused = true; });
      GF.bus.on('adResume', function () { paused = false; last = GF.now(); });
    },
    setScene: function (s, arg) { if (scene && scene.exit) scene.exit(); scene = s; overlay = null; if (s.enter) s.enter(arg); },
    setOverlay: function (o, arg) { overlay = o; if (o && o.enter) o.enter(arg); },
    pointer: function (type, x, y, e) {
      if (paused) return;
      if (GF.ui.pointer(type, x, y)) return;
      var target = overlay || scene; if (target && target.pointer) target.pointer(type, x, y, e);
    },
    key: function (type, k, e) {
      if (paused) return;
      if (type === 'down' && (k === 'Escape' || k === 'p' || k === 'P') && scene === Play) { overlay ? app.resume() : app.pause(); return; }
      var target = overlay || scene; if (target && target.key) target.key(type, k, e);
    },
    /* ----- flow API used by games ----- */
    play: function (n) {
      app.mode = 'level'; app.level = n;
      GF.save.set(function (d) { d.stats.plays++; d.lastLevel = n; });
      app.setScene(Play);
      GF.game.startLevel(n);
      GF.portal.gameplayStart();
    },
    playEndless: function () { app.mode = 'endless'; app.setScene(Play); GF.game.startEndless(); GF.portal.gameplayStart(); },
    /* Break then continue: midgame ad (only if allowed) between levels, never during play. */
    next: function (fn) { GF.portal.showMidgameAd('break').then(function () { fn(); }); },
    levelComplete: function (r) {
      GF.portal.gameplayStop();
      r = r || {}; var n = app.level;
      GF.save.set(function (d) {
        if (app.mode === 'level') {
          var cur = d.levels[n] || 0; d.levels[n] = Math.max(cur, r.stars || 1);
          d.maxLevel = Math.max(d.maxLevel || 1, Math.min(n + 1, GF.game.levelCount || n + 1));
        }
        if (r.score && r.score > (d.best || 0)) { d.best = r.score; r.newBest = true; }
        if (r.coins) d.coins = (d.coins || 0) + r.coins;
        d.firstLevelDone = true;
      });
      GF.save.flush();
      GF.portal.allowMidgame = true;
      GF.audio.play('win');
      app.setOverlay(Result, { win: true, r: r });
    },
    levelFailed: function (r) {
      GF.portal.gameplayStop();
      r = r || {};
      GF.save.set(function (d) { if (r.score && r.score > (d.best || 0)) { d.best = r.score; r.newBest = true; } d.firstLevelDone = d.firstLevelDone || app.mode === 'endless'; });
      GF.save.flush();
      if (app.mode === 'endless') GF.portal.allowMidgame = true;
      GF.audio.play('fail');
      app.setOverlay(Result, { win: false, r: r });
    },
    pause: function () { if (scene !== Play || overlay) return; GF.portal.gameplayStop(); app.setOverlay(Pause); },
    resume: function () { overlay = null; GF.portal.gameplayStart(); },
    toMenu: function () { GF.portal.gameplayStop(); app.setScene(Menu); },
    restart: function () { if (app.mode === 'endless') app.next(app.playEndless); else app.next(function () { app.play(app.level); }); },
    isFirstRun: function () { return !GF.save.get().firstLevelDone; }
  };

  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, ((now || GF.now()) - (last || now || GF.now())) / 1000); last = now || GF.now();
    if (paused) dt = 0;
    t += dt; app.t = t;
    var g = GF.view.begin();
    GF.ui.frameStart();
    if (scene.update && !overlay) {
      /* games with physics set GF.game.fixedStep (e.g. 1/120) so behaviour is identical at 60, 144 or 165 Hz */
      var fs = GF.game.fixedStep;
      if (fs && scene === Play) { acc += dt; var n = 0; while (acc >= fs && n < 12) { scene.update(fs); acc -= fs; n++; } if (n === 12) acc = 0; }
      else scene.update(dt);
    }
    if (overlay && overlay.update) overlay.update(dt);
    scene.draw(g, t);
    if (overlay) { g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(0, 0, GF.view.w, GF.view.h); overlay.draw(g, t); }
    GF.ui.drawToast(g, dt);
  }

  /* ---------- scenes ---------- */
  function bg(g, tt) {
    var th = GF.ui.theme(), v = GF.view;
    if (GF.game.drawBackground) return GF.game.drawBackground(g, tt);
    var gr = g.createLinearGradient(0, 0, 0, v.h); gr.addColorStop(0, th.bg || '#1d2b53'); gr.addColorStop(1, th.bg2 || th.bg || '#0b1028');
    g.fillStyle = gr; g.fillRect(0, 0, v.w, v.h);
  }
  function soundButtons(g, x, y, s) {
    var st = GF.save.get().settings;
    GF.ui.button(g, 'snd', x, y, s, s, '', function () { GF.save.set(function (d) { d.settings.sound = !d.settings.sound; }); GF.audio.apply(); }, { icon: 'sound', color: '#e9ecef' });
    if (!st.sound) GF.ui.icon(g, 'off', x + s / 2, y + s / 2, s * 0.55);
    GF.ui.button(g, 'mus', x + s + 16, y, s, s, '', function () { GF.save.set(function (d) { d.settings.music = !d.settings.music; }); GF.audio.apply(); }, { icon: 'music', color: '#e9ecef' });
    if (!st.music) GF.ui.icon(g, 'off', x + s * 1.5 + 16, y + s / 2, s * 0.55);
  }

  var Loading = {
    done: false, shown: 0,
    update: function (dt) {
      this.shown = Math.min(this.done ? 1 : 0.9, this.shown + dt * 1.5);
      if (this.done && this.shown >= 1) {
        GF.portal.loadingDone();
        if (GF.game.music) GF.audio.music(GF.game.music);
        /* First visit: straight into level 1 (portals ask to land players directly in gameplay). */
        if (app.isFirstRun()) { if (GF.game.levelCount) app.play(1); else app.playEndless(); }
        else app.setScene(Menu);
      }
    },
    draw: function (g, tt) {
      var v = GF.view, th = GF.ui.theme(); bg(g, tt);
      GF.ui.fitText(g, GF.game.title, v.w / 2, v.h * 0.42, 72, v.w - 80, th.text);
      var w = Math.min(460, v.w - 120), x = (v.w - w) / 2, y = v.h * 0.55;
      g.fillStyle = 'rgba(255,255,255,0.15)'; GF.ui.rrect(g, x, y, w, 22, 11); g.fill();
      g.fillStyle = th.accent || '#ffb703'; GF.ui.rrect(g, x, y, Math.max(22, w * this.shown), 22, 11); g.fill();
    }
  };

  var Menu = {
    enter: function () { GF.portal.gameplayStop(); },
    draw: function (g, tt) {
      var v = GF.view, th = GF.ui.theme(), p = v.play; bg(g, tt);
      if (GF.game.drawTitle) GF.game.drawTitle(g, tt, p.x + p.w / 2, p.y + p.h * 0.26);
      else GF.ui.fitText(g, GF.game.title, p.x + p.w / 2, p.y + p.h * 0.26, 80, p.w - 80, th.text);
      var bw = Math.min(460, p.w - 100), bx = p.x + (p.w - bw) / 2, y = p.y + p.h * 0.48, d = GF.save.get();
      if (GF.game.levelCount) {
        var nextL = Math.min(d.maxLevel || 1, GF.game.levelCount);
        GF.ui.button(g, 'play', bx, y, bw, 110, 'Play', function () { app.play(nextL); }, { icon: 'play', sub: 'Level ' + nextL, size: 46 });
        y += 140;
        GF.ui.button(g, 'levels', bx, y, bw, 90, 'Levels', function () { app.setScene(Levels); }, { color: th.button2 || '#8ecae6' });
        y += 115;
      }
      if (GF.game.endless) {
        GF.ui.button(g, 'endless', bx, y, bw, 90, GF.game.endlessLabel || 'Endless', function () { app.playEndless(); }, { color: th.button3 || '#90be6d', sub: d.best ? 'Best ' + d.best : '' });
        y += 115;
      }
      if (GF.game.menuExtra) y = GF.game.menuExtra(g, bx, y, bw);
      soundButtons(g, p.x + p.w / 2 - 88, Math.min(y + 20, p.y + p.h - 120), 80);
    }
  };

  var Levels = {
    page: 0,
    enter: function () { var d = GF.save.get(); this.page = Math.floor(((d.maxLevel || 1) - 1) / 20); },
    draw: function (g, tt) {
      var v = GF.view, p = v.play, th = GF.ui.theme(), d = GF.save.get(), self = this; bg(g, tt);
      GF.ui.button(g, 'lv_back', p.x + 24, p.y + 24 + v.safe.top, 84, 84, '', function () { app.setScene(Menu); }, { icon: 'back', color: '#e9ecef' });
      GF.ui.text(g, 'Levels', p.x + p.w / 2, p.y + 66 + v.safe.top, 52, th.text);
      var cols = 4, gap = 18, size = Math.min(130, (p.w - 60 - gap * (cols - 1)) / cols), gx = p.x + (p.w - (size * cols + gap * (cols - 1))) / 2, gy = p.y + 150 + v.safe.top;
      var total = GF.game.levelCount, pages = Math.ceil(total / 20);
      for (var i = 0; i < 20; i++) {
        var n = this.page * 20 + i + 1; if (n > total) break;
        var cx = gx + (i % cols) * (size + gap), cy = gy + Math.floor(i / cols) * (size + gap + 10);
        var unlocked = n <= (d.maxLevel || 1);
        (function (n) {
          GF.ui.button(g, 'lv' + n, cx, cy, size, size, unlocked ? String(n) : '', unlocked ? function () { app.play(n); } : null, { disabled: !unlocked, icon: unlocked ? null : 'lock', size: size * 0.36 });
        })(n);
        if (unlocked && d.levels[n]) for (var s = 0; s < 3; s++) GF.ui.star(g, cx + size * (0.25 + s * 0.25), cy + size * 0.86, size * 0.1, null, s >= d.levels[n]);
      }
      var by = gy + 5 * (size + gap + 10) + 10;
      if (pages > 1) {
        if (this.page > 0) GF.ui.button(g, 'pg_prev', p.x + p.w / 2 - 190, by, 170, 80, 'Prev', function () { self.page--; });
        if (this.page < pages - 1) GF.ui.button(g, 'pg_next', p.x + p.w / 2 + 20, by, 170, 80, 'Next', function () { self.page++; });
      }
    }
  };

  var Play = {
    tut: null, tutStep: 0,
    enter: function () { this.tut = null; },
    update: function (dt) { GF.game.update(dt); },
    pointer: function (type, x, y, e) { GF.game.pointer && GF.game.pointer(type, x, y, e); },
    key: function (type, k, e) { GF.game.key && GF.game.key(type, k, e); },
    draw: function (g, tt) {
      var v = GF.view;
      GF.game.draw(g, tt);
      /* pause button: top-right, inside safe area */
      var s = 76;
      GF.ui.button(g, 'pause', v.w - s - 20 - v.safe.right, 20 + v.safe.top, s, s, '', function () { app.pause(); }, { icon: 'pause', color: 'rgba(255,255,255,0.85)' });
      if (GF.game.drawTutorial) GF.game.drawTutorial(g, tt);
    }
  };

  var Pause = {
    draw: function (g, tt) {
      var v = GF.view, p = v.play, w = Math.min(520, p.w - 60), h = 560, x = p.x + (p.w - w) / 2, y = (v.h - h) / 2, th = GF.ui.theme();
      GF.ui.panel(g, x, y, w, h);
      GF.ui.text(g, 'Paused', x + w / 2, y + 70, 56, th.text);
      GF.ui.button(g, 'resume', x + 40, y + 130, w - 80, 100, 'Resume', function () { app.resume(); }, { icon: 'play' });
      GF.ui.button(g, 'restart', x + 40, y + 250, w - 80, 90, 'Restart', function () { overlay = null; app.restart(); }, { icon: 'restart', color: th.button2 || '#8ecae6' });
      GF.ui.button(g, 'menu', x + 40, y + 360, w - 80, 90, 'Menu', function () { app.toMenu(); }, { icon: 'home', color: '#e9ecef' });
      soundButtons(g, x + w / 2 - 88, y + h - 100, 76);
    }
  };

  /* Result overlay. Optional rewarded offer: r.offer = {label, sub, onReward} (e.g. "+3 moves", "x2 coins").
     Decline button has the same size, font and colour family as accept (CrazyGames rule). Offer shown once per result. */
  var Result = {
    data: null, used: false,
    enter: function (a) { this.data = a; this.used = false; this.anim = 0; if (a.r && a.r.newBest && app.mode === 'endless') GF.portal.happyTime(); },
    update: function (dt) { this.anim = Math.min(1, this.anim + dt * 2.5); },
    draw: function (g, tt) {
      var v = GF.view, p = v.play, d = this.data, r = d.r, th = GF.ui.theme(), self = this;
      var hasOffer = r.offer && !this.used, content = 110 + (d.win && app.mode === 'level' ? 80 : 0) + (r.score !== undefined ? 50 : 0) + (r.line ? 46 : 0);
      var w = Math.min(560, p.w - 50), h = content + (hasOffer ? 125 : 0) + 270, x = p.x + (p.w - w) / 2, y = (v.h - h) / 2;
      var k = GF.ease.outBack(this.anim);
      g.save(); g.translate(v.w / 2, v.h / 2); g.scale(k, k); g.translate(-v.w / 2, -v.h / 2);
      GF.ui.panel(g, x, y, w, h);
      var title = r.title || (d.win ? (app.mode === 'endless' ? 'Great run!' : 'Level ' + app.level + ' complete!') : (app.mode === 'endless' ? 'Game over' : 'Try again'));
      GF.ui.fitText(g, title, x + w / 2, y + 70, 50, w - 60, th.text);
      var cy = y + 160;
      if (d.win && app.mode === 'level') {
        for (var s = 0; s < 3; s++) GF.ui.star(g, x + w / 2 + (s - 1) * 110, cy + (s === 1 ? -14 : 0), 44, null, s >= (r.stars || 1));
        cy += 80;
      }
      if (r.score !== undefined) { GF.ui.text(g, 'Score ' + r.score + (r.newBest ? '  New best!' : ''), x + w / 2, cy, 36, th.text); cy += 50; }
      if (r.line) { GF.ui.fitText(g, r.line, x + w / 2, cy, 30, w - 60, th.text, 'center', '600'); cy += 46; }
      var by = y + content + 40;
      if (r.offer && !this.used) {
        var half = (w - 100) / 2;
        GF.ui.button(g, 'offer_yes', x + 40, by, half, 100, r.offer.label, function () {
          self.used = true;
          GF.portal.showRewardedAd(r.offer.placement || 'reward').then(function (ok) {
            if (!ok) { GF.ui.toast('No video right now'); return; }
            r.offer.onReward();
            if (r.offer.continues) { overlay = null; GF.portal.gameplayStart(); }
          });
        }, { icon: 'video', color: th.offer || '#90be6d', size: 30, sub: r.offer.sub });
        GF.ui.button(g, 'offer_no', x + 60 + half, by, half, 100, 'No thanks', function () { self.used = true; }, { color: th.offer || '#90be6d', size: 30, sub: r.offer.sub ? ' ' : '' });
        by += 125;
      }
      if (d.win && app.mode === 'level' && app.level < GF.game.levelCount) {
        GF.ui.button(g, 'next', x + 40, by, w - 80, 100, 'Next', function () { overlay = null; app.next(function () { app.play(app.level + 1); }); }, { icon: 'play' });
      } else {
        GF.ui.button(g, 'retry', x + 40, by, w - 80, 100, d.win ? 'Play again' : 'Retry', function () { overlay = null; app.restart(); }, { icon: 'restart' });
      }
      GF.ui.button(g, 'res_menu', x + 40, by + 120, w - 80, 84, 'Menu', function () { app.toMenu(); }, { icon: 'home', color: '#e9ecef' });
      g.restore();
    }
  };
  app.scenes = { Loading: Loading, Menu: Menu, Levels: Levels, Play: Play, Pause: Pause, Result: Result };
  return app;
})();
window.addEventListener('load', function () { if (GF.game) GF.app.boot(); });

/* --- portal: crazygames --- */
/* CrazyGames HTML5 SDK v3. Script tag added by build.py: https://sdk.crazygames.com/crazygames-sdk-v3.js
   Docs read 19 Dec 2026: docs.crazygames.com/sdk/html5-v3/intro, /sdk/game/, /sdk/data/, /sdk/html5-v3/video-ads */
GF.PortalImpl = (function () {
  var sdk = null, ok = false;
  function cg() { return window.CrazyGames && window.CrazyGames.SDK; }
  return {
    name: 'crazygames',
    init: function (portal) {
      sdk = cg();
      if (!sdk) return Promise.resolve();
      return sdk.init().then(function () {
        ok = sdk.environment !== 'disabled';
        if (!ok) return;
        try {
          portal._setPlatformMuted(sdk.game.settings && sdk.game.settings.muteAudio);
          sdk.game.addSettingsChangeListener(function (s) { portal._setPlatformMuted(s && s.muteAudio); });
        } catch (e) {}
        try { sdk.game.loadingStart(); } catch (e) {}
      }).catch(function () { ok = false; });
    },
    loadingDone: function () { if (ok) sdk.game.loadingStop(); },
    gameplayStart: function () { if (ok) sdk.game.gameplayStart(); },
    gameplayStop: function () { if (ok) sdk.game.gameplayStop(); },
    happyTime: function () { if (ok) sdk.game.happytime(); },
    midgame: function (h) {
      if (!ok) return Promise.resolve(false);
      return new Promise(function (res) {
        sdk.ad.requestAd('midgame', {
          adStarted: function () { h.started(); },
          adFinished: function () { res(true); },
          adError: function () { res(false); } /* unfilled, cooldown or other: continue normally */
        });
      });
    },
    rewarded: function (h) {
      if (!ok) return Promise.resolve(false);
      return new Promise(function (res) {
        sdk.ad.requestAd('rewarded', {
          adStarted: function () { h.started(); },
          adFinished: function () { res(true); },
          adError: function () { res(false); }
        });
      });
    },
    /* Data module needs "Progress Save" ticked at submission; falls back to localStorage if it throws. */
    saveData: function (k, v) { if (ok) { try { sdk.data.setItem(k, v); return; } catch (e) {} } try { localStorage.setItem(k, v); } catch (e) {} },
    loadData: function (k) {
      if (ok) { try { var v = sdk.data.getItem(k); if (v !== null && v !== undefined) return v; } catch (e) {} }
      try { return localStorage.getItem(k); } catch (e) { return null; }
    }
  };
})();

/* --- game: 10_levels.js --- */
/* Arrow Ants: level generation. Every level is solvable by construction:
   each new ant line is placed only where its marching lane (from its head to the edge) is clear of everything
   placed before it, so removing ants in reverse placement order always works. */
var AA = window.AA = {};
AA.DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
AA.LEVELS = 120;
AA.params = function (n) {
  if (n <= 3) return null; /* hand-made */
  var w = Math.min(4 + Math.floor(n / 10), 8), h = Math.min(5 + Math.floor(n / 7), 11);
  var maxLen = n <= 10 ? 2 : n <= 25 ? 3 : n <= 50 ? 4 : 5;
  var bent = n > 10;
  var rocks = n >= 30 ? Math.min(1 + Math.floor((n - 30) / 15), 4) : 0;
  var fill = Math.min(0.5 + n * 0.006, 0.86);
  var sleepy = n >= 40 ? Math.min(1 + Math.floor((n - 40) / 20), 4) : 0;
  return { w: w, h: h, maxLen: maxLen, bent: bent, rocks: rocks, fill: fill, sleepy: sleepy, seed: n * 7919 + 13 };
};
AA.handmade = {
  1: { w: 4, h: 5, ants: [{ c: [[1, 1]], d: 3 }, { c: [[1, 3], [1, 4]], d: 3 }, { c: [[3, 3]], d: 0 }] },
  2: { w: 4, h: 5, ants: [{ c: [[1, 2]], d: 0 }, { c: [[2, 2], [2, 3]], d: 3 }, { c: [[0, 0]], d: 1 }, { c: [[3, 4], [2, 4]], d: 0 }, { c: [[0, 4]], d: 2 }] },
  3: { w: 5, h: 6, ants: [{ c: [[2, 1], [2, 2]], d: 3 }, { c: [[1, 1], [0, 1]], d: 0 }, { c: [[3, 3], [3, 4]], d: 3 }, { c: [[4, 4], [4, 5]], d: 3 }, { c: [[0, 4], [1, 4]], d: 2 }, { c: [[2, 5], [1, 5]], d: 0 }] }
};
AA.generate = function (n, seedOverride) {
  if (!seedOverride && AA.handmade[n]) { var hm = AA.handmade[n]; return { w: hm.w, h: hm.h, rocks: [], ants: hm.ants.map(function (a, i) { return { cells: a.c.map(function (x) { return x.slice(); }), dir: a.d, color: i, sleepy: 0 }; }) }; }
  var P = AA.params(Math.max(n, 4));
  var R = GF.rng(seedOverride || P.seed);
  var occ = {}, ants = [], rocks = [];
  var key = function (c, r) { return c + ',' + r; };
  var inside = function (c, r) { return c >= 0 && r >= 0 && c < P.w && r < P.h; };
  for (var k = 0; k < P.rocks; k++) {
    var rc = 1 + R.int(P.w - 2), rr = 1 + R.int(P.h - 2);
    if (!occ[key(rc, rr)]) { occ[key(rc, rr)] = 'rock'; rocks.push([rc, rr]); }
  }
  var target = Math.floor(P.w * P.h * P.fill), filled = rocks.length, tries = 0;
  while (filled < target && tries < 4000) {
    tries++;
    var hc = R.int(P.w), hr = R.int(P.h); if (occ[key(hc, hr)]) continue;
    var d = R.int(4), dx = AA.DIRS[d][0], dy = AA.DIRS[d][1];
    /* lane must be clear of everything placed so far */
    var ok = true, lane = {}, x = hc + dx, y = hr + dy;
    while (inside(x, y)) { if (occ[key(x, y)]) { ok = false; break; } lane[key(x, y)] = 1; x += dx; y += dy; }
    if (!ok) continue;
    var len = 1 + R.int(P.maxLen), cells = [[hc, hr]], used = {}; used[key(hc, hr)] = 1;
    var bc = hc - dx, br = hr - dy;
    for (var s = 1; s < len; s++) {
      var cand = [];
      if (s === 1 || !P.bent) cand = [[bc, br]];
      else { var last = cells[cells.length - 1]; AA.DIRS.forEach(function (dd) { cand.push([last[0] + dd[0], last[1] + dd[1]]); }); R.shuffle(cand); }
      var placed = false;
      for (var q = 0; q < cand.length; q++) {
        var cc = cand[q][0], cr = cand[q][1], kk = key(cc, cr);
        if (!inside(cc, cr) || occ[kk] || used[kk] || lane[kk]) continue;
        cells.push([cc, cr]); used[kk] = 1; placed = true;
        if (!P.bent) { bc = cc - dx; br = cr - dy; }
        break;
      }
      if (!placed) break;
    }
    var id = ants.length;
    cells.forEach(function (c) { occ[key(c[0], c[1])] = id + 1; });
    ants.push({ cells: cells, dir: d, color: R.int(6), sleepy: 0 });
    filled += cells.length;
  }
  /* sleepy ants need one tap to wake before they march */
  for (var z = 0; z < P.sleepy && z < ants.length; z++) ants[R.int(ants.length)].sleepy = 1;
  return { w: P.w, h: P.h, rocks: rocks, ants: ants };
};
/* Solver used by tests and hints: an ant can go if its lane is clear. Greedy removal is optimal here
   because removing an ant never blocks anything. Returns true if the whole board clears. */
AA.freeAnts = function (lv, gone) {
  var occ = {}, key = function (c, r) { return c + ',' + r; };
  lv.rocks.forEach(function (r) { occ[key(r[0], r[1])] = -1; });
  lv.ants.forEach(function (a, i) { if (!gone[i]) a.cells.forEach(function (c) { occ[key(c[0], c[1])] = i + 1; }); });
  var free = [];
  lv.ants.forEach(function (a, i) {
    if (gone[i]) return;
    var d = AA.DIRS[a.dir], x = a.cells[0][0] + d[0], y = a.cells[0][1] + d[1], ok = true;
    while (x >= 0 && y >= 0 && x < lv.w && y < lv.h) { if (occ[key(x, y)]) { ok = false; break; } x += d[0]; y += d[1]; }
    if (ok) free.push(i);
  });
  return free;
};
AA.solvable = function (lv) {
  var gone = {}, left = lv.ants.length;
  while (left) { var f = AA.freeAnts(lv, gone); if (!f.length) return false; f.forEach(function (i) { gone[i] = 1; left--; }); }
  return true;
};

/* --- game: 20_game.js --- */
/* Arrow Ants: game logic and drawing. Uses only the GF engine; no portal calls here except through GF.app/GF.portal. */
(function () {
  var COLORS = ['#e63946', '#3a86ff', '#ff9f1c', '#8338ec', '#06a77d', '#ff4d9d'];
  /* a new picnic spot every 20 levels: visible progress for players who like collecting */
  var SPOTS = [
    { name: 'Meadow', grass: '#7cc576', tile: '#f6d5d7', line: 'rgba(230,57,70,0.35)' },
    { name: 'Beach', grass: '#f2d398', tile: '#cde7f5', line: 'rgba(58,134,255,0.35)' },
    { name: 'Autumn Park', grass: '#d98c4a', tile: '#fbe3b0', line: 'rgba(200,120,30,0.4)' },
    { name: 'Lakeside Night', grass: '#2f4b7c', tile: '#d9d3f5', line: 'rgba(131,56,236,0.4)' },
    { name: 'Snowy Hill', grass: '#dfe9f3', tile: '#d4f0e4', line: 'rgba(6,167,125,0.35)' },
    { name: 'Moon Base', grass: '#3b3355', tile: '#ffe5f1', line: 'rgba(255,77,157,0.4)' }
  ];
  /* Spots are unlocked with stars (one every 30) and chosen in the menu. */
  function totalStars() { var d = GF.save.get(), t = 0; for (var k in d.levels) t += d.levels[k]; return t; }
  function unlockedSpots() { return Math.min(SPOTS.length, 1 + Math.floor(totalStars() / 30)); }
  function spot() { var d = GF.save.get(); return SPOTS[Math.min(d.spot || 0, unlockedSpots() - 1)]; }
  var S = { lv: null, ants: [], gone: {}, lives: 3, mistakes: 0, cell: 60, ox: 0, oy: 0, moving: 0, press: null, pressT: 0,
            hintAnt: -1, hintT: 0, combo: 0, comboT: 0, pops: [], freeHints: 3, hintCooldown: 0, done: false, revived: false, daily: false, tutorial: 0, t: 0, parts: [] };
  var game = {
    id: 'arrow_ants', title: 'Arrow Ants', unit: 720, aspect: [0.5, 1.9], levelCount: AA.LEVELS, endless: false,
    theme: { bg: '#8fd694', bg2: '#5fb36a', text: '#ffffff', panel: '#2f6d3a', button: '#ffd166', buttonText: '#3a2a10', button2: '#9ad1f5', accent: '#ffd166', offer: '#b8e986' },
    music: { bpm: 104, waves: ['triangle', 'sine'], vols: [0.07, 0.05],
      steps: [[72, 48], [0, 0], [76, 0], [0, 55], [79, 48], [0, 0], [76, 0], [0, 55], [74, 50], [0, 0], [77, 0], [0, 57], [81, 50], [0, 0], [77, 0], [0, 57]] },
    init: function () {},
    startLevel: function (n) { setup(AA.generate(n)); S.daily = false; S.tutorial = n <= 2 ? n : 0; },
    update: update, draw: draw, pointer: pointer, key: key,
    drawBackground: function (g, t) { blanket(g, t, true); },
    drawTitle: function (g, t, x, y) { title(g, t, x, y); },
    /* Cover art drawn from game code (used by tools/covers.js). */
    drawCover: function (g, w, h, o) {
      var m = Math.min(w, h), cs = m / 5.2;
      g.fillStyle = '#7cc576'; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.08)'; for (var i = 0; i < 80; i++) g.fillRect((i * 137) % w, (i * 271) % h, m * 0.006, m * 0.02);
      /* tilted blanket */
      g.save(); g.translate(w * 0.5, h * 0.56); g.rotate(-0.12);
      var cols = Math.ceil(w / cs) + 4, rows = Math.ceil(h / cs) + 4;
      for (var r = -rows / 2; r < rows / 2; r++) for (var c = -cols / 2; c < cols / 2; c++) { g.fillStyle = ((r + c) % 2 + 2) % 2 ? '#f6d5d7' : '#ffffff'; g.fillRect(c * cs, r * cs, cs + 1, cs + 1); }
      /* three ant lines marching right, a dotted lane ahead of the lead */
      var lines = [{ y: -1.1, n: 3, col: COLORS[0], x: -1.6 }, { y: 0, n: 4, col: COLORS[1], x: -0.4 }, { y: 1.1, n: 2, col: COLORS[2], x: -2.4 }];
      if (!(o && o.title)) { cs = m / 3.6; lines = [{ y: 0.15, n: 4, col: COLORS[1], x: 1.1 }]; }
      else if (w > h * 1.3) lines.forEach(function (L) { L.x += 1.6; });
      else if (h > w * 1.2) lines = [{ y: -1.6, n: 3, col: COLORS[0], x: -1.2 }, { y: -0.3, n: 4, col: COLORS[1], x: -0.6 }, { y: 1.0, n: 2, col: COLORS[2], x: -1.8 }, { y: 2.3, n: 3, col: COLORS[3], x: -1.0 }];
      lines.forEach(function (L, li) {
        var y = L.y * cs * 1.05;
        g.fillStyle = 'rgba(58,134,255,0.5)'; for (var d = 1; d < 6; d++) { g.beginPath(); g.arc((L.x + 0.9 + d * 0.9) * cs, y, cs * 0.07, 0, 7); g.fill(); }
        g.strokeStyle = L.col; g.lineWidth = cs * 0.3; g.lineCap = 'round'; g.beginPath(); g.moveTo((L.x - (L.n - 1) * 0.9) * cs, y); g.lineTo(L.x * cs, y); g.stroke();
        for (var k = L.n - 1; k >= 0; k--) drawAnt(g, (L.x - k * 0.9) * cs, y, k === 0 ? cs * 0.42 : cs * 0.3, L.col, 0, li + k * 1.3, k === 0, false);
      });
      g.restore();
      if (o && o.title) {
        var fs = m * 0.17; g.save(); g.lineJoin = 'round'; g.lineWidth = fs * 0.16; g.strokeStyle = '#2f6d3a';
        g.font = GF.ui.font(fs, '900'); g.textAlign = 'center'; g.textBaseline = 'middle';
        var ty = h * 0.16, wide = w > h * 1.3;
        if (wide) { g.strokeText('Arrow Ants', w / 2, ty); g.fillStyle = '#fff'; g.fillText('Arrow Ants', w / 2, ty); }
        else { g.strokeText('Arrow', w / 2, ty); g.strokeText('Ants', w / 2, ty + fs * 0.95); g.fillStyle = '#fff'; g.fillText('Arrow', w / 2, ty); g.fillStyle = '#ffd166'; g.fillText('Ants', w / 2, ty + fs * 0.95); }
        g.restore();
      }
    },
    menuExtra: function (g, bx, y, bw) {
      GF.ui.button(g, 'daily', bx, y, bw, 90, 'Daily Picnic', function () { startDaily(); }, { color: '#f4a3c4', sub: dailyLabel() });
      y += 115;
      var un = unlockedSpots(), st = totalStars(), next = un < SPOTS.length ? (un * 30 - st) + ' more stars for ' + SPOTS[un].name : 'All spots unlocked';
      GF.ui.button(g, 'spot', bx, y, bw, 90, 'Spot: ' + spot().name, function () {
        GF.save.set(function (d) { d.spot = ((d.spot || 0) + 1) % un; });
      }, { color: '#e9ecef', sub: next, size: 34 });
      return y + 115;
    }
  };
  GF.game = game;
  window.__AAState = function () { return S; }; /* read-only hook for the headless tests */

  function dailyLabel() { var d = GF.save.get(); return d.dailyDone === GF.dailySeed() ? 'Done today' : 'New puzzle every day'; }
  function startDaily() {
    GF.app.mode = 'level'; GF.app.level = 60; GF.app.setScene(GF.app.scenes.Play);
    setup(AA.generate(60, GF.dailySeed())); S.daily = true; S.tutorial = 0; GF.portal.gameplayStart();
  }

  function setup(lv) {
    S.lv = lv; S.gone = {}; S.pops = []; S.combo = 0; S.lives = 3; S.mistakes = 0; S.done = false; S.revived = false; S.hintAnt = -1; S.press = null; S.parts = [];
    var cols = colourAnts(lv);
    S.ants = lv.ants.map(function (a, i) { return { i: i, cells: a.cells, dir: a.dir, color: COLORS[cols[i]], sleepy: a.sleepy, s: 0, state: 'idle', target: 0, shake: 0, wake: 0 }; });
    layout();
  }
  /* greedy colouring so touching ant lines never share a colour */
  function colourAnts(lv) {
    var owner = {}, res = [];
    lv.ants.forEach(function (a, i) { a.cells.forEach(function (c) { owner[c[0] + ',' + c[1]] = i; }); });
    lv.ants.forEach(function (a, i) {
      var used = {};
      a.cells.forEach(function (c) { AA.DIRS.forEach(function (d) { var o = owner[(c[0] + d[0]) + ',' + (c[1] + d[1])]; if (o !== undefined && o !== i && res[o] !== undefined) used[res[o]] = 1; }); });
      var pick = (a.color || 0) % COLORS.length; for (var k = 0; k < COLORS.length; k++) { var cc = (pick + k) % COLORS.length; if (!used[cc]) { pick = cc; break; } }
      res[i] = pick;
    });
    return res;
  }
  function layout() {
    var v = GF.view, p = v.play, lv = S.lv; if (!lv) return;
    S.wide = v.w > v.h * 1.15;
    var top, bottom, left = p.x + 20, right = p.x + p.w - 20;
    if (S.wide) { top = p.y + 30 + v.safe.top; bottom = p.y + p.h - 30 - v.safe.bottom; left = p.x + 240; right = p.x + p.w - 240; }
    else { top = p.y + 140 + v.safe.top; bottom = p.y + p.h - 150 - v.safe.bottom; }
    var cw = (right - left) / lv.w, ch = (bottom - top) / lv.h;
    S.cell = Math.floor(Math.min(cw, ch, 110));
    S.ox = left + (right - left - S.cell * lv.w) / 2; S.oy = top + (bottom - top - S.cell * lv.h) / 2;
  }
  GF.bus.on('resize', layout);

  function laneInfo(a) {
    /* distance (in cells) the head can march before hitting something; Infinity if it leaves the board */
    var lv = S.lv, d = AA.DIRS[a.dir], occ = {};
    lv.rocks.forEach(function (r) { occ[r[0] + ',' + r[1]] = 'rock'; });
    S.ants.forEach(function (b) { if (b !== a && !S.gone[b.i]) b.cells.forEach(function (c) { occ[c[0] + ',' + c[1]] = b; }); });
    var x = a.cells[0][0] + d[0], y = a.cells[0][1] + d[1], dist = 1;
    while (x >= 0 && y >= 0 && x < lv.w && y < lv.h) { if (occ[x + ',' + y]) return { dist: dist - 1, hit: occ[x + ',' + y] }; x += d[0]; y += d[1]; dist++; }
    return { dist: Infinity, edge: dist - 1 };
  }

  function send(a) {
    if (a.state !== 'idle' || S.done) return;
    if (a.sleepy && !a.wake) { a.wake = 1; a.shake = 0.4; GF.audio.play('pop'); return; }
    var L = laneInfo(a);
    if (L.dist === Infinity) { S.combo = S.comboT > 0 ? S.combo + 1 : 1; S.comboT = 1.6; a.state = 'exit'; a.target = L.edge + a.cells.length + 2; GF.audio.play('whoosh'); S.gone[a.i] = true; if (S.tutorial) S.tutorial = -S.tutorial; }
    else { S.combo = 0; a.state = 'bump'; a.target = L.dist + 0.35; a.hit = L.hit; GF.audio.play('tap'); }
    S.hintAnt = -1;
  }

  function update(dt) {
    S.t += dt; if (S.hintCooldown > 0) S.hintCooldown -= dt; if (S.comboT > 0) S.comboT -= dt;
    S.pops = S.pops.filter(function (q) { q.t -= dt; q.y -= 60 * dt; return q.t > 0; });
    var speed = 9;
    S.ants.forEach(function (a) {
      if (a.shake > 0) a.shake -= dt;
      if (a.state === 'exit') { a.s += speed * dt; if (a.s >= a.target) { a.state = 'out'; puff(a); } }
      else if (a.state === 'bump') {
        a.s += speed * dt;
        if (a.s >= a.target) {
          a.s = a.target; a.state = 'back'; GF.audio.play('bump');
          if (a.hit && a.hit.shake !== undefined) a.hit.shake = 0.35;
          S.mistakes++; S.lives--; stars(a);
          if (S.lives <= 0) { setTimeout(fail, 450); S.done = true; }
        }
      } else if (a.state === 'back') { a.s -= speed * 0.8 * dt; if (a.s <= 0) { a.s = 0; a.state = 'idle'; } }
    });
    S.parts = S.parts.filter(function (p) { p.t -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 600 * dt; return p.t > 0; });
    if (!S.done && S.ants.every(function (a) { return a.state === 'out'; })) { S.done = true; confetti(); setTimeout(win, 700); }
    if (S.press) S.pressT += dt;
  }
  function win() {
    var st = S.mistakes === 0 ? 3 : S.mistakes === 1 ? 2 : 1;
    if (S.daily) { GF.save.set(function (d) { d.dailyDone = GF.dailySeed(); }); return GF.app.levelComplete({ stars: st, title: 'Daily picnic cleared!', line: 'Come back tomorrow for a new one.' }); }
    GF.app.levelComplete({ stars: st, line: st === 3 ? 'Perfect march, no bumps!' : 'Clear it with no bumps for 3 stars.' });
  }
  function fail() {
    var offer = !S.revived ? { label: '+1 life', continues: true, placement: 'revive', onReward: function () { S.revived = true; S.lives = 1; S.done = false; } } : null;
    GF.app.levelFailed({ line: 'Too many bumps. Look for an ant with a clear lane.', offer: offer });
  }

  /* ---------- input ---------- */
  function antAt(x, y) {
    var c = Math.floor((x - S.ox) / S.cell), r = Math.floor((y - S.oy) / S.cell), best = null;
    S.ants.forEach(function (a) { if (a.state === 'out' || a.state === 'exit') return; a.cells.forEach(function (cc) { if (cc[0] === c && cc[1] === r) best = a; }); });
    return best;
  }
  function pointer(type, x, y) {
    if (S.done) return;
    if (type === 'down') { S.press = antAt(x, y); S.pressT = 0; }
    if (type === 'up') { var a = antAt(x, y); if (a && a === S.press) send(a); S.press = null; }
  }
  function key(type, k) {
    if (type !== 'down') return;
    if (k === 'h' || k === 'H') hint();
  }
  function hint() {
    if (S.done) return;
    var free = AA.freeAnts(S.lv, S.gone).filter(function (i) { return S.ants[i].state === 'idle'; });
    if (!free.length) return;
    var show = function () { S.hintAnt = free[0]; S.hintT = 0; GF.audio.play('good'); };
    if (S.freeHints > 0) { S.freeHints--; show(); return; }
    if (S.hintCooldown > 0) { GF.ui.toast('Next hint in ' + Math.ceil(S.hintCooldown) + ' s'); return; }
    GF.portal.showRewardedAd('hint').then(function (ok) { if (ok) { S.hintCooldown = 60; show(); } else GF.ui.toast('No video right now'); });
  }

  /* ---------- drawing ---------- */
  function blanket(g, t, full) {
    var v = GF.view;
    g.fillStyle = spot().grass; g.fillRect(0, 0, v.w, v.h);
    g.fillStyle = 'rgba(255,255,255,0.07)';
    for (var i = 0; i < 40; i++) { var gx = (i * 137) % v.w, gy = (i * 271) % v.h; g.fillRect(gx, gy, 4, 14); }
    if (full) {
      var s = 90; for (var y = 0; y < v.h; y += s) for (var x = 0; x < v.w; x += s) if (((x + y) / s) % 2 === 0) { g.fillStyle = 'rgba(230,57,70,0.12)'; g.fillRect(x, y, s, s); }
    }
  }
  function title(g, t, x, y) {
    g.save(); g.translate(x, y);
    g.lineJoin = 'round'; g.lineWidth = 14; g.strokeStyle = '#2f6d3a'; g.font = GF.ui.font(96, '900'); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.strokeText('Arrow', 0, -50); g.strokeText('Ants', 0, 44);
    GF.ui.text(g, 'Arrow', 0, -50, 96, '#fff', 'center', '900');
    GF.ui.text(g, 'Ants', 0, 44, 96, '#ffd166', 'center', '900');
    for (var i = 0; i < 4; i++) drawAnt(g, -150 + i * 100, 150, 30, COLORS[i], 0, t * 3 + i, 1);
    g.restore();
  }
  function cellCenter(c, r) { return [S.ox + (c + 0.5) * S.cell, S.oy + (r + 0.5) * S.cell]; }
  /* position along the ant's path: path = tail..head then the lane beyond the head */
  function segPos(a, k) {
    var n = a.cells.length, d = AA.DIRS[a.dir], idx = (n - 1 - k) + a.s, i0 = Math.floor(idx), f = idx - i0;
    function P(i) { if (i < n) { var c = a.cells[n - 1 - i]; return cellCenter(c[0], c[1]); } var h = a.cells[0], m = i - (n - 1); return cellCenter(h[0] + d[0] * m, h[1] + d[1] * m); }
    var p0 = P(i0), p1 = P(i0 + 1);
    return { x: p0[0] + (p1[0] - p0[0]) * f, y: p0[1] + (p1[1] - p0[1]) * f, ang: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) };
  }
  function drawAnt(g, x, y, r, color, ang, phase, isHead, sleepy) {
    g.save(); g.translate(x, y); g.rotate(ang);
    g.strokeStyle = '#2b2118'; g.lineWidth = r * 0.14; g.lineCap = 'round';
    var w = Math.sin(phase) * r * 0.25;
    for (var s = -1; s <= 1; s += 2) { g.beginPath(); g.moveTo(-r * 0.3, 0); g.lineTo(-r * 0.6 + w * s, r * 0.95 * s); g.moveTo(r * 0.3, 0); g.lineTo(r * 0.55 - w * s, r * 0.95 * s); g.stroke(); }
    g.fillStyle = color; g.beginPath(); g.ellipse(0, 0, r * 0.82, r * 0.68, 0, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.28)'; g.beginPath(); g.ellipse(-r * 0.2, -r * 0.25, r * 0.35, r * 0.2, 0, 0, 7); g.fill();
    if (isHead) {
      g.strokeStyle = '#2b2118'; g.lineWidth = r * 0.1;
      g.beginPath(); g.moveTo(r * 0.5, -r * 0.3); g.quadraticCurveTo(r * 1.1, -r * 0.7, r * 1.25, -r * 0.45); g.moveTo(r * 0.5, r * 0.3); g.quadraticCurveTo(r * 1.1, r * 0.7, r * 1.25, r * 0.45); g.stroke();
      if (sleepy) { g.strokeStyle = '#fff'; g.lineWidth = r * 0.1; g.beginPath(); g.arc(r * 0.3, -r * 0.25, r * 0.16, 0.2, 2.9); g.arc(r * 0.3, r * 0.25, r * 0.16, 0.2, 2.9); g.stroke(); }
      else {
        g.fillStyle = '#fff'; g.beginPath(); g.arc(r * 0.35, -r * 0.25, r * 0.2, 0, 7); g.arc(r * 0.35, r * 0.25, r * 0.2, 0, 7); g.fill();
        g.fillStyle = '#111'; g.beginPath(); g.arc(r * 0.43, -r * 0.25, r * 0.1, 0, 7); g.arc(r * 0.43, r * 0.25, r * 0.1, 0, 7); g.fill();
      }
      /* direction arrow on the back so the heading is unmistakable */
      g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = r * 0.2; g.lineJoin = 'round'; g.beginPath(); g.moveTo(-r * 0.45, -r * 0.38); g.lineTo(-r * 0.05, 0); g.lineTo(-r * 0.45, r * 0.38); g.stroke();
    }
    g.restore();
  }
  function stars(a) { var p = segPos(a, 0); for (var i = 0; i < 6; i++) S.parts.push({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 400, vy: -200 - Math.random() * 200, t: 0.6, c: '#ffd166', s: 8 }); }
  function puff(a) {
    GF.audio.play('coin');
    var h = a.cells[0], d = AA.DIRS[a.dir], lv = S.lv;
    var ex = GF.clamp(h[0] + d[0] * 99, -0.6, lv.w - 0.4), ey = GF.clamp(h[1] + d[1] * 99, -0.6, lv.h - 0.4);
    var c = cellCenter(ex, ey);
    S.pops.push({ x: c[0], y: c[1], t: 0.9, txt: S.combo > 1 ? 'Combo x' + S.combo : 'Home!' });
  }
  function confetti() {
    var v = GF.view; for (var i = 0; i < 70; i++) S.parts.push({ x: v.w / 2 + (Math.random() - 0.5) * 200, y: v.h * 0.45, vx: (Math.random() - 0.5) * 900, vy: -400 - Math.random() * 600, t: 1.6, c: COLORS[i % COLORS.length], s: 7 + Math.random() * 6 });
  }

  function draw(g, t) {
    var v = GF.view, p = v.play, lv = S.lv; blanket(g, t, false);
    if (!lv) return;
    /* blanket board */
    g.save(); g.shadowColor = 'rgba(0,0,0,0.25)'; g.shadowBlur = 20; g.shadowOffsetY = 8;
    g.fillStyle = '#fff'; GF.ui.rrect(g, S.ox - 14, S.oy - 14, S.cell * lv.w + 28, S.cell * lv.h + 28, 22); g.fill(); g.restore();
    for (var r = 0; r < lv.h; r++) for (var c = 0; c < lv.w; c++) { g.fillStyle = (r + c) % 2 ? spot().tile : '#ffffff'; g.fillRect(S.ox + c * S.cell, S.oy + r * S.cell, S.cell, S.cell); }
    g.strokeStyle = spot().line; g.lineWidth = 2; g.strokeRect(S.ox, S.oy, S.cell * lv.w, S.cell * lv.h);
    lv.rocks.forEach(function (rk) { var cc = cellCenter(rk[0], rk[1]); g.fillStyle = '#8d99ae'; g.beginPath(); g.ellipse(cc[0], cc[1] + 4, S.cell * 0.4, S.cell * 0.33, 0, 0, 7); g.fill(); g.fillStyle = '#adb5bd'; g.beginPath(); g.ellipse(cc[0] - 5, cc[1] - 2, S.cell * 0.3, S.cell * 0.22, 0, 0, 7); g.fill(); });
    /* path preview while holding an ant */
    if (S.press && S.press.state === 'idle') {
      var a0 = S.press, d = AA.DIRS[a0.dir], h = a0.cells[0], x = h[0] + d[0], y = h[1] + d[1];
      g.fillStyle = 'rgba(58,134,255,0.55)';
      while (x >= 0 && y >= 0 && x < lv.w && y < lv.h) { var q = cellCenter(x, y); g.beginPath(); g.arc(q[0], q[1], S.cell * 0.09, 0, 7); g.fill(); x += d[0]; y += d[1]; }
    }
    /* ants: tail first so heads draw on top */
    var R = S.cell * 0.38;
    S.ants.forEach(function (a) {
      if (a.state === 'out') return;
      var moving = a.state !== 'idle', sh = a.shake > 0 ? Math.sin(a.shake * 60) * 4 : 0;
      var glow = S.hintAnt === a.i;
      for (var k = a.cells.length - 1; k >= 0; k--) {
        var sp = segPos(a, k);
        if (glow) { g.fillStyle = 'rgba(255,209,102,' + (0.4 + 0.3 * Math.sin(t * 8)) + ')'; g.beginPath(); g.arc(sp.x, sp.y, R * 1.25, 0, 7); g.fill(); }
        if (k < a.cells.length - 1) { var nx = segPos(a, k + 1); g.strokeStyle = a.color; g.lineWidth = R * 0.75; g.lineCap = 'round'; g.beginPath(); g.moveTo(sp.x, sp.y); g.lineTo(nx.x, nx.y); g.stroke(); }
        drawAnt(g, sp.x + sh, sp.y, k === 0 ? R * 1.05 : R * 0.72, a.color, sp.ang, (moving ? t * 22 : t * 2) + k, k === 0, a.sleepy && !a.wake);
      }
      if (a.sleepy && !a.wake) { var hp = segPos(a, 0); GF.ui.text(g, 'z', hp.x + R, hp.y - R * 1.2 - Math.sin(t * 3) * 6, R * 0.9, '#3a2a10'); }
    });
    S.parts.forEach(function (q) { GF.ui.star(g, q.x, q.y, q.s, q.c); });
    S.pops.forEach(function (q) { g.save(); g.globalAlpha = Math.min(1, q.t * 2); g.lineWidth = 6; g.strokeStyle = '#2f6d3a'; g.font = GF.ui.font(30, '900'); g.textAlign = 'center'; g.strokeText(q.txt, q.x, q.y); GF.ui.text(g, q.txt, q.x, q.y, 30, '#fff', 'center', '900'); g.restore(); });
    /* HUD */
    var top = p.y + 24 + v.safe.top;
    GF.ui.text(g, S.daily ? 'Daily' : 'Level ' + GF.app.level, p.x + 30 + v.safe.left, top + 38, 44, '#fff', 'left', '900');
    for (var i = 0; i < 3; i++) heart(g, p.x + 46 + v.safe.left + i * 52, top + 96, 20, i < S.lives);
    if (!S.wide) GF.ui.text(g, spot().name, p.x + p.w - 120 - v.safe.right, top + 38, 26, 'rgba(255,255,255,0.85)', 'right', '700');
    var label = S.freeHints > 0 ? 'Hint (' + S.freeHints + ')' : 'Hint';
    var hbx = S.wide ? p.x + 30 + v.safe.left : p.x + p.w / 2 - 130, hby = S.wide ? p.y + p.h - 120 - v.safe.bottom : p.y + p.h - 120 - v.safe.bottom;
    GF.ui.button(g, 'hint', hbx, hby, S.wide ? 200 : 260, 90, label, hint, { icon: S.freeHints > 0 ? 'star' : 'video', color: '#ffffff', size: 34 });
    if (S.tutorial > 0) tutorial(g, t);
  }
  function heart(g, x, y, s, full) {
    g.save(); g.translate(x, y); g.fillStyle = full ? '#e63946' : 'rgba(0,0,0,0.2)';
    g.beginPath(); g.moveTo(0, s * 0.9); g.bezierCurveTo(-s * 1.6, -s * 0.2, -s * 0.6, -s * 1.3, 0, -s * 0.4); g.bezierCurveTo(s * 0.6, -s * 1.3, s * 1.6, -s * 0.2, 0, s * 0.9); g.fill(); g.restore();
  }
  function tutorial(g, t) {
    var free = AA.freeAnts(S.lv, S.gone).filter(function (i) { return S.ants[i].state === 'idle'; });
    if (!free.length) return;
    var a = S.ants[free[0]], hp = segPos(a, 0), v = GF.view, p = v.play;
    var msg = S.tutorial === 1 ? 'Tap an ant with a clear path' : 'Ants bump into each other. Find a free one!';
    var bw = S.wide ? Math.min(420, S.ox - p.x - 40) : p.w - 60, bx = S.wide ? p.x + 20 : p.x + 30;
    var by = S.wide ? p.y + p.h * 0.38 : Math.max(p.y + 140 + v.safe.top, S.oy - 110);
    if (!S.wide && by + 80 > S.oy - 10) by = S.oy + S.cell * S.lv.h + 24;
    GF.ui.panel(g, bx, by, bw, S.wide ? 150 : 80, 'rgba(47,109,58,0.92)');
    if (S.wide) { var words = msg.split(' '), mid = Math.ceil(words.length / 2); GF.ui.fitText(g, words.slice(0, mid).join(' '), bx + bw / 2, by + 52, 34, bw - 40, '#fff'); GF.ui.fitText(g, words.slice(mid).join(' '), bx + bw / 2, by + 100, 34, bw - 40, '#fff'); }
    else GF.ui.fitText(g, msg, bx + bw / 2, by + 40, 34, bw - 40, '#fff');
    if (S.tutorial === 1) GF.ui.hand(g, hp.x + S.cell * 0.25, hp.y + S.cell * 0.3, t, (t % 1.2) > 0.9);
  }
})();
