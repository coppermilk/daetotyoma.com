// «Подключение» роли к будильнику — блок карточки роли в «Штате» (/admin/dashboard/?view=staff&role=<id>) и команда реестра wake.
// Для роли: ссылка прямо на её запланированную задачу в Claude Code, имя окружения, имя секрета Cloudflare и четыре признака
// подключения (адрес запуска · токен запуска · последний настоящий запуск · вход роли на сайт по её токену) с одной фразой
// «что делать дальше» и шагами подключения. Токенов здесь нет вообще: ни ввода, ни хранения, ни в ответе команды (правило 9:
// секреты только в Cloudflare). Адреса задач — shared/wake.mjs, токены и журнал запусков — воркер go (GET /api/wake), роли — команда team.
// Чистые функции без сети (wakeRows, nextStep, wakeBlock) — для тестов; запросы к воркеру делает команда в commands.mjs.
import { esc, when, ARROW } from "./html.mjs";
import { routineFor, routinePage, envName, TOKENS_VAR, FIRE_TOKEN_PREFIX } from "../../shared/wake.mjs";

const isAgent = (r) => r.kind !== "human" && r.kind !== "owner" && r.mode !== "human";
const isHired = (r) => r.state === "active";

/** Одна фраза «что делать дальше» по состоянию роли и признакам. */
export function nextStep(row) {
  const { state, lamps: l } = row;
  if (state === "planned") return "Не нанята — подключать рано. Нанять: «Штат» → карточка роли → «Нанять».";
  if (state === "paused") return "На паузе — будильник её не будит. Снять паузу: «Штат» → карточка роли.";
  if (!row.has_token) return "У роли нет токена для сайта (MCP): «Штат» → карточка роли → «выдать токен».";
  if (l.address === "none") return "Нет адреса рутины: создать задачу site:<id> с триггером API (Generate token) и вписать её адрес в поле «Адрес рутины» ниже.";
  if (l.token === "unknown") return "Воркер go не ответил: какие токены запуска у него есть, сейчас неизвестно.";
  if (l.token === "broken") return `Файл токенов (секрет ${row.token_secret} воркера go) не разобран: ${row.file_error}`;
  if (l.token === "none") return `Нет токена запуска: выпустить его в рутине (триггер API → Generate token) и дописать в файл токенов — секрет ${row.token_secret} воркера go, строка "${row.token_key}": "токен".`;
  if (l.token === "odd") return `Токен запуска не похож на токен платформы (он начинается с ${FIRE_TOKEN_PREFIX}) — скорее всего вставлен не тот: токен роли или адрес. Выпустить новый в рутине и заменить строку "${row.token_key}" в файле токенов (секрет ${row.token_secret}).`;
  if (l.fire === "bad") return `Платформа не приняла последний запуск (HTTP ${row.fire?.http ?? "—"}): токен отозван или выпущен для другой рутины. Выпустить токен заново и заменить строку "${row.token_key}" в файле токенов (секрет ${row.token_secret}).`;
  if (l.fire === "none") return "Всё на месте. Осталось проверить пуск (кнопка ниже): он создаст одну настоящую сессию роли.";
  if (l.mcp === "none") return "Запуск проходит, но роль ещё ни разу не вошла на сайт по токену: проверьте секрет окружения (Authorization, Bearer) и доступ окружения к daetotyoma.com.";
  return "Подключена: запуск проходит, роль входит на сайт.";
}

/** Строки страницы и команды wake. roles — из команды team; wake — ответ воркера GET /api/wake (null — не ответил). */
export function wakeRows({ roles = [], wake = null }) {
  const tokens = wake?.tokens || null; // воркер не ответил или старый, без поля tokens, — признаки токена и пуска «неизвестно»
  const last = wake?.last_fire || {};
  const fileError = wake?.file?.error || null; // файл токенов не разобрался: у всех ролей токен «ошибка», а не «нет»
  return roles.filter((r) => r.state !== "fired" && isAgent(r)).map((r) => {
    const rf = routineFor(r), trig = rf.trig, tk = tokens?.[r.id] || null, lf = last[r.id] || null; // адрес: из карточки (база), иначе стартовый
    const lamps = {
      address: trig ? "ok" : "none",
      token: !tokens ? "unknown" : fileError ? "broken" : !tk ? "none" : tk.shape === "ok" ? "ok" : "odd",
      fire: !tokens ? "unknown" : !lf ? "none" : lf.state === "sent" ? "ok" : "bad",
      mcp: r.last_seen_at ? "ok" : "none",
    };
    const row = {
      id: r.id, name: r.name, dept: r.dept || null, dept_name: r.dept_name || null, state: r.state, hired: isHired(r), has_token: !!r.has_token,
      routine: trig, routine_source: rf.source, routine_card: r.routine || null, routine_url: trig ? routinePage(trig) : null, env: envName(r.id), token_secret: TOKENS_VAR, token_key: r.id, file_error: fileError,
      token: tk ? { shape: tk.shape } : null, fire: lf, seen_at: r.last_seen_at || null, lamps,
      wake_cron: r.wake_cron || null, model: r.model || null, model_waits: !!r.model_waits,
    };
    row.ready = row.hired && row.has_token && Object.values(lamps).every((v) => v === "ok");
    row.next = nextStep(row);
    return row;
  });
}

// ---------- блок карточки роли ----------

const LAMP_TEXT = {
  address: { ok: "адрес: есть", none: "адреса нет" },
  token: { ok: "токен запуска: есть", none: "токена запуска нет", odd: "токен запуска: странный", broken: "файл токенов: ошибка", unknown: "токен запуска: неизвестно" },
  fire: { ok: (r) => `пуск: прошёл ${when(r.fire?.at, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`, none: "пуска не было", bad: (r) => `пуск: отказ HTTP ${r.fire?.http ?? "—"}`, unknown: "пуск: неизвестно" },
  mcp: { ok: (r) => `вход на сайт: ${when(r.seen_at, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`, none: "на сайт не входила" },
};
const lampCls = (v) => (v === "ok" ? "ok" : v === "bad" ? "bad" : v === "odd" ? "odd" : "none");
const lamp = (row, key) => {
  const t = LAMP_TEXT[key][row.lamps[key]];
  return `<span class="wk-l ${lampCls(row.lamps[key])}"><i aria-hidden="true"></i>${esc(typeof t === "function" ? t(row) : t)}</span>`;
};

function steps(row) {
  const link = row.routine_url ? `<a href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">рутина site:${esc(row.id)} ${ARROW}</a>` : "рутина роли";
  return `<ol>
<li><b>Токен роли для сайта.</b> Выше в этой карточке: «выдать токен» или «новый токен» — сайт покажет токен один раз и готовый промпт. «Новый токен» не нажимать дважды: второй гасит первый.</li>
<li><b>Окружение <code>${esc(row.env)}</code></b> (Claude Code → выбор окружения → шестерёнка): доступ в сеть — добавить <code>daetotyoma.com</code>; сетевой секрет для daetotyoma.com — заголовок Authorization, тип Bearer, значение — токен роли из шага 1 (только токен, без слова Bearer).</li>
<li><b>Рутина:</b> ${link} → Edit: вставить промпт из шага 1 и вписать зону, метрику и расписание; в триггерах оставить или добавить API (расписание задаётся ниже, в поле «Расписание»: Schedule-триггер у рутины тогда убрать, иначе запуск двойной) → «Generate token». Токен запуска виден один раз — скопируйте его сразу. Если рутину завели заново, её новый адрес (ссылка или <code>trig_…</code>) вписывается в поле «Адрес рутины» выше.</li>
<li><b>Файл токенов воркера go</b> (Cloudflare → Workers → daetotyoma-go → Settings → Variables and secrets, секрет <code>${esc(row.token_secret)}</code>): в JSON-объект дописать строку <code>"${esc(row.token_key)}": "токен запуска из шага 3"</code> → Deploy. Образец файла — <code>wake-tokens.example.json</code> в репозитории, проверка — <code>npm run wake:tokens</code>. Адрес запуска вписывать не надо: он берётся из поля «Адрес рутины».</li>
<li><b>Проверка:</b> открыть эту карточку снова и нажать «Проверить пуск». Лампочки «токен запуска» и «пуск» позеленеют; «вход на сайт» — когда роль первый раз выполнится и зайдёт по своему токену.</li>
</ol>`;
}

/** Поле «Адрес рутины»: id (trig_…) или ссылка на рутину; Тёма правит его здесь, без кода и деплоя. Пустое поле возвращает стартовый адрес из
 *  репозитория (shared/wake.mjs). Форма уходит на POST /wake/<id>/routine → команда team_update. Токенов в форме нет и быть не может. */
function addressForm({ row, base }) {
  const src = row.routine_source === "card" ? "задан в этой карточке" : row.routine_source === "start" ? "стартовый, из репозитория" : "не задан";
  const back = row.routine_source === "card" ? " Пустое поле — вернуть стартовый адрес из репозитория." : "";
  return `<form method="post" action="${esc(base)}/wake/${esc(row.id)}/routine" data-og class="wk-addr">
<label class="kb-fld"><span>Адрес рутины <small>(${esc(src)})</small></span><input name="routine" value="${esc(row.routine_card || "")}" placeholder="${esc(row.routine || "trig_… или ссылка на рутину")}" maxlength="200" autocomplete="off" spellcheck="false" aria-label="Адрес рутины"></label>
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-btn" type="submit">Сохранить адрес</button></div>
<small class="muted">Ссылка на страницу рутины (claude.ai/code/routines/…) или её id <code>trig_…</code>.${back}</small>
</form>`;
}

/** Расписание и модель роли (команда team_wake): форма Тёмы в карточке; руководители и ceo меняют то же через MCP у своих подчинённых.
 *  Пока модель не выставлена в рутине — пометка «ждёт Тёму» и кнопка «Модель выставлена». */
function planForm({ row, base }) {
  const waits = row.model_waits ? `<p class="wk-wait" role="status"><b>Ждёт Тёму:</b> выставить в рутине модель «${esc(row.model)}»${row.routine_url ? ` — <a href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">открыть рутину ${ARROW}</a>` : ""}, затем нажать «Модель выставлена».</p>
<form method="post" action="${esc(base)}/wake/${esc(row.id)}/plan" data-og><input type="hidden" name="model_ok" value="1"><button class="kb-btn" type="submit">Модель выставлена</button></form>` : "";
  return `<form method="post" action="${esc(base)}/wake/${esc(row.id)}/plan" data-og class="wk-addr wk-plan">
<label class="kb-fld"><span>Расписание <small>(cron по Вене)</small></span><input name="cron" value="${esc(row.wake_cron || "")}" placeholder="0 9,15 * * 1-5" maxlength="80" autocomplete="off" spellcheck="false" aria-label="Расписание, cron по Вене"></label>
<label class="kb-fld"><span>Модель <small>(как в селекторе рутины)</small></span><input name="model" value="${esc(row.model || "")}" maxlength="40" autocomplete="off" spellcheck="false" aria-label="Модель роли"></label>
<p class="kb-err" role="alert"></p><div class="kb-mbtns"><button class="kb-btn" type="submit">Сохранить расписание и модель</button></div>
<small class="muted">«минута час * * дни»: минута 0, 15, 30 или 45, не чаще раза в час; пусто — роль будят только события доски. Плановый запуск идёт через те же паузы, потолки и стоп, что все сигналы; Schedule-триггер у рутины тогда убрать. Модель сайт выставить не может — сменили здесь, щелчок в рутине делает Тёма.</small>
</form>${waits}`;
}

/** Блок «Подключение» карточки роли. row — строка wakeRows (null — состояние не получено: тогда только ссылка на рутину);
 *  dry — воркер в сухом режиме (запуски пишутся в журнал, но не отправляются). Форма проверки пуска — через data-og: со скриптом
 *  открытая окном карточка отправляет её без перезагрузки, с «Да, точно» вторым нажатием (это расход). */
export function wakeBlock({ row = null, id, base = "/admin/dashboard", dry = false, routine = null }) {
  if (!row) {
    const trig = routineFor({ id, routine }).trig;
    return `<h3>Подключение</h3><p class="muted">${trig ? `Рутина роли: <a href="${esc(routinePage(trig))}" target="_blank" rel="noopener noreferrer">${esc(envName(id))} ${ARROW}</a>. ` : ""}Состояние подключения не получено: воркер go не ответил.</p>`;
  }
  const open = row.routine_url ? `<a class="kb-btn" href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">Открыть рутину ${ARROW}</a>` : "";
  const canTest = row.hired && row.lamps.address === "ok" && row.lamps.token !== "none" && row.lamps.token !== "unknown";
  const test = canTest
    ? `<form method="post" action="${esc(base)}/wake/${esc(row.id)}/test" data-og data-confirm="${esc("Создаст одну настоящую сессию роли в Claude Code — это расход. Тихие часы и паузы между запусками не действуют. Роль получит указатель «ручной запуск из админки».")}"><button type="submit" class="kb-btn">Проверить пуск</button></form>`
    : "";
  const addr = addressForm({ row, base });
  return `<h3>Подключение</h3><div class="wk" id="wk-${esc(row.id)}">
<div class="wk-lamps">${["address", "token", "fire", "mcp"].map((k) => lamp(row, k)).join("")}</div>
<p class="wk-next">${esc(row.next)}</p>
<div class="wk-act">${open}${test}</div>
${addr}
${planForm({ row, base })}
${dry ? '<p class="muted wk-names">Воркер в сухом режиме (WAKE_DRY_RUN): запуски пишутся в журнал, но не отправляются.</p>' : ""}<p class="wk-names">окружение <code>${esc(row.env)}</code> · файл токенов <code>${esc(row.token_secret)}</code> · строка <code>${esc(row.token_key)}</code>${row.routine ? ` · рутина <code>${esc(row.routine)}</code>` : ""}</p>
<details class="wk-steps"><summary>Как подключить, по шагам</summary>${steps(row)}</details>
</div>`;
}

export const WAKE_CSS = `
.wk-lamps{display:flex;flex-wrap:wrap;gap:4px 14px;margin:0 0 2px}
.wk-l{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--mute)}.wk-l i{flex:none;width:8px;height:8px;border-radius:50%;background:var(--line2)}
.wk-l.ok{color:var(--text)}.wk-l.ok i{background:var(--ok)}.wk-l.bad{color:var(--text)}.wk-l.bad i{background:var(--bad)}.wk-l.odd{color:var(--text)}.wk-l.odd i{background:var(--warn)}
.wk-next{margin:6px 0 8px;overflow-wrap:anywhere}
.wk-act{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px}.wk-act form{margin:0}.wk-act a.kb-btn{display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.wk-names{margin:8px 0 0;font-size:12px;color:var(--mute);overflow-wrap:anywhere}
.wk-addr{margin:10px 0 0}.wk-addr .kb-fld{display:block}.wk-addr .kb-fld>span small{display:inline;margin:0 0 0 4px;color:var(--mute);font-weight:400}.wk-addr input{width:100%;box-sizing:border-box;font-family:var(--mono,monospace);font-size:13px}.wk-addr .kb-mbtns{margin:6px 0 4px}
.wk-plan .kb-fld+.kb-fld{margin-top:6px}.wk-wait{margin:8px 0 6px;overflow-wrap:anywhere}
.wk-steps{margin-top:8px}.wk-steps ol{margin:8px 0 0;padding-left:1.3em}.wk-steps li{margin:6px 0;overflow-wrap:anywhere}
@media(max-width:600px){.wk-addr input{font-size:16px;min-height:40px}.wk-act a.kb-btn{min-height:40px;padding-top:0;padding-bottom:0}.wk-act .kb-btn{min-height:40px}.wk-steps summary{display:inline-flex;align-items:center;min-height:36px}}
`;
