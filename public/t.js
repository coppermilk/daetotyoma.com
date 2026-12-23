/* The site's behavior beacon: shows how many times each person clicked each button and how long they stayed on pages.
Sends events to our own service (address in data-endpoint of the <script>), without cookies or device fingerprinting;
a person is a one-day code computed by the server. Honors Do Not Track and Global Privacy Control. Nothing is stored in
the visitor's browser. The only record is the owner mark: Tyoma opens /?own=1 on his own device, and his visits go to a
separate row instead of "visitors"; /?own=0 removes the mark.
Events: view — page opened; click — a click on a link, button or disclosure (label and address); leave — leaving the
page: active time (while the tab is visible) in ms and max scroll depth in percent; play — a TikTok or YouTube video
in a player on the page: «network:id» and a milestone 0/25/50/75/100 % (players report it to the page via postMessage). A view
carries the address tail (?s=, utm_) as the source tag and the screen size. The brief form tells the page with a brief:sent
event that the brief was accepted — that is the «Send brief» goal. Description: docs/ANALYTICS.md. */
(function () {
  "use strict";
  var nav = window.navigator;
  if (!nav || nav.webdriver || nav.doNotTrack === "1" || window.doNotTrack === "1" || nav.globalPrivacyControl) return;
  var script = document.currentScript;
  var endpoint = script && script.getAttribute("data-endpoint");
  if (!endpoint) return;
  // the owner mark: set and removed only by the ?own=1 / ?own=0 link on this device; nothing is written for other visitors
  var own = 0;
  try {
    var m = /[?&]own=([01])(?:&|$)/.exec(location.search || "");
    if (m) {
      if (m[1] === "1") localStorage.setItem("own", "1");
      else localStorage.removeItem("own");
    }
    own = localStorage.getItem("own") === "1" ? 1 : 0;
  } catch (e) {
    own = 0;
  }
  var session = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  // q — the landing address tail (?s=…, utm_…): the visit's source tag; the screen size tells what people view on
  var scr = window.screen || {};
  var base = {
    h: location.hostname,
    p: location.pathname,
    r: document.referrer || "",
    s: session,
    q: (location.search || "").slice(0, 200),
    sc: (scr.width || 0) + "x" + (scr.height || 0) + "@" + Math.round((window.devicePixelRatio || 1) * 10) / 10,
  };
  var visibleSince = document.visibilityState === "visible" ? Date.now() : null;
  var active = 0,
    maxScroll = 0,
    leaveSent = false;

  function send(events) {
    var payload = { h: base.h, p: base.p, r: base.r, s: base.s, q: base.q, sc: base.sc, e: events };
    if (own) payload.o = 1;
    var body = JSON.stringify(payload);
    try {
      if (nav.sendBeacon && nav.sendBeacon(endpoint, body)) return;
    } catch (e) {
      /* fetch below */
    }
    try {
      fetch(endpoint, {
        method: "POST",
        body: body,
        keepalive: true,
        credentials: "omit",
        headers: { "Content-Type": "text/plain" },
      }).catch(function () {});
    } catch (e) {
      /* silently */
    }
  }
  function label(el) {
    var t =
      el.getAttribute("aria-label") ||
      (el.textContent || "").replace(/\s+/g, " ").trim() ||
      el.getAttribute("title") ||
      "";
    return t.slice(0, 80);
  }
  function tick() {
    if (visibleSince != null) {
      active += Date.now() - visibleSince;
      visibleSince = null;
    }
  }
  function depth() {
    var doc = document.documentElement,
      body = document.body;
    var height = Math.max(doc.scrollHeight, body ? body.scrollHeight : 0, 1);
    var seen = (window.pageYOffset || doc.scrollTop || 0) + window.innerHeight;
    var d = Math.round(Math.min(100, (seen / height) * 100));
    if (d > maxScroll) maxScroll = d;
  }
  function leave() {
    tick();
    if (leaveSent) return;
    leaveSent = true;
    depth();
    send([{ t: "leave", v: Math.round(active), g: String(maxScroll) }]);
  }

  document.addEventListener(
    "click",
    function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest("a, button, summary") : null;
      if (!el) return;
      send([{ t: "click", g: label(el), u: el.href || "" }]);
    },
    true,
  );
  // the brief was accepted by the server (the form in BriefForm.astro sends this event after an "ok" answer): a site goal, not a click
  document.addEventListener("brief:sent", function () {
    send([{ t: "click", g: "бриф отправлен", u: "brief:sent" }]);
  });
  window.addEventListener("scroll", depth, { passive: true });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") leave();
    else {
      visibleSince = Date.now();
      leaveSent = false;
    }
  });
  // Video completion: the TikTok (player/v1) and YouTube players report state and time via postMessage; we record milestones
  // 0 / 25 / 50 / 75 / 100 % by the iframe's data-video key, each milestone once per page load. Instagram cannot do this.
  var progress = {};
  var STEPS = [0, 25, 50, 75, 100];
  function frames() {
    return Array.prototype.slice.call(document.querySelectorAll("iframe[data-video]"));
  }
  function milestone(video, pct) {
    var reached = -1;
    for (var i = 0; i < STEPS.length; i++) if (pct >= STEPS[i]) reached = STEPS[i];
    if (reached < 0) return;
    var prev = progress[video] == null ? -1 : progress[video];
    if (reached <= prev) return;
    var batch = [];
    for (var j = 0; j < STEPS.length; j++)
      if (STEPS[j] > prev && STEPS[j] <= reached) batch.push({ t: "play", g: video, v: STEPS[j] });
    progress[video] = reached;
    send(batch);
  }
  window.addEventListener("message", function (ev) {
    var origin = String(ev.origin || "");
    if (!/^https:\/\/www\.(tiktok\.com|youtube-nocookie\.com|youtube\.com)$/.test(origin)) return;
    var fs = frames(),
      f = null;
    for (var i = 0; i < fs.length; i++)
      if (fs[i].contentWindow === ev.source) {
        f = fs[i];
        break;
      }
    if (!f) return;
    var video = f.getAttribute("data-video"),
      data = ev.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (e) {
        return;
      }
    }
    if (!data || typeof data !== "object") return;
    if (origin.indexOf("tiktok") !== -1) {
      // player/v1: { "x-tiktok-player": true, type: "onStateChange" | "onCurrentTime", value } — 1 playing, 0 ended
      if (data.type === "onStateChange" && (data.value === 1 || data.value === "playing")) milestone(video, 0);
      if (data.type === "onCurrentTime" && data.value && data.value.duration > 0)
        milestone(video, (data.value.currentTime / data.value.duration) * 100);
      if (data.type === "onStateChange" && data.value === 0) milestone(video, 100);
    } else if (data.event === "infoDelivery" && data.info) {
      // YouTube: { event: "infoDelivery", info: { playerState, currentTime, duration } } — 1 playing, 0 ended
      var info = data.info;
      if (info.playerState === 1) milestone(video, 0);
      if (info.duration > 0 && info.currentTime != null) milestone(video, (info.currentTime / info.duration) * 100);
      if (info.playerState === 0) milestone(video, 100);
    }
  });
  // YouTube sends events only after subscribing (no external script needed); TikTok sends them by itself
  function subscribe() {
    frames().forEach(function (f, i) {
      if (f.src.indexOf("youtube") === -1 || f.__sub || !f.contentWindow) return;
      f.__sub = true;
      try {
        f.contentWindow.postMessage(JSON.stringify({ event: "listening", id: String(i + 1), channel: "widget" }), "*");
      } catch (e) {
        /* silently */
      }
    });
  }
  frames().forEach(function (f) {
    f.addEventListener("load", subscribe);
  });
  setTimeout(subscribe, 1500);
  setTimeout(subscribe, 5000);
  // Leaving the page: beforeunload — on link navigation Chromium delivers the beacon only from here; pagehide — iOS Safari;
  // visibilitychange — the tab was hidden. The server reduces repeats of one page load to the maximum, so no extra records.
  window.addEventListener("beforeunload", leave);
  window.addEventListener("pagehide", leave);
  depth();
  send([{ t: "view" }]);
})();
