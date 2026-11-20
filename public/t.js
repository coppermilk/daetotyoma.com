/* Маячок поведения сайта «Да это Тёма» (решение Тёмы: видеть, сколько раз каждый человек нажимал на каждую кнопку и сколько
   времени был на страницах). Шлёт события в наш же сервис (адрес в data-endpoint у <script>), без куки, без localStorage и без
   отпечатка устройства; человек — код на сутки, который считает сервер. Уважает Do Not Track и Global Privacy Control.
   События: view — страница открыта; click — нажатие на ссылку, кнопку или раскрывашку (подпись и адрес); leave — уход со
   страницы: активное время (пока вкладка видна) в мс и максимальная глубина прокрутки в процентах. Описание — docs/ANALYTICS.md. */
(function () {
  'use strict';
  var nav = window.navigator;
  if (!nav || nav.webdriver || nav.doNotTrack === '1' || window.doNotTrack === '1' || nav.globalPrivacyControl) return;
  var script = document.currentScript;
  var endpoint = script && script.getAttribute('data-endpoint');
  if (!endpoint) return;
  var session = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  var base = { h: location.hostname, p: location.pathname, r: document.referrer || '', s: session };
  var visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  var active = 0, maxScroll = 0, leaveSent = false;

  function send(events) {
    var body = JSON.stringify({ h: base.h, p: base.p, r: base.r, s: base.s, e: events });
    try {
      if (nav.sendBeacon && nav.sendBeacon(endpoint, body)) return;
    } catch (e) { /* ниже — fetch */ }
    try { fetch(endpoint, { method: 'POST', body: body, keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }).catch(function () {}); } catch (e) { /* молча */ }
  }
  function label(el) {
    var t = el.getAttribute('aria-label') || (el.textContent || '').replace(/\s+/g, ' ').trim() || el.getAttribute('title') || '';
    return t.slice(0, 80);
  }
  function tick() { if (visibleSince != null) { active += Date.now() - visibleSince; visibleSince = null; } }
  function depth() {
    var doc = document.documentElement, body = document.body;
    var height = Math.max(doc.scrollHeight, body ? body.scrollHeight : 0, 1);
    var seen = (window.pageYOffset || doc.scrollTop || 0) + window.innerHeight;
    var d = Math.round(Math.min(100, seen / height * 100));
    if (d > maxScroll) maxScroll = d;
  }
  function leave() {
    tick();
    if (leaveSent) return;
    leaveSent = true;
    depth();
    send([{ t: 'leave', v: Math.round(active), g: String(maxScroll) }]);
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('a, button, summary') : null;
    if (!el) return;
    send([{ t: 'click', g: label(el), u: el.href || '' }]);
  }, true);
  window.addEventListener('scroll', depth, { passive: true });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') leave();
    else { visibleSince = Date.now(); leaveSent = false; }
  });
  // Уход со страницы: beforeunload — Chromium при переходе по ссылке доставляет маячок только отсюда; pagehide — iOS Safari;
  // visibilitychange — свернули вкладку. Повторы одной загрузки сервер сводит к максимуму, лишних записей не будет.
  window.addEventListener('beforeunload', leave);
  window.addEventListener('pagehide', leave);
  depth();
  send([{ t: 'view' }]);
})();
