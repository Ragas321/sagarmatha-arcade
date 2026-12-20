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

/* --- game: 10_idle.js --- */
/* Snowball Fort Idle: numbers and rules (no drawing). */
var SF = window.SF = {};
SF.SLOTS = 8; SF.FIELD_H = 1000; SF.FIELD_W = 600; SF.WALL_Y = 860;
SF.throwerDmg = function (lvl) { return Math.round(4 * Math.pow(2.25, lvl - 1)); };
SF.throwerRate = function (lvl, spdUp) { return (1.0 + lvl * 0.05) * (1 + spdUp * 0.08); };      /* shots per second */
SF.buyCost = function (bought) { return Math.round(10 * Math.pow(1.17, bought)); };
SF.enemyHp = function (wave, boss) { return Math.round((8 + wave * 6) * Math.pow(1.115, wave) * (boss ? 8 : 1)); };
SF.enemyCoins = function (wave, boss) { return Math.max(1, Math.round((1 + wave * 0.6) * Math.pow(1.095, wave) * (boss ? 12 : 1))); };
SF.waveSize = function (wave) { return wave % 10 === 0 ? 1 : 6 + Math.floor(wave / 3); };
SF.UPGRADES = [
  { id: 'wall', name: 'Thicker walls', base: 40, grow: 1.6, desc: function (n) { return 'Wall ' + SF.wallMax(n); } },
  { id: 'coin', name: 'Coin bonus', base: 60, grow: 1.75, desc: function (n) { return '+' + (n * 15) + '% coins'; } },
  { id: 'spd', name: 'Quick hands', base: 80, grow: 1.8, desc: function (n) { return '+' + (n * 8) + '% throw speed'; } }
];
SF.wallMax = function (n) { return 10 + n * 6; };
SF.upCost = function (u, n) { return Math.round(u.base * Math.pow(u.grow, n)); };
/* coins per second estimate for offline earnings: what the current team earns on the current wave */
SF.rate = function (d) {
  var dps = 0; d.slots.forEach(function (l) { if (l) dps += SF.throwerDmg(l) * SF.throwerRate(l, d.up.spd || 0); });
  var hp = SF.enemyHp(d.wave, false), kills = dps / hp;
  return Math.min(kills, 2.5) * SF.enemyCoins(d.wave, false) * (1 + (d.up.coin || 0) * 0.15);
};
SF.fmt = function (n) { if (n < 1000) return '' + Math.floor(n); var u = ['K', 'M', 'B', 'T', 'aa', 'ab']; var i = -1; while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; } return n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) + u[i]; };

/* --- game: 20_game.js --- */
/* Snowball Fort Idle: game flow and drawing. Progress is saved in GF.save().fort. */
(function () {
  var S = { en: [], balls: [], parts: [], spawnT: 0, toSpawn: 0, wall: 10, cool: [], t: 0, sc: 1, ox: 0, oy: 0, drag: null, offline: null, boost: 0, pops: [], bossPanel: false, tut: 0 };
  function D() { var d = GF.save.get(); if (!d.fort) d.fort = { wave: 1, coins: 15, slots: [1, 0, 0, 0, 0, 0, 0, 0], bought: 1, up: {}, last: Date.now(), best: 1 }; return d.fort; }
  var game = {
    id: 'snowball_fort', title: 'Snowball Fort Idle', unit: 720, aspect: [0.5, 1.9], levelCount: 0, endless: true, endlessLabel: 'Defend the fort',
    theme: { bg: '#dff3ff', bg2: '#b8e0ff', text: '#1d3557', panel: '#457b9d', button: '#ffd166', buttonText: '#1d3557', button2: '#bde0fe', button3: '#ffd166', accent: '#e63946', offer: '#b8e986', disabled: '#a9bccf' },
    music: { bpm: 110, waves: ['triangle', 'sine'], vols: [0.06, 0.05],
      steps: [[76, 52], [76, 0], [76, 0], [0, 0], [76, 55], [76, 0], [76, 0], [0, 0], [76, 52], [79, 0], [72, 0], [74, 0], [76, 48], [0, 0], [0, 0], [0, 0]] },
    init: function () { var f = D(); var away = Math.max(0, Math.min(8 * 3600, (Date.now() - (f.last || Date.now())) / 1000)); if (away > 60) S.offline = { secs: away, coins: SF.rate(f) * away * 0.5 }; },
    startEndless: function () { var f = D(); startWave(); S.wall = SF.wallMax(f.up.wall || 0); GF.portal.allowMidgame = f.wave > 5; S.tut = f.wave === 1 && !GF.save.get().tutorialDone ? 1 : 0; },
    update: update, draw: draw, pointer: pointer, key: function () {},
    drawBackground: function (g) { field(g); },
    drawTitle: function (g, t, x, y) { outlined(g, 'Snowball', x, y - 60, 84, '#fff'); outlined(g, 'Fort Idle', x, y + 26, 84, '#ffd166'); snowman(g, x - 90, y + 150, 34, t); thrower(g, x + 90, y + 160, 36, 3, t); },
    menuExtra: function (g, bx, y, bw) { var f = D(); GF.ui.text(g, 'Wave ' + f.wave + '   Coins ' + SF.fmt(f.coins), bx + bw / 2, y + 20, 30, '#1d3557', 'center', '800'); return y + 60; },
    drawCover: cover
  };
  GF.game = game;
  window.__SFState = function () { return S; };

  function startWave() { var f = D(); S.en = []; S.balls = []; S.toSpawn = SF.waveSize(f.wave); S.spawnT = 0.5; S.cool = []; }
  function layout() {
    var v = GF.view, p = v.play; S.wide = v.w > v.h * 1.15;
    var areaH = S.wide ? p.h - 40 : p.h - 340, areaW = S.wide ? p.w - 520 : p.w - 20;
    S.sc = Math.min(areaH / (SF.FIELD_H + 40), areaW / SF.FIELD_W); S.ox = S.wide ? p.x + 260 + (p.w - 520 - SF.FIELD_W * S.sc) / 2 : p.x + (p.w - SF.FIELD_W * S.sc) / 2; S.oy = S.wide ? p.y + 20 : p.y + 110 + v.safe.top;
  }
  GF.bus.on('resize', layout);
  function X(x) { return S.ox + x * S.sc; } function Y(y) { return S.oy + y * S.sc; }
  function slotPos(i) { var col = i % 4, row = Math.floor(i / 4); return { x: 90 + col * 140, y: SF.WALL_Y + 40 + row * 0 - (row ? -70 : 0) }; }
  function slotXY(i) { var col = i % 4, row = Math.floor(i / 4); return { x: 90 + col * 140, y: row ? 975 : 905 }; }

  function earn(n, x, y) { var f = D(); n = n * (1 + (f.up.coin || 0) * 0.15) * (S.boost > 0 ? 2 : 1); f.coins += n; if (x !== undefined) S.pops.push({ x: x, y: y, t: 0.8, txt: '+' + SF.fmt(n) }); }
  function buy() {
    var f = D(), cost = SF.buyCost(f.bought), empty = f.slots.indexOf(0);
    if (empty < 0) { GF.ui.toast('Fort is full. Merge two throwers!'); return; }
    if (f.coins < cost) { GF.ui.toast('Need ' + SF.fmt(cost) + ' coins'); return; }
    f.coins -= cost; f.bought++; f.slots[empty] = 1; GF.audio.play('pop'); GF.save.set();
  }
  function upgrade(k) {
    var f = D(), u = SF.UPGRADES[k], n = f.up[u.id] || 0, cost = SF.upCost(u, n);
    if (f.coins < cost) { GF.ui.toast('Need ' + SF.fmt(cost) + ' coins'); return; }
    f.coins -= cost; f.up[u.id] = n + 1; if (u.id === 'wall') S.wall = Math.min(S.wall + 6, SF.wallMax(n + 1)); GF.audio.play('good'); GF.save.set();
  }
  function boost() {
    if (S.boost > 0) return;
    GF.portal.showRewardedAd('boost').then(function (ok) { if (ok) { S.boost = 120; GF.ui.toast('Double coins for 2 minutes!'); } else GF.ui.toast('No video right now'); });
  }
  function update(dt) {
    var f = D(); S.t += dt; if (S.boost > 0) S.boost -= dt;
    if (S.offline || S.bossPanel) return;
    /* spawn */
    if (S.toSpawn > 0) { S.spawnT -= dt; if (S.spawnT <= 0) { var boss = f.wave % 10 === 0, hp = SF.enemyHp(f.wave, boss); S.en.push({ x: 60 + Math.random() * 480, y: 40, hp: hp, max: hp, boss: boss, sp: boss ? 28 : 40 + Math.min(40, f.wave), wob: Math.random() * 6, hit: 0 }); S.toSpawn--; S.spawnT = 0.9 - Math.min(0.5, f.wave * 0.01); } }
    /* enemies march */
    S.en.forEach(function (e) {
      if (e.y < SF.WALL_Y - 40) e.y += e.sp * dt; else { e.atk = (e.atk || 0) + dt; if (e.atk > 1) { e.atk = 0; S.wall -= e.boss ? 3 : 1; GF.audio.play('bump'); S.shake = 0.2; } }
      if (e.hit > 0) e.hit -= dt;
    });
    /* throwers */
    f.slots.forEach(function (lvl, i) {
      if (!lvl) return; S.cool[i] = (S.cool[i] || 0) - dt; if (S.cool[i] > 0) return;
      var p = slotXY(i), tgt = null, best = 1e9; S.en.forEach(function (e) { var d = SF.WALL_Y - e.y; if (d < best) { best = d; tgt = e; } });
      if (!tgt) return;
      S.cool[i] = 1 / SF.throwerRate(lvl, f.up.spd || 0);
      S.balls.push({ x: p.x, y: p.y - 30, tx: tgt.x, ty: tgt.y, e: tgt, dmg: SF.throwerDmg(lvl) * (1 + 0.15 * (f.stars || 0)), t: 0, lvl: lvl });
      if (Math.random() < 0.3) GF.audio.tone(900 + lvl * 40, 0.03, 'sine', 0.05, 600);
    });
    S.balls = S.balls.filter(function (b) {
      b.t += dt * 2.6; if (b.t < 1) return true;
      if (b.e.hp > 0) { b.e.hp -= b.dmg; b.e.hit = 0.12; if (b.e.hp <= 0) { earn(SF.enemyCoins(f.wave, b.e.boss), b.e.x, b.e.y); puff(b.e.x, b.e.y, b.e.boss ? 30 : 10); GF.audio.play('pop'); } }
      return false;
    });
    S.en = S.en.filter(function (e) { return e.hp > 0; });
    S.parts = S.parts.filter(function (q) { q.t -= dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 300 * dt; return q.t > 0; });
    S.pops = S.pops.filter(function (q) { q.t -= dt; q.y -= 50 * dt; return q.t > 0; });
    if (S.shake > 0) S.shake -= dt;
    /* wave cleared or wall broken */
    if (S.toSpawn === 0 && !S.en.length) {
      var wasBoss = f.wave % 10 === 0; if (wasBoss && f.wave / 10 > (f.stars || 0)) f.stars = f.wave / 10; f.wave++; f.best = Math.max(f.best, f.wave); f.last = Date.now();
      GF.save.set(function (d) { d.firstLevelDone = true; }); GF.save.flush();
      if (f.wave > 5) GF.portal.allowMidgame = true;
      if (S.tut && f.wave > 2) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); }
      if (wasBoss) { S.bossPanel = true; GF.portal.gameplayStop(); GF.audio.play('win'); GF.portal.happyTime(); }
      else startWave();
    }
    if (S.wall <= 0) {
      f.wave = Math.max(1, f.wave - 2); GF.ui.toast('The fort fell back to wave ' + f.wave); GF.audio.play('fail');
      S.wall = SF.wallMax(f.up.wall || 0); startWave(); GF.save.set();
    }
    if (Math.floor(S.t) % 5 === 0) { f.last = Date.now(); GF.save.set(); }
  }
  function puff(x, y, n) { for (var i = 0; i < n; i++) S.parts.push({ x: x, y: y, vx: (Math.random() - 0.5) * 300, vy: -Math.random() * 250, t: 0.6 }); }
  function slotAt(x, y) { for (var i = 0; i < SF.SLOTS; i++) { var p = slotXY(i); if (Math.abs(X(p.x) - x) < 60 * S.sc + 10 && Math.abs(Y(p.y) - y) < 40 * S.sc + 20) return i; } return -1; }
  function pointer(type, x, y) {
    if (S.offline || S.bossPanel) return;
    var f = D();
    if (type === 'down') { var i = slotAt(x, y); if (i >= 0 && f.slots[i]) S.drag = { i: i, x: x, y: y }; }
    else if (type === 'move' && S.drag) { S.drag.x = x; S.drag.y = y; }
    else if (type === 'up' && S.drag) {
      var j = slotAt(x, y), a = S.drag.i; S.drag = null;
      if (j < 0 || j === a) return;
      if (f.slots[j] === f.slots[a]) { f.slots[j]++; f.slots[a] = 0; GF.audio.play('good'); puff(slotXY(j).x, slotXY(j).y - 30, 12); if (S.tut) { S.tut = 0; GF.save.set(function (d) { d.tutorialDone = true; }); } }
      else { var tmp = f.slots[j]; f.slots[j] = f.slots[a]; f.slots[a] = tmp; }
      GF.save.set();
    }
  }

  /* ---------- drawing ---------- */
  function outlined(g, txt, x, y, size, col) { g.save(); g.font = GF.ui.font(size, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = '#1d3557'; g.strokeText(txt, x, y); g.fillStyle = col; g.fillText(txt, x, y); g.restore(); }
  function field(g) { var v = GF.view, gr = g.createLinearGradient(0, 0, 0, v.h); gr.addColorStop(0, '#dff3ff'); gr.addColorStop(1, '#b8e0ff'); g.fillStyle = gr; g.fillRect(0, 0, v.w, v.h); g.fillStyle = 'rgba(255,255,255,0.7)'; for (var i = 0; i < 50; i++) { g.beginPath(); g.arc((i * 157) % v.w, (i * 263 + GF.app.t * 20) % v.h, 2 + (i % 3), 0, 7); g.fill(); } }
  function snowman(g, x, y, s, t, hitFlash) {
    g.save(); g.translate(x, y + Math.sin(t * 6) * 2);
    g.fillStyle = hitFlash ? '#ffd6d6' : '#ffffff'; g.strokeStyle = 'rgba(29,53,87,0.25)'; g.lineWidth = 2;
    g.beginPath(); g.arc(0, s * 0.5, s * 0.75, 0, 7); g.fill(); g.stroke(); g.beginPath(); g.arc(0, -s * 0.5, s * 0.5, 0, 7); g.fill(); g.stroke();
    g.fillStyle = '#1d3557'; g.beginPath(); g.arc(-s * 0.18, -s * 0.58, s * 0.07, 0, 7); g.arc(s * 0.18, -s * 0.58, s * 0.07, 0, 7); g.fill();
    g.fillStyle = '#fb8500'; g.beginPath(); g.moveTo(0, -s * 0.45); g.lineTo(0, -s * 0.35); g.lineTo(s * 0.35, -s * 0.38); g.closePath(); g.fill();
    g.fillStyle = '#e63946'; g.fillRect(-s * 0.5, -s * 0.12, s, s * 0.14);
    g.fillStyle = '#1d3557'; g.fillRect(-s * 0.35, -s * 1.12, s * 0.7, s * 0.16); g.fillRect(-s * 0.22, -s * 1.45, s * 0.44, s * 0.36);
    g.restore();
  }
  var TCOL = ['#e63946', '#3a86ff', '#06a77d', '#ffb703', '#8338ec', '#ff6b35', '#ff4d9d', '#00b4d8', '#6a994e', '#d00000', '#3d405b', '#ffd166'];
  function thrower(g, x, y, s, lvl, t) {
    g.save(); g.translate(x, y);
    g.fillStyle = TCOL[(lvl - 1) % TCOL.length]; GF.ui.rrect(g, -s * 0.55, -s * 0.2, s * 1.1, s * 0.95, s * 0.3); g.fill();
    g.fillStyle = '#ffe0bd'; g.beginPath(); g.arc(0, -s * 0.45, s * 0.38, 0, 7); g.fill();
    g.fillStyle = TCOL[(lvl - 1) % TCOL.length]; g.beginPath(); g.arc(0, -s * 0.6, s * 0.38, Math.PI, 0); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(0, -s * 1.0, s * 0.12, 0, 7); g.fill();
    g.fillStyle = '#1d3557'; g.beginPath(); g.arc(-s * 0.12, -s * 0.42, s * 0.05, 0, 7); g.arc(s * 0.12, -s * 0.42, s * 0.05, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(s * 0.6, -s * 0.3 + Math.sin(t * 8) * 3, s * 0.18, 0, 7); g.fill();
    g.font = GF.ui.font(s * 0.5, '900'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(lvl, 0, s * 0.3);
    g.restore();
  }
  function draw(g, t) {
    var v = GF.view, p = v.play, f = D(); field(g); layout();
    var sh = S.shake > 0 ? Math.sin(S.shake * 90) * 5 : 0;
    /* path and enemies */
    g.fillStyle = 'rgba(255,255,255,0.65)'; GF.ui.rrect(g, X(20), Y(0), (SF.FIELD_W - 40) * S.sc, SF.WALL_Y * S.sc, 30); g.fill();
    S.en.forEach(function (e) { snowman(g, X(e.x), Y(e.y), (e.boss ? 52 : 32) * S.sc + 4, t + e.wob, e.hit > 0); if (e.hp < e.max) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(X(e.x) - 24, Y(e.y) - (e.boss ? 80 : 50) * S.sc - 10, 48, 6); g.fillStyle = '#e63946'; g.fillRect(X(e.x) - 24, Y(e.y) - (e.boss ? 80 : 50) * S.sc - 10, 48 * e.hp / e.max, 6); } });
    S.balls.forEach(function (b) { var k = Math.min(1, b.t), x = b.x + (b.tx - b.x) * k, y = b.y + (b.ty - b.y) * k - Math.sin(k * Math.PI) * 60; g.fillStyle = '#fff'; g.strokeStyle = 'rgba(29,53,87,0.3)'; g.beginPath(); g.arc(X(x), Y(y), (6 + b.lvl) * S.sc + 2, 0, 7); g.fill(); g.stroke(); });
    S.parts.forEach(function (q) { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(q.x), Y(q.y), 4, 0, 7); g.fill(); });
    /* wall */
    var wy = Y(SF.WALL_Y);
    g.save(); g.beginPath(); g.rect(X(0), wy - 30, SF.FIELD_W * S.sc, 200 * S.sc + 30); g.clip(); g.fillStyle = '#e9f5ff'; g.fillRect(X(0) + sh, wy, SF.FIELD_W * S.sc, 160 * S.sc);
    g.strokeStyle = 'rgba(69,123,157,0.4)'; g.lineWidth = 3; for (var r = 0; r < 4; r++) for (var c = -1; c < 8; c++) g.strokeRect(X(c * 75 + (r % 2) * 37) + sh, wy + r * 40 * S.sc, 75 * S.sc, 40 * S.sc); g.restore();
    var wm = SF.wallMax(f.up.wall || 0); g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(X(20), wy - 20, (SF.FIELD_W - 40) * S.sc, 12); g.fillStyle = S.wall / wm > 0.3 ? '#2a9d8f' : '#e63946'; g.fillRect(X(20), wy - 20, (SF.FIELD_W - 40) * S.sc * Math.max(0, S.wall / wm), 12);
    for (var i = 0; i < SF.SLOTS; i++) { var sp = slotXY(i); g.fillStyle = 'rgba(69,123,157,0.25)'; GF.ui.rrect(g, X(sp.x) - 50 * S.sc, Y(sp.y) - 30 * S.sc, 100 * S.sc, 60 * S.sc, 12); g.fill(); if (f.slots[i] && !(S.drag && S.drag.i === i)) thrower(g, X(sp.x), Y(sp.y) - 10 * S.sc, 34 * S.sc + 6, f.slots[i], t + i); }
    if (S.drag) thrower(g, S.drag.x, S.drag.y - 20, 34 * S.sc + 10, f.slots[S.drag.i], t);
    S.pops.forEach(function (q) { g.save(); g.globalAlpha = Math.min(1, q.t * 2); outlined(g, q.txt, X(q.x), Y(q.y), 26, '#ffd166'); g.restore(); });
    /* HUD */
    var top = p.y + 22 + v.safe.top;
    GF.ui.text(g, 'Wave ' + f.wave + (f.wave % 10 === 0 ? '  BOSS' : ''), p.x + 30 + v.safe.left, top + 36, 40, '#1d3557', 'left', '900');
    GF.ui.text(g, 'Coins ' + SF.fmt(f.coins) + (S.boost > 0 ? '  x2' : '') + (f.stars ? '   Stars ' + f.stars : ''), p.x + 30 + v.safe.left, top + 80, 30, '#e76f51', 'left', '800');
    /* buttons */
    var bx, by, bw = S.wide ? 220 : (p.w - 60) / 2, bh = 80;
    if (S.wide) { bx = p.x + 20; by = p.y + 140; } else { bx = p.x + 20; by = p.y + p.h - 210 - v.safe.bottom; }
    var full = f.slots.indexOf(0) < 0;
    GF.ui.button(g, 'buy', bx, by, bw, bh, full ? 'Fort full' : 'Buy thrower', buy, { color: '#ffd166', size: 26, sub: full ? 'merge two' : SF.fmt(SF.buyCost(f.bought)) + ' coins', disabled: !full && f.coins < SF.buyCost(f.bought) });
    GF.ui.button(g, 'boost', S.wide ? bx : bx + bw + 20, S.wide ? by + 100 : by, bw, bh, S.boost > 0 ? 'x2 ' + Math.ceil(S.boost) + 's' : 'x2 coins', boost, { color: '#b8e986', size: 26, icon: S.boost > 0 ? null : 'video', sub: S.boost > 0 ? '' : '2 minutes' });
    for (var k = 0; k < 3; k++) (function (k) {
      var u = SF.UPGRADES[k], n = f.up[u.id] || 0, cost = SF.upCost(u, n);
      var ux = S.wide ? p.x + p.w - 240 : bx + k * ((p.w - 40) / 3 + 0) , uy = S.wide ? p.y + 140 + k * 100 : by + 100, uw = S.wide ? 220 : (p.w - 60) / 3;
      GF.ui.button(g, 'up' + k, ux, uy, uw, bh, u.name, function () { upgrade(k); }, { color: '#ffffff', size: 22, sub: SF.fmt(cost) + ' | ' + u.desc(n + 1), disabled: f.coins < cost });
    })(k);
    if (S.tut) {
      var tmsg = f.slots.filter(function (x) { return x === 1; }).length >= 2 ? 'Drag a thrower onto a matching one' : 'Buy throwers to stop the snowmen';
      if (S.wide) { GF.ui.panel(g, p.x + 20, p.y + 360, 220, 190, 'rgba(69,123,157,0.92)'); GF.ui.wrapText(g, tmsg, p.x + 130, p.y + 455, 30, 190, '#fff', '800', 5); }
      else { GF.ui.panel(g, X(40), Y(380), 520 * S.sc, 150, 'rgba(69,123,157,0.92)'); GF.ui.wrapText(g, tmsg, X(300), Y(380) + 75, 32, 490 * S.sc, '#fff', '800', 3); }
      if (f.slots.filter(function (x) { return x === 1; }).length >= 2) { var a = f.slots.indexOf(1), b = f.slots.indexOf(1, a + 1), pa = slotXY(a), pb = slotXY(b), kk = (t % 1.6) / 1.6; GF.ui.hand(g, X(pa.x + (pb.x - pa.x) * kk), Y(pa.y + (pb.y - pa.y) * kk), t, true); }
    }
    /* panels */
    if (S.offline) {
      var w2 = Math.min(560, p.w - 40), h2 = 360, x2 = p.x + (p.w - w2) / 2, y2 = p.y + (p.h - h2) / 2;
      g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, v.w, v.h); GF.ui.panel(g, x2, y2, w2, h2);
      GF.ui.text(g, 'Welcome back!', x2 + w2 / 2, y2 + 60, 46, '#fff'); GF.ui.text(g, 'Your fort earned ' + SF.fmt(S.offline.coins) + ' coins', x2 + w2 / 2, y2 + 120, 30, '#ffd166', 'center', '800');
      var half = (w2 - 100) / 2;
      GF.ui.button(g, 'off_x2', x2 + 40, y2 + 190, half, 100, 'Get x2', function () { GF.portal.showRewardedAd('offline').then(function (ok) { var c = S.offline.coins * (ok ? 2 : 1); D().coins += c; S.offline = null; GF.save.set(); if (!ok) GF.ui.toast('No video, you got x1'); }); }, { icon: 'video', color: '#b8e986', size: 30 });
      GF.ui.button(g, 'off_ok', x2 + 60 + half, y2 + 190, half, 100, 'Collect', function () { D().coins += S.offline.coins; S.offline = null; GF.save.set(); }, { color: '#b8e986', size: 30 });
    }
    if (S.bossPanel) {
      var w3 = Math.min(560, p.w - 40), h3 = 300, x3 = p.x + (p.w - w3) / 2, y3 = p.y + (p.h - h3) / 2;
      g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, v.w, v.h); GF.ui.panel(g, x3, y3, w3, h3);
      GF.ui.text(g, 'Big snowman melted!', x3 + w3 / 2, y3 + 70, 42, '#fff'); GF.ui.text(g, 'Fort star ' + (f.stars || 0) + ': throwers hit ' + (15 * (f.stars || 0)) + '% harder', x3 + w3 / 2, y3 + 125, 30, '#ffd166', 'center', '800');
      GF.ui.button(g, 'boss_go', x3 + 40, y3 + 180, w3 - 80, 90, 'Continue', function () { GF.portal.showMidgameAd('boss').then(function () { S.bossPanel = false; startWave(); GF.portal.gameplayStart(); }); }, { icon: 'play' });
    }
  }
  function cover(g, w, h, o) {
    var v = GF.view; v.play = { x: 0, y: 0, w: w, h: h }; v.w = w; v.h = h; field(g);
    var m = Math.min(w, h), ti = o && o.title;
    g.fillStyle = '#e9f5ff'; g.fillRect(0, h * 0.72, w, h * 0.28); g.strokeStyle = 'rgba(69,123,157,0.4)'; g.lineWidth = 3; for (var r = 0; r < 4; r++) for (var c = 0; c < 16; c++) g.strokeRect(c * w / 12 + (r % 2) * w / 24, h * 0.72 + r * h * 0.07, w / 12, h * 0.07);
    for (var i = 0; i < 4; i++) thrower(g, w * (0.2 + i * 0.2), h * 0.72, m * 0.07, i + 2, i);
    snowman(g, w * 0.3, h * 0.38, m * 0.07, 0); snowman(g, w * 0.55, h * (ti ? 0.42 : 0.3), m * 0.11, 1); snowman(g, w * 0.78, h * 0.45, m * 0.06, 2);
    g.fillStyle = '#fff'; [[0.42, 0.55], [0.48, 0.48], [0.65, 0.6]].forEach(function (b) { g.beginPath(); g.arc(w * b[0], h * b[1], m * 0.018, 0, 7); g.fill(); });
    if (ti) outlined(g, 'Snowball Fort Idle', w / 2, h * 0.12, m * 0.12 * (w > h * 1.3 ? 1 : 0.8), '#fff');
  }
})();
