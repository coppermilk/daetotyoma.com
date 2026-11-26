/* Плееры по нажатию (src/components/Player.astro): до нажатия на странице только обложка-ссылка a.player[data-src],
   по нажатию на её место встаёт оригинальный iframe сети с тем же адресом. Ctrl/Cmd/средняя кнопка — обычная ссылка
   в новой вкладке. Без JS карточка остаётся ссылкой на ролик. Внешний файл: CSP script-src 'self'. */
(function () {
  'use strict';
  document.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    var card = ev.target && ev.target.closest ? ev.target.closest('a.player[data-src]') : null;
    if (!card) return;
    var src = card.getAttribute('data-src') || '';
    if (!/^https:\/\/www\.(tiktok\.com|youtube-nocookie\.com|instagram\.com)\//.test(src)) return;
    ev.preventDefault();
    var box = document.createElement('div');
    var frame = document.createElement('iframe');
    for (var i = 0; i < card.attributes.length; i++) {
      var a = card.attributes[i];
      if (a.name === 'class' || a.name === 'style' || a.name.indexOf('data-astro-cid') === 0) box.setAttribute(a.name, a.value);
      if (a.name.indexOf('data-astro-cid') === 0) frame.setAttribute(a.name, a.value);
    }
    frame.src = src;
    frame.title = card.getAttribute('data-title') || '';
    frame.setAttribute('allow', card.getAttribute('data-allow') || 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    frame.setAttribute('allowfullscreen', '');
    var video = card.getAttribute('data-video');
    if (video) frame.setAttribute('data-video', video); // ключ досмотра для маячка public/t.js
    if (src.indexOf('youtube') !== -1) {
      // YouTube шлёт события досмотра только после подписки; маячок подписывает лишь плееры, что были при загрузке страницы
      frame.addEventListener('load', function () {
        try { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: video || 'yt', channel: 'widget' }), '*'); } catch (e) { /* молча */ }
      });
    }
    box.appendChild(frame);
    card.parentNode.replaceChild(box, card);
    frame.focus();
  });
})();
