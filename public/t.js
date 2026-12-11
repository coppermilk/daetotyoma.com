/* Маячок поведения сайта «Да это Тёма» (решение Тёмы: видеть, сколько раз каждый человек нажимал на каждую кнопку и сколько
   времени был на страницах). Шлёт события в наш же сервис (адрес в data-endpoint у <script>), без куки и без отпечатка устройства;
   человек — код на сутки, который считает сервер. Уважает Do Not Track и Global Privacy Control. В браузере посетителя не
   сохраняется ничего. Единственная запись — метка владельца: Тёма сам открывает /?own=1 на своём устройстве, и его заходы идут
   отдельной строкой, а не в «посетители»; /?own=0 снимает метку.
   События: view — страница открыта; click — нажатие на ссылку, кнопку или раскрывашку (подпись и адрес); leave — уход со
   страницы: активное время (пока вкладка видна) в мс и максимальная глубина прокрутки в процентах; play — ролик TikTok или YouTube
   в плеере на странице: «сеть:id» и рубеж 0/25/50/75/100 % (плееры сообщают это странице через postMessage). К view идут хвост адреса
   (?s=, utm_) как метка источника и размер экрана. Форма брифа сообщает странице событием brief:sent, что бриф принят, — это цель
   «Отправить бриф». Описание — docs/ANALYTICS.md. */
(function () {
  "use strict";
  var nav = window.navigator;
  if (!nav || nav.webdriver || nav.doNotTrack === "1" || window.doNotTrack === "1" || nav.globalPrivacyControl) return;
  var script = document.currentScript;
  var endpoint = script && script.getAttribute("data-endpoint");
  if (!endpoint) return;
  // метка владельца: ставится и снимается только ссылкой ?own=1 / ?own=0 на этом устройстве; у остальных посетителей ничего не пишется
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
  // q — хвост адреса посадочной страницы (?s=…, utm_…): метка источника визита; экран — чтобы знать, на чём смотрят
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
      /* ниже — fetch */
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
      /* молча */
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
  // бриф принят сервером (форма в BriefForm.astro шлёт это событие после ответа «ок»): цель сайта, не нажатие кнопки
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
  // Досмотр роликов: плееры TikTok (player/v1) и YouTube сообщают состояние и время через postMessage; пишем рубежи
  // 0 / 25 / 50 / 75 / 100 % по ключу data-video у iframe, каждый рубеж один раз за загрузку страницы. Instagram так не умеет.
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
      // player/v1: { "x-tiktok-player": true, type: "onStateChange" | "onCurrentTime", value } — 1 играет, 0 закончился
      if (data.type === "onStateChange" && (data.value === 1 || data.value === "playing")) milestone(video, 0);
      if (data.type === "onCurrentTime" && data.value && data.value.duration > 0)
        milestone(video, (data.value.currentTime / data.value.duration) * 100);
      if (data.type === "onStateChange" && data.value === 0) milestone(video, 100);
    } else if (data.event === "infoDelivery" && data.info) {
      // YouTube: { event: "infoDelivery", info: { playerState, currentTime, duration } } — 1 играет, 0 закончился
      var info = data.info;
      if (info.playerState === 1) milestone(video, 0);
      if (info.duration > 0 && info.currentTime != null) milestone(video, (info.currentTime / info.duration) * 100);
      if (info.playerState === 0) milestone(video, 100);
    }
  });
  // YouTube отдаёт события только после подписки (внешний скрипт не нужен); TikTok шлёт их сам
  function subscribe() {
    frames().forEach(function (f, i) {
      if (f.src.indexOf("youtube") === -1 || f.__sub || !f.contentWindow) return;
      f.__sub = true;
      try {
        f.contentWindow.postMessage(JSON.stringify({ event: "listening", id: String(i + 1), channel: "widget" }), "*");
      } catch (e) {
        /* молча */
      }
    });
  }
  frames().forEach(function (f) {
    f.addEventListener("load", subscribe);
  });
  setTimeout(subscribe, 1500);
  setTimeout(subscribe, 5000);
  // Уход со страницы: beforeunload — Chromium при переходе по ссылке доставляет маячок только отсюда; pagehide — iOS Safari;
  // visibilitychange — свернули вкладку. Повторы одной загрузки сервер сводит к максимуму, лишних записей не будет.
  window.addEventListener("beforeunload", leave);
  window.addEventListener("pagehide", leave);
  depth();
  send([{ t: "view" }]);
})();
