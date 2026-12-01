// «Автопостинг» (/admin/publish/queue/, functions/_lib/autopost.mjs): выбор ролика с Google Диска через Google Picker с правом drive.file.
// Токен доступа даёт вход Google Identity Services (окно Google, клиент — тот же, что у входа в YouTube); Picker показывает Диск,
// выбранный файл и токен уходят скрытыми полями обычной формы — копию в хранилище делает воркер social. Скрипт внешний
// (CSP: script-src 'self' и Google только на этой странице), без обработчиков в атрибутах.
(() => {
  "use strict";
  const form = document.getElementById("ap");
  if (!form) return;
  document.documentElement.classList.add("js");
  const pick = document.getElementById("ap-pick"), name = document.getElementById("ap-name"), go = document.getElementById("ap-go");
  const at = document.getElementById("ap-at");
  const cfg = { key: form.dataset.key, client: form.dataset.client, app: form.dataset.app, scope: form.dataset.scope };
  let token = null;

  // Время по умолчанию — завтра в 17:00 по часам телефона (окно публикаций Тёмы — docs/FEEDS.md, FRESH_SLOTS)
  if (at && !at.value) {
    const d = new Date(Date.now() + 86_400_000);
    d.setHours(17, 0, 0, 0);
    const p = (n) => String(n).padStart(2, "0");
    at.value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  const load = (src) => new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = src; s.async = true; s.onload = ok; s.onerror = () => fail(new Error(`не загрузился ${src}`));
    document.head.appendChild(s);
  });
  const say = (t) => { if (name) name.textContent = t; };

  async function ready() {
    if (!window.gapi) await load("https://apis.google.com/js/api.js");
    if (!window.google?.accounts?.oauth2) await load("https://accounts.google.com/gsi/client");
    if (!window.google?.picker) await new Promise((ok) => window.gapi.load("picker", ok));
  }
  const getToken = () => new Promise((ok, fail) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: cfg.client, scope: cfg.scope,
      callback: (r) => (r && r.access_token ? ok(r.access_token) : fail(new Error(r?.error || "вход в Google не завершён"))),
      error_callback: (e) => fail(new Error(e?.message || e?.type || "окно входа Google закрыто")),
    });
    client.requestAccessToken({ prompt: token ? "" : "consent" });
  });

  function showPicker() {
    const P = window.google.picker;
    const view = new P.DocsView(P.ViewId.DOCS_VIDEOS).setIncludeFolders(true).setSelectFolderEnabled(false);
    new P.PickerBuilder()
      .setDeveloperKey(cfg.key).setAppId(cfg.app).setOAuthToken(token).setLocale("ru")
      .addView(view).addView(new P.DocsUploadView())
      .setCallback((data) => {
        if (data[P.Response.ACTION] !== P.Action.PICKED) return;
        const doc = data[P.Response.DOCUMENTS]?.[0];
        if (!doc) return;
        form.elements.file_id.value = doc[P.Document.ID];
        form.elements.access_token.value = token;
        say(doc[P.Document.NAME] || "файл выбран");
        go.disabled = false;
      })
      .build().setVisible(true);
  }

  pick?.addEventListener("click", async () => {
    pick.disabled = true;
    try {
      await ready();
      token = await getToken();
      showPicker();
    } catch (err) {
      say(`Не вышло: ${err.message}`);
    } finally { pick.disabled = false; }
  });

  form.addEventListener("submit", (e) => {
    if (!form.elements.file_id.value) { e.preventDefault(); say("Сначала выберите ролик на Диске"); return; }
    if (!form.querySelector('input[name="networks"]:checked')) { e.preventDefault(); say("Отметьте хотя бы одну сеть"); return; }
    const t = new Date(at.value);
    if (Number.isNaN(t.getTime())) { e.preventDefault(); say("Укажите время"); return; }
    form.elements.at_iso.value = t.toISOString();
    go.disabled = true;
    go.textContent = "Копирую в хранилище…";
  });
})();
