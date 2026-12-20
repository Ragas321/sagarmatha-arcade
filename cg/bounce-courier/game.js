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

/* --- game: 10_world.js --- */
/* Bounce Courier: world, physics and level generation.
   World units: y = 0 (top) .. 9 (bottom). Floor buildings rise from the bottom (top surface at FLOOR),
   upside-down buildings hang from the top (bottom surface at CEIL). The parcel runs right at a set speed,
   gravity pulls it to the floor or the ceiling, and the player flips gravity while touching a surface. */
var BC = window.BC = {};
BC.FLOOR = 7; BC.CEIL = 2; BC.R = 0.36; BC.G = 46; BC.LEVELS = 40;
BC.params = function (n) {
  return { len: 56 + Math.min(n, 40) * 3, speed: 4.6 + Math.min(n, 40) * 0.055, gapMin: n < 6 ? 6 : n < 20 ? 4 : 3,
           spikes: n >= 4, birds: n >= 12, maxGap: n < 10 ? 2 : n < 25 ? 3 : 4, seed: 1000 + n * 97 };
};
/* columns: {f: floor top or null (gap), c: ceiling bottom or null, sf: spike on floor, sc: spike on ceiling} */
BC.generate = function (n, seed, endlessFrom) {
  var P = BC.params(n), base = seed || P.seed;
  for (var attempt = 0; attempt < 40; attempt++) {
    var lv = BC.build(P, GF.rng(base + attempt * 7777), n);
    if (BC.botWins(lv)) { lv.seedUsed = base + attempt * 7777; return lv; }
  }
  return BC.build({ len: P.len, speed: P.speed, gapMin: 8, spikes: false, birds: false, maxGap: 2 }, GF.rng(base), n);
};
BC.build = function (P, R, n) {
  var cols = [], birds = [], stamps = [];
  function col(f, c) { cols.push({ f: f ? BC.FLOOR : null, c: c ? BC.CEIL : null, sf: false, sc: false }); }
  var start = 8; for (var i = 0; i < start; i++) col(1, i > 3 ? 1 : 0);
  var side = 'floor'; /* surface the player must be on after the last hazard */
  while (cols.length < P.len) {
    var safeStart = cols.length;
    for (var s = 0; s < P.gapMin; s++) col(1, 1);
    /* bonus stamp on the other surface in a safe stretch: costs two extra flips (risk and reward) */
    if (stamps.length < 3 && P.gapMin >= 3 && cols.length > 12 && R() < 0.5) stamps.push({ x: safeStart + P.gapMin / 2 + 0.5, y: side === 'ceil' ? BC.FLOOR - 0.6 : BC.CEIL + 0.6, got: false });
    var type = R.int(P.spikes ? (P.birds ? 5 : 4) : 2);
    var k = 1 + R.int(P.maxGap);
    if (type === 0) { for (var a = 0; a < k; a++) col(0, 1); side = 'ceil'; }           /* hole in the floor: be on the ceiling */
    else if (type === 1) { for (var b = 0; b < k; b++) col(1, 0); side = 'floor'; }      /* hole in the ceiling: be on the floor */
    else if (type === 2) { for (var c = 0; c < k; c++) { col(1, 1); cols[cols.length - 1].sf = true; } side = 'ceil'; }
    else if (type === 3) { for (var d = 0; d < k; d++) { col(1, 1); cols[cols.length - 1].sc = true; } side = 'floor'; }
    else { col(1, 1); col(1, 1); birds.push({ x: cols.length - 1.5, y0: 4.5, amp: 0.8 + R() * 0.5, ph: R() * 6.28, sp: 1.6 + R() }); col(1, 1); }
    /* a stamp now and then, placed where the player will be */
    if (stamps.length < 3 && R() < 0.45 && cols.length > 12) stamps.push({ x: cols.length - k / 2 - 0.5, y: side === 'ceil' ? BC.CEIL + 0.6 : BC.FLOOR - 0.6, got: false });
  }
  for (var e = 0; e < 8; e++) col(1, 1);
  while (stamps.length < 3) { var sx = 14 + R.int(cols.length - 24); stamps.push({ x: sx + 0.5, y: 4.5, got: false }); }
  return { cols: cols, birds: birds, stamps: stamps, speed: P.speed, goal: cols.length - 4, n: n };
};
BC.newRun = function (lv) { return { x: 1.5, y: BC.FLOOR - BC.R, vy: 0, grav: 1, grounded: true, coyote: 0, dead: false, won: false, t: 0, flipLock: false, squash: 0, got: 0 }; };
BC.colAt = function (lv, x) { var i = Math.floor(x); if (i < 0) return lv.cols[0]; if (i >= lv.cols.length) return { f: BC.FLOOR, c: BC.CEIL }; return lv.cols[i]; };
BC.canFlip = function (st) { return st.grounded || st.coyote > 0; };
BC.flip = function (st) { if (!BC.canFlip(st) || st.dead || st.won) return false; st.grav = -st.grav; st.grounded = false; st.coyote = 0; st.vy = st.grav * 1.5; return true; };
/* one fixed physics step; returns event string or null */
BC.step = function (lv, st, dt, tAbs) {
  if (st.dead || st.won) return null;
  var ev = null, r = BC.R;
  st.t += dt; st.x += lv.speed * dt; st.vy += st.grav * BC.G * dt; st.y += st.vy * dt;
  if (st.coyote > 0) st.coyote -= dt;
  var wasGround = st.grounded; st.grounded = false;
  /* surfaces under the parcel: solid if any covered column has one */
  var cA = BC.colAt(lv, st.x - r * 0.7), cB = BC.colAt(lv, st.x + r * 0.7);
  if (st.grav > 0) {
    var hasF = cA.f !== null || cB.f !== null;
    if (hasF && st.y + r >= BC.FLOOR && st.y + r <= BC.FLOOR + 0.6) { st.y = BC.FLOOR - r; if (st.vy > 3) { ev = 'land'; st.squash = 1; } st.vy = 0; st.grounded = true; }
  } else {
    var hasC = cA.c !== null || cB.c !== null;
    if (hasC && st.y - r <= BC.CEIL && st.y - r >= BC.CEIL - 0.6) { st.y = BC.CEIL + r; if (st.vy < -3) { ev = 'land'; st.squash = 1; } st.vy = 0; st.grounded = true; }
  }
  if (wasGround && !st.grounded) st.coyote = 0.09;
  if (st.squash > 0) st.squash -= dt * 5;
  /* hazards */
  var cc = BC.colAt(lv, st.x);
  if ((cc.sf && st.y + r > BC.FLOOR - 0.5) || (cc.sc && st.y - r < BC.CEIL + 0.5)) { st.dead = 'spike'; return 'dead'; }
  if (st.y > 9.8 || st.y < -0.8) { st.dead = 'fall'; return 'dead'; }
  for (var i = 0; i < lv.birds.length; i++) {
    var b = lv.birds[i], by = b.y0 + Math.sin(tAbs * b.sp + b.ph) * b.amp;
    var dx = st.x - b.x, dy = st.y - by; if (dx * dx + dy * dy < (r + 0.32) * (r + 0.32)) { st.dead = 'bird'; return 'dead'; }
  }
  for (var j = 0; j < lv.stamps.length; j++) {
    var s = lv.stamps[j]; if (s.got) continue;
    var ex = st.x - s.x, ey = st.y - s.y; if (ex * ex + ey * ey < 0.7 * 0.7) { s.got = true; st.got++; ev = 'stamp'; }
  }
  if (st.x >= lv.goal) { st.won = true; return 'won'; }
  return ev;
};
/* Test bot: flips when the surface ahead is unsafe and the other surface is safe. Used to reject unfair levels. */
BC.botWins = function (lv) {
  var st = BC.newRun(lv), dt = 1 / 120, t = 0;
  lv = JSON.parse(JSON.stringify(lv));
  for (var i = 0; i < 120 * 60; i++) {
    if (st.grounded && BC.botWantsFlip(lv, st, t)) BC.flip(st);
    var e = BC.step(lv, st, dt, t); t += dt;
    if (e === 'won') return true; if (e === 'dead') return false;
  }
  return false;
};
BC.surfaceSafe = function (lv, x0, x1, onFloor) {
  for (var x = Math.floor(x0); x <= Math.floor(x1); x++) { var c = BC.colAt(lv, x); if (onFloor ? (c.f === null || c.sf) : (c.c === null || c.sc)) return false; }
  return true;
};
BC.botWantsFlip = function (lv, st, t) {
  var onFloor = st.grav > 0, look = lv.speed * 0.62;
  if (BC.surfaceSafe(lv, st.x, st.x + look, onFloor)) return false;
  /* flip only if the other side is safe from landing point onward through the danger */
  var land = st.x + lv.speed * 0.45;
  return BC.surfaceSafe(lv, land - 0.4, st.x + look + 1, !onFloor);
};

/* --- game: 20_game.js --- */
/* Bounce Courier: game flow and drawing. */
(function () {
  var CITIES = [
    { name: 'Morning', sky: ['#8ec5ff', '#d6ecff'], bld: ['#e76f51', '#f4a261', '#2a9d8f'], win: '#fff3c4', far: 'rgba(255,255,255,0.35)' },
    { name: 'Sunset', sky: ['#ff9a8b', '#ffd6a5'], bld: ['#6d597a', '#b56576', '#355070'], win: '#ffe8a3', far: 'rgba(255,255,255,0.25)' },
    { name: 'Rainy night', sky: ['#1b263b', '#415a77'], bld: ['#0d1b2a', '#3a506b', '#5bc0be'], win: '#ffd166', far: 'rgba(255,255,255,0.12)' },
    { name: 'Snow day', sky: ['#cfe8ff', '#ffffff'], bld: ['#5c677d', '#7d8597', '#e63946'], win: '#fff', far: 'rgba(120,140,170,0.25)' }
  ];
  var SKINS = [
    { name: 'Box', need: 0 }, { name: 'Letter', need: 15 }, { name: 'Gift', need: 40 }, { name: 'Pizza', need: 70 }, { name: 'Hat box', need: 100 }, { name: 'Gold parcel', need: 120 }
  ];
  var S = { lv: null, st: null, t: 0, cam: 0, u: 60, oy: 0, parts: [], trail: [], endless: false, deadT: 0, revived: false, tut: 0, tutDone: false, score: 0 };
  var game = {
    id: 'bounce_courier', title: 'Bounce Courier', unit: 720, aspect: [0.46, 2.4], levelCount: BC.LEVELS, endless: true, endlessLabel: 'Endless Route',
    fixedStep: 1 / 120,
    theme: { bg: '#8ec5ff', bg2: '#d6ecff', text: '#ffffff', panel: '#1d3557', button: '#ffd166', buttonText: '#1d3557', button2: '#a8dadc', button3: '#f4a261', accent: '#ffd166', offer: '#90be6d' },
    music: { bpm: 128, waves: ['square', 'triangle'], vols: [0.035, 0.06],
      steps: [[76, 45], [0, 0], [79, 0], [0, 45], [81, 47], [0, 0], [79, 0], [76, 47], [74, 43], [0, 0], [76, 0], [0, 43], [79, 45], [0, 0], [0, 0], [0, 45]] },
    init: function () {},
    startLevel: function (n) { start(BC.generate(n), false); S.tut = (n === 1 && !GF.save.get().tutorialDone) ? 1 : 0; },
    startEndless: function () { start(endlessLevel(0), true); },
    update: update, draw: draw, pointer: pointer, key: key,
    drawBackground: function (g, t) { sky(g, t, 0); skyline(g, t * 30, 0); },
    drawTitle: function (g, t, x, y) {
      outlined(g, 'Bounce', x, y - 50, 90, '#fff'); outlined(g, 'Courier', x, y + 40, 90, '#ffd166');
      parcel(g, x, y + 150 + Math.abs(Math.sin(t * 4)) * -30, 40, 0, Math.sin(t * 4) * 0.2, curSkin());
    },
    menuExtra: function (g, bx, y, bw) {
      var tot = stampsTotal(), next = SKINS.filter(function (s) { return s.need > tot; })[0];
      GF.ui.button(g, 'skin', bx, y, bw, 90, 'Parcel: ' + SKINS[curSkinIndex()].name, function () {
        GF.save.set(function (d) { var un = SKINS.filter(function (s) { return s.need <= tot; }).length; d.skin = ((d.skin || 0) + 1) % un; });
      }, { color: '#e9ecef', size: 34, sub: next ? (next.need - tot) + ' more stamps for ' + next.name : 'All parcels unlocked' });
      return y + 115;
    },
    drawCover: cover
  };
  GF.game = game;
  window.__BCState = function () { return S; };

  function stampsTotal() { var d = GF.save.get(), t = 0; for (var k in (d.stamps || {})) t += d.stamps[k]; return t; }
  function curSkinIndex() { var d = GF.save.get(), un = SKINS.filter(function (s) { return s.need <= stampsTotal(); }).length; return Math.min(d.skin || 0, un - 1); }
  function curSkin() { return curSkinIndex(); }
  function city() { var n = S.endless ? 1 + Math.floor(Math.max(0, S.cam) / 120) * 10 : (GF.app.level || 1); n = Math.max(1, n); return CITIES[Math.floor((n - 1) / 10) % CITIES.length]; }

  function endlessLevel(seg) {
    var lv = BC.build({ len: 400, speed: 5.2, gapMin: 4, spikes: true, birds: true, maxGap: 3 }, GF.rng(Date.now() % 100000), 99);
    lv.goal = 1e9; return lv;
  }
  function start(lv, endless) {
    S.lv = lv; S.st = BC.newRun(lv); S.endless = endless; S.cam = 0; S.parts = []; S.trail = []; S.deadT = 0; S.revived = false; S.t = 0; S.score = 0;
    layout();
  }
  function layout() {
    var v = GF.view, p = v.play;
    /* show ~7.5 world units ahead on narrow screens, the full 9-unit height on wide ones */
    S.u = Math.min((p.h - 40) / 9.6, p.w / 8.8);
    S.oy = p.y + (p.h - S.u * 9) / 2;
  }
  GF.bus.on('resize', layout);

  function flipNow() {
    var st = S.st; if (!st || st.dead || st.won) return;
    if (BC.flip(st)) { GF.audio.tone(st.grav > 0 ? 520 : 760, 0.09, 'triangle', 0.14, st.grav > 0 ? 330 : 1100); if (S.tut) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); } }
  }
  function pointer(type) { if (type === 'down') flipNow(); }
  function key(type, k) { if (type === 'down' && (k === ' ' || k === 'ArrowUp' || k === 'ArrowDown' || k === 'w' || k === 'Enter')) flipNow(); }

  function update(dt) {
    var st = S.st, lv = S.lv; if (!st) return;
    S.t += dt;
    if (S.tut && st.grounded && st.x > 6.2 && st.grav > 0) { /* tutorial: wait for the first tap before the first hole */ return; }
    if (!st.dead && !st.won) {
      var ev = BC.step(lv, st, dt, S.t);
      if (ev === 'land') { GF.audio.play('bump'); dust(st); }
      if (ev === 'stamp') { GF.audio.play('coin'); burst(st.x, st.y, '#ffd166'); }
      if (ev === 'dead') { GF.audio.play('fail'); burst(st.x, st.y, '#e63946'); S.deadT = 0.9; }
      if (ev === 'won') { GF.audio.play('good'); burst(st.x, st.y, '#90be6d'); setTimeout(win, 600); }
      S.score = Math.floor(st.x) + st.got * 10;
      if (S.endless && st.x > lv.cols.length - 60) extend();
    } else if (st.dead && S.deadT > 0) { S.deadT -= dt; if (S.deadT <= 0) fail(); }
    S.cam += ((st.x - 2.2) - S.cam) * Math.min(1, dt * 12);
    S.trail.push({ x: st.x, y: st.y }); if (S.trail.length > 14) S.trail.shift();
    S.parts = S.parts.filter(function (q) { q.t -= dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 10 * dt; return q.t > 0; });
  }
  function extend() {
    var lv = S.lv, more = BC.build({ len: 200, speed: lv.speed, gapMin: Math.max(3, 4 - Math.floor(lv.cols.length / 800)), spikes: true, birds: true, maxGap: 4 }, GF.rng(lv.cols.length * 31), 99);
    var off = lv.cols.length - 8;
    more.cols.slice(8).forEach(function (c) { lv.cols.push(c); });
    more.birds.forEach(function (b) { b.x += off; lv.birds.push(b); });
    more.stamps.forEach(function (s) { s.x += off; lv.stamps.push(s); });
    lv.speed = Math.min(8.5, lv.speed + 0.25);
  }
  function win() {
    var st = S.st, n = GF.app.level;
    GF.save.set(function (d) { d.stamps = d.stamps || {}; d.stamps[n] = Math.max(d.stamps[n] || 0, st.got); });
    GF.app.levelComplete({ stars: Math.max(1, st.got), line: st.got + ' of 3 stamps collected' });
  }
  function fail() {
    var offer = !S.revived && S.st.x > 10 ? { label: 'Continue', continues: true, placement: 'revive', onReward: revive } : null;
    if (S.endless) GF.app.levelFailed({ score: S.score, line: Math.floor(S.st.x) + ' m delivered', offer: offer });
    else GF.app.levelFailed({ line: S.st.dead === 'bird' ? 'Watch the birds!' : S.st.dead === 'spike' ? 'Ouch, an antenna! Flip before it.' : 'Flip before the gap!', offer: offer });
  }
  function revive() {
    /* put the parcel back on the last safe floor a few columns behind */
    var st = S.st, lv = S.lv, x = Math.floor(st.x) - 2;
    while (x > 1 && !(BC.colAt(lv, x).f !== null && !BC.colAt(lv, x).sf && BC.colAt(lv, x + 1).f !== null && BC.colAt(lv, x + 2).f !== null)) x--;
    S.revived = true; st.dead = false; st.x = x + 0.5; st.y = BC.FLOOR - BC.R; st.vy = 0; st.grav = 1; st.grounded = true; S.cam = st.x - 2.2;
  }
  function dust(st) { for (var i = 0; i < 6; i++) S.parts.push({ x: st.x, y: st.y + st.grav * BC.R, vx: (Math.random() - 0.5) * 3, vy: -st.grav * Math.random() * 2, t: 0.35, c: 'rgba(255,255,255,0.8)', s: 0.08 }); }
  function burst(x, y, c) { for (var i = 0; i < 16; i++) S.parts.push({ x: x, y: y, vx: (Math.random() - 0.5) * 8, vy: (Math.random() - 0.5) * 8, t: 0.6, c: c, s: 0.1 }); }

  /* ---------- drawing ---------- */
  function wx(x) { return GF.view.play.x + (x - S.cam) * S.u + 0; }
  function wy(y) { return S.oy + y * S.u; }
  function sky(g, t) {
    var v = GF.view, c = city(), gr = g.createLinearGradient(0, 0, 0, v.h); gr.addColorStop(0, c.sky[0]); gr.addColorStop(1, c.sky[1]);
    g.fillStyle = gr; g.fillRect(0, 0, v.w, v.h);
  }
  function skyline(g, scroll, yoff) {
    var v = GF.view, c = city();
    g.fillStyle = c.far;
    for (var i = -1; i < v.w / 60 + 2; i++) {
      var k = Math.floor(i + scroll / 60), x = i * 60 - (scroll % 60), h = 80 + ((k * 7919) % 140);
      g.fillRect(x, v.h - h, 52, h); g.fillRect(x, 0, 52, h * 0.7);
    }
  }
  function building(g, x0, x1, top, isCeil, colIdx, c) {
    var col = c.bld[Math.abs(colIdx * 13) % c.bld.length];
    var y0 = isCeil ? 0 : wy(top), y1 = isCeil ? wy(top) : GF.view.h;
    g.fillStyle = col; g.fillRect(x0, y0, x1 - x0 + 1, y1 - y0);
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x0, isCeil ? y1 - S.u * 0.18 : y0, x1 - x0 + 1, S.u * 0.18);
    g.fillStyle = c.win; g.globalAlpha = 0.85; g.fillRect(x0, isCeil ? y1 - S.u * 0.07 : y0, x1 - x0 + 1, S.u * 0.07); g.globalAlpha = 1;
    g.fillStyle = c.win;
    var ws = S.u * 0.22;
    for (var yy = 0; yy < 4; yy++) {
      var py = isCeil ? y1 - S.u * (0.6 + yy * 0.7) : y0 + S.u * (0.45 + yy * 0.7);
      if (((colIdx * 3 + yy) % 3) !== 0) g.fillRect(x0 + (x1 - x0) / 2 - ws / 2, py, ws, ws * 1.2);
    }
  }
  function spike(g, x, isCeil) {
    var cx = wx(x + 0.5), base = isCeil ? wy(BC.CEIL) : wy(BC.FLOOR), d = isCeil ? 1 : -1;
    g.strokeStyle = '#2b2d42'; g.lineWidth = S.u * 0.07;
    g.beginPath(); g.moveTo(cx, base); g.lineTo(cx, base + d * S.u * 0.55); g.stroke();
    g.beginPath(); g.moveTo(cx - S.u * 0.28, base + d * S.u * 0.3); g.lineTo(cx + S.u * 0.28, base + d * S.u * 0.3); g.stroke();
    g.beginPath(); g.moveTo(cx - S.u * 0.18, base + d * S.u * 0.45); g.lineTo(cx + S.u * 0.18, base + d * S.u * 0.45); g.stroke();
    g.fillStyle = '#e63946'; g.beginPath(); g.arc(cx, base + d * S.u * 0.58, S.u * 0.07, 0, 7); g.fill();
  }
  function bird(g, x, y, t) {
    var px = wx(x), py = wy(y), s = S.u * 0.32, flap = Math.sin(t * 14) * 0.6;
    g.fillStyle = '#2b2d42'; g.beginPath(); g.ellipse(px, py, s, s * 0.75, 0, 0, 7); g.fill();
    g.beginPath(); g.moveTo(px - s * 0.2, py); g.lineTo(px + s * 0.4, py - s * 1.3 * flap); g.lineTo(px + s * 0.8, py); g.fill();
    g.fillStyle = '#ffb703'; g.beginPath(); g.moveTo(px - s, py - s * 0.1); g.lineTo(px - s * 1.5, py + s * 0.1); g.lineTo(px - s, py + s * 0.25); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(px - s * 0.45, py - s * 0.2, s * 0.2, 0, 7); g.fill();
  }
  function stamp(g, x, y, t) {
    var px = wx(x), py = wy(y) + Math.sin(t * 4 + x) * S.u * 0.08, s = S.u * 0.32;
    g.save(); g.translate(px, py); g.rotate(Math.sin(t * 2 + x) * 0.15);
    g.fillStyle = '#fff'; g.fillRect(-s, -s * 1.2, s * 2, s * 2.4);
    g.fillStyle = '#fff'; for (var i = -1; i <= 1; i += 0.5) { g.beginPath(); g.arc(-s, i * s, s * 0.12, 0, 7); g.arc(s, i * s, s * 0.12, 0, 7); g.fill(); }
    g.fillStyle = '#e63946'; g.fillRect(-s * 0.75, -s * 0.95, s * 1.5, s * 1.9);
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(0, s * 0.45); g.bezierCurveTo(-s * 0.9, -s * 0.1, -s * 0.35, -s * 0.8, 0, -s * 0.25); g.bezierCurveTo(s * 0.35, -s * 0.8, s * 0.9, -s * 0.1, 0, s * 0.45); g.fill();
    g.restore();
  }
  function mailbox(g, x) {
    var px = wx(x), base = wy(BC.FLOOR), s = S.u;
    g.fillStyle = '#6c757d'; g.fillRect(px - s * 0.08, base - s * 0.9, s * 0.16, s * 0.9);
    g.fillStyle = '#e63946'; GF.ui.rrect(g, px - s * 0.45, base - s * 1.6, s * 0.9, s * 0.75, s * 0.3); g.fill();
    g.fillStyle = '#ffd166'; g.fillRect(px + s * 0.3, base - s * 1.85, s * 0.08, s * 0.45); g.fillRect(px + s * 0.3, base - s * 1.85, s * 0.3, s * 0.18);
  }
  function parcel(g, px, py, s, sq, rot, skin) {
    g.save(); g.translate(px, py); g.rotate(rot || 0); g.scale(1 + (sq || 0) * 0.25, 1 - (sq || 0) * 0.25);
    if (skin === 1) { g.fillStyle = '#fefae0'; g.fillRect(-s, -s * 0.7, s * 2, s * 1.4); g.strokeStyle = '#bc6c25'; g.lineWidth = s * 0.1; g.beginPath(); g.moveTo(-s, -s * 0.7); g.lineTo(0, s * 0.1); g.lineTo(s, -s * 0.7); g.stroke(); g.fillStyle = '#e63946'; g.fillRect(s * 0.45, -s * 0.6, s * 0.4, s * 0.45); }
    else if (skin === 2) { g.fillStyle = '#8338ec'; g.fillRect(-s, -s, s * 2, s * 2); g.fillStyle = '#ffd166'; g.fillRect(-s * 0.15, -s, s * 0.3, s * 2); g.fillRect(-s, -s * 0.15, s * 2, s * 0.3); g.beginPath(); g.ellipse(-s * 0.3, -s * 1.1, s * 0.35, s * 0.2, -0.5, 0, 7); g.ellipse(s * 0.3, -s * 1.1, s * 0.35, s * 0.2, 0.5, 0, 7); g.fill(); }
    else if (skin === 3) { g.fillStyle = '#f1faee'; g.fillRect(-s * 1.1, -s * 0.55, s * 2.2, s * 1.1); g.fillStyle = '#e63946'; g.beginPath(); g.arc(-s * 0.3, -s * 0.1, s * 0.15, 0, 7); g.arc(s * 0.4, s * 0.15, s * 0.15, 0, 7); g.fill(); g.strokeStyle = '#a8dadc'; g.lineWidth = s * 0.08; g.strokeRect(-s * 1.1, -s * 0.55, s * 2.2, s * 1.1); }
    else if (skin === 4) { g.fillStyle = '#ff4d9d'; g.beginPath(); g.ellipse(0, 0, s, s * 0.85, 0, 0, 7); g.fill(); g.fillStyle = '#ffd6e8'; g.fillRect(-s, -s * 0.2, s * 2, s * 0.3); }
    else { g.fillStyle = skin === 5 ? '#ffd166' : '#c68b59'; g.fillRect(-s, -s, s * 2, s * 2); g.fillStyle = skin === 5 ? '#fff3b0' : '#e9c46a'; g.fillRect(-s * 0.18, -s, s * 0.36, s * 2); g.fillStyle = '#fff'; g.fillRect(-s * 0.85, s * 0.25, s * 0.6, s * 0.4); g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = s * 0.08; g.strokeRect(-s, -s, s * 2, s * 2); }
    /* little face so it reads as the hero */
    g.fillStyle = '#1d3557'; g.beginPath(); g.arc(s * 0.35, -s * 0.25, s * 0.12, 0, 7); g.arc(s * 0.7, -s * 0.25, s * 0.12, 0, 7); g.fill();
    g.restore();
  }
  function outlined(g, txt, x, y, size, col) {
    g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#1d3557'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore();
  }

  function draw(g, t) {
    var v = GF.view, p = v.play, lv = S.lv, st = S.st, c = city(); if (!lv) return;
    sky(g, t); skyline(g, S.cam * S.u * 0.3, 0);
    var first = Math.max(0, Math.floor(S.cam - 1)), last = Math.min(lv.cols.length - 1, Math.ceil(S.cam + v.w / S.u + 1));
    for (var i = first; i <= last; i++) {
      var col = lv.cols[i], x0 = wx(i), x1 = wx(i + 1);
      if (col.f !== null) building(g, x0, x1, BC.FLOOR, false, Math.floor(i / 3), c);
      if (col.c !== null) building(g, x0, x1, BC.CEIL, true, Math.floor(i / 3) + 5, c);
      if (col.sf) spike(g, i, false); if (col.sc) spike(g, i, true);
    }
    if (!S.endless) mailbox(g, lv.goal + 0.5);
    lv.stamps.forEach(function (s) { if (!s.got && s.x > S.cam - 1 && s.x < S.cam + v.w / S.u + 1) stamp(g, s.x, s.y, t); });
    lv.birds.forEach(function (b) { if (b.x > S.cam - 1 && b.x < S.cam + v.w / S.u + 1) bird(g, b.x, b.y0 + Math.sin(S.t * b.sp + b.ph) * b.amp, t); });
    /* trail and parcel */
    S.trail.forEach(function (q, k) { g.fillStyle = 'rgba(255,255,255,' + (k / S.trail.length * 0.35) + ')'; g.beginPath(); g.arc(wx(q.x), wy(q.y), S.u * BC.R * (k / S.trail.length) * 0.8, 0, 7); g.fill(); });
    if (!st.dead) parcel(g, wx(st.x), wy(st.y), S.u * BC.R, Math.max(0, st.squash), st.grounded ? 0 : st.vy * 0.02, curSkin());
    S.parts.forEach(function (q) { g.fillStyle = q.c; g.beginPath(); g.arc(wx(q.x), wy(q.y), S.u * q.s, 0, 7); g.fill(); });
    /* HUD */
    var top = p.y + 22 + v.safe.top;
    if (S.endless) { outlined(g, S.score + '', p.x + p.w / 2, top + 40, 56, '#fff'); }
    else {
      GF.ui.text(g, 'Level ' + GF.app.level, p.x + 30 + v.safe.left, top + 36, 40, '#fff', 'left', '900');
      var prog = GF.clamp(st.x / lv.goal, 0, 1), bw = Math.min(300, p.w * 0.4), bx = p.x + p.w / 2 - bw / 2;
      g.fillStyle = 'rgba(0,0,0,0.25)'; GF.ui.rrect(g, bx, top + 26, bw, 18, 9); g.fill();
      g.fillStyle = '#ffd166'; GF.ui.rrect(g, bx, top + 26, Math.max(18, bw * prog), 18, 9); g.fill();
    }
    for (var k = 0; k < 3; k++) { var got = k < st.got; g.globalAlpha = got ? 1 : 0.35; stampIcon(g, p.x + 46 + v.safe.left + k * 44, top + 92, 16); g.globalAlpha = 1; }
    if (S.tut) {
      var hx = wx(st.x), hy = wy(st.y);
      GF.ui.panel(g, p.x + p.w / 2 - Math.min(300, p.w / 2 - 20), wy(4.0) - 45, Math.min(600, p.w - 40), 90, 'rgba(29,53,87,0.9)');
      GF.ui.fitText(g, 'Tap to flip gravity!', p.x + p.w / 2, wy(4.0), 40, Math.min(560, p.w - 80), '#fff');
      if (st.x > 6.2) GF.ui.hand(g, hx + 30, hy - 40, t, (t % 1) > 0.7);
    }
  }
  function stampIcon(g, x, y, s) { g.fillStyle = '#fff'; g.fillRect(x - s, y - s * 1.2, s * 2, s * 2.4); g.fillStyle = '#e63946'; g.fillRect(x - s * 0.7, y - s * 0.9, s * 1.4, s * 1.8); }

  function cover(g, w, h, o) {
    /* draw a scene with the parcel mid-flip between a floor and a hanging building */
    var v = GF.view; v.play = { x: 0, y: 0, w: w, h: h }; v.w = w; v.h = h; GF.view.scale = 1;
    S.lv = BC.generate(5); S.endless = false; S.u = Math.min(h / 7.2, w / 6); S.oy = h / 2 - 4.6 * S.u; S.cam = 3;
    var c = CITIES[1], gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, c.sky[0]); gr.addColorStop(1, c.sky[1]); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (var i = 0; i < 12; i++) { var x0 = wx(3 + i), x1 = wx(4 + i); if (i !== 4 && i !== 5) building(g, x0, x1, BC.FLOOR, false, Math.floor((i + 3) / 3), c); if (i < 3 || i > 7) building(g, x0, x1, BC.CEIL, true, i + 9, c); }
    stamp(g, 8.6, 4.2, 1); stamp(g, 10.6, 3.4, 2);
    var px = wx(6.4), py = wy(4.6);
    g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = S.u * 0.08; g.setLineDash([S.u * 0.18, S.u * 0.18]);
    g.beginPath(); g.moveTo(wx(4.2), wy(BC.FLOOR - BC.R)); g.quadraticCurveTo(wx(5.6), wy(6), px, py); g.stroke(); g.setLineDash([]);
    parcel(g, px, py, S.u * 0.6, 0, -0.35, 0);
    if (o && o.title) { var fs = Math.min(w, h) * 0.15; outlined(g, 'Bounce Courier', w / 2, h * 0.14, w > h * 1.3 ? fs : fs * 0.8, '#fff'); }
  }
})();
