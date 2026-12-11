// Команды реестра — автопостинг и необратимое удаление ссылки. Реестр и правила — ../commands.mjs.
import { workerProblem, SOCIAL_NAME } from "../html.mjs";
import { isFull } from "../../../shared/org.mjs";
import { NAME_RE, ok, fail, fromGo, lower } from "./core.mjs";

export const commands = [
  {
    name: "autopost_add",
    title: "Поставить ролик в автопостинг",
    scope: "admin",
    ui: { page: "content.queue" },
    description:
      "Только Тёма: поставить ролик с Google Диска в очередь автопостинга — воркер social копирует файл в хранилище R2 по токену Google с правом drive.file (его даёт выбор файла на странице «Контент» → «Очередь»; токен не сохраняется). file_id — id файла Диска, networks — сети (youtube, instagram, facebook, threads, tiktok, pinterest, x, snapchat), at — время публикации (ISO), caption — подпись. Этап 1: в сети ещё не публикует.",
    input: {
      type: "object",
      required: ["file_id", "access_token", "networks", "at"],
      properties: {
        file_id: { type: "string", description: "id файла Google Диска" },
        access_token: { type: "string", description: "Токен Google с правом drive.file из выбора файла" },
        networks: {
          type: "array",
          items: { type: "string" },
          description: "Сети: youtube, instagram, facebook, threads, tiktok, pinterest, x, snapchat",
        },
        at: { type: "string", description: "Время публикации, ISO 8601 с часовым поясом" },
        caption: { type: "string", description: "Подпись, до 2200 знаков" },
        captions: {
          type: "object",
          description:
            "Своя подпись для сети (необязательно): { сеть: текст } — вместо общей, обрезается по пределу сети",
          additionalProperties: { type: "string" },
        },
      },
    },
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return fail("Ставить ролики в автопостинг может только Тёма");
      const r = await ctx.callSocial("/autopost/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_id: input.file_id,
          access_token: input.access_token,
          networks: input.networks,
          at: input.at,
          caption: input.caption,
          captions: input.captions,
        }),
        timeoutMs: 120_000,
      });
      return r.ok && r.data?.item ? ok(r.data) : fail(r.data?.error || workerProblem(r, SOCIAL_NAME), r.data);
    },
    summary: (d) => `«${d.item?.name || "ролик"}» в очереди: ${d.item?.networks?.join(", ")}, файл в хранилище`,
  },
  {
    name: "autopost_cancel",
    title: "Убрать ролик из автопостинга",
    scope: "admin",
    ui: { page: "content.queue" },
    description:
      "Только Тёма: отменить запись очереди автопостинга (id из autopost_queue); копия файла в хранилище удаляется, запись остаётся со статусом cancelled.",
    input: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string", description: "id записи из autopost_queue" } },
    },
    run: async (ctx, { id } = {}) => {
      if (!isFull(ctx.role)) return fail("Убирать ролики из автопостинга может только Тёма");
      if (!/^[a-z0-9-]{1,40}$/.test(String(id ?? ""))) return fail("Нужен id записи из autopost_queue");
      const r = await ctx.callSocial("/autopost/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      return r.ok && r.data?.item ? ok(r.data) : fail(r.data?.error || workerProblem(r, SOCIAL_NAME), r.data);
    },
    summary: (d) => `«${d.item?.name || d.item?.id}» убран из очереди`,
  },
  {
    name: "autopost_check",
    title: "Проверить Диск сейчас",
    scope: "admin",
    ui: { page: "content.queue" },
    description:
      "Только Тёма: проверить папку видеобиблиотеки Google Диска сейчас, не дожидаясь проверки раз в час, — новые видео копируются в хранилище и встают в очередь автопостинга на ближайшие слоты (подпись — имя файла как есть). Ответ: check (found — сколько новых файлов, added — имена) и очередь, как у autopost_queue.",
    input: { type: "object", properties: {} },
    run: async (ctx) => {
      if (!isFull(ctx.role)) return fail("Проверять Диск по кнопке может только Тёма; сама проверка идёт раз в час");
      const r = await ctx.callSocial("/autopost/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        timeoutMs: 120_000,
      });
      return r.ok && r.data?.check ? ok(r.data) : fail(r.data?.error || workerProblem(r, SOCIAL_NAME), r.data);
    },
    summary: (d) =>
      d.check?.added?.length ? `С Диска в очередь: ${d.check.added.join(", ")}` : "Новых роликов на Диске нет",
  },
  {
    name: "autopost_settings",
    title: "Настройки подхвата с Диска",
    scope: "admin",
    ui: { page: "content.queue" },
    description:
      "Только Тёма: папка Google Диска, из которой ролики сами встают в очередь автопостинга, расписание слотов и сети. folder — ссылка на папку или её id (пусто — подхват выключен; новая папка — в очередь идут только файлы, появившиеся после сохранения), days — дни недели (0 — вс … 6 — сб), from и to — окно слота по Вене (ЧЧ:ММ), networks — сети для роликов с Диска, publish — публиковать ли ролики очереди в сети по расписанию (не передано — остаётся как было). Очередь пересчитывается сразу.",
    input: {
      type: "object",
      required: ["days", "from", "to", "networks"],
      properties: {
        folder: { type: "string", description: "Ссылка на папку Google Диска или её id; пусто — выключить подхват" },
        days: { type: "array", items: { type: "integer" }, description: "Дни недели: 0 — вс, 1 — пн … 6 — сб" },
        from: { type: "string", description: "Начало слота по Вене, ЧЧ:ММ" },
        to: { type: "string", description: "Конец слота по Вене, ЧЧ:ММ" },
        networks: {
          type: "array",
          items: { type: "string" },
          description: "Сети: youtube, instagram, facebook, threads, tiktok, pinterest, x, snapchat",
        },
        publish: {
          type: "boolean",
          description: "true — публиковать ролики очереди в сети по расписанию, false — только копить очередь",
        },
      },
    },
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return fail("Менять настройки автопостинга может только Тёма");
      const r = await ctx.callSocial("/autopost/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folder: input.folder,
          days: input.days,
          from: input.from,
          to: input.to,
          networks: input.networks,
          publish: typeof input.publish === "boolean" ? input.publish : undefined,
        }),
      });
      return r.ok && r.data?.schedule ? ok(r.data) : fail(r.data?.error || workerProblem(r, SOCIAL_NAME), r.data);
    },
    summary: (d) =>
      `Слоты: дни ${d.schedule.days.join(", ")}, ${d.schedule.from}–${d.schedule.to} по Вене; папка Диска ${d.drive?.folder_id ? "задана" : "не задана"}`,
  },
  {
    name: "delete_link",
    title: "Удалить ссылку",
    scope: "admin",
    ui: { page: "analytics.links", danger: true },
    description:
      "Удалить имя короткой ссылки; её переходы остаются в архиве (удаляет их только срок хранения — 48 месяцев, суммы по дням без срока). Только Тёма — кнопкой админки или в MCP со входом владельца через OAuth; агентам недоступно.",
    input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    run: (ctx, { name } = {}) =>
      NAME_RE.test(lower(name))
        ? ctx.callGo(`/api/links/${lower(name)}`, { method: "DELETE" }).then(fromGo)
        : Promise.resolve(fail("Имя ссылки — латиница, цифры, дефис и одна косая черта")),
    confirm: (input) =>
      `Удалить короткую ссылку ${lower(input.name)}? Переходы по ней перестанут работать, архив переходов останется.`,
    summary: (d, ctx) => `Удалена ссылка «${d.deleted}»; её переходы остались в архиве`,
  },
];
