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

/* --- game: 10_bench.js --- */
/* Bolt Bench: plates held by bolts, toolboxes that take three bolts of one colour, a spare tray of 5.
   A bolt can be taken when no higher plate covers it. A plate drops when its last bolt is out.
   Levels are generated, then accepted only if a cautious greedy player clears them using at most 3 tray slots. */
var BB = window.BB = {};
BB.BW = 600; BB.BH = 640; BB.TRAY = 5; BB.LEVELS = 80;
BB.COLORS = ['#e63946', '#3a86ff', '#ffbe0b', '#06a77d', '#8338ec', '#ff6b35', '#ff4d9d', '#00b4d8'];
BB.params = function (n) {
  return { plates: Math.min(3 + Math.floor(n / 3), 16), colors: Math.min(3 + Math.floor(n / 8), 8), boxes: 2, seed: 777 + n * 53 };
};
BB.generate = function (n) {
  var P = BB.params(n);
  for (var round = 0; round < 4; round++) {
    var best = null, bestKey = -1;
    for (var a = 0; a < 50; a++) {
      var lv = BB.build(P, GF.rng(P.seed + round * 100003 + a * 1009)); if (!lv) continue;
      var r = BB.greedy(lv); if (!r.ok) continue;
      /* early levels: easiest found; later: the one that needs the tray most (still within 3 of 5 slots) */
      var key = n < 8 ? 10 - r.maxTray : r.maxTray * 100 + lv.bolts.length;
      if (key > bestKey) { bestKey = key; best = lv; }
      if (n < 8 && r.maxTray === 0) break;
    }
    if (best) return best;
    P.plates = Math.max(3, P.plates - 2); P.colors = Math.max(3, P.colors - 1);
  }
  return BB.build({ plates: 3, colors: 3, boxes: 2 }, GF.rng(1));
};
BB.build = function (P, R) {
  var plates = [], bolts = [];
  for (var i = 0; i < P.plates; i++) {
    var w = 140 + R.int(220), h = 90 + R.int(150), x = 20 + R.int(BB.BW - 40 - w), y = 20 + R.int(BB.BH - 40 - h);
    plates.push({ x: x, y: y, w: w, h: h, z: i, tint: R.int(5), bolts: [] });
  }
  plates.forEach(function (p, pi) {
    var spots = [[p.x + 26, p.y + 26], [p.x + p.w - 26, p.y + 26], [p.x + 26, p.y + p.h - 26], [p.x + p.w - 26, p.y + p.h - 26], [p.x + p.w / 2, p.y + p.h / 2]];
    R.shuffle(spots);
    var count = 2 + R.int(3);
    for (var k = 0; k < spots.length && p.bolts.length < count; k++) {
      var s = spots[k];
      if (bolts.some(function (b) { return Math.abs(b.x - s[0]) < 44 && Math.abs(b.y - s[1]) < 44; })) continue;
      var b = { id: bolts.length, x: s[0], y: s[1], plate: pi, color: -1 }; bolts.push(b); p.bolts.push(b.id);
    }
    if (!p.bolts.length) return null;
  });
  if (plates.some(function (p) { return !p.bolts.length; })) return null;
  /* colours: total must be a multiple of three, each colour in triples */
  while (bolts.length % 3) { var last = bolts.pop(); plates[last.plate].bolts.pop(); if (!plates[last.plate].bolts.length) return null; }
  var triples = bolts.length / 3, list = [];
  for (var t = 0; t < triples; t++) { var c = t % P.colors; list.push(c, c, c); }
  R.shuffle(list); bolts.forEach(function (b, i) { b.color = list[i]; });
  var queue = []; for (var q = 0; q < triples; q++) queue.push(list[q * 3]); /* placeholder, reordered below */
  /* box order: colours in the order a top-down player would meet them, with some noise */
  var order = bolts.slice().sort(function (a, b) { return plates[b.plate].z - plates[a.plate].z + (R() - 0.5) * 3; });
  var need = {}; queue = [];
  order.forEach(function (b) { need[b.color] = (need[b.color] || 0) + 1; if (need[b.color] % 3 === 1) queue.push(b.color); });
  return { plates: plates, bolts: bolts, queue: queue, boxes: P.boxes };
};
BB.covered = function (lv, st, b) {
  var bp = lv.plates[b.plate];
  for (var i = 0; i < lv.plates.length; i++) {
    var p = lv.plates[i]; if (p.z <= bp.z || st.plateGone[i]) continue;
    if (b.x > p.x - 14 && b.x < p.x + p.w + 14 && b.y > p.y - 14 && b.y < p.y + p.h + 14) return true;
  }
  return false;
};
BB.newState = function (lv) {
  var st = { taken: {}, plateGone: {}, boxes: [], qi: 0, tray: [], moves: 0 };
  for (var i = 0; i < lv.boxes && st.qi < lv.queue.length; i++) st.boxes.push({ color: lv.queue[st.qi++], n: 0 });
  return st;
};
/* take bolt id; returns 'box', 'tray', 'blocked', 'full' */
BB.take = function (lv, st, id) {
  var b = lv.bolts[id]; if (st.taken[id] || BB.covered(lv, st, b)) return 'blocked';
  var box = st.boxes.filter(function (x) { return x.color === b.color && x.n < 3; })[0];
  if (!box && st.tray.length >= BB.TRAY) return 'full';
  st.taken[id] = true; st.moves++;
  if (box) box.n++; else st.tray.push(b.color);
  var p = lv.plates[b.plate]; if (p.bolts.every(function (x) { return st.taken[x]; })) st.plateGone[b.plate] = true;
  BB.settle(lv, st);
  return box ? 'box' : 'tray';
};
/* full boxes leave, new ones arrive, tray bolts jump into matching boxes */
BB.settle = function (lv, st) {
  var changed = true;
  while (changed) {
    changed = false;
    for (var i = 0; i < st.boxes.length; i++) if (st.boxes[i].n >= 3) {
      if (st.qi < lv.queue.length) st.boxes[i] = { color: lv.queue[st.qi++], n: 0 }; else st.boxes.splice(i, 1);
      changed = true; break;
    }
    for (var t = 0; t < st.tray.length; t++) {
      var box = st.boxes.filter(function (x) { return x.color === st.tray[t] && x.n < 3; })[0];
      if (box) { box.n++; st.tray.splice(t, 1); changed = true; break; }
    }
  }
};
BB.won = function (lv, st) { return lv.bolts.every(function (b) { return st.taken[b.id]; }); };
BB.free = function (lv, st) { return lv.bolts.filter(function (b) { return !st.taken[b.id] && !BB.covered(lv, st, b); }); };
/* cautious greedy: box-matching bolts first; otherwise the tray bolt whose colour comes soonest in the queue */
BB.greedy = function (lv) {
  var st = BB.newState(lv), maxTray = 0;
  for (var g = 0; g < 1000; g++) {
    if (BB.won(lv, st)) return { ok: maxTray <= 3, maxTray: maxTray, moves: st.moves };
    var free = BB.free(lv, st); if (!free.length) return { ok: false };
    var pick = free.filter(function (b) { return st.boxes.some(function (x) { return x.color === b.color && x.n < 3; }); })[0];
    if (!pick) {
      if (st.tray.length >= BB.TRAY - 1) return { ok: false };
      free.sort(function (a, b) { return BB.soon(lv, st, a.color) - BB.soon(lv, st, b.color); }); pick = free[0];
    }
    BB.take(lv, st, pick.id); maxTray = Math.max(maxTray, st.tray.length);
  }
  return { ok: false };
};
BB.soon = function (lv, st, c) { for (var i = st.qi; i < lv.queue.length; i++) if (lv.queue[i] === c) return i - st.qi; return 99; };

/* --- game: 20_game.js --- */
/* Bolt Bench: game flow and drawing. */
(function () {
  var TINTS = ['#e9c46a', '#a3c4bc', '#cdb4db', '#ffc8a2', '#bde0fe'];
  var TOYS = ['Robot', 'Race car', 'Rocket', 'Tugboat', 'Windmill', 'Crane', 'Train', 'Plane'];
  var S = { lv: null, st: null, hist: [], undos: 3, sc: 1, ox: 0, oy: 0, flying: [], falling: [], done: false, t: 0, tut: 0, extraSlot: false, revived: false };
  var game = {
    id: 'bolt_bench', title: 'Bolt Bench', unit: 720, aspect: [0.5, 1.9], levelCount: BB.LEVELS, endless: false,
    theme: { bg: '#c08552', bg2: '#8c5a3c', text: '#ffffff', panel: '#5e3a22', button: '#ffd166', buttonText: '#3d2412', button2: '#a8dadc', accent: '#ffd166', offer: '#b8e986' },
    music: { bpm: 96, waves: ['triangle', 'sine'], vols: [0.07, 0.06],
      steps: [[60, 36], [0, 0], [64, 0], [67, 0], [72, 43], [0, 0], [67, 0], [64, 0], [62, 38], [0, 0], [65, 0], [69, 0], [74, 45], [0, 0], [69, 0], [65, 0]] },
    init: function () {},
    startLevel: function (n) { setup(BB.generate(n)); S.tut = n === 1 && !GF.save.get().tutorialDone ? 1 : 0; },
    update: update, draw: draw, pointer: pointer, key: key,
    drawBackground: function (g) { bench(g); },
    drawTitle: function (g, t, x, y) {
      outlined(g, 'Bolt', x, y - 50, 100, '#ffd166'); outlined(g, 'Bench', x, y + 44, 100, '#fff');
      for (var k = 0; k < 5; k++) bolt(g, x - 160 + k * 80, y + 150, 26, k, t * 2 + k);
    },
    menuExtra: function (g, bx, y, bw) {
      var d = GF.save.get(), done = 0; for (var k in d.levels) done++;
      var toy = Math.floor(done / 10), part = done % 10;
      GF.ui.button(g, 'workshop', bx, y, bw, 90, 'Workshop: ' + TOYS[Math.min(toy, TOYS.length - 1)], function () { GF.ui.toast(part + ' of 10 parts built'); }, { color: '#e9ecef', size: 34, sub: toy >= TOYS.length ? 'All toys built!' : (10 - part) + ' more levels to finish it' });
      toyIcon(g, bx + bw - 70, y + 45, 30, toy, part);
      return y + 115;
    },
    drawCover: cover
  };
  GF.game = game;
  window.__BBState = function () { return S; };

  function setup(lv) {
    S.lv = lv; S.st = BB.newState(lv); S.hist = []; S.undos = 3; S.flying = []; S.falling = []; S.done = false; S.extraSlot = false; S.revived = false; BB.TRAY = 5;
    layout();
  }
  function layout() {
    var v = GF.view, p = v.play; S.wide = v.w > v.h * 1.15;
    var top = p.y + (S.wide ? 30 : 300) + v.safe.top, bottom = p.y + p.h - (S.wide ? 30 : 130) - v.safe.bottom;
    var left = p.x + (S.wide ? 330 : 20), right = p.x + p.w - (S.wide ? 40 : 20);
    S.sc = Math.min((bottom - top) / BB.BH, (right - left) / BB.BW);
    S.ox = left + (right - left - BB.BW * S.sc) / 2; S.oy = top + (bottom - top - BB.BH * S.sc) / 2;
  }
  GF.bus.on('resize', layout);
  function X(x) { return S.ox + x * S.sc; } function Y(y) { return S.oy + y * S.sc; }

  function tap(id) {
    if (S.done) return;
    var snap = JSON.stringify(S.st), b = S.lv.bolts[id];
    var r = BB.take(S.lv, S.st, id);
    if (r === 'blocked') { GF.audio.play('bump'); S.shake = { id: id, t: 0.3 }; return; }
    if (r === 'full') { GF.audio.play('fail'); GF.ui.toast('The spare tray is full'); return; }
    S.hist.push(snap);
    S.flying.push({ x: b.x, y: b.y, color: b.color, t: 0, to: r });
    GF.audio.tone(700, 0.05, 'square', 0.08); GF.audio.tone(900, 0.06, 'square', 0.06, 0, 0.05);
    var p = S.lv.plates[b.plate]; if (S.st.plateGone[b.plate] && !p.fell) { p.fell = true; S.falling.push({ p: p, t: 0 }); GF.audio.play('whoosh'); }
    if (S.tut) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); }
    if (BB.won(S.lv, S.st)) { S.done = true; setTimeout(win, 900); }
    else if (!BB.free(S.lv, S.st).some(function (x) { var st2 = JSON.parse(JSON.stringify(S.st)); return BB.take(S.lv, st2, x.id) !== 'full'; })) { S.done = true; setTimeout(lose, 700); }
  }
  function undo() {
    if (!S.hist.length || S.done) return;
    if (S.undos <= 0) { GF.portal.showRewardedAd('undo').then(function (ok) { if (ok) { S.undos += 3; GF.ui.toast('+3 undos'); } else GF.ui.toast('No video right now'); }); return; }
    S.undos--; S.st = JSON.parse(S.hist.pop());
    S.lv.plates.forEach(function (p, i) { if (!S.st.plateGone[i]) p.fell = false; });
    S.falling = S.falling.filter(function (f) { return f.p.fell; });
    GF.audio.play('whoosh');
  }
  function win() { var st = S.hist.length && S.undos === 3 ? 3 : S.undos >= 1 ? 2 : 1; GF.app.levelComplete({ stars: st, line: st === 3 ? 'Clean job, no undos!' : 'Finish without undo for 3 stars.' }); }
  function lose() {
    var offer = !S.revived ? { label: '+1 tray slot', continues: true, placement: 'revive', onReward: function () { S.revived = true; BB.TRAY = 6; S.done = false; } } : null;
    GF.app.levelFailed({ line: 'The tray filled up. Put bolts where a box will come soon.', offer: offer });
  }
  function pointer(type, x, y) {
    if (type !== 'up' || S.done) return;
    var lx = (x - S.ox) / S.sc, ly = (y - S.oy) / S.sc, best = -1, bd = 40 * 40;
    S.lv.bolts.forEach(function (b) { if (S.st.taken[b.id]) return; var d = (b.x - lx) * (b.x - lx) + (b.y - ly) * (b.y - ly); if (d < bd) { bd = d; best = b.id; } });
    if (best >= 0) tap(best);
  }
  function key(type, k) { if (type === 'down' && (k === 'z' || k === 'Z')) undo(); }
  function update(dt) {
    S.t += dt;
    S.flying = S.flying.filter(function (f) { f.t += dt * 2.6; return f.t < 1; });
    S.falling = S.falling.filter(function (f) { f.t += dt; return f.t < 1.2; });
    if (S.shake) { S.shake.t -= dt; if (S.shake.t <= 0) S.shake = null; }
  }

  /* ---------- drawing ---------- */
  function bench(g) {
    var v = GF.view; g.fillStyle = '#c08552'; g.fillRect(0, 0, v.w, v.h);
    for (var i = 0; i < v.h; i += 46) { g.fillStyle = i % 92 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.04)'; g.fillRect(0, i, v.w, 44); g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, i + 44, v.w, 2); }
  }
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#3d2412'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  function bolt(g, x, y, r, c, rot) {
    g.save(); g.translate(x, y);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.arc(2, 4, r, 0, 7); g.fill();
    g.fillStyle = BB.COLORS[c]; g.beginPath(); for (var i = 0; i < 6; i++) { var a = (rot || 0) + i * Math.PI / 3; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.3)'; g.beginPath(); g.arc(-r * 0.25, -r * 0.3, r * 0.35, 0, 7); g.fill();
    g.rotate(rot || 0); g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(-r * 0.55, -r * 0.12, r * 1.1, r * 0.24); g.fillRect(-r * 0.12, -r * 0.55, r * 0.24, r * 1.1);
    g.restore();
  }
  function plate(g, p, alpha, dy, rot) {
    g.save(); g.globalAlpha = alpha; g.translate(X(p.x + p.w / 2), Y(p.y + p.h / 2) + (dy || 0)); g.rotate(rot || 0);
    var w = p.w * S.sc, h = p.h * S.sc;
    g.fillStyle = 'rgba(0,0,0,0.25)'; GF.ui.rrect(g, -w / 2 + 4, -h / 2 + 8, w, h, 18 * S.sc); g.fill();
    g.fillStyle = TINTS[p.tint]; GF.ui.rrect(g, -w / 2, -h / 2, w, h, 18 * S.sc); g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 3; GF.ui.rrect(g, -w / 2, -h / 2, w, h, 18 * S.sc); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.25)'; GF.ui.rrect(g, -w / 2 + 8, -h / 2 + 6, w - 16, 10 * S.sc, 5); g.fill();
    g.restore();
  }
  function box(g, x, y, w, h, c, n, active) {
    g.save();
    g.fillStyle = 'rgba(0,0,0,0.25)'; GF.ui.rrect(g, x + 3, y + 6, w, h, 14); g.fill();
    g.fillStyle = c >= 0 ? BB.COLORS[c] : '#6c757d'; GF.ui.rrect(g, x, y, w, h, 14); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.25)'; GF.ui.rrect(g, x + 8, y + h * 0.35, w - 16, h * 0.5, 10); g.fill();
    for (var i = 0; i < 3; i++) { var cx = x + w * (0.22 + i * 0.28), cy = y + h * 0.6; g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.arc(cx, cy, h * 0.16, 0, 7); g.fill(); if (i < n) bolt(g, cx, cy, h * 0.16, c, 0); }
    g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(x + w / 2 - 14, y + 6, 28, 6);
    g.restore();
  }
  function draw(g, t) {
    var v = GF.view, p = v.play, lv = S.lv, st = S.st; bench(g); if (!lv) return;
    /* toolboxes and tray */
    var top = p.y + 20 + v.safe.top, hx = S.wide ? p.x + 30 : p.x + 20;
    GF.ui.text(g, 'Level ' + GF.app.level, hx + v.safe.left + 10, top + 36, 40, '#fff', 'left', '900');
    var bw = S.wide ? 130 : 150, bh = 90, by = S.wide ? top + 90 : top + 80;
    st.boxes.forEach(function (b, i) { box(g, S.wide ? hx + i * (bw + 16) : p.x + p.w / 2 - bw - 10 + i * (bw + 20), by, bw, bh, b.color, b.n, true); });
    var nextC = lv.queue[st.qi]; if (nextC !== undefined) { var nx = S.wide ? hx : p.x + p.w / 2 + bw + 30; GF.ui.text(g, 'Next', S.wide ? hx + 2 * (bw + 16) + 34 : Math.min(nx + 40, p.x + p.w - 40), by + 20, 22, '#fff', 'center', '700'); g.fillStyle = BB.COLORS[nextC]; GF.ui.rrect(g, (S.wide ? hx + 2 * (bw + 16) + 10 : Math.min(nx + 16, p.x + p.w - 64)), by + 40, 48, 36, 8); g.fill(); }
    /* tray */
    var ty = S.wide ? by + bh + 40 : by + bh + 30, tw = Math.min(S.wide ? 290 : p.w - 60, 520), tx = S.wide ? hx : p.x + (p.w - tw) / 2, slots = BB.TRAY;
    g.fillStyle = 'rgba(61,36,18,0.55)'; GF.ui.rrect(g, tx, ty, tw, 62, 18); g.fill();
    for (var s = 0; s < slots; s++) { var sx = tx + tw * (s + 0.5) / slots, sy = ty + 31; g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.arc(sx, sy, 20, 0, 7); g.fill(); if (s < st.tray.length) bolt(g, sx, sy, 19, st.tray[s], 0); }
    if (st.tray.length >= slots - 1) { g.strokeStyle = 'rgba(230,57,70,' + (0.5 + 0.5 * Math.sin(t * 10)) + ')'; g.lineWidth = 4; GF.ui.rrect(g, tx, ty, tw, 62, 18); g.stroke(); }
    /* plates bottom to top, then bolts */
    lv.plates.forEach(function (pl, i) { if (!st.plateGone[i]) plate(g, pl, 1, 0, 0); });
    S.falling.forEach(function (f) { plate(g, f.p, Math.max(0, 1 - f.t), f.t * f.t * 900, f.t * 0.8); });
    lv.bolts.forEach(function (b) {
      if (st.taken[b.id]) { g.fillStyle = 'rgba(0,0,0,0.3)'; if (!st.plateGone[b.plate]) { g.beginPath(); g.arc(X(b.x), Y(b.y), 9 * S.sc, 0, 7); g.fill(); } return; }
      var cov = BB.covered(lv, st, b), sh = S.shake && S.shake.id === b.id ? Math.sin(S.shake.t * 80) * 5 : 0;
      /* bolts under higher plates are drawn under them, so draw them first and redraw plates above */
      if (cov) return;
      bolt(g, X(b.x) + sh, Y(b.y), 22 * S.sc + 4, b.color, 0.3);
    });
    /* covered bolts peek out faintly through plate edges so players can plan */
    lv.bolts.forEach(function (b) { if (st.taken[b.id] || !BB.covered(lv, st, b)) return; g.save(); g.globalAlpha = 0.28; bolt(g, X(b.x), Y(b.y), 22 * S.sc + 4, b.color, 0.3); g.restore(); });
    S.flying.forEach(function (f) { var k = GF.ease.outCubic(f.t); bolt(g, X(f.x) + (p.x + p.w / 2 - X(f.x)) * k, Y(f.y) + ((f.to === 'tray' ? ty : by) + 40 - Y(f.y)) * k, 22 * S.sc + 4, f.color, f.t * 12); });
    /* undo */
    var ub = S.wide ? { x: hx, y: p.y + p.h - 120 - v.safe.bottom } : { x: p.x + p.w / 2 - 110, y: p.y + p.h - 110 - v.safe.bottom };
    GF.ui.button(g, 'undo', ub.x, ub.y, 220, 86, S.undos > 0 ? 'Undo (' + S.undos + ')' : 'Undo', undo, { icon: S.undos > 0 ? 'back' : 'video', color: '#ffffff', size: 32, disabled: !S.hist.length });
    if (S.tut) {
      var f = BB.free(lv, st).filter(function (b) { return st.boxes.some(function (x) { return x.color === b.color; }); })[0];
      if (f) {
        GF.ui.panel(g, p.x + 30, S.wide ? p.y + p.h * 0.6 : Y(BB.BH) - 10 - 80, S.wide ? 280 : p.w - 60, 80, 'rgba(61,36,18,0.92)');
        GF.ui.fitText(g, 'Tap bolts that match a box', S.wide ? p.x + 170 : p.x + p.w / 2, (S.wide ? p.y + p.h * 0.6 : Y(BB.BH) - 90) + 40, 30, S.wide ? 250 : p.w - 100, '#fff');
        GF.ui.hand(g, X(f.x) + 10, Y(f.y) + 10, t, (t % 1.2) > 0.9);
      }
    }
  }
  function toyIcon(g, x, y, s, toy, parts) {
    g.save(); g.translate(x, y); var done = function (k) { return k < parts; };
    var col = function (k) { return done(k) ? BB.COLORS[k % BB.COLORS.length] : 'rgba(0,0,0,0.15)'; };
    g.fillStyle = col(0); g.fillRect(-s * 0.6, -s * 0.2, s * 1.2, s * 0.9);
    g.fillStyle = col(1); g.fillRect(-s * 0.4, -s * 0.8, s * 0.8, s * 0.55);
    g.fillStyle = col(2); g.beginPath(); g.arc(-s * 0.4, s * 0.85, s * 0.2, 0, 7); g.arc(s * 0.4, s * 0.85, s * 0.2, 0, 7); g.fill();
    g.fillStyle = col(3); g.fillRect(-s * 0.9, -s * 0.1, s * 0.25, s * 0.6); g.fillStyle = col(4); g.fillRect(s * 0.65, -s * 0.1, s * 0.25, s * 0.6);
    g.restore();
  }
  function cover(g, w, h, o) {
    var v = GF.view; bench(g);
    var m = Math.min(w, h), ti = o && o.title; S.sc = m / 700; S.ox = (w - BB.BW * S.sc) / 2; S.oy = (h - BB.BH * S.sc) / 2 + (ti ? m * 0.08 : 0);
    var pls = [{ x: 60, y: 260, w: 300, h: 200, tint: 0 }, { x: 240, y: 180, w: 300, h: 220, tint: 1 }, { x: 140, y: 380, w: 360, h: 160, tint: 2 }];
    pls.forEach(function (p) { plate(g, p, 1, 0, 0); });
    [[95, 295, 0], [325, 425, 1], [275, 215, 2], [505, 215, 3], [505, 365, 0], [175, 505, 4], [465, 505, 2]].forEach(function (b) { bolt(g, X(b[0]), Y(b[1]), 26 * S.sc + 4, b[2], 0.3); });
    bolt(g, X(420), Y(110), 34 * S.sc + 6, 1, 1.2);
    g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 4 * S.sc + 1; g.beginPath(); g.arc(X(420), Y(110), 50 * S.sc, 0.5, 2.5); g.stroke();
    if (ti) outlined(g, 'Bolt Bench', w / 2, Math.max(m * 0.1, S.oy + 120 * S.sc - m * 0.12), m * 0.15 * (w > h * 1.3 ? 1 : 0.85), '#ffd166');
  }
})();
