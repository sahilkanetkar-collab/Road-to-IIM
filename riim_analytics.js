/* ════════════════════════════════════════════════════════════════════
   RIIM ANALYTICS v1 — shared product-analytics loader (Road to IIM)
   ════════════════════════════════════════════════════════════════════
   One file, included by every page:  <script src="riim_analytics.js"></script>
   (test exports built by Cerebrus 3.1+ include it automatically).

   What it does
   • Loads PostHog (EU cloud) ONLY when POSTHOG_KEY below is filled in.
     Until then every call is a silent no-op, so shipping this file early
     is safe.
   • Identifies the student by a SALTED SHA-256 HASH of their PIN — never
     the PIN, name, phone or batch. The hash is the same on every device,
     so one student = one person across phone and laptop.
   • Cookieless, memory-only persistence: nothing is written to cookies
     or localStorage by PostHog. Autocapture, heatmaps and session
     replay are OFF. Only the named events below are sent.
   • Students are mostly minors (DPDP Act 2023): keep it this way. Do not
     turn on replay or autocapture, and keep names out of event properties.

   Public API (all safe to call before PostHog has loaded)
     RIIM.identify(pin)                   after a successful login
     RIIM.reset()                         on logout
     RIIM.track(event, props)             custom event
     RIIM.page(name)                      page view with a clean name
   Standard events used across the portal
     page_view            {page}
     login                {batch, page}
     test_open            {test, exam}
     test_start           {test, exam, nq, minutes, mode}
     section_end          {test, section, early}
     test_submit          {test, exam, score, max, correct, wrong, skipped, secs, mode}
     review_open          {test}
     pdf_download         {test}
     vault_card           {kind, correct}
     tracker_open         {view}
   ──────────────────────────────────────────────────────────────────── */
(function (w) {
  var POSTHOG_KEY  = 'phc_rUaT6pySyhxuWEMvpob2jbNxeVQYNZYBy7aZxX8Jjdca'; // PostHog EU project 403459 (write-only public token)
  var POSTHOG_HOST = 'https://eu.i.posthog.com'; // EU cloud; or your reverse-proxy URL
  var SALT         = 'riim-2026-v1';             // change ONCE before go-live, then never

  var queue = [], ready = false, personId = null;

  function sha256Hex(str) {
    try {
      if (!(w.crypto && w.crypto.subtle && w.TextEncoder)) return Promise.resolve(null);
      return w.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (buf) {
        var b = new Uint8Array(buf), h = '';
        for (var i = 0; i < b.length; i++) h += ('0' + b[i].toString(16)).slice(-2);
        return h;
      });
    } catch (x) { return Promise.resolve(null); }
  }
  function normPin(pin) { return String(pin || '').trim().toUpperCase().replace(/^(STU|IMS)/, '').replace(/\D/g, ''); }
  function run(fn) { if (ready) { try { fn(); } catch (x) {} } else queue.push(fn); }
  function flush() { ready = true; var q = queue; queue = []; q.forEach(function (fn) { try { fn(); } catch (x) {} }); }

  function load() {
    if (!POSTHOG_KEY || w.posthog) return;
    /* official snippet, trimmed */
    !function(t,e){var o,n,p,r;e.__SV||(w.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once unregister identify alias reset group set_config".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,w.posthog||[]);
    w.posthog.init(POSTHOG_KEY, {
      api_host: POSTHOG_HOST,
      persistence: 'memory',          // no cookies, no localStorage
      person_profiles: 'identified_only',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      enable_heatmaps: false,
      capture_performance: false,
      ip: false,                      // do not store the IP on events
      loaded: function () { flush(); }
    });
  }

  var RIIM = {
    enabled: !!POSTHOG_KEY,
    identify: function (pin) {
      var n = normPin(pin); if (!n) return;
      sha256Hex(SALT + ':' + n).then(function (h) {
        if (!h) return;
        personId = 'stu_' + h.slice(0, 24);
        run(function () { w.posthog.identify(personId); });
      });
    },
    reset: function () { personId = null; run(function () { w.posthog.reset(); }); },
    track: function (ev, props) {
      var p = props || {};
      p.site = p.site || 'road-to-iim';
      p.path = (w.location && w.location.pathname) ? w.location.pathname.split('/').pop() : '';
      run(function () { w.posthog.capture(ev, p); });
    },
    page: function (name) { RIIM.track('page_view', { page: name || document.title || '' }); },
    personId: function () { return personId; }
  };
  w.RIIM = RIIM;

  /* Mirror into the portal's own Usage_Log via the existing ping (sid + ref) — keeps the
     Apps Script funnel working even with PostHog off. Session id lives for the tab only. */
  try {
    var sid = w.sessionStorage.getItem('riim_sid');
    if (!sid) { sid = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); w.sessionStorage.setItem('riim_sid', sid); }
    RIIM.sid = sid;
    RIIM.ref = (document.referrer || '').slice(0, 150);
  } catch (x) { RIIM.sid = ''; RIIM.ref = ''; }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})(window);
