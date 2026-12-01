// «Автопостинг» (/admin/autopost/) — первая вкладка админки (слова Тёмы 29.11.2026, №273): представление команд autopost_queue,
// autopost_add, autopost_cancel реестра (commands.mjs, этап 1 плана #1546, задача №374). Очередь и файл живут у воркера social
// (workers/social/src/autopost.mjs). Выбор файла — Google Picker с правом drive.file: его ведёт внешний скрипт public/admin/autopost.js
// (CSP: скрипты только файлами; Google — только на этой странице), он кладёт id файла и токен в скрытые поля обычной формы.
import { esc, fmtN, when, shell } from "./html.mjs";

export const NETWORK_NAMES = { youtube: "YouTube", instagram: "Instagram", facebook: "Facebook", threads: "Threads", tiktok: "TikTok", pinterest: "Pinterest", x: "X", snapchat: "Snapchat" };
const STATUS = { copying: ["копируется", "warn"], ready: ["готов", "up"], error: ["ошибка", "down"], cancelled: ["отменён", "muted"] };

// Только этой странице — скрипты и окна Google (Picker и вход Google Identity Services); остальная админка их не пускает.
// Referrer — с адресом сайта: ключ Picker ограничен по HTTP-referrer, без него Google отвечает «ключ не принят».
export const AUTOPOST_CSP = "default-src 'none'; script-src 'self' https://apis.google.com https://accounts.google.com; frame-src https://docs.google.com https://drive.google.com https://accounts.google.com https://content.googleapis.com; connect-src 'self' https://accounts.google.com https://www.googleapis.com; style-src 'unsafe-inline' https://accounts.google.com; img-src https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": AUTOPOST_CSP };

const STYLE = `<style>
.ap-form{display:grid;gap:14px}.ap-form label.t{display:block;font-weight:600;margin-bottom:6px}
.ap-file{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.ap-file button{min-height:44px}
.ap-nets{display:flex;flex-wrap:wrap;gap:6px 14px;border:0;margin:0;padding:0}.ap-nets label{display:inline-flex;align-items:center;gap:6px;min-height:36px}
.ap-form input[type=datetime-local]{font:inherit;font-size:16px;padding:8px 10px;border:1px solid var(--line2);border-radius:6px;background:var(--field);color:var(--text);max-width:100%;box-sizing:border-box}
.ap-form textarea{min-height:90px}.ap-cap{max-width:28ch;overflow-wrap:anywhere}.ap-q td{overflow-wrap:anywhere}.ap-q table{width:100%}
html:not(.js) .ap-needs-js{display:none}
</style>`;

const netList = (ids = []) => ids.map((n) => NETWORK_NAMES[n] || n).join(", ");
const size = (b) => (b ? `${fmtN(b / 1024 ** 2)} МБ` : "");

export function autopostView({ q, msg = "", error = "" }) {
  const intro = `<h1>Автопостинг</h1><p class="muted">Ролик с Google Диска — в очередь: сети, время, подпись. Этап 1: очередь и копия файла в хранилище; публикация в сети по графику — следующий этап. JSON — <a href="/admin/api/autopost_queue">/admin/api/autopost_queue</a>.</p>`;
  if (!q) return shell({ title: "Автопостинг", body: `${STYLE}${intro}<p class="msg">${esc(error || "Очередь не получена.")}</p>`, current: "/admin/autopost/", msg, head: "" });
  const warns = [
    !q.storage && "У воркера social нет хранилища R2 (привязка AUTOPOST): ставить ролики можно будет после слияния PR этапа 1 и создания бакета — docs/DEPLOY.md.",
    !q.picker?.configured && `Выбор файла с Диска не настроен: нет — ${esc((q.picker?.missing || []).join(", "))} (docs/SECRETS.md, воркер social).`,
  ].filter(Boolean).map((w) => `<p class="msg">${w}</p>`).join("");
  const p = q.picker || {};
  const nets = (q.networks || Object.keys(NETWORK_NAMES)).map((n) => `<label><input type="checkbox" name="networks" value="${esc(n)}"> ${esc(NETWORK_NAMES[n] || n)}</label>`).join("");
  const form = `<div class="card"><h2>Поставить ролик</h2>
<form id="ap" class="ap-form" method="post" action="/admin/autopost" data-key="${esc(p.key || "")}" data-client="${esc(p.client_id || "")}" data-app="${esc(p.app_id || "")}" data-scope="${esc(p.scope || "")}">
<input type="hidden" name="file_id" value=""><input type="hidden" name="access_token" value=""><input type="hidden" name="at_iso" value="">
<div><span class="t" style="font-weight:600">Ролик</span><div class="ap-file"><button type="button" id="ap-pick" class="ap-needs-js"${p.configured ? "" : " disabled"}>Выбрать на Диске</button><span id="ap-name" class="muted">файл не выбран</span></div>
<noscript><p class="muted">Выбор файла с Диска работает со скриптами браузера.</p></noscript></div>
<fieldset class="ap-nets"><legend class="t" style="font-weight:600;margin-bottom:6px">Сети</legend>${nets}</fieldset>
<div><label class="t" for="ap-at">Когда</label><input id="ap-at" type="datetime-local" name="at" required></div>
<div><label class="t" for="ap-cap">Подпись</label><textarea id="ap-cap" name="caption" maxlength="2200"></textarea></div>
<div><button type="submit" id="ap-go" disabled>Поставить в очередь</button></div>
</form></div>`;
  const items = q.items || [];
  const rows = items.map((x) => {
    const [label, cls] = STATUS[x.status] || [x.status, "muted"];
    const cancel = x.status === "copying" || x.status === "ready" || x.status === "error"
      ? `<form method="post" action="/admin/autopost/cancel"><input type="hidden" name="id" value="${esc(x.id)}"><button type="submit" class="light">убрать</button></form>` : "";
    return `<tr><td><b>${esc(x.name || x.drive_id)}</b><br><span class="muted">${esc(size(x.size))}</span><span class="m-only muted"><br>${esc(netList(x.networks))}</span></td><td>${esc(when(x.at))}<span class="m-only"><br><span class="${cls}">${esc(label)}</span>${x.error ? `<br><span class="muted">${esc(x.error)}</span>` : ""}<br>${cancel}</span></td><td class="m-hide">${esc(netList(x.networks))}</td><td class="m-hide ap-cap">${esc((x.caption || "").slice(0, 140))}</td><td class="m-hide"><span class="${cls}">${esc(label)}</span>${x.error ? `<br><span class="muted">${esc(x.error)}</span>` : ""}</td><td class="m-hide">${cancel}</td></tr>`;
  }).join("");
  const c = q.counts || {};
  const queue = `<div class="card ap-q"><h2>Очередь</h2><p class="muted">готовы ${fmtN(c.ready || 0)} · копируются ${fmtN(c.copying || 0)} · ошибок ${fmtN(c.error || 0)}${q.next_at ? ` · ближайшая ${esc(when(q.next_at))}` : ""}</p>${items.length ? `<table><tr><th>Ролик</th><th>Когда</th><th class="m-hide">Сети</th><th class="m-hide">Подпись</th><th class="m-hide">Статус</th><th class="m-hide"></th></tr>${rows}</table>` : `<p class="muted">Пока пусто.</p>`}</div>`;
  return shell({ title: "Автопостинг", body: `${STYLE}${intro}${warns}${form}${queue}`, current: "/admin/autopost/", msg, head: `<script src="/admin/autopost.js" defer></script>` });
}

export const autopostPage = (opts) => new Response(autopostView(opts), { status: 200, headers: HEADERS });
