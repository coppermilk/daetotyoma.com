// Команды реестра — действия с данными: склейка роликов, очередь, ссылки, синхронизации. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { cleanNames, changeDecision } from "../../../shared/sketch.mjs";
import { workerProblem, SOCIAL_NAME } from "../html.mjs";
import { isFull } from "../../../shared/org.mjs";
import { ok, fail, fromGo, fromSocial, text, MERGE_KEY, readMerge } from "./core.mjs";

export const commands = [
  {
    name: "video_merge",
    title: "Склеить или разделить ролики скетча",
    scope: "admin",
    ui: { page: "content.video" },
    brief: "Только Тёма: ручное решение по склейке роликов разных сетей в один скетч (action: merge, split, remove).",
    description:
      "Только Тёма: ручное решение по склейке роликов разных сетей в один скетч (раньше — правка файла data/merge_overrides.json руками). action: merge — считать копии одним скетчем, split — никогда не клеить их друг с другом, remove — убрать такое же решение, принятое раньше; kind (для remove) — merge или split. names — коды коротких ссылок копий (n7su53s; поле links команды video, часть после «/»), не меньше двух. Решения хранятся на сайте (KV), их отдаёт открытый /merge-overrides.json, сборка складывает их с файлом репозитория; правки главнее эвристик. Применяются при следующей сборке сайта.",
    schema: z.object({
      action: z.enum(["merge", "split", "remove"]),
      kind: z.enum(["merge", "split"]).describe("Для remove: какое решение убрать").optional(),
      names: z.array(z.string()).describe("Коды коротких ссылок копий, не меньше двух"),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return fail("Склейку роликов правит только Тёма");
      const kv = ctx.env?.ADMIN_KV;
      if (!kv) return fail("У сайта нет привязки KV ADMIN_KV: решение негде сохранить");
      const names = cleanNames(input.names);
      if (names.length < 2) return fail("names: нужны коды коротких ссылок хотя бы двух копий (например n7su53s)");
      const on = input.action !== "remove",
        kind = on ? input.action : input.kind;
      if (!["merge", "split"].includes(kind)) return fail("action: merge, split или remove (с kind: merge | split)");
      const { decisions, changed } = changeDecision(await readMerge(ctx.env), kind, names, on);
      if (changed) await kv.put(MERGE_KEY, JSON.stringify(decisions));
      return ok({ action: input.action, kind, names, changed, merge: decisions.merge, split: decisions.split });
    },
    summary: (d) =>
      d.changed
        ? `${d.action === "remove" ? "Решение убрано" : d.kind === "merge" ? "Склеено" : "Разделено"}: ${d.names.join(", ")} — применится при следующей сборке сайта`
        : d.action === "remove"
          ? "Такого решения нет"
          : "Такое решение уже записано",
  },
  // ---------- автопостинг (№374, план #1546): очередь и файл — у воркера social (workers/social/src/autopost.mjs) ----------
  {
    name: "autopost_queue",
    title: "Автопостинг",
    scope: "read",
    ui: { page: "content.queue" },
    brief: "Очередь автопостинга: ролики, подпись, сети, время публикации и статус каждой записи, расписание слотов.",
    description:
      "Очередь автопостинга: ролики с Google Диска, подпись, сети, время публикации (ISO, UTC) и статус — copying (копируется в хранилище), ready (файл в хранилище, ждёт публикации), publishing (уходит в сети), published (вышел), error (с причиной), cancelled. У записи posts — ход по каждой сети: status (pending, processing, published, error, skipped), url поста, error. counts — сколько в каком статусе, next_at — ближайшая публикация. publish — публикация в сети: enabled (включена ли; то же в publishing), networks (в какие сети сервис умеет), access (есть ли у входа сети право публикации: true, false, null — не проверено); storage — есть ли хранилище у воркера, picker — настроен ли выбор файла с Диска. schedule — правило слотов (дни недели 0 — вс, окно from–to по Вене): один ролик на слот, новые файлы первыми. drive — подхват с Диска: folder_id (папка; null — опрос выключен), since (файлы новее этого момента), networks, access (есть ли у входа Google право читать Диск), last — итог последней проверки (at, reason hourly | manual, found, added, error). У записи source: drive — ролик пришёл с Диска сам, file_at — когда файл появился на Диске.",
    schema: z.object({}),
    run: async (ctx) => fromSocial(await ctx.callSocial("/autopost/queue.json")),
    summary: (d) =>
      `В очереди готовых ${d.counts?.ready ?? 0}, копируется ${d.counts?.copying ?? 0}, ошибок ${d.counts?.error ?? 0}`,
  },
  // ---------- запись ----------
  {
    name: "create_link",
    title: "Сократить ссылку",
    scope: "write",
    ui: { page: "analytics.links" },
    brief: "Найти или создать короткую ссылку на адрес: ролику — по сети и id, чужому адресу — бренд или своё имя.",
    description:
      "Найти или создать короткую ссылку на адрес: ролику — имя из сети и id (одно на ролик, существующая возвращается), чужому адресу — бренд и четыре знака или своё имя. Возвращает публичный адрес (short).",
    schema: z.object({
      url: z.string().describe("Адрес ролика, товара, страницы"),
      slug: z.string().describe("Своё имя (латиница, цифры, дефис), необязательно").optional(),
      note: z.string().describe("Заметка до 120 знаков").optional(),
    }),
    run: (ctx, input = {}) =>
      ctx
        .callGo("/api/links", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: text(input.url),
            slug: text(input.slug) || undefined,
            note: text(input.note) || undefined,
          }),
        })
        .then(fromGo),
    summary: (d, ctx) => {
      const shown = d.short
        ? d.short.replace(/^https?:\/\//, "").replace(/\/$/, "")
        : `«${d.slug}» (без публичного адреса: имя не привязано к сети или странице сайта)`;
      if (d.existing)
        return `На этот адрес ссылка уже есть: ${shown} — используйте её. Нужна отдельная (другое место размещения)? Задайте ей своё имя.`;
      return `${d.updated ? "Обновлена" : "Создана"} ссылка ${shown}${d.canonical ? ` (основная на этот ролик — «${d.canonical}»)` : ""}`;
    },
  },
  {
    name: "sync_links",
    title: "Завести ссылки на все видео",
    scope: "write",
    ui: { page: "analytics.links" },
    brief:
      "Бекфил: хешевое имя каждому ролику из фидов, у которого его ещё нет; старые имена из названий без переходов удаляются; затем сверка ссылок постов канала.",
    description:
      "Бекфил: хешевое имя каждому ролику из фидов TikTok, YouTube, Instagram и Pinterest, у которого его ещё нет; старые имена из названий без переходов удаляются. Затем запоминает короткие ссылки постов канала и сверяет ссылки. Возвращает, сколько создано, обновлено, заменено и удалено, и check — итог сверки (как у links).",
    schema: z.object({}),
    task: { call: () => ({ worker: "go", method: "POST", path: "/api/sync" }), finish: fromGo },
    summary: (d) => {
      const dead = Object.entries(d.feeds || {})
        .filter(([, okk]) => !okk)
        .map(([p]) => p);
      return `Роликов в фидах: ${d.videos}; создано ссылок: ${d.created}, обновлено: ${d.updated}${d.renamed ? `, старых имён заменено: ${d.renamed}` : ""}${d.removed ? `, старых имён без переходов удалено: ${d.removed}` : ""}${dead.length ? `; нет фида: ${dead.join(", ")}` : ""}${d.check?.line ? `. ${d.check.line}` : ""}`;
    },
  },
  {
    name: "refresh",
    title: "Обновить фиды и пересобрать сайт",
    scope: "write",
    ui: { page: "settings.connections.sources" },
    brief: "Синхронизировать одну сеть или все у воркера фидов и запустить пересборку сайта; обычно 1–3 минуты.",
    description:
      "Синхронизировать одну сеть или все (tiktok, youtube, instagram, pinterest, all) у воркера фидов и запустить пересборку сайта; обычно 1–3 минуты.",
    schema: z.object({ platform: z.enum(["all", "tiktok", "youtube", "instagram", "pinterest"]).default("all") }),
    task: {
      call: (input) => ({
        worker: "social",
        method: "POST",
        path: "/refresh",
        body: new URLSearchParams({ platform: text(input.platform) || "all" }).toString(),
        contentType: "application/x-www-form-urlencoded",
        timeoutMs: 90_000,
      }),
      finish: (r) => {
        if (r.ok) return ok(r.data || { message: "Готово" });
        // Воркер делает работу под waitUntil: даже если ответ не дождались, итог будет в журнале («Фиды → Журнал», команда feeds_log)
        if (!r.status)
          return fail(
            `${SOCIAL_NAME} не ответил вовремя (${r.error || "нет связи"}) — синхронизация могла дойти до конца в фоне: итог через минуту в «Фиды → Журнал»`,
          );
        return fail(`${workerProblem(r, SOCIAL_NAME)}${r.data?.error ? ` — ${r.data.error}` : ""}`, r.data);
      },
    },
    summary: (d) => d?.message || "Готово",
  },
  {
    name: "traffic_sync",
    title: "Собрать архив посещаемости сейчас",
    scope: "write",
    ui: { page: "settings.connections.sources" },
    brief: "Забрать у Cloudflare статистику сайта в архив, не дожидаясь ночного сбора; backfill — всё доступное окно.",
    description:
      "Забрать у Cloudflare статистику сайта в архив (сеть и Web Analytics), не дожидаясь ночного сбора: обычно последние 3 дня; backfill — перечитать всё окно, которое хранит Cloudflare (Web Analytics до 30 дней, сеть до года), например после смены CF_SITE_TAG. Ответ содержит warning, если Web Analytics не отдал ни одного дня.",
    schema: z.object({
      backfill: z
        .boolean()
        .describe("Перечитать всё окно, которое хранит Cloudflare: Web Analytics до 30 дней, сеть до года")
        .default(false),
    }),
    task: {
      call: (input) => ({
        worker: "go",
        method: "POST",
        path: `/api/traffic/sync${input.backfill ? "?backfill=1" : ""}`,
      }),
      finish: (r) => (r.data?.at ? ok(r.data) : fromGo(r)), // сбор прошёл (возможно, с ошибкой одного источника — это тоже результат)
    },
    summary: (d) =>
      `${d.ok ? `Собрано${d.backfill ? " за всё окно" : ""}: сеть — ${d.zone ?? 0} дн., Web Analytics — ${d.rum ?? 0} дн., записано дней: ${d.days}` : `Собрано с ошибкой: ${d.error || "неизвестно"}; записано дней: ${d.days}`}${d.warning ? ` — внимание: ${d.warning?.error ?? d.warning}` : ""}`,
  },
];
