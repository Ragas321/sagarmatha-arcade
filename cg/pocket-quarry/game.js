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

/* --- game: 10_quarry.js --- */
/* Pocket Quarry: numbers and layers (no drawing). */
var PQ = window.PQ = {};
PQ.PER_LAYER = 10;
PQ.LAYERS = [
  { name: 'Soil', c1: '#8d6346', c2: '#6f4a33', fx: '' },
  { name: 'Stone', c1: '#8e9aaf', c2: '#6c7689', fx: 'spot' },
  { name: 'Copper', c1: '#a26a4a', c2: '#7d4d33', fx: 'gems', gem: '#ff9f5a' },
  { name: 'Flooded cave', c1: '#5f7f96', c2: '#46637a', fx: 'water' },
  { name: 'Crystal', c1: '#6b5b95', c2: '#4e4172', fx: 'gems', gem: '#c77dff' },
  { name: 'Lava rock', c1: '#5c2a2a', c2: '#3d1c1c', fx: 'heat' },
  { name: 'Gold vein', c1: '#8a7442', c2: '#665531', fx: 'gems', gem: '#ffd60a' },
  { name: 'Ice', c1: '#9fc9dd', c2: '#79a8c0', fx: 'water' },
  { name: 'Emerald', c1: '#3f6f5a', c2: '#2c5241', fx: 'gems', gem: '#2ee59d' },
  { name: 'Deep core', c1: '#3a3a5a', c2: '#262640', fx: 'heat' }
];
PQ.layer = function (depth) { return PQ.LAYERS[Math.floor((depth - 1) / PQ.PER_LAYER) % PQ.LAYERS.length]; };
PQ.lap = function (depth) { return Math.floor((depth - 1) / (PQ.PER_LAYER * PQ.LAYERS.length)); };
PQ.blockHp = function (depth) { return Math.round(8 * Math.pow(1.2, depth - 1) * (depth % PQ.PER_LAYER === 0 ? 2 : 1)); };
PQ.blockCoins = function (depth) { return Math.max(1, Math.round(3 * Math.pow(1.17, depth - 1) * (depth % PQ.PER_LAYER === 0 ? 5 : 1))); };
PQ.UPS = [
  { id: 'pick', name: 'Pickaxe', base: 10, grow: 1.62, desc: function (n) { return 'Tap ' + PQ.fmt(PQ.tapDmg(n)); } },
  { id: 'miner', name: 'Hire miner', base: 15, grow: 1.36, desc: function (n) { return n + ' miners'; } },
  { id: 'lamp', name: 'Brighter lamps', base: 60, grow: 1.9, desc: function (n) { return 'Miners +' + (n * 30) + '%'; } },
  { id: 'pump', name: 'Water pump', base: 150, grow: 2.2, desc: function (n) { return 'Pumps ' + n + ' per s'; } }
];
PQ.tapDmg = function (n) { return Math.round(Math.pow(1.42, n)); };
PQ.minerDps = function (d) { var n = d.up.miner || 0; return n * 0.9 * Math.pow(1.07, n) * (1 + (d.up.lamp || 0) * 0.3); };
PQ.upCost = function (u, n) { return Math.round(u.base * Math.pow(u.grow, n)); };
PQ.mapBonus = function (d) { return 1 + (d.maps || 0) * 0.25; };
PQ.mapsFor = function (depth) { return depth < 25 ? 0 : Math.floor(Math.pow((depth - 15) / 10, 1.4)); };
PQ.rate = function (d) { var dps = PQ.minerDps(d) * PQ.mapBonus(d); var hp = PQ.blockHp(d.depth); return Math.min(dps / hp, 1) * PQ.blockCoins(d.depth); };
PQ.fmt = function (n) { if (n < 1000) return '' + Math.floor(n); var u = ['K', 'M', 'B', 'T', 'aa', 'ab', 'ac']; var i = -1; while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; } return n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) + u[i]; };

/* --- game: 20_game.js --- */
/* Pocket Quarry: game flow and drawing. Progress lives in GF.save().quarry. */
(function () {
  var S = { hp: 1, max: 1, shake: 0, parts: [], pops: [], gems: [], spot: null, water: 0, heat: 0, cool: 0, boost: 0, dyn: 0, offline: null, panel: null, tut: 0, taps: 0, t: 0, swing: 0, saveT: 0 };
  function D() { var d = GF.save.get(); if (!d.quarry) d.quarry = { depth: 1, coins: 0, up: {}, maps: 0, best: 1, last: Date.now() }; return d.quarry; }
  var game = {
    id: 'pocket_quarry', title: 'Pocket Quarry', unit: 720, aspect: [0.5, 1.9], levelCount: 0, endless: true, endlessLabel: 'Dig',
    theme: { bg: '#2b2d42', bg2: '#1d1e2c', text: '#ffffff', panel: '#3d405b', button: '#ffb703', buttonText: '#1d1e2c', button2: '#8ecae6', button3: '#ffb703', accent: '#fb8500', offer: '#90e0ef', disabled: '#8d90a8' },
    music: { bpm: 96, waves: ['triangle', 'square'], vols: [0.06, 0.025],
      steps: [[57, 45], [0, 0], [60, 0], [0, 0], [64, 45], [0, 0], [60, 0], [0, 0], [55, 43], [0, 0], [59, 0], [0, 0], [62, 43], [0, 0], [59, 0], [57, 0]] },
    init: function () { var f = D(); var away = Math.max(0, Math.min(8 * 3600, (Date.now() - (f.last || Date.now())) / 1000)); if (away > 60 && PQ.rate(f) > 0) S.offline = { secs: away, coins: PQ.rate(f) * away * 0.5 }; },
    startEndless: function () { newBlock(); S.tut = GF.save.get().tutorialDone ? 0 : 1; GF.portal.allowMidgame = D().depth > 20; },
    update: update, draw: draw, pointer: pointer, key: function (type, k) { if (type === 'down' && (k === ' ' || k === 'Enter')) hit(S.bx, S.by, false); },
    drawBackground: function (g) { bg(g, 1, GF.app.t); },
    drawTitle: function (g, t, x, y) { outlined(g, 'Pocket', x, y - 70, 90, '#ffb703'); outlined(g, 'Quarry', x, y + 20, 90, '#ffffff'); rock(g, x, y + 170, 90, PQ.LAYERS[4], 0.4, t); miner(g, x - 130, y + 190, 40, t, 0); miner(g, x + 130, y + 190, 40, t + 0.4, 1); },
    menuExtra: function (g, bx, y, bw) { var f = D(); GF.ui.text(g, 'Depth ' + f.depth + 'm   Coins ' + PQ.fmt(f.coins), bx + bw / 2, y + 20, 30, '#ffffff', 'center', '800'); return y + 60; },
    drawCover: cover
  };
  GF.game = game;
  window.__PQState = function () { return S; };

  function newBlock() { var f = D(); S.max = PQ.blockHp(f.depth); S.hp = S.max; placeSpot(); }
  function fx() { return PQ.layer(D().depth).fx; }
  function hasFx(k) { var f = D(), n = Math.floor((f.depth - 1) / PQ.PER_LAYER); if (k === 'spot') return n >= 1; return fx() === k; }
  function placeSpot() { if (!hasFx('spot')) { S.spot = null; return; } var a = Math.random() * 6.28, r = 0.15 + Math.random() * 0.45; S.spot = { a: a, r: r }; }
  function earn(n, x, y) { var f = D(); n = n * PQ.mapBonus(f) * (S.boost > 0 ? 2 : 1); f.coins += n; if (x !== undefined) S.pops.push({ x: x, y: y, t: 0.9, txt: '+' + PQ.fmt(n) }); }
  function chips(x, y, n, col) { for (var i = 0; i < n; i++) S.parts.push({ x: x, y: y, vx: (Math.random() - 0.5) * 500, vy: -Math.random() * 400 - 100, t: 0.6, c: col }); }
  function damage(n) {
    var f = D(); S.hp -= n;
    if (S.hp <= 0) {
      var L = PQ.layer(f.depth); earn(PQ.blockCoins(f.depth), S.bx, S.by - S.br * 0.6); chips(S.bx, S.by, 24, L.c1); GF.audio.play('pop');
      var endLayer = f.depth % PQ.PER_LAYER === 0; f.depth++; f.best = Math.max(f.best, f.depth); f.last = Date.now();
      GF.save.set(function (d) { d.firstLevelDone = true; }); GF.save.flush();
      if (f.depth > 20) GF.portal.allowMidgame = true;
      if (endLayer) { var NL = PQ.layer(f.depth); S.panel = { kind: 'layer', name: NL.name, fx: NL.fx }; GF.portal.gameplayStop(); GF.audio.play('win'); if (f.depth > 30) GF.portal.happyTime(); }
      newBlock();
    }
  }
  function hit(x, y, crit) {
    var f = D(); if (S.heat >= 1) { GF.ui.toast('Pickaxe too hot! Wait a moment'); return; }
    var d = PQ.tapDmg(f.up.pick || 0) * PQ.mapBonus(f) * (crit ? 5 : 1);
    S.shake = 0.12; S.swing = 0.15; chips(x, y, crit ? 14 : 5, PQ.layer(f.depth).c1);
    if (crit) { S.pops.push({ x: x, y: y - 20, t: 0.7, txt: 'CRIT!', col: '#ff595e' }); GF.audio.play('good'); placeSpot(); } else GF.audio.tone(200 + Math.random() * 60, 0.05, 'square', 0.06, 120);
    if (hasFx('heat')) S.heat = Math.min(1, S.heat + 0.07);
    if (hasFx('gems') && Math.random() < 0.12) { var a = Math.random() * 6.28; S.gems.push({ x: S.bx + Math.cos(a) * S.br * 0.9, y: S.by + Math.sin(a) * S.br * 0.5, vy: -300, t: 3.5, c: PQ.layer(f.depth).gem }); }
    damage(d);
    S.taps++; if (S.tut === 1 && S.taps >= 6) S.tut = 2;
  }
  function buy(k) {
    var f = D(), u = PQ.UPS[k], n = f.up[u.id] || 0, cost = PQ.upCost(u, n);
    if (f.coins < cost) { GF.ui.toast('Need ' + PQ.fmt(cost) + ' coins'); return; }
    f.coins -= cost; f.up[u.id] = n + 1; GF.audio.play('coin'); GF.save.set();
    if (S.tut === 2 && u.id === 'miner') { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); }
  }
  function dynamite() {
    if (S.dyn > 0) return;
    GF.portal.showRewardedAd('dynamite').then(function (ok) {
      if (!ok) { GF.ui.toast('No video right now'); return; }
      S.dyn = 180; var f = D(); GF.audio.play('whoosh');
      for (var i = 0; i < 5 && !S.panel; i++) damage(S.hp + 1);
      chips(S.bx, S.by, 50, '#ff9f1c');
    });
  }
  function boost() { if (S.boost > 0) return; GF.portal.showRewardedAd('boost').then(function (ok) { if (ok) { S.boost = 120; GF.ui.toast('Double coins for 2 minutes!'); } else GF.ui.toast('No video right now'); }); }
  function prestige() { var f = D(), m = PQ.mapsFor(f.depth); if (m < 1) return; S.panel = { kind: 'prestige', maps: m }; }
  function doPrestige() { var f = D(), m = PQ.mapsFor(f.depth); f.maps = (f.maps || 0) + m; f.depth = 1; f.coins = 0; f.up = {}; GF.save.set(); GF.save.flush(); S.panel = null; S.water = 0; S.heat = 0; newBlock(); GF.audio.play('win'); GF.ui.toast('New quarry! Everything is ' + Math.round((PQ.mapBonus(f) - 1) * 100) + '% stronger'); }

  function update(dt) {
    var f = D(); S.t += dt; if (S.boost > 0) S.boost -= dt; if (S.dyn > 0) S.dyn -= dt; if (S.shake > 0) S.shake -= dt; if (S.swing > 0) S.swing -= dt;
    S.parts = S.parts.filter(function (q) { q.t -= dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 900 * dt; return q.t > 0; });
    S.pops = S.pops.filter(function (q) { q.t -= dt; q.y -= 60 * dt; return q.t > 0; });
    if (S.offline || S.panel) return;
    /* miners */
    var dps = PQ.minerDps(f) * PQ.mapBonus(f);
    if (hasFx('water')) { S.water = Math.max(0, Math.min(1, S.water + dt * (0.045 - (f.up.pump || 0) * 0.012))); if (S.water > 0.5) dps *= 0.4; } else S.water = Math.max(0, S.water - dt * 0.5);
    if (hasFx('heat')) S.heat = Math.max(0, S.heat - dt * (S.heat >= 1 ? 0.25 : 0.35)); else S.heat = 0;
    if (dps > 0) damage(dps * dt);
    S.gems = S.gems.filter(function (q) { q.t -= dt; if (q.vy < 0 || q.y < S.by + S.br * 0.9) { q.vy += 900 * dt; q.y += q.vy * dt; } return q.t > 0; });
    S.saveT += dt; if (S.saveT > 5) { S.saveT = 0; f.last = Date.now(); GF.save.set(); }
  }
  function pointer(type, x, y) {
    if (type !== 'down' || S.offline || S.panel) return;
    for (var i = 0; i < S.gems.length; i++) { var q = S.gems[i]; if (Math.hypot(q.x - x, q.y - y) < 46) { earn(PQ.blockCoins(D().depth) * 2, q.x, q.y); S.gems.splice(i, 1); GF.audio.play('coin'); return; } }
    if (hasFx('water') && S.water > 0.05 && y > S.by + S.br * 0.3 && Math.abs(x - S.bx) > S.br * 1.05) { S.water = Math.max(0, S.water - 0.12); GF.audio.tone(300, 0.08, 'sine', 0.06, 500); return; }
    if (Math.hypot((x - S.bx) / S.br, (y - S.by) / (S.br * 0.85)) <= 1.08) {
      var crit = false; if (S.spot) { var sx = S.bx + Math.cos(S.spot.a) * S.spot.r * S.br, sy = S.by + Math.sin(S.spot.a) * S.spot.r * S.br * 0.8; crit = Math.hypot(x - sx, y - sy) < Math.max(34, S.br * 0.16); }
      hit(x, y, crit);
    }
  }

  /* ---------- drawing ---------- */
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#1d1e2c'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  function shade(hex, k) { var n = parseInt(hex.slice(1), 16), r = n >> 16, gg = (n >> 8) & 255, b = n & 255; r = Math.round(r * k); gg = Math.round(gg * k); b = Math.round(b * k); return 'rgb(' + r + ',' + gg + ',' + b + ')'; }
  function bg(g, depth, t, noLamps) {
    var v = GF.view, L = PQ.layer(depth); g.fillStyle = shade(L.c2, 0.45); g.fillRect(0, 0, v.w, v.h);
    g.fillStyle = shade(L.c2, 0.6); for (var i = 0; i < 40; i++) { var hx = Math.sin(i * 12.9898 + depth * 0.7) * 43758.5453, hy = Math.sin(i * 78.233 + depth * 1.3) * 12345.6789; var x = (hx - Math.floor(hx)) * v.w, y = (hy - Math.floor(hy)) * v.h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 40, y + 10); g.lineTo(x + 25, y + 38); g.lineTo(x - 10, y + 28); g.closePath(); g.fill(); }
    g.fillStyle = 'rgba(255,214,10,0.06)'; for (var j = 0; j < (noLamps ? 0 : 3); j++) { var lx = v.w * (0.15 + j * 0.35), ly = v.h * 0.18; g.beginPath(); g.arc(lx, ly, 90 + Math.sin(t * 3 + j) * 6, 0, 7); g.fill(); g.fillStyle = '#ffd60a'; g.beginPath(); g.arc(lx, ly, 8, 0, 7); g.fill(); g.fillStyle = 'rgba(255,214,10,0.06)'; }
  }
  function rockPath(g, x, y, r, seed) { g.beginPath(); for (var i = 0; i < 12; i++) { var a = i / 12 * 6.283, k = 0.88 + ((Math.sin(seed * 13.1 + i * 7.7) + 1) / 2) * 0.14; var px = x + Math.cos(a) * r * k, py = y + Math.sin(a) * r * 0.85 * k; if (i) g.lineTo(px, py); else g.moveTo(px, py); } g.closePath(); }
  function rock(g, x, y, r, L, dmg, t, seed) {
    seed = seed || 1; g.save(); rockPath(g, x, y, r, seed); var gr = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r); gr.addColorStop(0, L.c1); gr.addColorStop(1, L.c2); g.fillStyle = gr; g.fill(); g.lineWidth = Math.max(3, r * 0.04); g.strokeStyle = 'rgba(0,0,0,0.35)'; g.stroke(); g.clip();
    g.fillStyle = 'rgba(255,255,255,0.08)'; for (var i = 0; i < 9; i++) { var a = i * 2.4 + seed, rr = r * (0.2 + (i % 4) * 0.18); g.beginPath(); g.arc(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.8, r * 0.09, 0, 7); g.fill(); }
    if (L.gem) { g.fillStyle = L.gem; for (var k = 0; k < 5; k++) { var aa = k * 1.3 + seed * 2, r2 = r * (0.3 + (k % 3) * 0.2), gx = x + Math.cos(aa) * r2, gy = y + Math.sin(aa) * r2 * 0.8; g.beginPath(); g.moveTo(gx, gy - r * 0.07); g.lineTo(gx + r * 0.05, gy); g.lineTo(gx, gy + r * 0.07); g.lineTo(gx - r * 0.05, gy); g.closePath(); g.fill(); } }
    if (dmg > 0) { g.strokeStyle = 'rgba(20,10,5,0.6)'; g.lineWidth = Math.max(2, r * 0.025); var n = Math.ceil(dmg * 7); for (var c = 0; c < n; c++) { var a0 = c * 2.1 + 0.4, x0 = x + Math.cos(a0) * r * 0.1, y0 = y + Math.sin(a0) * r * 0.1; g.beginPath(); g.moveTo(x0, y0); for (var s = 1; s <= 3; s++) g.lineTo(x0 + Math.cos(a0 + s * 0.3) * r * 0.32 * s, y0 + Math.sin(a0 - s * 0.2) * r * 0.27 * s); g.stroke(); } }
    g.restore();
  }
  function miner(g, x, y, s, t, i) {
    var sw = Math.sin(t * 7 + i * 1.7); g.save(); g.translate(x, y);
    g.fillStyle = ['#ffb703', '#8ecae6', '#e76f51', '#90be6d'][i % 4]; GF.ui.rrect(g, -s * 0.35, -s * 0.2, s * 0.7, s * 0.8, s * 0.2); g.fill();
    g.fillStyle = '#ffd8b1'; g.beginPath(); g.arc(0, -s * 0.45, s * 0.28, 0, 7); g.fill();
    g.fillStyle = '#ffd60a'; g.beginPath(); g.arc(0, -s * 0.55, s * 0.3, Math.PI, 0); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(0, -s * 0.72, s * 0.07, 0, 7); g.fill();
    g.save(); g.translate(s * 0.25 * (i % 2 ? -1 : 1), -s * 0.1); g.rotate((i % 2 ? -1 : 1) * (0.6 + sw * 0.6)); g.fillStyle = '#7f5539'; g.fillRect(-s * 0.04, -s * 0.6, s * 0.08, s * 0.6); g.fillStyle = '#adb5bd'; g.beginPath(); g.moveTo(-s * 0.3, -s * 0.6); g.quadraticCurveTo(0, -s * 0.75, s * 0.3, -s * 0.6); g.lineTo(0, -s * 0.66); g.closePath(); g.fill(); g.restore();
    g.restore();
  }
  function layout() {
    var v = GF.view, p = v.play; S.wide = v.w > v.h * 1.15;
    if (S.wide) { S.bx = p.x + p.w / 2; S.by = p.y + p.h * 0.52; S.br = Math.min(p.w * 0.18, p.h * 0.3); }
    else { var top = p.y + v.safe.top + 150, bot = p.y + p.h - v.safe.bottom - 2 * 84 - 40; S.bx = p.x + p.w / 2; S.by = (top + bot) / 2 + 10; S.br = Math.min(p.w * 0.36, (bot - top) * 0.33); S.waterBottom = bot; }
  }
  GF.bus.on('resize', layout);
  function draw(g, t) {
    var v = GF.view, p = v.play, f = D(), L = PQ.layer(f.depth); layout(); bg(g, f.depth, t);
    var sh = S.shake > 0 ? Math.sin(S.shake * 120) * 6 : 0;
    /* miners around the rock */
    var nm = Math.min(8, f.up.miner || 0);
    for (var i = 0; i < nm; i++) { var a = Math.PI * (0.15 + 0.7 * (i % 2 ? 1 : 0)) + (i >> 1) * 0.28 * (i % 2 ? -1 : 1); miner(g, S.bx + Math.cos(a) * S.br * 1.25, S.by + Math.sin(a) * S.br * 0.75 + S.br * 0.15, S.br * 0.32, t, i); }
    if ((f.up.miner || 0) > 8) GF.ui.text(g, '+' + ((f.up.miner || 0) - 8) + ' miners', S.bx, S.by + S.br * 1.2, 24, '#ffffff', 'center', '800');
    rock(g, S.bx + sh, S.by, S.br * (1 - (S.swing > 0 ? 0.03 : 0)), L, 1 - S.hp / S.max, t, f.depth);
    if (hasFx('heat') && S.heat > 0.05) { g.save(); rockPath(g, S.bx + sh, S.by, S.br, f.depth); g.fillStyle = 'rgba(255,80,0,' + (S.heat * 0.45) + ')'; g.fill(); g.restore(); }
    if (S.spot) { var sx = S.bx + Math.cos(S.spot.a) * S.spot.r * S.br + sh, sy = S.by + Math.sin(S.spot.a) * S.spot.r * S.br * 0.8, sr = Math.max(26, S.br * 0.12) * (1 + Math.sin(t * 8) * 0.12); g.strokeStyle = '#fff3b0'; g.lineWidth = 5; g.beginPath(); g.arc(sx, sy, sr, 0, 7); g.stroke(); g.fillStyle = 'rgba(255,243,176,0.35)'; g.fill(); }
    /* hp bar */
    var bw = S.br * 1.6; g.fillStyle = 'rgba(0,0,0,0.4)'; GF.ui.rrect(g, S.bx - bw / 2, S.by - S.br - 40, bw, 18, 9); g.fill(); g.fillStyle = '#ffb703'; GF.ui.rrect(g, S.bx - bw / 2, S.by - S.br - 40, bw * Math.max(0.02, S.hp / S.max), 18, 9); g.fill();
    /* water */
    if (S.water > 0.01) { var wb = S.wide ? p.y + p.h : S.waterBottom, wy = wb - (wb - p.y) * 0.75 * S.water; g.fillStyle = 'rgba(72,149,239,0.45)'; g.beginPath(); g.moveTo(0, wy); for (var x = 0; x <= v.w; x += 20) g.lineTo(x, wy + Math.sin(x * 0.03 + t * 3) * 6); g.lineTo(v.w, wb); g.lineTo(0, wb); g.closePath(); g.fill(); if (S.water > 0.5) GF.ui.text(g, 'Flooded! Miners slow. Tap the water to bail', S.bx, S.by - S.br - 70, 26, '#caf0f8', 'center', '800'); }
    if (hasFx('heat')) { g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect(S.bx - bw / 2, S.by + S.br * 0.95, bw, 12); g.fillStyle = S.heat >= 1 ? '#ff595e' : '#ff9f1c'; g.fillRect(S.bx - bw / 2, S.by + S.br * 0.95, bw * S.heat, 12); if (S.heat >= 1) GF.ui.text(g, 'Too hot! Cooling', S.bx, S.by + S.br * 0.95 + 36, 26, '#ff595e', 'center', '800'); }
    S.gems.forEach(function (q) { g.save(); g.globalAlpha = Math.min(1, q.t); g.fillStyle = q.c; g.translate(q.x, q.y); g.rotate(t * 2); g.beginPath(); g.moveTo(0, -22); g.lineTo(16, 0); g.lineTo(0, 22); g.lineTo(-16, 0); g.closePath(); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.restore(); });
    S.parts.forEach(function (q) { g.fillStyle = q.c; g.fillRect(q.x - 5, q.y - 5, 10, 10); });
    S.pops.forEach(function (q) { g.save(); g.globalAlpha = Math.min(1, q.t * 2); outlined(g, q.txt, q.x, q.y, 34, q.col || '#ffd60a'); g.restore(); });
    /* HUD */
    var top = p.y + 22 + v.safe.top;
    GF.ui.text(g, 'Depth ' + f.depth + 'm  ' + L.name, p.x + 30 + v.safe.left, top + 36, 36, '#ffffff', 'left', '900');
    GF.ui.text(g, 'Coins ' + PQ.fmt(f.coins) + (S.boost > 0 ? '  x2' : '') + (f.maps ? '   Maps ' + f.maps : ''), p.x + 30 + v.safe.left, top + 80, 30, '#ffd60a', 'left', '800');
    /* buttons (hidden while a panel is open so they cannot be pressed behind it) */
    var modal = !!(S.offline || S.panel); var bh = 84, uw, ux, uy, rx, ry, rw;
    if (S.wide) { uw = 250; ux = p.x + p.w - uw - 20; uy = p.y + 130; rw = 230; rx = p.x + 20; ry = p.y + 150; }
    else { uw = (p.w - 50) / 4; ux = p.x + 10; uy = p.y + p.h - v.safe.bottom - 2 * bh - 40; rw = (p.w - 50) / 3; rx = p.x + 15; ry = uy + bh + 15; }
    for (var k = 0; k < 4; k++) (function (k) {
      var u = PQ.UPS[k], n = f.up[u.id] || 0, cost = PQ.upCost(u, n);
      if (u.id === 'pump' && f.depth <= 30 && !n) { if (S.wide) return; }
      var x = S.wide ? ux : ux + k * (uw + 10), y = S.wide ? uy + k * (bh + 14) : uy;
      var locked = u.id === 'pump' && f.depth <= 30 && !n;
      if (!modal) GF.ui.button(g, 'up' + k, x, y, uw, bh, locked ? 'Pump' : u.name, function () { buy(k); }, { color: '#ffb703', size: S.wide ? 24 : 21, sub: locked ? 'from 31m' : PQ.fmt(cost) + ' | ' + u.desc(n + 1), disabled: locked || f.coins < cost });
    })(k);
    if (!modal) {
    GF.ui.button(g, 'dyn', rx, ry, rw, bh, S.dyn > 0 ? 'Dynamite ' + Math.ceil(S.dyn) + 's' : 'Dynamite', dynamite, { color: '#90e0ef', size: 22, icon: S.dyn > 0 ? null : 'video', sub: '5 rocks', disabled: S.dyn > 0 });
    GF.ui.button(g, 'boost', S.wide ? rx : rx + rw + 10, S.wide ? ry + bh + 14 : ry, rw, bh, S.boost > 0 ? 'x2 ' + Math.ceil(S.boost) + 's' : 'x2 coins', boost, { color: '#90e0ef', size: 22, icon: S.boost > 0 ? null : 'video', sub: '2 minutes', disabled: S.boost > 0 });
    var maps = PQ.mapsFor(f.depth);
    GF.ui.button(g, 'prestige', S.wide ? rx : rx + 2 * (rw + 10), S.wide ? ry + 2 * (bh + 14) : ry, rw, bh, 'New quarry', prestige, { color: '#c77dff', size: 22, sub: maps ? '+' + maps + ' maps' : 'from 25m', disabled: !maps });
    }
    /* tutorial */
    if (S.tut === 1) { GF.ui.hand(g, S.bx + S.br * 0.2, S.by + S.br * 0.2, t, false); GF.ui.text(g, 'Tap the rock to dig!', S.bx, S.by - S.br - 80, 34, '#ffffff', 'center', '900'); }
    if (S.tut === 2 && f.coins >= PQ.upCost(PQ.UPS[1], f.up.miner || 0)) { var bb = GF.ui.lastBoxes ? null : null; var mx = S.wide ? ux + uw / 2 : ux + uw + 10 + uw / 2, my = S.wide ? uy + bh + 14 + bh / 2 : uy + bh / 2; GF.ui.hand(g, mx, my, t, false); GF.ui.text(g, 'Hire a miner to dig for you', S.bx, S.by - S.br - 80, 30, '#ffffff', 'center', '900'); }
    /* panels */
    if (S.offline) panel(g, 'Welcome back!', 'Your miners dug ' + PQ.fmt(S.offline.coins) + ' coins', [
      ['off_x2', 'Get x2', function () { GF.portal.showRewardedAd('offline').then(function (ok) { D().coins += S.offline.coins * (ok ? 2 : 1); S.offline = null; GF.save.set(); if (!ok) GF.ui.toast('No video, you got x1'); }); }, 'video'],
      ['off_ok', 'Collect', function () { D().coins += S.offline.coins; S.offline = null; GF.save.set(); }]]);
    else if (S.panel && S.panel.kind === 'layer') panel(g, 'New layer: ' + S.panel.name, ({ spot: 'Tap the glowing weak spots', gems: 'Tap gems before they fade', water: 'Water rises: tap it to bail or buy pumps', heat: 'Tap too fast and the pickaxe overheats' })[S.panel.fx] || 'Dig on!', [
      ['layer_go', 'Continue', function () { GF.portal.showMidgameAd('layer').then(function () { S.panel = null; GF.portal.gameplayStart(); }); }, 'play']]);
    else if (S.panel && S.panel.kind === 'prestige') panel(g, 'Start a new quarry?', ['Back to 1m with no coins or upgrades,', 'but +' + S.panel.maps + ' maps make you ' + (S.panel.maps * 25) + '% stronger forever'], [
      ['pre_yes', 'New quarry', doPrestige], ['pre_no', 'Keep digging', function () { S.panel = null; }]]);
  }
  function panel(g, title, line, btns) {
    var v = GF.view, p = v.play, w = Math.min(600, p.w - 40), h = 340, x = p.x + (p.w - w) / 2, y = p.y + (p.h - h) / 2;
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(0, 0, v.w, v.h); GF.ui.panel(g, x, y, w, h);
    GF.ui.fitText(g, title, x + w / 2, y + 60, 42, w - 40, '#ffffff'); (Array.isArray(line) ? line : [line]).forEach(function (ln, i, arr) { GF.ui.fitText(g, ln, x + w / 2, y + (arr.length > 1 ? 112 + i * 38 : 125), 28, w - 40, '#ffd60a'); });
    var bw = (w - 60 - (btns.length - 1) * 20) / btns.length;
    btns.forEach(function (b, i) { GF.ui.button(g, b[0], x + 30 + i * (bw + 20), y + 200, bw, 100, b[1], b[2], { icon: b[3], color: '#90e0ef', size: 28 }); });
  }
  function cover(g, w, h, o) {
    var v = GF.view; v.play = { x: 0, y: 0, w: w, h: h }; v.w = w; v.h = h; bg(g, 45, 0, true);
    var m = Math.min(w, h), ti = o && o.title, cy = h * (ti ? 0.6 : 0.52);
    rock(g, w / 2, cy, m * 0.3, PQ.LAYERS[4], 0.35, 0, 3);
    for (var i = 0; i < 4; i++) { var a = Math.PI * (0.15 + 0.7 * (i % 2)) + (i >> 1) * 0.3 * (i % 2 ? -1 : 1); miner(g, w / 2 + Math.cos(a) * m * 0.38, cy + Math.sin(a) * m * 0.22 + m * 0.05, m * 0.1, 0.3 * i, i); }
    [['#c77dff', 0.25, 0.3], ['#ffd60a', 0.78, 0.35], ['#2ee59d', 0.2, 0.75], ['#ff9f5a', 0.82, 0.78]].forEach(function (q) { g.save(); g.translate(w * q[1], h * q[2]); g.rotate(0.3); g.fillStyle = q[0]; g.beginPath(); g.moveTo(0, -m * 0.05); g.lineTo(m * 0.035, 0); g.lineTo(0, m * 0.05); g.lineTo(-m * 0.035, 0); g.closePath(); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.restore(); });
    if (ti) outlined(g, 'Pocket Quarry', w / 2, h * 0.13, m * 0.13 * (w > h * 1.3 ? 1 : 0.85), '#ffb703');
  }
})();
