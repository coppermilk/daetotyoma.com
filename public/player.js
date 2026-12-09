/* Плеер по нажатию (решение Тёмы 09.12.2026, №576): Player.astro кладёт в кадр обложку с кнопкой `.facade`, а настоящий плеер
   сети (TikTok player/v1, YouTube, Instagram embed) создаётся здесь, когда на кнопку нажали. Нажатие — жест пользователя, поэтому
   TikTok и YouTube стартуют сразу (autoplay=1, у iframe allow="autoplay"); у Instagram такого параметра нет, там ещё одно нажатие.
   Маячок public/t.js узнаёт о новом iframe по событию player:open (подписка YouTube на события досмотра) и сам считает нажатие
   как click по подписи кнопки. Скрипт внешний, без разметки в атрибутах: CSP script-src 'self'. */
(function () {
  'use strict';
  function autoplay(src) {
    if (!/^https:\/\/www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed)\//.test(src) || /[?&]autoplay=/.test(src)) return src;
    return src + (src.indexOf('?') === -1 ? '?' : '&') + 'autoplay=1';
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var btn = t && t.closest ? t.closest('button.facade') : null;
    if (!btn) return;
    var src = btn.getAttribute('data-src'), box = btn.parentNode;
    // только плееры своих трёх сетей (те же адреса, что разрешены в CSP frame-src)
    if (!src || !box || !/^https:\/\/www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed|instagram\.com\/(reels?|p|tv))\//.test(src)) return;
    var f = document.createElement('iframe');
    f.src = autoplay(src);
    f.title = btn.getAttribute('data-title') || '';
    f.setAttribute('allow', btn.getAttribute('data-allow') || '');
    f.setAttribute('allowfullscreen', '');
    var video = btn.getAttribute('data-video');
    if (video) f.setAttribute('data-video', video);
    box.replaceChild(f, btn);
    try { f.focus(); } catch (e) { /* молча */ }
    try { document.dispatchEvent(new CustomEvent('player:open', { detail: f })); } catch (e) { /* молча */ }
  });
})();
