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
    /* Wrap text into lines that fit maxW (centered on x, block centered on y). Returns the block height. */
    wrapText: function (g, s, x, y, size, maxW, color, weight, maxLines) {
      g.font = ui.font(size, weight); var words = String(s).split(' '), lines = [], cur = '';
      words.forEach(function (wd) { var test = cur ? cur + ' ' + wd : wd; if (g.measureText(test).width > maxW && cur) { lines.push(cur); cur = wd; } else cur = test; });
      if (cur) lines.push(cur);
      if (maxLines && lines.length > maxLines) return ui.wrapText(g, s, x, y, size * 0.9, maxW, color, weight, maxLines);
      var lh = size * 1.2, y0 = y - (lines.length - 1) * lh / 2;
      lines.forEach(function (ln, i) { ui.fitText(g, ln, x, y0 + i * lh, size, maxW, color, 'center', weight); });
      return lines.length * lh;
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

/* --- game: 10_lot.js --- */
/* Honk Out: parking lot model. Cars sit on a grid along one axis (horizontal or vertical), length 2 or 3.
   A move drives a car forward or backward along its axis as far as it can go; if it reaches the edge it leaves.
   Levels are solvable by construction: each car is placed only if one of its two lanes to the edge is clear of all
   earlier cars and cones, so leaving in reverse placement order always works (par = number of cars). */
var HO = window.HO = {};
HO.LEVELS = 100;
HO.params = function (n) {
  return { w: Math.min(4 + Math.floor((n + 3) / 8), 8), h: Math.min(5 + Math.floor((n + 1) / 7), 10),
           fill: Math.min(0.55 + n * 0.005, 0.8), trucks: n >= 8, cones: n >= 20 ? Math.min(1 + Math.floor((n - 20) / 20), 4) : 0, vip: n >= 12, seed: 4242 + n * 131 };
};
HO.generate = function (n, seedOverride) {
  var P = HO.params(n), R = GF.rng(seedOverride || P.seed), occ = {}, cars = [], cones = [];
  var K = function (x, y) { return x + ',' + y; }, inside = function (x, y) { return x >= 0 && y >= 0 && x < P.w && y < P.h; };
  for (var c = 0; c < P.cones; c++) { var cx = 1 + R.int(P.w - 2), cy = 1 + R.int(P.h - 2); if (!occ[K(cx, cy)]) { occ[K(cx, cy)] = 'cone'; cones.push([cx, cy]); } }
  var target = Math.floor(P.w * P.h * P.fill), filled = cones.length, tries = 0;
  while (filled < target && tries < 5000) {
    tries++;
    var horiz = R() < 0.5, len = (P.trucks && R() < 0.22) ? 3 : 2;
    var x = R.int(P.w - (horiz ? len - 1 : 0)), y = R.int(P.h - (horiz ? 0 : len - 1));
    var cells = []; for (var i = 0; i < len; i++) cells.push(horiz ? [x + i, y] : [x, y + i]);
    if (cells.some(function (q) { return occ[K(q[0], q[1])]; })) continue;
    /* at least one lane (towards smaller or larger coordinate) must be clear to the edge */
    var laneClear = function (dir) {
      var start = dir < 0 ? cells[0] : cells[len - 1], dx = horiz ? dir : 0, dy = horiz ? 0 : dir, px = start[0] + dx, py = start[1] + dy;
      while (inside(px, py)) { if (occ[K(px, py)]) return false; px += dx; py += dy; } return true;
    };
    var a = laneClear(-1), b = laneClear(1);
    if (!a && !b) continue;
    /* facing: the car's nose points one way (purely visual plus which tap half means forward) */
    var face = R() < 0.5 ? 1 : -1;
    cars.push({ cells: cells, horiz: horiz, len: len, face: face, color: R.int(8), vip: false, exitDir: a && b ? (R() < 0.5 ? -1 : 1) : (a ? -1 : 1) });
    cells.forEach(function (q) { occ[K(q[0], q[1])] = cars.length; });
    filled += len;
  }
  var lv = { w: P.w, h: P.h, cars: cars, cones: cones, par: cars.length, mode: 'clear' };
  /* VIP levels: only the gold car has to leave. It is the first car placed, so the most buried. */
  if (P.vip && n % 5 === 2 && cars.length > 4) {
    var best = 0, bestPar = -1;
    for (var k = 0; k < cars.length; k++) { var pk = HO.vipPar(lv, k); if (pk > bestPar) { bestPar = pk; best = k; } }
    /* keep the VIP at index 0 so the goal check stays simple */
    var vipCar = cars.splice(best, 1)[0]; cars.unshift(vipCar); vipCar.vip = true; lv.mode = 'vip'; lv.par = bestPar;
  }
  return lv;
};
/* Slide car i one direction (-1 or +1 along its axis). Returns {dist, out} without changing anything. */
HO.probe = function (lv, state, i, dir) {
  var car = state[i], occ = {}, K = function (x, y) { return x + ',' + y; };
  lv.cones.forEach(function (c) { occ[K(c[0], c[1])] = 1; });
  state.forEach(function (c, j) { if (j !== i && !c.gone) HO.cellsOf(lv, c).forEach(function (q) { occ[K(q[0], q[1])] = 1; }); });
  var cells = HO.cellsOf(lv, car), tip = dir < 0 ? cells[0] : cells[cells.length - 1];
  var dx = car.horiz ? dir : 0, dy = car.horiz ? 0 : dir, x = tip[0] + dx, y = tip[1] + dy, d = 0;
  while (x >= 0 && y >= 0 && x < lv.w && y < lv.h) { if (occ[K(x, y)]) return { dist: d, out: false }; d++; x += dx; y += dy; }
  return { dist: d, out: true };
};
HO.cellsOf = function (lv, c) { var r = []; for (var k = 0; k < c.len; k++) r.push(c.horiz ? [c.x + k, c.y] : [c.x, c.y + k]); return r; };
HO.initState = function (lv) { return lv.cars.map(function (c) { return { x: c.cells[0][0], y: c.cells[0][1], horiz: c.horiz, len: c.len, gone: false }; }); };
/* Solver check: greedy "exit any car that can leave" (always valid since leaving never hurts). */
HO.solvable = function (lv) {
  var st = HO.initState(lv), left = st.length;
  while (left) {
    var moved = false;
    for (var i = 0; i < st.length; i++) { if (st[i].gone) continue; if (HO.probe(lv, st, i, -1).out || HO.probe(lv, st, i, 1).out) { st[i].gone = true; left--; moved = true; } }
    if (!moved) return false;
  }
  return true;
};

/* moves for a simple valid VIP solution: keep removing free cars until the VIP can leave */
HO.vipPar = function (lv, vi) {
  var st = HO.initState(lv), moves = 0; vi = vi || 0;
  for (var guard = 0; guard < 500; guard++) {
    if (HO.probe(lv, st, vi, -1).out || HO.probe(lv, st, vi, 1).out) return moves + 1;
    for (var i = 0; i < st.length; i++) if (i !== vi && !st[i].gone && (HO.probe(lv, st, i, -1).out || HO.probe(lv, st, i, 1).out)) { st[i].gone = true; moves++; break; }
  }
  return lv.cars.length;
};

/* --- game: 20_game.js --- */
/* Honk Out: game flow and drawing. */
(function () {
  var COLORS = ['#e63946', '#3a86ff', '#ffb703', '#06a77d', '#8338ec', '#ff6b6b', '#00b4d8', '#f77f00'];
  var PAINTS = [{ name: 'Classic', lot: '#343a40', line: '#ffd166' }, { name: 'Night lot', lot: '#1d2d44', line: '#4cc9f0' }, { name: 'Candy lot', lot: '#5a189a', line: '#ff8fab' },
                { name: 'Forest lot', lot: '#283618', line: '#dda15e' }, { name: 'Gold lot', lot: '#3d2c00', line: '#ffd60a' }];
  function totalStars() { var d = GF.save.get(), t = 0; for (var k in d.levels) t += d.levels[k]; return t; }
  function unlocked() { return Math.min(PAINTS.length, 1 + Math.floor(totalStars() / 25)); }
  function paint() { return PAINTS[Math.min(GF.save.get().paint || 0, unlocked() - 1)]; }
  var S = { lv: null, st: null, cars: [], moves: 0, hist: [], tow: 1, towMode: false, towUsed: false, cell: 60, ox: 0, oy: 0,
            press: null, pressX: 0, pressY: 0, anim: [], done: false, t: 0, tut: 0, parts: [] };
  var game = {
    id: 'honk_out', title: 'Honk Out', unit: 720, aspect: [0.5, 1.9], levelCount: HO.LEVELS, endless: false,
    theme: { bg: '#6c757d', bg2: '#495057', text: '#ffffff', panel: '#343a40', button: '#ffd166', buttonText: '#212529', button2: '#90e0ef', accent: '#ffd166', offer: '#b8e986' },
    music: { bpm: 112, waves: ['triangle', 'square'], vols: [0.07, 0.025],
      steps: [[67, 43], [0, 0], [71, 0], [74, 43], [0, 0], [72, 0], [71, 45], [0, 0], [69, 41], [0, 0], [72, 0], [76, 41], [0, 0], [74, 0], [72, 43], [0, 0]] },
    init: function () {},
    startLevel: function (n) { setup(HO.generate(n)); S.tut = n <= 2 && !GF.save.get().tutorialDone ? n : 0; },
    update: update, draw: draw, pointer: pointer, key: key,
    drawBackground: function (g, t) { asphalt(g); },
    drawTitle: function (g, t, x, y) {
      outlined(g, 'HONK', x, y - 50, 104, '#ffd166'); outlined(g, 'OUT', x, y + 46, 104, '#fff');
      car(g, x - 90 + Math.sin(t * 2) * 20, y + 160, 120, 60, COLORS[0], 1, true, false, false);
      car(g, x + 90 - Math.sin(t * 2) * 20, y + 160, 120, 60, COLORS[1], -1, true, false, false);
    },
    drawCover: cover,
    menuExtra: function (g, bx, y, bw) {
      var un = unlocked(), st = totalStars();
      GF.ui.button(g, 'paint', bx, y, bw, 90, 'Lot: ' + paint().name, function () { GF.save.set(function (d) { d.paint = ((d.paint || 0) + 1) % un; }); },
        { color: '#e9ecef', size: 34, sub: un < PAINTS.length ? (un * 25 - st) + ' more stars for ' + PAINTS[un].name : 'All lots unlocked' });
      return y + 115;
    }
  };
  GF.game = game;
  window.__HOState = function () { return S; };

  function setup(lv) {
    S.lv = lv; S.st = HO.initState(lv); S.moves = 0; S.hist = []; S.tow = 1; S.towMode = false; S.towUsed = false; S.anim = []; S.done = false; S.parts = [];
    var owner = {}, pick = [];
    lv.cars.forEach(function (c, i) { c.cells.forEach(function (q) { owner[q[0] + ',' + q[1]] = i; }); });
    lv.cars.forEach(function (c, i) {
      var used = {}; c.cells.forEach(function (q) { [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) { var o = owner[(q[0] + d[0]) + ',' + (q[1] + d[1])]; if (o !== undefined && o !== i && pick[o] !== undefined) used[pick[o]] = 1; }); });
      var k0 = c.color % COLORS.length; pick[i] = k0; for (var k = 0; k < COLORS.length; k++) { var cc = (k0 + k) % COLORS.length; if (!used[cc] && COLORS[cc] !== '#ffb703') { pick[i] = cc; break; } }
    });
    S.cars = lv.cars.map(function (c, i) { return { i: i, color: c.vip ? '#ffd166' : COLORS[pick[i]], face: c.face, vip: c.vip, px: 0, py: 0, out: false }; });
    S.cars.forEach(function (c, i) { c.px = S.st[i].x; c.py = S.st[i].y; });
    layout();
  }
  function layout() {
    var v = GF.view, p = v.play, lv = S.lv; if (!lv) return;
    S.wide = v.w > v.h * 1.15;
    var top = S.wide ? p.y + 40 : p.y + 150 + v.safe.top, bottom = S.wide ? p.y + p.h - 40 : p.y + p.h - 150 - v.safe.bottom;
    var left = S.wide ? p.x + 250 : p.x + 50, right = S.wide ? p.x + p.w - 250 : p.x + p.w - 50;
    S.cell = Math.floor(Math.min((right - left) / lv.w, (bottom - top) / lv.h, 110));
    S.ox = left + (right - left - S.cell * lv.w) / 2; S.oy = top + (bottom - top - S.cell * lv.h) / 2;
  }
  GF.bus.on('resize', layout);

  function save() { S.hist.push({ st: JSON.parse(JSON.stringify(S.st)), moves: S.moves, tow: S.tow, towUsed: S.towUsed }); }
  function undo() {
    if (!S.hist.length || S.anim.length || S.done) return;
    var h = S.hist.pop(); S.st = h.st; S.moves = h.moves; S.tow = h.tow; S.towUsed = h.towUsed;
    S.cars.forEach(function (c, i) { c.px = S.st[i].x; c.py = S.st[i].y; c.out = S.st[i].gone; });
    GF.audio.play('whoosh');
  }
  function drive(i, dir) {
    if (S.done || S.anim.length) return;
    var st = S.st[i]; if (st.gone) return;
    var r = HO.probe(S.lv, S.st, i, dir);
    if (r.dist === 0 && !r.out) { honk(i); return; }
    save(); S.moves++;
    if (st.horiz) st.x += dir * r.dist; else st.y += dir * r.dist;
    if (r.out) { st.gone = true; }
    S.anim.push({ i: i, dir: dir, out: r.out });
    GF.audio.play(r.out ? 'whoosh' : 'tap');
    if (S.tut) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); }
  }
  function towCar(i) {
    if (S.done || S.st[i].gone) return;
    save(); S.moves++; S.tow--; S.towUsed = true; S.towMode = false;
    S.st[i].gone = true; S.cars[i].out = true; S.cars[i].towed = 1;
    GF.audio.play('pop'); burst(S.cars[i]);
  }
  function honk(i) { GF.audio.tone(392, 0.12, 'square', 0.12); GF.audio.tone(494, 0.12, 'square', 0.1, 0, 0.13); S.cars[i].shake = 0.3; }
  function burst(c) { var cx = S.ox + (c.px + 0.5) * S.cell, cy = S.oy + (c.py + 0.5) * S.cell; for (var k = 0; k < 14; k++) S.parts.push({ x: cx, y: cy, vx: (Math.random() - 0.5) * 500, vy: (Math.random() - 0.5) * 500, t: 0.5, c: '#ffd166' }); }
  function goalMet() { if (S.lv.mode === 'vip') return S.st[0].gone; return S.st.every(function (c) { return c.gone; }); }

  function update(dt) {
    S.t += dt;
    var speed = 16;
    S.anim = S.anim.filter(function (a) {
      var c = S.cars[a.i], st = S.st[a.i];
      var tx = st.x, ty = st.y;
      if (a.out) { /* drive past the edge */ if (st.horiz) tx = a.dir > 0 ? S.lv.w + 1 : -st.len - 1; else ty = a.dir > 0 ? S.lv.h + 1 : -st.len - 1; }
      var dx = tx - c.px, dy = ty - c.py, d = Math.sqrt(dx * dx + dy * dy), step = speed * dt;
      if (d <= step) { c.px = tx; c.py = ty; if (a.out) c.out = true; return false; }
      c.px += dx / d * step; c.py += dy / d * step; return true;
    });
    S.cars.forEach(function (c) { if (c.shake > 0) c.shake -= dt; if (c.towed) c.towed = Math.max(0, c.towed - dt * 2); });
    S.parts = S.parts.filter(function (q) { q.t -= dt; q.x += q.vx * dt; q.y += q.vy * dt; return q.t > 0; });
    if (!S.done && !S.anim.length && goalMet()) { S.done = true; GF.audio.play('win'); setTimeout(win, 500); }
  }
  function win() {
    var par = S.lv.par, st = S.moves <= par ? 3 : S.moves <= par + 3 ? 2 : 1;
    if (S.towUsed) st = Math.min(st, 2);
    GF.app.levelComplete({ stars: st, line: S.moves + ' moves (best possible ' + par + ')' + (S.towUsed ? ', tow truck used' : '') });
  }

  /* ---------- input ---------- */
  function carAt(x, y) {
    var gx = (x - S.ox) / S.cell, gy = (y - S.oy) / S.cell;
    for (var i = 0; i < S.st.length; i++) { var c = S.st[i]; if (c.gone) continue; var w = c.horiz ? c.len : 1, h = c.horiz ? 1 : c.len; if (gx >= c.x && gx < c.x + w && gy >= c.y && gy < c.y + h) return i; }
    return -1;
  }
  function pointer(type, x, y) {
    if (S.done) return;
    if (type === 'down') { S.press = carAt(x, y); S.pressX = x; S.pressY = y; }
    if (type === 'move' && S.press >= 0) { S.dragX = x; S.dragY = y; }
    if (type === 'up') {
      var i = S.press; S.press = null; S.dragX = S.dragY = null; if (i === null || i < 0) return;
      if (S.towMode) { towCar(i); return; }
      var c = S.st[i], along = c.horiz ? x - S.pressX : y - S.pressY;
      var dir;
      if (Math.abs(along) > S.cell * 0.3) dir = along > 0 ? 1 : -1;
      else {
        var mid = c.horiz ? S.ox + (c.x + c.len / 2) * S.cell : S.oy + (c.y + c.len / 2) * S.cell, pos = c.horiz ? x : y;
        dir = pos >= mid ? 1 : -1;
      }
      drive(i, dir);
    }
  }
  function key(type, k) { if (type === 'down' && (k === 'z' || k === 'Z' || k === 'Backspace' || k === 'u')) undo(); }
  function useTow() {
    if (S.done) return;
    if (S.towMode) { S.towMode = false; return; }
    if (S.tow > 0) { S.towMode = true; GF.ui.toast('Tap a car to tow it away'); return; }
    GF.portal.showRewardedAd('tow').then(function (ok) { if (ok) { S.tow++; S.towMode = true; GF.ui.toast('Tap a car to tow it away'); } else GF.ui.toast('No video right now'); });
  }

  /* ---------- drawing ---------- */
  function asphalt(g) {
    var v = GF.view; g.fillStyle = '#5c677d'; g.fillRect(0, 0, v.w, v.h);
    g.fillStyle = 'rgba(255,255,255,0.04)'; for (var i = 0; i < 120; i++) g.fillRect((i * 173) % v.w, (i * 311) % v.h, 3, 3);
  }
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#212529'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  /* top-down car centred at (cx,cy); L along its axis, W across; face +1/-1 = nose direction along axis */
  function car(g, cx, cy, L, W, col, face, horiz, truck, vip) {
    g.save(); g.translate(cx, cy); if (!horiz) g.rotate(Math.PI / 2); g.scale(face, 1);
    g.fillStyle = 'rgba(0,0,0,0.25)'; GF.ui.rrect(g, -L / 2 + 3, -W / 2 + 6, L, W, W * 0.3); g.fill();
    if (truck) {
      g.fillStyle = '#e9ecef'; GF.ui.rrect(g, -L / 2, -W / 2, L * 0.68, W, W * 0.12); g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.15)'; g.lineWidth = 2; for (var k = 1; k < 4; k++) { g.beginPath(); g.moveTo(-L / 2 + L * 0.17 * k, -W / 2 + 4); g.lineTo(-L / 2 + L * 0.17 * k, W / 2 - 4); g.stroke(); }
      g.fillStyle = col; GF.ui.rrect(g, L * 0.2, -W / 2, L * 0.3, W, W * 0.3); g.fill();
      g.fillStyle = '#bde0fe'; GF.ui.rrect(g, L * 0.36, -W * 0.36, L * 0.08, W * 0.72, 4); g.fill();
    } else {
      g.fillStyle = col; GF.ui.rrect(g, -L / 2, -W / 2, L, W, W * 0.32); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.18)'; GF.ui.rrect(g, -L / 2 + 6, -W / 2 + 5, L - 12, W * 0.25, W * 0.12); g.fill();
      g.fillStyle = 'rgba(0,0,0,0.22)'; GF.ui.rrect(g, -L * 0.18, -W * 0.34, L * 0.36, W * 0.68, W * 0.15); g.fill();
      g.fillStyle = '#bde0fe'; GF.ui.rrect(g, L * 0.2, -W * 0.34, L * 0.1, W * 0.68, 5); g.fill();
      g.fillStyle = '#90caf9'; GF.ui.rrect(g, -L * 0.3, -W * 0.3, L * 0.07, W * 0.6, 4); g.fill();
    }
    g.fillStyle = '#fff3b0'; g.beginPath(); g.arc(L / 2 - 6, -W * 0.3, W * 0.1, 0, 7); g.arc(L / 2 - 6, W * 0.3, W * 0.1, 0, 7); g.fill();
    g.fillStyle = '#d00000'; g.fillRect(-L / 2 + 1, -W * 0.38, 5, W * 0.18); g.fillRect(-L / 2 + 1, W * 0.2, 5, W * 0.18);
    if (vip) { g.scale(face, 1); GF.ui.star(g, 0, 0, W * 0.28, '#fff'); }
    g.restore();
  }
  function draw(g, t) {
    var v = GF.view, p = v.play, lv = S.lv; asphalt(g); if (!lv) return;
    /* the lot */
    var bw = S.cell * lv.w, bh = S.cell * lv.h;
    g.fillStyle = paint().lot; GF.ui.rrect(g, S.ox - 10, S.oy - 10, bw + 20, bh + 20, 16); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 3;
    for (var x = 1; x < lv.w; x++) { g.beginPath(); g.moveTo(S.ox + x * S.cell, S.oy + 6); g.lineTo(S.ox + x * S.cell, S.oy + bh - 6); g.stroke(); }
    g.setLineDash([12, 12]); g.strokeStyle = paint().line; g.lineWidth = 4; g.strokeRect(S.ox - 10, S.oy - 10, bw + 20, bh + 20); g.setLineDash([]);
    lv.cones.forEach(function (c) { var cx = S.ox + (c[0] + 0.5) * S.cell, cy = S.oy + (c[1] + 0.5) * S.cell, s = S.cell * 0.32;
      g.fillStyle = '#f77f00'; g.beginPath(); g.moveTo(cx, cy - s); g.lineTo(cx + s * 0.8, cy + s * 0.8); g.lineTo(cx - s * 0.8, cy + s * 0.8); g.closePath(); g.fill();
      g.fillStyle = '#fff'; g.fillRect(cx - s * 0.45, cy, s * 0.9, s * 0.25); });
    /* path preview while pressing */
    if (S.press !== null && S.press >= 0 && !S.towMode) {
      var c0 = S.st[S.press], px = S.dragX != null ? S.dragX : S.pressX, py = S.dragY != null ? S.dragY : S.pressY;
      var mid = c0.horiz ? S.ox + (c0.x + c0.len / 2) * S.cell : S.oy + (c0.y + c0.len / 2) * S.cell, along = c0.horiz ? px : py;
      var dir = Math.abs((c0.horiz ? px - S.pressX : py - S.pressY)) > S.cell * 0.3 ? ((c0.horiz ? px - S.pressX : py - S.pressY) > 0 ? 1 : -1) : (along >= mid ? 1 : -1);
      var pr = HO.probe(lv, S.st, S.press, dir), tip = dir > 0 ? (c0.horiz ? c0.x + c0.len : c0.y + c0.len) : (c0.horiz ? c0.x - 1 : c0.y - 1);
      g.fillStyle = pr.out ? 'rgba(144,190,109,0.8)' : 'rgba(255,209,102,0.8)';
      for (var k = 0; k < pr.dist; k++) { var q = tip + dir * k, qx = c0.horiz ? q : c0.x, qy = c0.horiz ? c0.y : q; g.beginPath(); g.arc(S.ox + (qx + 0.5) * S.cell, S.oy + (qy + 0.5) * S.cell, S.cell * 0.1, 0, 7); g.fill(); }
    }
    /* cars */
    g.save(); g.beginPath(); g.rect(S.ox - 10 - S.cell * 3, S.oy - 10 - S.cell * 3, bw + 20 + S.cell * 6, bh + 20 + S.cell * 6); g.clip();
    S.cars.forEach(function (c, i) {
      if (c.out && !c.towed) return;
      var st = S.st[i], len = st.len, L = len * S.cell - 12, W = S.cell - 14;
      var cx = S.ox + (c.px + (st.horiz ? len / 2 : 0.5)) * S.cell + (c.shake > 0 ? Math.sin(c.shake * 70) * 4 : 0), cy = S.oy + (c.py + (st.horiz ? 0.5 : len / 2)) * S.cell;
      g.save(); if (c.towed) { g.globalAlpha = c.towed; g.translate(cx, cy); g.scale(c.towed, c.towed); g.translate(-cx, -cy - (1 - c.towed) * 80); }
      car(g, cx, cy, L, W, c.color, c.face, st.horiz, len === 3, c.vip);
      if (S.towMode && !st.gone) { g.strokeStyle = 'rgba(255,255,255,' + (0.5 + 0.4 * Math.sin(t * 8)) + ')'; g.lineWidth = 4; GF.ui.rrect(g, cx - (st.horiz ? L : W) / 2 - 4, cy - (st.horiz ? W : L) / 2 - 4, (st.horiz ? L : W) + 8, (st.horiz ? W : L) + 8, 12); g.stroke(); }
      g.restore();
    });
    g.restore();
    S.parts.forEach(function (q) { GF.ui.star(g, q.x, q.y, 8, q.c); });
    /* HUD */
    var top = p.y + 22 + v.safe.top;
    GF.ui.text(g, 'Level ' + GF.app.level, p.x + 30 + v.safe.left, top + 36, 42, '#fff', 'left', '900');
    GF.ui.text(g, (lv.mode === 'vip' ? 'Get the gold car out!  ' : '') + 'Moves ' + S.moves + ' / ' + lv.par, p.x + 30 + v.safe.left, top + 86, 28, '#ffd166', 'left', '700');
    var by = p.y + p.h - 115 - v.safe.bottom, bwid = S.wide ? 190 : 200;
    if (S.wide) {
      GF.ui.button(g, 'undo', p.x + 30, by - 110, bwid, 86, 'Undo', undo, { icon: 'back', color: '#e9ecef', size: 32, disabled: !S.hist.length });
      GF.ui.button(g, 'tow', p.x + 30, by, bwid, 86, S.tow > 0 ? 'Tow (' + S.tow + ')' : 'Tow', useTow, { icon: S.tow > 0 ? null : 'video', color: S.towMode ? '#ffd166' : '#ffffff', size: 32 });
    } else {
      GF.ui.button(g, 'undo', p.x + p.w / 2 - bwid - 12, by, bwid, 86, 'Undo', undo, { icon: 'back', color: '#e9ecef', size: 32, disabled: !S.hist.length });
      GF.ui.button(g, 'tow', p.x + p.w / 2 + 12, by, bwid, 86, S.tow > 0 ? 'Tow (' + S.tow + ')' : 'Tow', useTow, { icon: S.tow > 0 ? null : 'video', color: S.towMode ? '#ffd166' : '#ffffff', size: 32 });
    }
    if (S.tut) tutorial(g, t);
  }
  function tutorial(g, t) {
    var v = GF.view, p = v.play, i = -1;
    for (var k = 0; k < S.st.length; k++) if (!S.st[k].gone && (HO.probe(S.lv, S.st, k, -1).out || HO.probe(S.lv, S.st, k, 1).out)) { i = k; break; }
    if (i < 0) return;
    var c = S.st[i], dir = HO.probe(S.lv, S.st, i, 1).out ? 1 : -1;
    var ex = c.horiz ? (dir > 0 ? c.x + c.len - 0.5 : c.x + 0.5) : c.x + 0.5, ey = c.horiz ? c.y + 0.5 : (dir > 0 ? c.y + c.len - 0.5 : c.y + 0.5);
    var msg = 'Tap the front or back of a car to drive that way';
    var bw = S.wide ? Math.min(420, S.ox - p.x - 40) : p.w - 60, bx = S.wide ? p.x + 20 : p.x + 30, by = S.wide ? p.y + 170 : S.oy - 120;
    var bh = S.wide ? 170 : 90; GF.ui.panel(g, bx, by, bw, bh, 'rgba(33,37,41,0.9)'); if (S.wide) GF.ui.wrapText(g, msg, bx + bw / 2, by + bh / 2, 32, bw - 36, '#fff', '800', 4); else GF.ui.fitText(g, msg, bx + bw / 2, by + 45, 30, bw - 40, '#fff');
    GF.ui.hand(g, S.ox + ex * S.cell, S.oy + ey * S.cell, t, (t % 1.2) > 0.9);
  }
  function cover(g, w, h, o) {
    var lv = { w: 5, h: 4, cars: [], cones: [[3, 3]], par: 0, mode: 'clear' }; S.lv = lv;
    var m = Math.min(w, h), ti = o && o.title; S.cell = Math.min(w / 6.4, h / (ti ? 6.2 : 5.2)); S.ox = (w - S.cell * 5) / 2; S.oy = (h - S.cell * 4) / 2 + (ti ? S.cell * 0.55 : 0);
    g.fillStyle = '#5c677d'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#343a40'; GF.ui.rrect(g, S.ox - 10, S.oy - 10, S.cell * 5 + 20, S.cell * 4 + 20, 16); g.fill();
    g.setLineDash([12, 12]); g.strokeStyle = '#ffd166'; g.lineWidth = 5; g.strokeRect(S.ox - 10, S.oy - 10, S.cell * 5 + 20, S.cell * 4 + 20); g.setLineDash([]);
    var C = function (x, y, len, horiz, col, face, vip) { var L = len * S.cell - 12, W = S.cell - 14; car(g, S.ox + (x + (horiz ? len / 2 : 0.5)) * S.cell, S.oy + (y + (horiz ? 0.5 : len / 2)) * S.cell, L, W, col, face, horiz, len === 3, vip); };
    C(0, 0, 2, true, COLORS[1], 1); C(2, 0, 1 + 1, false, COLORS[3], -1); C(3, 1, 2, true, COLORS[0], 1); C(0, 2, 3, true, COLORS[4], 1, false); C(4, 2, 2, false, COLORS[2], 1);
    C(5.3, 1, 2, true, '#ffd166', 1, true);
    g.fillStyle = 'rgba(255,255,255,0.6)'; for (var k = 0; k < 3; k++) g.fillRect(S.ox + 5 * S.cell + 6, S.oy + 1.5 * S.cell - 3 + (k - 1) * 16, -40 - k * 12, 5);
    if (ti) outlined(g, 'HONK OUT', w / 2, S.oy - 10 - S.cell * 0.55, Math.min(S.cell * 0.85, w * 0.13), '#ffd166');
  }
})();
