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

/* --- game: 10_rules.js --- */
/* Glowmoth Survivors: rules and numbers (no drawing). */
var GM = window.GM = {};
GM.CAVES = 20;
GM.dur = function (n) { return n <= 3 ? 180 : n <= 9 ? 240 : n <= 14 ? 300 : 360; };
GM.diff = function (n) { return 1 + (n - 1) * 0.1; };
GM.xpNeed = function (lvl) { return 4 + lvl * 4; };
GM.UPS = [
  { id: 'rate', name: 'Quick sparks', desc: 'Fire 20% faster', max: 6 },
  { id: 'dmg', name: 'Hot sparks', desc: '+30% spark damage', max: 6 },
  { id: 'twin', name: 'Twin sparks', desc: '+1 spark per shot', max: 4 },
  { id: 'pierce', name: 'Piercing', desc: 'Sparks pass through +1', max: 3 },
  { id: 'fly', name: 'Fireflies', desc: '+1 firefly circles you', max: 5 },
  { id: 'pulse', name: 'Glow pulse', desc: 'A ring of light every few seconds', max: 5 },
  { id: 'light', name: 'Bigger glow', desc: '+20 light and heal 20', max: 5 },
  { id: 'magnet', name: 'Mote magnet', desc: 'Pull motes from further away', max: 4 },
  { id: 'speed', name: 'Swift wings', desc: '+10% speed', max: 4 }
];
GM.SHOP = [
  { id: 'sLight', name: 'Wick', desc: '+10 starting light', base: 20, grow: 1.6, max: 8 },
  { id: 'sDmg', name: 'Flint', desc: '+10% spark damage', base: 25, grow: 1.6, max: 8 },
  { id: 'sSpeed', name: 'Wings', desc: '+5% speed', base: 30, grow: 1.7, max: 5 },
  { id: 'sMag', name: 'Lens', desc: '+15% mote pull', base: 20, grow: 1.6, max: 5 }
];
GM.shopCost = function (u, n) { return Math.round(u.base * Math.pow(u.grow, n)); };
/* choose 3 different upgrades, not at max, using a seeded random function */
GM.offer = function (lv, rnd) {
  var pool = GM.UPS.filter(function (u) { return (lv[u.id] || 0) < u.max; }), out = [];
  while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out;
};
GM.ENEMY = {
  blob: { hp: 6, sp: 120, dmg: 8, r: 21, xp: 1 },
  bat: { hp: 4, sp: 215, dmg: 6, r: 16, xp: 1 },
  shade: { hp: 32, sp: 95, dmg: 14, r: 28, xp: 3 },
  boss: { hp: 420, sp: 115, dmg: 22, r: 60, xp: 25 },
  king: { hp: 1500, sp: 125, dmg: 30, r: 80, xp: 60 }
};

/* --- game: 20_game.js --- */
/* Glowmoth Survivors: run flow and drawing. Meta progress lives in GF.save().gm. */
(function () {
  var S = {};
  function M() { var d = GF.save.get(); if (!d.gm) d.gm = { embers: 0, shop: {} }; return d.gm; }
  var game = {
    id: 'glowmoth', title: 'Glowmoth Survivors', unit: 720, aspect: [0.5, 1.9], levelCount: GM.CAVES, endless: false,
    theme: { bg: '#0b0d17', bg2: '#151a2e', text: '#ffffff', panel: '#232946', button: '#ffd166', buttonText: '#0b0d17', button2: '#a0c4ff', button3: '#ffd166', accent: '#ffd166', offer: '#caffbf', disabled: '#59607a' },
    music: { bpm: 128, waves: ['square', 'triangle'], vols: [0.03, 0.07],
      steps: [[69, 45], [0, 0], [72, 0], [69, 45], [76, 0], [0, 0], [74, 45], [72, 0], [69, 41], [0, 0], [72, 0], [69, 41], [67, 0], [0, 0], [64, 43], [0, 0]] },
    init: function () {},
    startLevel: start, update: update, draw: draw, pointer: pointer, key: key,
    drawBackground: function (g) { var v = GF.view; g.fillStyle = '#0b0d17'; g.fillRect(0, 0, v.w, v.h); },
    drawTitle: function (g, t, x, y) { glow(g, x, y + 150, 170); moth(g, x, y + 150, 50, t); outlined(g, 'Glowmoth', x, y - 70, 90, '#ffd166'); outlined(g, 'Survivors', x, y + 15, 70, '#ffffff'); },
    menuExtra: function (g, bx, y, bw) { var m = M(); if (m.embers) GF.ui.text(g, 'Embers ' + Math.floor(m.embers), bx + bw / 2, y + 20, 30, '#ffb703', 'center', '800'); return y + (m.embers ? 60 : 0); },
    drawCover: cover
  };
  GF.game = game;
  window.__GMState = function () { return S; };

  function start(n) {
    var m = M(), sh = m.shop;
    S = { cave: n, dur: GM.dur(n), d: GM.diff(n), t: 0, p: { x: 0, y: 0, L: 100 + 10 * (sh.sLight || 0), Lmax: 100 + 10 * (sh.sLight || 0), inv: 0, face: 1 },
      lv: {}, xp: 0, plvl: 1, en: [], shots: [], motes: [], parts: [], rings: [], acc: 0, cd: 0.4, pulseT: 3, flyA: 0, pick: null, shop: false, over: false, revived: false,
      boss: false, king: false, kills: 0, joy: null, keys: {}, cam: { x: 0, y: 0 }, shake: 0, id: 0, tutT: (n === 1 && !GF.save.get().tutorialDone) ? 7 : 0 };
    var cheapest = Math.min.apply(null, GM.SHOP.map(function (u) { return (sh[u.id] || 0) >= u.max ? 1e9 : GM.shopCost(u, sh[u.id] || 0); }));
    if (m.embers >= cheapest && GF.save.get().firstLevelDone) S.shop = true;
  }
  function Lr() { return 90 + S.p.L * 1.6; }
  function dmgMul() { return (1 + 0.3 * (S.lv.dmg || 0)) * (1 + 0.1 * (M().shop.sDmg || 0)); }
  function spawn(type) {
    var b = GM.ENEMY[type], v = GF.view, Z = zoom(), half = Math.hypot(v.play.w, v.play.h) / 2 / Z, a = Math.random() * 6.283, dist = Math.max(half, Lr()) + 60;
    var hp = b.hp * S.d * (1 + S.t / 150) * (type === 'boss' || type === 'king' ? 1 : 1);
    S.en.push({ id: ++S.id, type: type, x: S.p.x + Math.cos(a) * dist, y: S.p.y + Math.sin(a) * dist, hp: hp, max: hp, sp: b.sp * (1 + (S.d - 1) * 0.12), dmg: b.dmg * (0.8 + S.d * 0.2), r: b.r, xp: b.xp, hit: 0, w: Math.random() * 6 });
  }
  function kill(e) {
    S.kills++; burst(e.x, e.y, e.type === 'boss' || e.type === 'king' ? 40 : 8, '#8d7cf6');
    var n = e.type === 'king' ? 30 : e.type === 'boss' ? 14 : 1;
    for (var i = 0; i < n; i++) S.motes.push({ x: e.x + (Math.random() - 0.5) * e.r * 2, y: e.y + (Math.random() - 0.5) * e.r * 2, v: n > 1 ? 2 : e.xp });
    if (e.type === 'boss' || e.type === 'king') { S.p.L = Math.min(S.p.Lmax, S.p.L + 30); GF.audio.play('win'); } else if (Math.random() < 0.3) GF.audio.tone(500 + Math.random() * 200, 0.04, 'triangle', 0.05, 300);
  }
  function burst(x, y, n, c) { for (var i = 0; i < n; i++) { var a = Math.random() * 6.283, s = 60 + Math.random() * 220; S.parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0.5, c: c }); } }
  function hurt(e, dmg) { e.hp -= dmg; e.hit = 0.08; if (e.hp <= 0 && !e.dead) { e.dead = true; kill(e); } }
  function levelUp() { S.plvl++; S.pick = GM.offer(S.lv, Math.random); if (!S.pick.length) S.pick = null; else GF.audio.play('good'); }
  function choose(u) {
    S.lv[u.id] = (S.lv[u.id] || 0) + 1; if (u.id === 'light') { S.p.Lmax += 20; S.p.L = Math.min(S.p.Lmax, S.p.L + 20); }
    S.pick = null; GF.audio.play('coin');
    if (S.tutT > 0 || !GF.save.get().tutorialDone) GF.save.set(function (d) { d.tutorialDone = true; });
  }
  function finish(win) {
    if (S.over) return; S.over = true;
    var m = M(), earned = Math.floor(S.kills / 8) + (win ? S.cave * 6 : 0);
    m.embers += earned; GF.save.set();
    if (win) {
      var f = S.p.L / S.p.Lmax, st = f > 0.6 ? 3 : f > 0.3 ? 2 : 1;
      GF.app.levelComplete({ stars: st, line: 'Dawn! ' + S.kills + ' shadows chased away. +' + earned + ' embers', offer: earned > 0 ? { label: 'x2 embers', placement: 'embers', onReward: function () { M().embers += earned; GF.save.set(); } } : null });
    } else {
      var offer = !S.revived && S.t > 20 ? { label: 'Relight', continues: true, placement: 'revive', onReward: revive } : null;
      GF.app.levelFailed({ line: 'Your light went out at ' + clock(S.t) + '. +' + earned + ' embers', offer: offer });
    }
  }
  function revive() { S.revived = true; S.over = false; S.p.L = S.p.Lmax * 0.6; S.p.inv = 2; S.en.forEach(function (e) { if (Math.hypot(e.x - S.p.x, e.y - S.p.y) < 420 && e.type !== 'king' && e.type !== 'boss') { e.dead = true; } }); S.en = S.en.filter(function (e) { return !e.dead; }); S.rings.push({ x: S.p.x, y: S.p.y, r: 0, max: 420, t: 0.6 }); }
  function clock(t) { t = Math.max(0, Math.floor(t)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }

  function update(dt) {
    S.parts = S.parts.filter(function (q) { q.t -= dt; q.x += q.vx * dt; q.y += q.vy * dt; return q.t > 0; });
    S.rings = S.rings.filter(function (q) { q.t -= dt; q.r += (q.max / 0.35) * dt; return q.t > 0; });
    if (S.pick || S.shop || S.over) return;
    var p = S.p, m = M(); S.t += dt; if (S.tutT > 0) S.tutT -= dt; if (p.inv > 0) p.inv -= dt; if (S.shake > 0) S.shake -= dt;
    /* move */
    var mx = 0, my = 0;
    if (S.joy && S.joy.on) { var jx = S.joy.x - S.joy.ox, jy = S.joy.y - S.joy.oy, jl = Math.hypot(jx, jy); if (jl > 6) { var k = Math.min(1, jl / 70); mx = jx / jl * k; my = jy / jl * k; } }
    var K = S.keys; if (K.l || K.r || K.u || K.d) { mx = (K.r ? 1 : 0) - (K.l ? 1 : 0); my = (K.d ? 1 : 0) - (K.u ? 1 : 0); var kl = Math.hypot(mx, my) || 1; mx /= kl; my /= kl; }
    var spd = 205 * (1 + 0.1 * (S.lv.speed || 0)) * (1 + 0.05 * (m.shop.sSpeed || 0));
    p.x += mx * spd * dt; p.y += my * spd * dt; if (mx) p.face = mx > 0 ? 1 : -1; S.moving = !!(mx || my); p.L -= (0.5 + 0.05 * S.cave) * dt;
    S.cam.x += (p.x - S.cam.x) * Math.min(1, dt * 8); S.cam.y += (p.y - S.cam.y) * Math.min(1, dt * 8);
    /* spawn */
    var f = S.t / S.dur;
    if (S.t > 2.5 && S.en.length < 170) { S.acc += (1.4 + S.t / 22) * (0.7 + 0.3 * S.d) * dt; while (S.acc >= 1) { S.acc--; var r = Math.random(); spawn(f > 0.45 && r < 0.12 ? 'shade' : f > 0.18 && r < 0.35 ? 'bat' : 'blob'); } }
    if (!S.boss && f >= 0.5) { S.boss = true; spawn('boss'); GF.ui.toast('A big shadow is coming!'); }
    if (!S.king && S.t >= S.dur - 45) { S.king = true; spawn('king'); GF.ui.toast('The Old Dark wakes up! Hold on until dawn'); }
    /* enemies */
    S.en.forEach(function (e) {
      var dx = p.x - e.x, dy = p.y - e.y, dl = Math.hypot(dx, dy) || 1, sp = e.sp;
      var wx = 0, wy = 0; if (e.type === 'bat') { e.w += dt * 6; wx = -dy / dl * Math.sin(e.w) * 0.8; wy = dx / dl * Math.sin(e.w) * 0.8; }
      e.x += (dx / dl + wx) * sp * dt; e.y += (dy / dl + wy) * sp * dt; if (e.hit > 0) e.hit -= dt;
      if (dl < e.r + 16 && p.inv <= 0) { p.L -= e.dmg; p.inv = 0.6; S.shake = 0.25; GF.audio.play('bump'); burst(p.x, p.y, 10, '#ffd166'); }
    });
    /* sparks */
    S.cd -= dt;
    if (S.cd <= 0) {
      var best = null, bd = 470; S.en.forEach(function (e) { var d = Math.hypot(e.x - p.x, e.y - p.y); if (d < bd) { bd = d; best = e; } });
      if (best) {
        S.cd = 0.55 * Math.pow(0.8, S.lv.rate || 0); var n = 1 + (S.lv.twin || 0), a0 = Math.atan2(best.y - p.y, best.x - p.x);
        for (var i = 0; i < n; i++) { var a = a0 + (i - (n - 1) / 2) * 0.2; S.shots.push({ x: p.x, y: p.y, vx: Math.cos(a) * 640, vy: Math.sin(a) * 640, t: 0.85, pierce: S.lv.pierce || 0, dmg: 5 * dmgMul(), hits: {} }); }
        GF.audio.tone(1200, 0.03, 'sine', 0.04, 1800);
      } else S.cd = 0.1;
    }
    S.shots = S.shots.filter(function (s) {
      s.t -= dt; s.x += s.vx * dt; s.y += s.vy * dt; if (s.t <= 0) return false;
      for (var i = 0; i < S.en.length; i++) { var e = S.en[i]; if (e.dead || s.hits[e.id]) continue; if (Math.abs(e.x - s.x) < e.r + 8 && Math.abs(e.y - s.y) < e.r + 8 && Math.hypot(e.x - s.x, e.y - s.y) < e.r + 8) { s.hits[e.id] = 1; hurt(e, s.dmg); if (s.pierce-- <= 0) return false; } }
      return true;
    });
    /* fireflies */
    var nf = S.lv.fly || 0; S.flyA += dt * 3.2;
    for (var j = 0; j < nf; j++) { var fa = S.flyA + j * 6.283 / nf, fx = p.x + Math.cos(fa) * 95, fy = p.y + Math.sin(fa) * 95; S.en.forEach(function (e) { if (!e.dead && Math.hypot(e.x - fx, e.y - fy) < e.r + 16) hurt(e, 22 * dmgMul() * dt); }); }
    /* pulse */
    if (S.lv.pulse) { S.pulseT -= dt; if (S.pulseT <= 0) { S.pulseT = 4.6 - 0.5 * S.lv.pulse; var R = 150 + 25 * S.lv.pulse; S.rings.push({ x: p.x, y: p.y, r: 0, max: R, t: 0.35 }); S.en.forEach(function (e) { var d = Math.hypot(e.x - p.x, e.y - p.y); if (d < R + e.r) { hurt(e, 7 * S.lv.pulse * dmgMul()); if (e.type !== 'king' && e.type !== 'boss') { e.x += (e.x - p.x) / (d || 1) * 60; e.y += (e.y - p.y) / (d || 1) * 60; } } }); GF.audio.play('whoosh'); } }
    S.en = S.en.filter(function (e) { return !e.dead; });
    /* motes */
    var mag = 90 * (1 + 0.5 * (S.lv.magnet || 0)) * (1 + 0.15 * (m.shop.sMag || 0));
    S.motes = S.motes.filter(function (q) {
      var dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy);
      if (d < mag) { q.x += dx / d * 420 * dt; q.y += dy / d * 420 * dt; }
      if (d < 26) { S.xp += q.v; p.L = Math.min(p.Lmax, p.L + 1.2 * q.v); if (S.xp >= GM.xpNeed(S.plvl)) { S.xp -= GM.xpNeed(S.plvl); levelUp(); } return false; }
      return true;
    });
    if (S.motes.length > 300) S.motes.splice(0, S.motes.length - 300);
    if (p.L <= 0) { p.L = 0; finish(false); return; }
    if (S.t >= S.dur) { S.en.forEach(function (e) { burst(e.x, e.y, 4, '#ffd166'); }); S.en = []; finish(true); }
  }
  function pointer(type, x, y) {
    if (S.pick || S.shop) return;
    if (type === 'down') S.joy = { ox: x, oy: y, x: x, y: y, on: true };
    else if (type === 'move' && S.joy) { S.joy.x = x; S.joy.y = y; var dx = x - S.joy.ox, dy = y - S.joy.oy, l = Math.hypot(dx, dy); if (l > 90) { S.joy.ox = x - dx / l * 90; S.joy.oy = y - dy / l * 90; } }
    else if (type === 'up') S.joy = null;
  }
  function key(type, k) {
    var on = type === 'down', map = { ArrowLeft: 'l', a: 'l', A: 'l', ArrowRight: 'r', d: 'r', D: 'r', ArrowUp: 'u', w: 'u', W: 'u', ArrowDown: 'd', s: 'd', S: 'd' };
    if (map[k]) S.keys[map[k]] = on;
    if (on && S.pick && (k === '1' || k === '2' || k === '3') && S.pick[+k - 1]) choose(S.pick[+k - 1]);
  }

  /* ---------- drawing ---------- */
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#0b0d17'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  function glow(g, x, y, r) { var gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(255,209,102,0.55)'); gr.addColorStop(1, 'rgba(255,209,102,0)'); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
  function moth(g, x, y, s, t, face) {
    var fl = Math.sin(t * 22) * 0.35; g.save(); g.translate(x, y); g.scale(face || 1, 1);
    g.fillStyle = '#fff3c4'; [-1, 1].forEach(function (k) { g.save(); g.scale(1, k); g.rotate(-0.5 + fl); g.beginPath(); g.ellipse(-s * 0.05, -s * 0.55, s * 0.42, s * 0.62, -0.3, 0, 7); g.fill(); g.fillStyle = 'rgba(255,183,3,0.55)'; g.beginPath(); g.arc(-s * 0.12, -s * 0.65, s * 0.15, 0, 7); g.fill(); g.restore(); g.fillStyle = '#fff3c4'; });
    g.fillStyle = '#ffd166'; g.beginPath(); g.ellipse(0, 0, s * 0.42, s * 0.2, 0, 0, 7); g.fill();
    g.fillStyle = '#0b0d17'; g.beginPath(); g.arc(s * 0.3, -s * 0.05, s * 0.06, 0, 7); g.fill();
    g.strokeStyle = '#ffd166'; g.lineWidth = s * 0.05; g.beginPath(); g.moveTo(s * 0.38, -s * 0.1); g.quadraticCurveTo(s * 0.6, -s * 0.45, s * 0.75, -s * 0.4); g.stroke();
    g.restore();
  }
  function shadow(g, x, y, r, t, e) {
    g.save(); g.translate(x, y); var wob = Math.sin(t * 6 + (e ? e.id : 0)) * 0.08;
    g.fillStyle = e && e.hit > 0 ? '#ffffff' : (e && (e.type === 'boss' || e.type === 'king') ? '#3a2466' : '#2a2148');
    if (e && e.type === 'bat') { g.beginPath(); g.moveTo(-r * 1.6, -r * 0.2 + Math.sin(t * 20) * r * 0.4); g.lineTo(0, r * 0.5); g.lineTo(r * 1.6, -r * 0.2 + Math.sin(t * 20) * r * 0.4); g.lineTo(0, -r * 0.4); g.closePath(); g.fill(); }
    g.beginPath(); for (var i = 0; i < 10; i++) { var a = i / 10 * 6.283, k = 1 + Math.sin(a * 3 + t * 5) * 0.08 + wob; var px = Math.cos(a) * r * k, py = Math.sin(a) * r * k * (i > 2 && i < 8 ? 1.1 : 0.95); if (i) g.lineTo(px, py); else g.moveTo(px, py); } g.closePath(); g.fill();
    g.restore();
  }
  function eyes(g, x, y, r, big) { g.fillStyle = big ? '#ff4d6d' : '#ff8fab'; var s = Math.max(3, r * 0.16); g.beginPath(); g.arc(x - r * 0.32, y - r * 0.15, s, 0, 7); g.arc(x + r * 0.32, y - r * 0.15, s, 0, 7); g.fill(); }
  function zoom() { var p = GF.view.play; return Math.min(p.w, p.h) / 540; }
  function draw(g, t) {
    var v = GF.view, P = v.play, Z = zoom(), p = S.p, sh = S.shake > 0 ? Math.sin(S.shake * 80) * 6 : 0;
    var cx = P.x + P.w / 2 + sh, cy = P.y + P.h / 2;
    function X(x) { return cx + (x - S.cam.x) * Z; } function Y(y) { return cy + (y - S.cam.y) * Z; }
    g.fillStyle = '#151a2e'; g.fillRect(0, 0, v.w, v.h);
    /* floor pebbles */
    var cell = 150, x0 = Math.floor((S.cam.x - P.w / 2 / Z) / cell) - 1, x1 = Math.ceil((S.cam.x + P.w / 2 / Z) / cell) + 1, y0 = Math.floor((S.cam.y - P.h / 2 / Z) / cell) - 1, y1 = Math.ceil((S.cam.y + P.h / 2 / Z) / cell) + 1;
    g.fillStyle = '#212843';
    for (var gx = x0; gx <= x1; gx++) for (var gy = y0; gy <= y1; gy++) { var h = Math.sin(gx * 127.1 + gy * 311.7) * 43758.5453; h -= Math.floor(h); var h2 = Math.sin(gx * 269.5 + gy * 183.3) * 12345.678; h2 -= Math.floor(h2); g.beginPath(); g.ellipse(X(gx * cell + h * cell), Y(gy * cell + h2 * cell), (8 + h * 18) * Z, (6 + h2 * 10) * Z, h * 3, 0, 7); g.fill(); }
    S.motes.forEach(function (q) { g.fillStyle = q.v > 1 ? '#caffbf' : '#9bf6ff'; g.beginPath(); g.arc(X(q.x), Y(q.y), (q.v > 1 ? 9 : 6) * Z + 1, 0, 7); g.fill(); });
    S.en.forEach(function (e) { shadow(g, X(e.x), Y(e.y), e.r * Z, t, e); });
    glow(g, X(p.x), Y(p.y), 90 * Z);
    S.shots.forEach(function (s) { g.fillStyle = '#fff3b0'; g.beginPath(); g.arc(X(s.x), Y(s.y), 7 * Z + 1, 0, 7); g.fill(); });
    var nf = S.lv.fly || 0; for (var j = 0; j < nf; j++) { var fa = S.flyA + j * 6.283 / nf; g.fillStyle = '#d9ed92'; g.beginPath(); g.arc(X(p.x + Math.cos(fa) * 95), Y(p.y + Math.sin(fa) * 95), 10 * Z + 1, 0, 7); g.fill(); }
    S.rings.forEach(function (q) { g.strokeStyle = 'rgba(255,209,102,' + Math.min(1, q.t * 3) + ')'; g.lineWidth = 6; g.beginPath(); g.arc(X(q.x), Y(q.y), q.r * Z, 0, 7); g.stroke(); });
    S.parts.forEach(function (q) { g.fillStyle = q.c; g.fillRect(X(q.x) - 3, Y(q.y) - 3, 6, 6); });
    if (!(p.inv > 0 && Math.floor(t * 20) % 2)) moth(g, X(p.x), Y(p.y), 34 * Z + 6, t, p.face);
    /* darkness: only the moth's light shows the cave; enemy eyes still glow */
    var R = Lr() * Z, gr = g.createRadialGradient(X(p.x), Y(p.y), R * 0.55, X(p.x), Y(p.y), R);
    gr.addColorStop(0, 'rgba(4,5,12,0)'); gr.addColorStop(1, 'rgba(4,5,12,0.94)'); g.fillStyle = gr; g.fillRect(0, 0, v.w, v.h);
    S.en.forEach(function (e) { eyes(g, X(e.x), Y(e.y), e.r * Z, e.type === 'boss' || e.type === 'king'); });
    /* HUD */
    var top = P.y + v.safe.top + 20, L = P.x + v.safe.left + 24, W = Math.min(P.w - 160 - v.safe.left, 520);
    var left = S.dur - S.t;
    GF.ui.text(g, 'Cave ' + S.cave + '   Dawn in ' + clock(left), L, top + 30, 32, '#ffffff', 'left', '900');
    bar(g, L, top + 60, W, 20, p.L / p.Lmax, p.L / p.Lmax < 0.3 ? '#ff595e' : '#ffd166', 'Light');
    bar(g, L, top + 92, W, 12, S.xp / GM.xpNeed(S.plvl), '#9bf6ff');
    GF.ui.text(g, 'Lv ' + S.plvl, L + W + 12, top + 100, 22, '#9bf6ff', 'left', '800');
    if (S.joy && S.joy.on && !S.pick) { g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 4; g.beginPath(); g.arc(S.joy.ox, S.joy.oy, 70, 0, 7); g.stroke(); g.fillStyle = 'rgba(255,255,255,0.3)'; g.beginPath(); g.arc(S.joy.x, S.joy.y, 30, 0, 7); g.fill(); }
    if (S.tutT > 0 && !S.pick) { var a = Math.min(1, S.tutT); g.save(); g.globalAlpha = a; GF.ui.fitText(g, 'Drag anywhere to fly', P.x + P.w / 2, P.y + P.h * 0.7, 40, P.w - 40, '#ffffff'); GF.ui.fitText(g, 'Your light is your life. Catch the blue motes!', P.x + P.w / 2, P.y + P.h * 0.7 + 50, 28, P.w - 40, '#ffd166'); g.restore(); GF.ui.hand(g, P.x + P.w / 2 + Math.sin(t * 2) * 80, P.y + P.h * 0.82, t, true); }
    if (S.pick) pickPanel(g, t); else if (S.shop) shopPanel(g);
  }
  function bar(g, x, y, w, h, f, col, label) { g.fillStyle = 'rgba(255,255,255,0.15)'; GF.ui.rrect(g, x, y, w, h, h / 2); g.fill(); g.fillStyle = col; GF.ui.rrect(g, x, y, Math.max(h, w * Math.max(0, Math.min(1, f))), h, h / 2); g.fill(); }
  function pickPanel(g) {
    var v = GF.view, P = v.play, wide = v.w > v.h * 1.15; g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, v.w, v.h);
    GF.ui.text(g, 'Level up! Pick one', P.x + P.w / 2, P.y + P.h * (wide ? 0.2 : 0.26), 44, '#ffd166', 'center', '900');
    S.pick.forEach(function (u, i) {
      var lvl = (S.lv[u.id] || 0) + 1, bw, bh, x, y;
      if (wide) { bw = Math.min(360, (P.w - 100) / 3); bh = 200; x = P.x + P.w / 2 + (i - 1) * (bw + 25) - bw / 2; y = P.y + P.h * 0.35; }
      else { bw = P.w - 80; bh = 140; x = P.x + 40; y = P.y + P.h * 0.33 + i * (bh + 24); }
      GF.ui.button(g, 'pick' + i, x, y, bw, bh, u.name + (lvl > 1 ? ' ' + lvl : ''), function () { choose(u); }, { color: ['#ffd166', '#a0c4ff', '#caffbf'][i], size: 34, sub: u.desc, subScale: 0.72 });
    });
  }
  function shopPanel(g) {
    var v = GF.view, P = v.play, m = M(), w = Math.min(640, P.w - 40), x = P.x + (P.w - w) / 2, rowH = 96, h = 170 + GM.SHOP.length * (rowH + 10) + 110, y = P.y + Math.max(20, (P.h - h) / 2);
    g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, v.w, v.h); GF.ui.panel(g, x, y, w, h);
    GF.ui.text(g, 'Moth workshop', x + w / 2, y + 55, 42, '#ffffff', 'center', '900'); GF.ui.text(g, 'Embers ' + Math.floor(m.embers), x + w / 2, y + 105, 30, '#ffb703', 'center', '800');
    GM.SHOP.forEach(function (u, i) {
      var n = m.shop[u.id] || 0, c = GM.shopCost(u, n), maxed = n >= u.max;
      GF.ui.button(g, 'shop' + i, x + 30, y + 140 + i * (rowH + 10), w - 60, rowH, u.name + ' ' + n + '/' + u.max, function () { if (m.embers >= c && !maxed) { m.embers -= c; m.shop[u.id] = n + 1; GF.save.set(); GF.audio.play('coin'); } }, { color: '#a0c4ff', size: 28, subScale: 0.72, sub: maxed ? 'Maxed' : u.desc + ' | ' + c + ' embers', disabled: maxed || m.embers < c });
    });
    GF.ui.button(g, 'shop_go', x + 30, y + h - 110, w - 60, 90, 'Fly!', function () { S.shop = false; var p = S.p, sh = m.shop; p.Lmax = 100 + 10 * (sh.sLight || 0); p.L = p.Lmax; }, { icon: 'play', color: '#ffd166', size: 34 });
  }
  function cover(g, w, h, o) {
    var v = GF.view; v.play = { x: 0, y: 0, w: w, h: h }; v.w = w; v.h = h; var m = Math.min(w, h), ti = o && o.title, cx = w / 2, cy = h * (ti ? 0.58 : 0.5);
    g.fillStyle = '#151a2e'; g.fillRect(0, 0, w, h);
    for (var i = 0; i < 9; i++) { var a = i * 0.7 + 0.3, r = m * (0.32 + (i % 3) * 0.08); shadow(g, cx + Math.cos(a) * r * 1.3, cy + Math.sin(a) * r, m * 0.05, i, { id: i, type: 'blob', hit: 0 }); }
    shadow(g, cx + m * 0.42, cy - m * 0.05, m * 0.1, 2, { id: 3, type: 'boss', hit: 0 });
    glow(g, cx, cy, m * 0.3); moth(g, cx, cy, m * 0.11, 0.1, 1);
    for (var k = 0; k < 6; k++) { var aa = k * 1.05; g.fillStyle = '#fff3b0'; g.beginPath(); g.arc(cx + Math.cos(aa) * m * 0.18, cy + Math.sin(aa) * m * 0.14, m * 0.012, 0, 7); g.fill(); }
    var gr = g.createRadialGradient(cx, cy, m * 0.2, cx, cy, m * 0.55); gr.addColorStop(0, 'rgba(4,5,12,0)'); gr.addColorStop(1, 'rgba(4,5,12,0.9)'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (var j = 0; j < 9; j++) { var b = j * 0.7 + 0.3, rr = m * (0.32 + (j % 3) * 0.08); eyes(g, cx + Math.cos(b) * rr * 1.3, cy + Math.sin(b) * rr, m * 0.05, false); }
    eyes(g, cx + m * 0.42, cy - m * 0.05, m * 0.1, true);
    if (ti) outlined(g, 'Glowmoth Survivors', w / 2, h * 0.13, m * 0.12 * (w > h * 1.3 ? 1 : 0.75), '#ffd166');
  }
})();
