// The «Files» block (functions/_lib/files-page.mjs): file choice, a check before sending and upload by the file_put command through
// the board address (POST …/files). External script (CSP: script-src 'self'); without it the block shows the list and the upload
// form stays hidden.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const form = document.getElementById("file-form");
  const open = document.getElementById("file-attach");
  if (!form || !open) return;
  const status = document.getElementById("file-status");
  const input = form.elements.file;
  const max = Number(form.dataset.max) || 0;
  const types = (form.dataset.types || "").split(",");
  const say = (text) => {
    status.textContent = text;
  };
  open.hidden = false;
  open.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) input.focus();
  });

  /** File content in base64 without the data: URL prefix. */
  const read = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("read"));
      reader.readAsDataURL(file);
    });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = input.files && input.files[0];
    if (!file) return say(phrase("clientFiles.noFile"));
    const ext = file.name.split(".").pop().toLowerCase();
    if (!types.includes(ext)) return say(phrase("clientFiles.badType", { types: form.dataset.list }));
    if (file.size > max)
      return say(
        phrase("clientFiles.tooBig", { size: Math.round((file.size / 1024 / 1024) * 10) / 10, max: form.dataset.mb }),
      );
    const noteRaw = String(form.elements.note_id ? form.elements.note_id.value : "").trim();
    if (noteRaw && !/^\d{1,9}$/.test(noteRaw)) return say(phrase("clientFiles.noteBad"));
    const send = form.querySelector("button[type=submit]");
    send.disabled = true;
    say(phrase("clientFiles.sending"));
    try {
      const body = { name: file.name, mime: file.type, content_base64: await read(file) };
      if (noteRaw) body.note_id = Number(noteRaw);
      const r = await fetch(form.dataset.action, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) {
        say(data.error || phrase("clientFiles.failed", { status: r.status }));
        send.disabled = false;
        return;
      }
      const next = new URL(location.href);
      next.searchParams.set("msg", phrase("clientFiles.done", { name: file.name }));
      next.hash = "files";
      location.assign(next.toString());
    } catch (err) {
      say(
        err && err.message === "read" ? phrase("clientFiles.readFailed") : phrase("clientFiles.failed", { status: 0 }),
      );
      send.disabled = false;
    }
  });
})();
