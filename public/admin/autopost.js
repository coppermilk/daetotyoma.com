// «Content» → «Queue» (/admin/content/queue/, functions/_lib/publish.mjs): picking a video from Google Drive with Google Picker
// and the drive.file scope. The access token comes from a Google Identity Services sign-in (Google's window, the same client as the
// YouTube sign-in); Picker shows Drive, the chosen file and the token go in hidden fields of a plain form, and the social worker
// copies it to storage. The server computes the time in Vienna («ближайший слот», «сегодня в 17:00» or a custom
// «ДД.ММ.ГГГГ ЧЧ:ММ»), so the phone clock does not matter.
// An external script file (CSP: script-src 'self', Google only on this page), no handlers in attributes.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const form = document.getElementById("ap");
  if (!form) return;
  document.documentElement.classList.add("js");
  const pick = document.getElementById("ap-pick"),
    name = document.getElementById("ap-name"),
    go = document.getElementById("ap-go"),
    err = document.getElementById("ap-err");
  const cfg = { key: form.dataset.key, client: form.dataset.client, app: form.dataset.app, scope: form.dataset.scope };
  const custom = form.elements.at_text;
  let token = null;

  const load = (src) =>
    new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = ok;
      s.onerror = () => fail(new Error(phrase("clientAutopost.loadFailed", { src })));
      document.head.appendChild(s);
    });
  const say = (t) => {
    if (name) name.textContent = t;
  };
  const complain = (t) => {
    if (err) err.textContent = t;
  };

  async function ready() {
    if (!window.gapi) await load("https://apis.google.com/js/api.js");
    if (!window.google?.accounts?.oauth2) await load("https://accounts.google.com/gsi/client");
    if (!window.google?.picker) await new Promise((ok) => window.gapi.load("picker", ok));
  }
  const getToken = () =>
    new Promise((ok, fail) => {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: cfg.client,
        scope: cfg.scope,
        callback: (r) =>
          r && r.access_token
            ? ok(r.access_token)
            : fail(new Error(r?.error || phrase("clientAutopost.googleUnfinished"))),
        error_callback: (e) => fail(new Error(e?.message || e?.type || phrase("clientAutopost.googleClosed"))),
      });
      client.requestAccessToken({ prompt: token ? "" : "consent" });
    });

  function showPicker() {
    const P = window.google.picker;
    const view = new P.DocsView(P.ViewId.DOCS_VIDEOS).setIncludeFolders(true).setSelectFolderEnabled(false);
    new P.PickerBuilder()
      .setDeveloperKey(cfg.key)
      .setAppId(cfg.app)
      .setOAuthToken(token)
      .setLocale("ru")
      .addView(view)
      .addView(new P.DocsUploadView())
      .setCallback((data) => {
        if (data[P.Response.ACTION] !== P.Action.PICKED) return;
        const doc = data[P.Response.DOCUMENTS]?.[0];
        if (!doc) return;
        form.elements.file_id.value = doc[P.Document.ID];
        form.elements.access_token.value = token;
        say(doc[P.Document.NAME] || phrase("clientAutopost.fileChosen"));
        check();
      })
      .build()
      .setVisible(true);
  }

  pick?.addEventListener("click", async () => {
    pick.disabled = true;
    try {
      await ready();
      token = await getToken();
      showPicker();
    } catch (e) {
      say(phrase("clientAutopost.failed", { error: e.message }));
    } finally {
      pick.disabled = false;
    }
  });

  // custom time: the field turns on its own switch; the format is checked before sending, in words next to the button
  const AT = /^\d{1,2}\.\d{1,2}\.\d{4}[ ,]+\d{1,2}[:.]\d{2}$/;
  custom?.addEventListener("focus", () => {
    const r = form.querySelector('input[name="when"][value="custom"]');
    if (r) r.checked = true;
    check();
  });
  /** What prevents sending, in words; empty means it can be sent. */
  function problem() {
    if (!form.elements.file_id.value) return phrase("clientAutopost.needFile");
    if (!form.querySelector('input[name="networks"]:checked')) return phrase("clientAutopost.needNetwork");
    const when = form.querySelector('input[name="when"]:checked')?.value;
    if (when === "custom" && !AT.test(custom.value.trim())) return phrase("clientAutopost.badTime");
    return "";
  }
  function check() {
    const p = problem();
    complain(p || phrase("clientAutopost.ready"));
    custom?.setAttribute("aria-invalid", String(p === phrase("clientAutopost.badTime")));
    return p;
  }
  form.addEventListener("input", check);
  form.addEventListener("change", check);

  // character counter on captions: how many are left before the network's limit
  for (const ta of form.querySelectorAll("textarea[maxlength]")) {
    const note = document.createElement("small");
    note.className = "muted pb-count";
    const show = () => {
      note.textContent = ta.value.length
        ? phrase("clientAutopost.count", { used: ta.value.length, max: ta.maxLength })
        : "";
    };
    ta.addEventListener("input", show);
    ta.after(note);
    show();
  }

  form.addEventListener("submit", (e) => {
    const p = check();
    if (p) {
      e.preventDefault();
      say(p);
      return;
    }
    go.disabled = true;
    go.textContent = phrase("clientAutopost.copying");
  });
})();
