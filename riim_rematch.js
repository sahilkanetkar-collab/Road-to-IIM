/* ═══ RIIM REMATCH v1 — "mistakes due today" on the homepage ═══
   Reads the same device store the tests already write to (riim_mistakes).
   Call RIIM_REMATCH.start(pin) once the student is past the PIN screen.
   Correct: returns after 3, 7, 14, then 30 days, then retired. Wrong: returns tomorrow. */
(function (w, d) {
  'use strict';
  var DAY = 86400000, PER_DAY = 5, GAP = { 1: 1, 2: 3, 3: 7, 4: 14, 5: 30 }, LAST = 5;
  var BANK = 'riim_mistakes', OWNER = 'riim_mistakes_owner', DAYKEY = 'riim_rematch_day';
  var clock = function () { return Date.now() + (w.RIIM_REMATCH_OFFSET || 0); };
  var mem = {};
  function get(k, f) { try { var v = localStorage.getItem(k); if (v != null) return JSON.parse(v); } catch (e) {} return k in mem ? mem[k] : f; }
  function set(k, v) { mem[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function day(ms) { var x = new Date(ms); x.setHours(0, 0, 0, 0); return x.getTime(); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  /* escape everything, then allow only plain emphasis, [[underline]] and **bold** */
  function rich(s) {
    return esc(s).replace(/&lt;(\/?(?:b|i|u|em|strong))&gt;/g, '<$1>').replace(/&lt;br\s*\/?&gt;/g, '<br>')
      .replace(/&lt;\/?[a-z][a-z0-9]*(?:\s(?:(?!&gt;)[\s\S])*)?&gt;/gi, '').replace(/&amp;(#?\w{2,8};)/g, '&$1')
      .replace(/\[\[([\s\S]*?)\]\]/g, '<u>$1</u>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
  }
  /* maths, DI and LR cards were saved without their table or figure: cannot be answered here */
  var SKIP = /^(QA|DI|LR|Caselet|Sequences|Number system|P&C|Arithmetic|Geometry|Algebra|Sets|Matrices|Functions|Coordinate|Counting|Statistics|Probability|Logarithms|Direction)\b/;
  function usable(c) { return c && c.stem && c.opts && c.opts.length > 1 && c.opts[c.ans] != null && !SKIP.test(c.sub || ''); }
  function isRC(c) { return String(c.stem).length > 900; }
  function topic(c) {
    var s = (c.sub || '') + ' ';
    if (isRC(c)) return 'Reading';
    if (/gramm|error|correct|sva|agree|pronoun|tense|modif|parallel|prepos|condition|punct|speech|passive|improve|verb form|correlat/i.test(s)) return 'Grammar';
    if (/vocab|idiom|word|root|synonym|antonym|usage|proverb|confus|spell|mean|fill|fitb|phrasal/i.test(s)) return 'Vocabulary';
    return 'Verbal';
  }
  function load() {
    var b = get(BANK, []); if (!Array.isArray(b)) b = [];
    b.forEach(function (c) { if (c && c.grad && c.box === 1) c.grad = false; }); /* missed again after retiring */
    return b;
  }
  function today() {
    var t = day(clock()), s = get(DAYKEY, null);
    if (!s || s.d !== t) s = { d: t, shown: false, done: 0, limit: PER_DAY };
    return s;
  }
  function allDue() {
    var t = day(clock());
    return load().filter(function (c) { return usable(c) && !c.grad && day(c.due) <= t; }).sort(function (a, b) { return a.due - b.due; });
  }
  function queue() { /* at most one long passage in a set */
    var n = Math.max(0, today().limit - today().done), rc = 0, out = [];
    allDue().forEach(function (c) { if (out.length >= n) return; if (isRC(c)) { if (rc) return; rc++; } out.push(c); });
    return out.sort(function (a, b) { return isRC(a) - isRC(b); });
  }
  /* shared phone or lab PC: keep each PIN's mistakes apart */
  function claim(pin) {
    var me = String(pin || '').replace(/\D/g, '').replace(/^0+/, ''), was = get(OWNER, null);
    if (!me) return;
    if (was && was !== me) {
      set(BANK + '::' + was, get(BANK, [])); set(DAYKEY + '::' + was, get(DAYKEY, null));
      set(BANK, get(BANK + '::' + me, [])); set(DAYKEY, get(DAYKEY + '::' + me, null));
    }
    set(OWNER, me);
  }
  var wait = []; /* the analytics loader runs after this file: hold events until it is there */
  function track(ev, p) { try { if (w.RIIM && RIIM.track) RIIM.track(ev, p); else if (d.readyState !== 'complete') wait.push([ev, p]); } catch (e) {} }
  w.addEventListener('load', function () { wait.splice(0).forEach(function (a) { track(a[0], a[1]); }); });

  var css = '' +
  '.rm-veil{position:fixed;inset:0;z-index:38;overflow-y:auto;-webkit-overflow-scrolling:touch;background:radial-gradient(ellipse at 50% 0,#1b2757 0,#0c1022 52%,#070a18 100%);color:#f2eede;font-family:"DM Sans",sans-serif;display:none}' +
  '.rm-veil.on{display:block}.rm-in{min-height:100%;max-width:600px;margin:0 auto;padding:22px 20px 32px;display:flex;flex-direction:column}' +
  '.rm-hello{justify-content:center;text-align:center}.rm-in h2{font-family:"Fraunces",serif;font-weight:600;font-size:clamp(1.85rem,8vw,2.6rem);line-height:1.12;margin:10px 0 12px;text-wrap:balance}' +
  '.rm-in p{color:#b9bed2;font-size:1rem;line-height:1.5}.rm-sky{width:100%;max-width:420px;margin:0 auto;display:block}' +
  '.rm-sky line{stroke:rgba(217,185,106,.28);stroke-width:1.5}.rm-sky line.lit{stroke:#6fc39a}' +
  '.rm-sky .s{fill:#e5735f;transform-box:fill-box;transform-origin:center;animation:rmflick 1.7s ease-in-out infinite}.rm-sky .h{fill:#e5735f;opacity:.16}' +
  '.rm-sky .ok .s{fill:#6fc39a;animation:none}.rm-sky .ok .h{fill:#6fc39a;opacity:.25}.rm-sky .no .s{fill:#d9b96a;animation:none}.rm-sky .no .h{fill:#d9b96a}' +
  '.rm-sky .now .h{opacity:.45}@keyframes rmflick{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}' +
  '.rm-btn{display:block;width:100%;min-height:52px;border:0;border-radius:12px;background:linear-gradient(135deg,#d9b96a,#b8892e);color:#070a18;font:700 1.05rem "DM Sans",sans-serif;cursor:pointer;padding:13px 18px}' +
  '.rm-quiet{display:block;width:100%;min-height:48px;margin-top:8px;background:none;border:0;color:#b9bed2;font:500 1rem "DM Sans",sans-serif;cursor:pointer}' +
  '.rm-acts{margin-top:28px}.rm-top{display:flex;align-items:center;gap:12px;margin-bottom:18px}.rm-top .rm-sky{max-width:none;flex:1;height:38px}' +
  '.rm-x{flex:0 0 auto;min-height:44px;padding:0 4px;background:none;border:0;color:#b9bed2;font:500 .92rem "DM Sans",sans-serif;cursor:pointer}' +
  '.rm-src{font-size:.86rem!important;color:#9298b0!important;margin-bottom:8px}.rm-ins{font-size:.92rem!important;margin-bottom:8px}' +
  '.rm-pass{max-height:38vh;overflow-y:auto;background:rgba(242,238,222,.05);border-radius:12px;padding:14px 16px;font-size:1rem;line-height:1.6;color:#dcdbd6;margin-bottom:16px}' +
  '.rm-q{font-family:"Fraunces",serif;font-size:1.2rem;line-height:1.45;margin-bottom:18px;overflow-wrap:anywhere}.rm-q u,.rm-o u{text-decoration-color:#d9b96a;text-underline-offset:4px;text-decoration-thickness:2px}' +
  '.rm-o{display:flex;gap:12px;width:100%;text-align:left;min-height:50px;margin-bottom:10px;padding:13px 15px;border-radius:12px;border:1px solid rgba(242,238,222,.18);background:rgba(20,26,51,.75);color:#f2eede;font:400 1rem/1.45 "DM Sans",sans-serif;cursor:pointer}' +
  '.rm-o b.l{color:#d9b96a;flex:0 0 auto}.rm-o:disabled{cursor:default;opacity:.55}.rm-o.ok{opacity:1;border-color:#6fc39a;background:rgba(111,195,154,.16)}.rm-o.no{opacity:1;border-color:#e5735f;background:rgba(229,115,95,.14)}' +
  '.rm-fb{margin:8px 0 20px}.rm-fb strong{display:block;font-size:1.08rem;margin-bottom:6px}.rm-fb.ok strong{color:#6fc39a}.rm-fb.no strong{color:#f09a89}.rm-fb p+p{margin-top:8px}' +
  '.rm-veil button:focus-visible,.rm-strip:focus-visible{outline:2px solid #d9b96a;outline-offset:3px}.rm-veil [tabindex="-1"]:focus{outline:none}' +
  '.rm-strip{position:relative;z-index:2;display:none;align-items:center;gap:14px;width:calc(100% - 2*clamp(20px,6vw,72px));max-width:560px;margin:0 clamp(20px,6vw,72px) 18px;padding:14px 16px;border-radius:14px;border:1.5px solid #e5735f;background:linear-gradient(150deg,rgba(229,115,95,.24),rgba(20,26,51,.8));color:#f2eede;font:500 1rem "DM Sans",sans-serif;text-align:left;cursor:pointer;animation:rmglow 1.8s ease-in-out infinite}' +
  '.rm-strip.on{display:flex}.rm-strip i{font:600 1.5rem "Fraunces",serif;color:#f09a89}.rm-strip span{flex:1;line-height:1.3}.rm-strip em{font-style:normal;font-weight:700;color:#070a18;background:#f09a89;border-radius:99px;padding:9px 16px;font-size:.9rem}' +
  '@keyframes rmglow{0%,100%{box-shadow:0 0 8px rgba(229,115,95,.25)}50%{box-shadow:0 0 28px rgba(229,115,95,.65)}}' +
  '@media (prefers-reduced-motion:reduce){.rm-strip,.rm-sky .s{animation:none}}';

  var veil, strip, Q = [], at = 0, res = [], lastFocus = null;
  function build() {
    if (veil) return;
    var st = d.createElement('style'); st.textContent = css; d.head.appendChild(st);
    veil = d.createElement('div'); veil.className = 'rm-veil'; veil.setAttribute('role', 'dialog'); veil.setAttribute('aria-modal', 'true'); veil.setAttribute('aria-label', 'Mistakes due today');
    d.body.appendChild(veil);
    strip = d.createElement('button'); strip.className = 'rm-strip'; strip.onclick = function () { track('rematch_open', { from: 'strip' }); begin(); };
    var before = d.getElementById('eventCards') || d.getElementById('nextUp'); before.parentNode.insertBefore(strip, before);
    d.addEventListener('keydown', function (e) {
      if (!veil.classList.contains('on')) return;
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        var f = [].filter.call(veil.querySelectorAll('button'), function (b) { return !b.disabled; }), a = d.activeElement;
        if (!f.length) return;
        if (e.shiftKey && (a === f[0] || !veil.contains(a))) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
  }
  /* each mistake is a star that has gone out; fixing it lights it green */
  var Y = [44, 18, 52, 24, 46, 20, 50, 26, 44, 22];
  function sky(n, states, now, flat) {
    var W = 320, H = flat ? 38 : 76, x = function (i) { return n === 1 ? W / 2 : 22 + i * (W - 44) / (n - 1); }, y = function (i) { return flat ? 19 : Y[i % 10] + 4; }, s = '', i;
    for (i = 1; i < n; i++) s += '<line class="' + (states[i] === 'ok' && states[i - 1] === 'ok' ? 'lit' : '') + '" x1="' + x(i - 1) + '" y1="' + y(i - 1) + '" x2="' + x(i) + '" y2="' + y(i) + '"/>';
    for (i = 0; i < n; i++) {
      var r = flat ? 6 : 10, p = '';
      for (var k = 0; k < 8; k++) { var R = k % 2 ? r * .42 : r * 1.25, a = k * Math.PI / 4 - Math.PI / 2; p += (k ? 'L' : 'M') + (x(i) + R * Math.cos(a)).toFixed(1) + ' ' + (y(i) + R * Math.sin(a)).toFixed(1); }
      s += '<g class="' + (states[i] || '') + (i === now ? ' now' : '') + '"><circle class="h" cx="' + x(i) + '" cy="' + y(i) + '" r="' + r * 1.75 + '"/><path class="s" style="animation-delay:' + i * .23 + 's" d="' + p + 'Z"/></g>';
    }
    return '<svg class="rm-sky" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + states.filter(Boolean).length + ' of ' + n + ' answered">' + s + '</svg>';
  }
  function open() { if (!veil.classList.contains('on')) lastFocus = d.activeElement; veil.classList.add('on'); d.body.style.overflow = 'hidden'; }
  function close() { veil.classList.remove('on'); d.body.style.overflow = ''; paintStrip(); try { lastFocus && lastFocus.focus(); } catch (e) {} }
  function put(html) { veil.innerHTML = html; veil.scrollTop = 0; var h = veil.querySelector('[tabindex="-1"]'); if (h) h.focus({ preventScroll: true }); }
  function on(id, f) { var b = d.getElementById(id); if (b) b.onclick = f; }
  function mins(q) { return Math.max(1, Math.round(q.reduce(function (s, c) { return s + (isRC(c) ? 120 : 30); }, 0) / 60)); }

  function hello() {
    var q = queue(), n = q.length, c = {}; if (!n) return;
    q.forEach(function (x) { var t = topic(x); c[t] = (c[t] || 0) + 1; });
    var mix = Object.keys(c).map(function (k) { return c[k] + ' ' + k.toLowerCase(); }).join(', '), m = mins(q);
    put('<div class="rm-in rm-hello">' + sky(n, [], -1) + '<h2 tabindex="-1">' + (n === 1 ? 'Fix this mistake before you start' : 'Fix these ' + n + ' mistakes before you start') + '</h2>' +
      '<p>You got ' + (n === 1 ? 'this' : 'these') + ' wrong in earlier tests. ' + (n === 1 ? 'It is' : 'They are') + ' due again today: ' + mix + '. About ' + m + (m === 1 ? ' minute.' : ' minutes.') + '</p>' +
      '<div class="rm-acts"><button class="rm-btn" id="rmGo">Fix ' + (n === 1 ? 'it' : 'them') + ' now</button><button class="rm-quiet" id="rmLater">Later</button></div></div>');
    on('rmGo', function () { track('rematch_open', { from: 'card' }); begin(); });
    on('rmLater', function () { track('rematch_later', { due: n }); close(); });
    open();
  }
  function begin() { Q = queue(); at = 0; res = []; if (!Q.length) return close(); open(); ask(); }
  function ask() {
    var c = Q[at], stem = String(c.stem), pass = '', ins = '', k;
    if (isRC(c) && (k = stem.lastIndexOf('\n\n')) > 0) { pass = stem.slice(0, k); stem = stem.slice(k + 2); }
    k = stem.indexOf('\n');
    if (k > 0 && /^(Read|Choose|In the sentence below|Below are|Identify|Select|Pick|In each|Each of)/.test(stem)) { ins = stem.slice(0, k); stem = stem.slice(k + 1); }
    if (pass && /^Read/.test(ins)) ins = '';
    put('<div class="rm-in"><div class="rm-top">' + sky(Q.length, res, at, true) + '<button class="rm-x" id="rmX">Finish later</button></div>' +
      '<p class="rm-src">You missed this in ' + esc(c.src || 'an earlier test') + '</p>' +
      (pass ? '<div class="rm-pass" tabindex="0">' + rich(pass) + '</div>' : '') + (ins ? '<p class="rm-ins">' + rich(ins) + '</p>' : '') +
      '<div class="rm-q" tabindex="-1">' + rich(stem) + '</div><div id="rmOpts">' +
      c.opts.map(function (o, i) { return '<button class="rm-o" data-i="' + i + '"><b class="l">' + String.fromCharCode(65 + i) + '</b><span>' + rich(o) + '</span></button>'; }).join('') +
      '</div><div id="rmFb" aria-live="polite"></div></div>');
    on('rmX', close);
    veil.querySelectorAll('.rm-o').forEach(function (b) { b.onclick = function () { answer(+b.dataset.i); }; });
  }
  function answer(i) {
    var c = Q[at], ok = i === c.ans, msg; if (res[at]) return;
    res[at] = ok ? 'ok' : 'no';
    var bank = load(), b = bank.filter(function (x) { return x.k === c.k; })[0] || c;
    if (ok) {
      if ((b.box || 1) >= LAST) { b.grad = true; msg = 'Correct. This one is beaten for good.'; }
      else { b.box = (b.box || 1) + 1; b.due = clock() + GAP[b.box] * DAY; msg = 'Correct. It comes back in ' + GAP[b.box] + ' days.'; }
    } else { b.box = 1; b.due = clock() + DAY; msg = 'Not yet. It comes back tomorrow.'; }
    set(BANK, bank);
    var s = today(); s.done++; s.shown = true; set(DAYKEY, s);
    track('rematch_answer', { correct: ok, topic: topic(c), box: b.box });
    veil.querySelectorAll('.rm-o').forEach(function (o, j) { o.disabled = true; if (j === c.ans) o.classList.add('ok'); else if (j === i) o.classList.add('no'); });
    veil.querySelector('.rm-sky').outerHTML = sky(Q.length, res, at, true);
    var was = c.chosen != null && c.opts[c.chosen] != null ? (c.chosen === i && !ok ? 'You picked the same answer last time.' : 'Last time you picked ' + String.fromCharCode(65 + c.chosen) + '.') : '';
    var fb = d.getElementById('rmFb'); fb.className = 'rm-fb ' + res[at];
    fb.innerHTML = '<strong>' + msg + '</strong>' + (was ? '<p>' + was + '</p>' : '') + (c.exp ? '<p>' + rich(c.exp) + '</p>' : '');
    fb.insertAdjacentHTML('afterend', '<button class="rm-btn" id="rmN">' + (at + 1 < Q.length ? 'Next question' : 'See how you did') + '</button>');
    on('rmN', function () { at++; at < Q.length ? ask() : finish(); });
    if (!ok) { b.chosen = i; set(BANK, bank); }
    d.getElementById('rmN').focus({ preventScroll: true });
    fb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function nextDay() {
    var t = day(clock()), ds = load().filter(function (c) { return usable(c) && !c.grad; }).map(function (c) { return Math.max(day(c.due), t + DAY); });
    if (!ds.length) return '';
    var n = Math.min.apply(null, ds), g = Math.round((n - t) / DAY);
    return g <= 1 ? 'tomorrow' : g < 7 ? 'on ' + new Date(n).toLocaleDateString('en-IN', { weekday: 'long' }) : 'in ' + g + ' days';
  }
  function finish() {
    var n = Q.length, good = res.filter(function (r) { return r === 'ok'; }).length, more = Math.min(PER_DAY, allDue().length), nx = nextDay();
    track('rematch_done', { asked: n, fixed: good });
    put('<div class="rm-in rm-hello">' + sky(n, res, -1) + '<h2 tabindex="-1">' + (good === n ? (n === 1 ? 'Fixed' : 'All ' + n + ' fixed') : good + ' fixed, ' + (n - good) + ' to retry') + '</h2>' +
      '<p>' + (nx ? 'Your next set is due ' + nx + '.' : 'You have no mistakes left to fix.') + '</p>' +
      '<div class="rm-acts"><button class="rm-btn" id="rmEnd">Go to my tests</button>' + (more ? '<button class="rm-quiet" id="rmMore">Fix a few more</button>' : '') + '</div></div>');
    on('rmEnd', close);
    on('rmMore', function () { var s = today(); s.limit = s.done + PER_DAY; set(DAYKEY, s); begin(); });
  }
  function paintStrip() {
    var n = queue().length; strip.classList.toggle('on', n > 0);
    if (n) strip.innerHTML = '<i>' + n + '</i><span>' + (n === 1 ? 'mistake still due today' : 'mistakes still due today') + '</span><em>Fix now</em>';
  }
  function refresh() {
    build(); paintStrip();
    var s = today(); if (s.shown || !queue().length) return;
    s.shown = true; set(DAYKEY, s); track('rematch_shown', { due: queue().length }); hello();
  }
  w.RIIM_REMATCH = { start: function (pin) { claim(pin); refresh(); }, refresh: refresh, close: function () { if (veil) close(); }, _: { load: load, queue: queue, allDue: allDue, today: today, get: get, set: set, usable: usable, topic: topic, rich: rich } };
  /* phone left the tab open overnight, or came back from a test */
  w.addEventListener('pageshow', function (e) { if (e.persisted && veil) refresh(); });
  d.addEventListener('visibilitychange', function () { if (!d.hidden && veil && !veil.classList.contains('on')) refresh(); });
})(window, document);
