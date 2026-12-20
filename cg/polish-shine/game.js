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

/* --- game: 10_objects.js --- */
/* Polish & Shine: objects drawn in code (no image files). Each recipe draws into a 512x512 box. */
var PS = window.PS = {};
PS.LEVELS = 30;
PS.NAMES = ['Teacup', 'Teapot', 'Flower vase', 'Rain boot', 'Toy car', 'Trophy', 'Desk lamp', 'Robot toy', 'Guitar', 'Fishbowl'];
PS.PALETTES = [['#e76f51', '#f4a261', '#ffe8d6'], ['#2a9d8f', '#8ecae6', '#e9f5db'], ['#8338ec', '#c77dff', '#f1e8ff'], ['#ffb703', '#fb8500', '#fff3c4'], ['#3a86ff', '#90e0ef', '#e7f5ff']];
PS.draw = function (g, kind, pal) {
  var a = pal[0], b = pal[1], c = pal[2];
  function rr(x, y, w, h, r) { GF.ui.rrect(g, x, y, w, h, r); }
  g.lineJoin = 'round'; g.lineCap = 'round';
  switch (kind) {
    case 0: g.fillStyle = a; rr(120, 170, 240, 230, 60); g.fill(); g.strokeStyle = a; g.lineWidth = 34; g.beginPath(); g.arc(380, 280, 60, -1.2, 1.2); g.stroke();
      g.fillStyle = c; g.beginPath(); g.ellipse(240, 175, 120, 30, 0, 0, 7); g.fill(); g.fillStyle = b; g.beginPath(); g.ellipse(250, 430, 170, 34, 0, 0, 7); g.fill(); break;
    case 1: g.fillStyle = a; g.beginPath(); g.ellipse(256, 300, 160, 130, 0, 0, 7); g.fill(); g.fillStyle = b; rr(200, 140, 112, 50, 20); g.fill(); g.beginPath(); g.arc(256, 128, 22, 0, 7); g.fill();
      g.strokeStyle = a; g.lineWidth = 30; g.beginPath(); g.moveTo(100, 270); g.quadraticCurveTo(40, 200, 60, 160); g.stroke(); g.beginPath(); g.arc(420, 300, 60, -1.3, 1.3); g.stroke(); g.fillStyle = c; rr(160, 280, 190, 40, 20); g.fill(); break;
    case 2: g.fillStyle = a; g.beginPath(); g.moveTo(200, 90); g.lineTo(312, 90); g.quadraticCurveTo(300, 160, 360, 230); g.quadraticCurveTo(420, 330, 340, 440); g.lineTo(172, 440); g.quadraticCurveTo(92, 330, 152, 230); g.quadraticCurveTo(212, 160, 200, 90); g.fill();
      g.fillStyle = c; rr(170, 280, 172, 30, 15); g.fill(); g.fillStyle = b; rr(185, 80, 142, 30, 15); g.fill(); break;
    case 3: g.fillStyle = a; g.beginPath(); g.moveTo(150, 80); g.lineTo(300, 80); g.lineTo(310, 330); g.quadraticCurveTo(440, 330, 450, 420); g.lineTo(140, 420); g.closePath(); g.fill(); g.fillStyle = b; rr(130, 410, 330, 40, 18); g.fill(); g.fillStyle = c; rr(150, 120, 150, 30, 12); g.fill(); break;
    case 4: g.fillStyle = a; g.beginPath(); g.moveTo(70, 330); g.lineTo(90, 250); g.lineTo(170, 240); g.lineTo(220, 160); g.lineTo(350, 160); g.lineTo(400, 240); g.lineTo(450, 250); g.lineTo(450, 330); g.closePath(); g.fill();
      g.fillStyle = c; g.beginPath(); g.moveTo(235, 180); g.lineTo(285, 180); g.lineTo(285, 235); g.lineTo(200, 235); g.closePath(); g.fill(); g.beginPath(); g.moveTo(300, 180); g.lineTo(340, 180); g.lineTo(375, 235); g.lineTo(300, 235); g.closePath(); g.fill();
      g.fillStyle = '#343a40'; g.beginPath(); g.arc(160, 340, 50, 0, 7); g.arc(370, 340, 50, 0, 7); g.fill(); g.fillStyle = b; g.beginPath(); g.arc(160, 340, 22, 0, 7); g.arc(370, 340, 22, 0, 7); g.fill(); break;
    case 5: g.fillStyle = '#ffd166'; g.beginPath(); g.moveTo(150, 90); g.lineTo(362, 90); g.quadraticCurveTo(360, 260, 256, 290); g.quadraticCurveTo(152, 260, 150, 90); g.fill();
      g.strokeStyle = '#ffd166'; g.lineWidth = 26; g.beginPath(); g.arc(150, 160, 50, 1.4, 4.6); g.stroke(); g.beginPath(); g.arc(362, 160, 50, -1.4, 1.6); g.stroke();
      g.fillStyle = '#e9c46a'; rr(230, 280, 52, 70, 10); g.fill(); g.fillStyle = a; rr(170, 345, 172, 80, 14); g.fill(); g.fillStyle = c; rr(200, 370, 112, 26, 8); g.fill(); break;
    case 6: g.fillStyle = b; rr(160, 410, 200, 40, 16); g.fill(); g.strokeStyle = a; g.lineWidth = 28; g.beginPath(); g.moveTo(260, 410); g.lineTo(200, 270); g.lineTo(300, 160); g.stroke();
      g.fillStyle = a; g.beginPath(); g.moveTo(260, 110); g.lineTo(410, 140); g.lineTo(380, 250); g.closePath(); g.fill(); g.fillStyle = c; g.beginPath(); g.arc(380, 250, 30, 0, 7); g.fill(); break;
    case 7: g.fillStyle = b; rr(180, 90, 152, 120, 24); g.fill(); g.fillStyle = a; rr(150, 220, 212, 170, 30); g.fill(); g.fillStyle = c; g.beginPath(); g.arc(225, 150, 20, 0, 7); g.arc(287, 150, 20, 0, 7); g.fill();
      g.fillStyle = b; rr(110, 240, 40, 120, 18); g.fill(); rr(362, 240, 40, 120, 18); g.fill(); rr(180, 390, 50, 70, 14); g.fill(); rr(282, 390, 50, 70, 14); g.fill(); g.fillStyle = c; rr(200, 260, 112, 60, 14); g.fill(); break;
    case 8: g.fillStyle = a; g.beginPath(); g.ellipse(220, 340, 120, 110, 0, 0, 7); g.ellipse(290, 250, 90, 85, 0, 0, 7); g.fill(); g.fillStyle = '#3d2412'; g.beginPath(); g.arc(250, 300, 36, 0, 7); g.fill();
      g.fillStyle = b; g.save(); g.translate(330, 200); g.rotate(-0.8); rr(-14, -190, 28, 200, 10); g.fill(); rr(-24, -230, 48, 50, 10); g.fill(); g.restore(); break;
    case 9: g.fillStyle = 'rgba(144,224,239,0.9)'; g.beginPath(); g.arc(256, 280, 170, 0, 7); g.fill(); g.fillStyle = b; rr(160, 100, 192, 40, 18); g.fill();
      g.fillStyle = a; g.beginPath(); g.ellipse(240, 290, 60, 36, 0, 0, 7); g.fill(); g.beginPath(); g.moveTo(290, 290); g.lineTo(340, 260); g.lineTo(340, 320); g.closePath(); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(215, 280, 10, 0, 7); g.fill(); break;
  }
};
PS.level = function (n) { var k = (n - 1) % 10, tier = Math.floor((n - 1) / 10); return { kind: k, pal: PS.PALETTES[(n * 3 + tier) % PS.PALETTES.length], tier: tier, name: PS.NAMES[k] }; };

/* --- game: 20_game.js --- */
/* Polish & Shine: scrubbing, progress and drawing. Grime lives on an offscreen 512x512 canvas;
   scrubbing erases it with soft dabs, and a coarse grid tracks how clean the object is. */
(function () {
  var N = 512, G = 32; /* grid cells for progress */
  var TOOLS = [{ name: 'Sponge', r: 46, k: 0.035 }, { name: 'Brush', r: 30, k: 0.075 }, { name: 'Washer', r: 70, k: 0.12, ad: true }];
  var S = { lv: null, grime: null, gg: null, obj: null, dirt: [], mask: [], total: 1, clean: 0, tool: 0, washer: 0, last: null, done: false, sc: 1, ox: 0, oy: 0, t: 0, spark: [], tut: 0, scrubT: 0 };
  var game = {
    id: 'polish_shine', title: 'Polish & Shine', unit: 720, aspect: [0.5, 1.9], levelCount: PS.LEVELS, endless: false,
    theme: { bg: '#cdeffd', bg2: '#a2d2ff', text: '#1d3557', panel: '#457b9d', button: '#ffd166', buttonText: '#1d3557', button2: '#bde0fe', accent: '#ffd166', offer: '#b8e986' },
    music: { bpm: 76, waves: ['sine', 'sine'], vols: [0.07, 0.05],
      steps: [[72, 48], [0, 0], [76, 0], [0, 0], [79, 52], [0, 0], [76, 0], [0, 0], [74, 50], [0, 0], [77, 0], [0, 0], [81, 53], [0, 0], [77, 0], [0, 0]] },
    init: function () {},
    startLevel: function (n) { setup(PS.level(n)); S.tut = n === 1 && !GF.save.get().tutorialDone ? 1 : 0; },
    update: update, draw: draw, pointer: pointer, key: function () {},
    drawBackground: function (g) { room(g); },
    drawTitle: function (g, t, x, y) { outlined(g, 'Polish', x, y - 50, 96, '#fff'); outlined(g, '& Shine', x, y + 44, 96, '#ffd166'); for (var i = 0; i < 6; i++) sparkle(g, x - 180 + i * 72, y + 140 + Math.sin(t * 3 + i) * 10, 14 + Math.sin(t * 4 + i) * 4); },
    menuExtra: function (g, bx, y, bw) {
      var d = GF.save.get(), n = 0; for (var k in d.levels) n++;
      GF.ui.button(g, 'shelf', bx, y, bw, 90, 'Shelf: ' + n + ' / ' + PS.LEVELS, function () { GF.ui.toast(n ? 'Your shelf has ' + n + ' shiny things' : 'Clean something to start your shelf'); }, { color: '#e9ecef', size: 34, sub: n < PS.LEVELS ? 'Next: ' + PS.level(n + 1).name : 'Shelf complete!' });
      return y + 115;
    },
    drawCover: cover
  };
  GF.game = game;
  window.__PSState = function () { return S; };

  function setup(lv) {
    S.lv = lv; S.done = false; S.spark = []; S.last = null; S.tool = 0; S.washer = 0;
    S.obj = document.createElement('canvas'); S.obj.width = N; S.obj.height = N; var og = S.obj.getContext('2d'); PS.draw(og, lv.kind, lv.pal);
    S.grime = document.createElement('canvas'); S.grime.width = N; S.grime.height = N; S.gg = S.grime.getContext('2d');
    var R = GF.rng(100 + GF.app.level * 7), gg = S.gg, cols = lv.tier === 0 ? ['#7f5539', '#9c6644', '#6f4e37'] : lv.tier === 1 ? ['#6b705c', '#7f5539', '#a5a58d'] : ['#bc6c25', '#8d5524', '#6b4226'];
    gg.fillStyle = cols[0]; gg.globalAlpha = 0.85; gg.fillRect(0, 0, N, N);
    for (var i = 0; i < 260; i++) { gg.globalAlpha = 0.5 + R() * 0.5; gg.fillStyle = cols[R.int(3)]; gg.beginPath(); gg.arc(R() * N, R() * N, 8 + R() * 40, 0, 7); gg.fill(); }
    gg.globalAlpha = 1; gg.globalCompositeOperation = 'destination-in'; gg.drawImage(S.obj, 0, 0); gg.globalCompositeOperation = 'source-over';
    /* progress grid: which cells belong to the object */
    var data = og.getImageData(0, 0, N, N).data, cs = N / G; S.mask = []; S.dirt = []; S.total = 0;
    for (var gy = 0; gy < G; gy++) for (var gx = 0; gx < G; gx++) { var px = Math.floor((gx + 0.5) * cs), py = Math.floor((gy + 0.5) * cs), on = data[(py * N + px) * 4 + 3] > 100; S.mask.push(on); S.dirt.push(on ? 1 : 0); if (on) S.total++; }
    S.clean = 0; S.tough = 1 + lv.tier * 0.6;
    layout();
  }
  function layout() {
    var v = GF.view, p = v.play; S.wide = v.w > v.h * 1.15;
    var size = S.wide ? Math.min(p.h - 80, p.w - 560) : Math.min(p.w - 40, p.h - 420);
    S.sc = size / N; S.ox = p.x + (p.w - size) / 2; S.oy = S.wide ? p.y + (p.h - size) / 2 : p.y + 180 + v.safe.top + (p.h - 420 - size) / 2;
  }
  GF.bus.on('resize', layout);
  function dab(lx, ly) {
    var tl = TOOLS[S.washer > 0 ? 2 : S.tool], r = tl.r, k = tl.k / S.tough, gg = S.gg;
    gg.globalCompositeOperation = 'destination-out';
    var grd = gg.createRadialGradient(lx, ly, 0, lx, ly, r); grd.addColorStop(0, 'rgba(0,0,0,' + k + ')'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    gg.fillStyle = grd; gg.beginPath(); gg.arc(lx, ly, r, 0, 7); gg.fill(); gg.globalCompositeOperation = 'source-over';
    var cs = N / G, before = S.clean;
    for (var gy = Math.max(0, Math.floor((ly - r) / cs)); gy <= Math.min(G - 1, Math.floor((ly + r) / cs)); gy++)
      for (var gx = Math.max(0, Math.floor((lx - r) / cs)); gx <= Math.min(G - 1, Math.floor((lx + r) / cs)); gx++) {
        var i = gy * G + gx; if (!S.mask[i] || S.dirt[i] <= 0.06) continue;
        var dx = (gx + 0.5) * cs - lx, dy = (gy + 0.5) * cs - ly, d = Math.sqrt(dx * dx + dy * dy); if (d > r) continue;
        S.dirt[i] *= 1 - k * (1 - d / r) * 1.6; if (S.dirt[i] <= 0.06) { S.dirt[i] = 0; S.clean++; }
      }
    if (S.clean > before && Math.random() < 0.3) S.spark.push({ x: lx, y: ly, t: 0.6 });
    S.scrubT = 0.12;
  }
  function pointer(type, x, y) {
    if (S.done) return;
    var lx = (x - S.ox) / S.sc, ly = (y - S.oy) / S.sc;
    if (type === 'down') { S.last = { x: lx, y: ly }; dab(lx, ly); if (S.tut) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); } }
    else if (type === 'move' && S.last) {
      var dx = lx - S.last.x, dy = ly - S.last.y, d = Math.sqrt(dx * dx + dy * dy), steps = Math.ceil(d / 10);
      for (var i = 1; i <= steps; i++) dab(S.last.x + dx * i / steps, S.last.y + dy * i / steps);
      S.last = { x: lx, y: ly };
    } else if (type === 'up') S.last = null;
  }
  function pct() { return S.total ? S.clean / S.total : 1; }
  function update(dt) {
    S.t += dt; if (S.washer > 0) S.washer -= dt;
    if (S.scrubT > 0) { S.scrubT -= dt; if (Math.random() < 0.25) GF.audio.noise(0.05, 0.03, 2500); }
    S.spark = S.spark.filter(function (q) { q.t -= dt; return q.t > 0; });
    if (!S.done && pct() >= 0.97) {
      S.done = true; S.gg.clearRect(0, 0, N, N); GF.audio.play('win');
      for (var i = 0; i < 14; i++) S.spark.push({ x: 80 + Math.random() * 350, y: 80 + Math.random() * 350, t: 1.5 + Math.random() });
      setTimeout(function () { GF.app.levelComplete({ stars: 3, title: S.lv.name + ' is shiny!', line: 'Added to your shelf.' }); }, 1400);
    }
  }
  function useWasher() {
    if (S.done || S.washer > 0) return;
    GF.portal.showRewardedAd('washer').then(function (ok) { if (ok) { S.washer = 12; GF.ui.toast('Power washer for 12 seconds!'); } else GF.ui.toast('No video right now'); });
  }

  /* ---------- drawing ---------- */
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#1d3557'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  function room(g) { var v = GF.view, gr = g.createLinearGradient(0, 0, 0, v.h); gr.addColorStop(0, '#cdeffd'); gr.addColorStop(1, '#a2d2ff'); g.fillStyle = gr; g.fillRect(0, 0, v.w, v.h); g.fillStyle = 'rgba(255,255,255,0.25)'; for (var i = 0; i < v.w; i += 60) g.fillRect(i, 0, 26, v.h); }
  function sparkle(g, x, y, s) { g.save(); g.translate(x, y); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(0, -s); g.quadraticCurveTo(s * 0.15, -s * 0.15, s, 0); g.quadraticCurveTo(s * 0.15, s * 0.15, 0, s); g.quadraticCurveTo(-s * 0.15, s * 0.15, -s, 0); g.quadraticCurveTo(-s * 0.15, -s * 0.15, 0, -s); g.fill(); g.restore(); }
  function draw(g, t) {
    var v = GF.view, p = v.play; room(g); if (!S.lv) return;
    var size = N * S.sc;
    g.fillStyle = 'rgba(255,255,255,0.55)'; GF.ui.rrect(g, S.ox - 20, S.oy - 20, size + 40, size + 40, 40); g.fill();
    g.drawImage(S.obj, S.ox, S.oy, size, size);
    if (S.done) { g.save(); g.globalAlpha = 0.25 + 0.15 * Math.sin(t * 6); g.drawImage(S.obj, S.ox - 4, S.oy - 4, size + 8, size + 8); g.restore(); }
    g.drawImage(S.grime, S.ox, S.oy, size, size);
    S.spark.forEach(function (q) { sparkle(g, S.ox + q.x * S.sc, S.oy + q.y * S.sc, 18 * Math.min(1, q.t * 2)); });
    /* tool cursor */
    if (S.last) { var tl = TOOLS[S.washer > 0 ? 2 : S.tool]; g.strokeStyle = 'rgba(29,53,87,0.5)'; g.lineWidth = 3; g.beginPath(); g.arc(S.ox + S.last.x * S.sc, S.oy + S.last.y * S.sc, tl.r * S.sc, 0, 7); g.stroke(); }
    /* HUD */
    var top = p.y + 22 + v.safe.top;
    GF.ui.text(g, S.lv.name, p.x + 30 + v.safe.left, top + 36, 40, '#1d3557', 'left', '900');
    var bw = Math.min(360, p.w * 0.5), bx = p.x + 30 + v.safe.left, by = top + 76;
    g.fillStyle = 'rgba(29,53,87,0.2)'; GF.ui.rrect(g, bx, by, bw, 22, 11); g.fill(); g.fillStyle = '#2a9d8f'; GF.ui.rrect(g, bx, by, Math.max(22, bw * pct()), 22, 11); g.fill();
    GF.ui.text(g, Math.floor(pct() * 100) + '% clean', bx + bw + 14, by + 11, 26, '#1d3557', 'left', '800');
    /* tools */
    var ty = S.wide ? p.y + p.h / 2 - 160 : p.y + p.h - 120 - v.safe.bottom, tx = S.wide ? p.x + 40 : p.x + p.w / 2 - 330;
    for (var i = 0; i < 3; i++) {
      (function (i) {
        var x = S.wide ? tx : tx + i * 225, y = S.wide ? ty + i * 115 : ty, active = (i === 2 ? S.washer > 0 : S.tool === i && !(S.washer > 0));
        GF.ui.button(g, 'tool' + i, x, y, 210, 92, TOOLS[i].name, function () { if (i === 2) useWasher(); else S.tool = i; },
          { color: active ? '#ffd166' : '#ffffff', size: 30, icon: i === 2 && !(S.washer > 0) ? 'video' : null, sub: i === 2 && S.washer > 0 ? Math.ceil(S.washer) + ' s' : '' });
      })(i);
    }
    if (S.tut) { var tpy = S.oy + size + 30 > ty - 90 ? S.oy - 100 : S.oy + size + 30; if (tpy < p.y + 100 + v.safe.top) tpy = S.oy + size - 100; GF.ui.panel(g, p.x + p.w / 2 - 230, tpy, 460, 80, 'rgba(69,123,157,0.92)'); GF.ui.fitText(g, 'Drag to scrub off the mud', p.x + p.w / 2, tpy + 40, 32, 420, '#fff'); var k = (t % 2) / 2; GF.ui.hand(g, S.ox + size * (0.3 + 0.4 * k), S.oy + size * (0.5 + 0.1 * Math.sin(k * 12)), t, true); }
  }
  function cover(g, w, h, o) {
    var v = GF.view; v.play = { x: 0, y: 0, w: w, h: h }; v.w = w; v.h = h; room(g);
    var ti = o && o.title, m = Math.min(w, h), size = m * (ti ? 0.7 : 0.85), ox = (w - size) / 2, oy = (h - size) / 2 + (ti ? m * 0.08 : 0);
    var oc = document.createElement('canvas'); oc.width = N; oc.height = N; PS.draw(oc.getContext('2d'), 1, PS.PALETTES[0]);
    g.fillStyle = 'rgba(255,255,255,0.55)'; GF.ui.rrect(g, ox - 20, oy - 20, size + 40, size + 40, 40); g.fill();
    g.drawImage(oc, ox, oy, size, size);
    /* left half still muddy */
    var mc = document.createElement('canvas'); mc.width = N; mc.height = N; var mg = mc.getContext('2d'), R = GF.rng(5);
    mg.fillStyle = '#7f5539'; mg.globalAlpha = 0.85; mg.fillRect(0, 0, N, N); for (var i = 0; i < 200; i++) { mg.globalAlpha = 0.6; mg.fillStyle = ['#9c6644', '#6f4e37'][i % 2]; mg.beginPath(); mg.arc(R() * N, R() * N, 10 + R() * 30, 0, 7); mg.fill(); }
    mg.globalAlpha = 1; mg.globalCompositeOperation = 'destination-in'; mg.drawImage(oc, 0, 0); mg.globalCompositeOperation = 'destination-out';
    var grd = mg.createLinearGradient(220, 0, 300, 0); grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(0,0,0,1)'); mg.fillStyle = grd; mg.fillRect(0, 0, N, N);
    g.drawImage(mc, ox, oy, size, size);
    for (var k = 0; k < 6; k++) sparkle(g, ox + size * (0.6 + (k % 3) * 0.12), oy + size * (0.25 + Math.floor(k / 3) * 0.35), m * 0.03);
    if (ti) outlined(g, 'Polish & Shine', w / 2, h * 0.1, m * 0.13 * (w > h * 1.3 ? 1 : 0.85), '#ffd166');
  }
})();
