// Команды реестра — канал Telegram: черновики и согласование постов, опросы, правки канала. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { workerProblem, GO_NAME } from "../html.mjs";
import {
  readReports,
  splitFeed,
  mergeReportHistory,
  checkPackage,
  REPORT_PROJECT,
  REPORT_KIND,
} from "../../../shared/tgedit.mjs";
import {
  DUPLICATE_DAYS,
  OPTIONS_MAX,
  OPTIONS_MIN,
  OPTION_LIMIT,
  POLLS_PER_DAY,
  POLLS_PER_WEEK,
  QUESTION_LIMIT,
} from "../../../shared/tgpoll.mjs";
import { ok, fail, findDraftMessage, fromGo, text, actorBody } from "./core.mjs";
import { problem, workerFailed } from "./errors.mjs";

/**
 * Как планировать выход поста (задача №641): одна памятка в описаниях post_own, post_text, post_approve, post_drafts и post_revoke,
 * чтобы правило было видно в самом инструменте у любой роли.
 */
const PUBLISH_AT_HELP =
  "Планирование (publish_at): время выхода по Вене, ГГГГ-ММ-ДДTЧЧ:ММ, например «2026-12-18T18:00» — пятница 18 декабря, 18:00 по Вене; не раньше «сейчас» и не дальше 180 дней вперёд, иначе 400. Согласованный пост со статусом scheduled («ждёт даты») в фид юзерботу не попадает, пока время не пришло, потом выходит как обычный. Перенести время нельзя правкой: снять «да» post_revoke и положить новый пост (post_own или post_text) с новым publish_at. Лимит «1 личный пост в сутки» считается по дню publish_at по Вене (без него — по дню создания), поэтому посты на разные дни кладутся вперёд при лежащем в очереди первом; слоты по дням недели те же: пн и чт — посты о роликах, остальные дни — личные.";

export const commands = [
  {
    name: "post_drafts",
    title: "Посты канала на согласовании",
    scope: "read",
    ui: { page: "content.queue" },
    brief: "Посты канала о новых роликах: какие ждут текста и согласования, что решено и что опубликовано.",
    description:
      "Готовые посты канала о новых роликах (задача №421): пост собирает сайт — заголовок (текст автора, а пока его нет — название ролика), текст автора как есть (его ссылки роль ставит сама), обложка, — юзербот minion2 публикует его как есть. drafts — что ждёт решения (с publish_at, если время выхода уже назначено): id, title, text (пост с разметкой — ровно его и опубликует юзербот), plain (тот же текст глазами читателя), rev (отметка текста для post_approve), links, cover. decided — последние решения со статусом: yes (согласован, юзербот опубликует), scheduled (согласован с publish_at, время выхода ещё не пришло — в фид юзерботу пост не отдаётся; publish_at — момент в UTC, scheduled в counts), stuck (согласован, а в канале его нет больше 6 часов после «да» или после publish_at — сбой юзербота), published (вышел, posts — id постов канала), no (отклонён, reason). Пост, к которому до решения вышла ещё одна сеть, пересобирается: rev меняется. Решает post_approve." +
      " " +
      PUBLISH_AT_HELP,
    schema: z.object({
      feed: z
        .boolean()
        .describe("Только публичная часть — согласованные посты, как в /post-approvals.json")
        .default(false),
    }),
    run: async (ctx, input = {}) => fromGo(await ctx.callGo(`/api/tg-posts${input.feed ? "?feed=1" : ""}`)),
    summary: (d) =>
      d.posts
        ? `Согласованных постов в фиде: ${d.posts.length}`
        : `Ждут решения: ${d.counts.pending} · согласованы и ждут выхода: ${d.counts.waiting}${d.counts.scheduled ? ` (ждут даты: ${d.counts.scheduled})` : ""} · не вышли: ${d.counts.stuck}`,
  },
  {
    name: "post_approve",
    title: "Согласовать пост",
    scope: "write",
    ui: { page: "content.queue" },
    brief:
      "Решение по посту из post_drafts: yes (обязателен rev) — юзербот опубликует пост; no (обязателен reason) — окончательно. Решает только audience-head или Тёма.",
    description:
      "Решение по посту канала из post_drafts: id поста, verdict yes (опубликовать ровно этот текст; обязателен rev поста — «да» даётся на прочитанный текст) или no (не публиковать, reason обязателен). Решает только audience-head или Тёма; «нет» окончательное, «да» до выхода поста снимает post_revoke. «Да» ставит пост в публичный фид /post-approvals.json, юзербот публикует его один раз. publish_at (необязательно, только с yes) — время выхода по Вене, не раньше «сейчас» и не дальше 180 дней вперёд (иначе 400): до этого момента пост со статусом scheduled в фид не попадает, потом отдаётся как обычный (в элементе поле publish_at, UTC); без поля — сразу, как раньше. Значение перекрывает publish_at, заданное раньше в post_own или post_text; «не раньше» значит и «не точно в»: юзербот забирает фид по таймеру." +
      " " +
      PUBLISH_AT_HELP,
    schema: z.object({
      id: z.string().describe("id поста из post_drafts"),
      verdict: z.enum(["yes", "no"]).describe("yes — публиковать, no — нет"),
      rev: z.string().describe("rev поста из post_drafts (обязателен при yes)").optional(),
      reason: z.string().describe("Почему нет (обязательно при no), до 300 знаков").optional(),
      publish_at: z
        .string()
        .describe(
          "Когда выйти не раньше, по Вене: ГГГГ-ММ-ДДTЧЧ:ММ (например 2026-12-20T18:00; с поясом тоже можно, 2026-12-20T17:00Z). Не раньше «сейчас» и не дальше 180 дней вперёд, иначе отказ. Без поля пост выходит сразу после «да»",
        )
        .optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          verdict: text(input.verdict),
          rev: text(input.rev),
          reason: input.reason,
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.review ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) =>
      `${d.review.id}: ${d.review.verdict === "yes" ? `да — юзербот опубликует${d.review.publish_at ? ` не раньше ${d.review.publish_at}` : ""}` : `нет — ${d.review.reason}`}`,
  },
  {
    name: "post_revoke",
    title: "Отозвать «да» по посту",
    scope: "write",
    brief: "Снять «да» с поста, которого ещё нет в канале: id поста и причина одной строкой.",
    description:
      "Снять «да» с поста канала, которого ещё нет в канале (задача №555): id поста из post_drafts (decided, статус yes) и reason — причина одной строкой, до 300 знаков. Работает и для запланированного поста (статус scheduled, publish_at впереди): снимок канала для него не нужен, пост выйти не мог. Пост получает статус no (reason, кто и когда отозвал) и уходит из публичного фида /post-approvals.json — юзербот его не опубликует; согласующему — заметка «отозвано». Отзывает только audience-head или Тёма (или роль с выданным post_approve). Отказы: поста нет (404), у него нет «да» — ждущий решается post_approve, «нет» окончательное (409), пост уже вышел — published_at или пост в снимке канала: удаление пакетом tgedit, не отзывом (409), снимок канала недоступен (502, вслепую не отзываем). Запись — UPDATE … WHERE status = 'yes' AND published_at IS NULL: если сверка с каналом успела отметить выход, отзыв ничего не перепишет (409). В канал ничего не пишет." +
      " " +
      PUBLISH_AT_HELP,
    schema: z.object({
      id: z.string().describe("id поста из post_drafts со статусом yes"),
      reason: z.string().describe("Почему отзываем (обязательно), одной строкой, до 300 знаков"),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revoke: true,
          id: text(input.id),
          reason: input.reason == null ? "" : String(input.reason),
          ...actorBody(ctx),
        }),
      });
      return r.data?.review ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) => `${d.review.id}: «да» отозвано — ${d.review.reason}; в канал не выйдет`,
  },
  {
    name: "post_text",
    title: "Свой текст поста канала",
    scope: "write",
    brief:
      "Написать текст ждущего поста из post_drafts блоками: id, rev и text (первая строка — заголовок). Правила текста — в полном описании.",
    description:
      'Написать текст ждущего поста из post_drafts блоками, а не одной строкой: id поста, rev поста (правка идёт на прочитанный текст) и text — первая строка это заголовок поста, следующие строки — тело: «что внутри» списком, приглашение, вопрос; пост — ровно этот текст, сайт ничего не добавляет: ссылки на ролик ставишь сама разметкой «[подпись](адрес)» (например «Смотреть: [TikTok](адрес) · [YouTube](адрес)»), адреса — только из post_drafts → links, чужой или сырой адрес — отказ; пустая строка разделяет абзацы. Текст до 800 знаков и 16 строк, пост целиком — до 1000 знаков глазами читателя (он уходит подписью к обложке); одна строка без тела даёт короткий пост: только заголовок (ссылки — твои, в тексте) (знаки & < > экранирует сайт); basis — обязательное основание (от 20 знаков): какая живая деталь стоит в тексте и откуда она (транскрипт, данные video, пост Тёмы с номером) и какой пост Тёмы взят за образец; перечень выполненных правил основанием не считается; оно сохраняется в черновике и видно в post_drafts. Правила кодом: эмодзи — только токеном {eN} (N — номер карточки docs://tg-emoji, например {e3}; сайт сам собирает <tg-emoji>; не больше 12 на текст; прежний вид тега <tg-emoji emoji-id="id">глиф</tg-emoji> тоже принимается), обычный Unicode-эмодзи и ⬇️ — отказ с подсказкой «используй {eN}» (стрелку ставит сайт); ответ показывает author_html — итоговый текст; хронометраж («60 секунд») отклоняется: длину ролика в тексте не пишем; слова названия ролика писать можно, а сюжет, которого нет в транскрипте и данных video, не выдумываем. Ссылки сетей и обложку ставит сайт; названия ролика, своих эмодзи и строки «сотрудничество» сайт в пост больше не добавляет. publish_at (необязательно) — время выхода по Вене, как у post_approve (не раньше «сейчас», не дальше 180 дней, иначе 400); пустое поле ранее заданное время не трогает. Ответ — пост с новым rev: «да» post_approve даётся на него. Пост, к которому до решения вышла ещё одна сеть, пересобирается, ваш текст сохраняется, но rev меняется — перечитайте post_drafts. Правит только audience-head или Тёма; решённый пост не правится.' +
      " " +
      PUBLISH_AT_HELP,
    schema: z.object({
      id: z.string().describe("id поста из post_drafts"),
      rev: z.string().describe("rev поста из post_drafts"),
      text: z
        .string()
        .describe(
          "Текст поста блоками: первая строка — заголовок, дальше тело (список, приглашение, вопрос), перевод строки — \\n; до 800 знаков и 16 строк; эмодзи — только токены {eN} из docs://tg-emoji, например «{e63} НОВЫЙ СКЕТЧ»",
        ),
      basis: z
        .string()
        .describe(
          "Основание: какая живая деталь в строке и откуда она (транскрипт, video, номер поста Тёмы), какой пост Тёмы взят за образец",
        ),
      publish_at: z
        .string()
        .describe(
          "Когда выйти не раньше, по Вене: ГГГГ-ММ-ДДTЧЧ:ММ (например 2026-12-20T18:00; с поясом тоже можно, 2026-12-20T17:00Z). Не раньше «сейчас» и не дальше 180 дней вперёд, иначе отказ. Без поля пост выходит сразу после «да»",
        )
        .optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          rev: text(input.rev),
          text: input.text == null ? "" : String(input.text),
          basis: input.basis == null ? "" : String(input.basis),
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) => `${d.draft.id}: текст принят, новый rev ${d.draft.rev}`,
  },
  {
    name: "post_archive",
    title: "Черновик поста из архива",
    scope: "write",
    brief: "Собрать черновик поста об архивном ролике: id ролика из posts_feed и основание (basis).",
    description:
      "Собрать черновик поста об архивном ролике (задача №522): ролики, что были в фиде постов в первый обход, записаны как baseline — без текста, post_text и post_approve их не видят. id — ролик из posts_feed, basis — основание от 20 знаков (чем ролик подходит каналу: просмотры, отзывы, давно не выходил). Сайт собирает пост как для нового ролика (заголовок — название ролика, строка ссылок), строка встаёт в post_drafts со статусом pending и своим rev, согласующему — заметка; дальше post_text и post_approve. Отказы: id нет среди записанных или нет в posts_feed (404), статус не baseline (409), хоть одна ссылка ролика уже стоит в посте канала (снимок канала) или в другом посте (409), больше 1 черновика из архива в сутки (429), фид сайта или снимок канала недоступны (502). Собирает только audience-head или Тёма. В канал ничего не пишет.",
    schema: z.object({
      id: z.string().describe("id ролика из posts_feed"),
      basis: z
        .string()
        .describe(
          "Основание, от 20 знаков: почему именно этот архивный ролик, на что опираемся (просмотры, реакция, пауза в канале)",
        ),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          archive: true,
          id: text(input.id),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) => `${d.draft.id}: черновик из архива собран, ждёт «да» — post_approve с rev ${d.draft.rev}`,
  },
  {
    name: "poll",
    title: "Опрос в канале",
    scope: "write",
    brief: "Поставить опрос в Telegram-канал на согласование: вопрос, 2–10 вариантов и основание (basis).",
    description: `Поставить опрос в Telegram-канал на согласование (эпик №501): вопрос — одна строка до 255 знаков, options — 2–10 вариантов по 1–100 знаков без повторов (регистр не различаем), basis — основание от 20 знаков (какой пост канала или карточка конкурента взяты за образец, какую реакцию ждём, чем отличается от прошлых опросов); оно видно в post_drafts. Правила кодом: эмодзи в вопросе и вариантах — отказ (идут простым текстом, премиум-эмодзи в опросе не рисуются), викторина (quiz) и множественный выбор (multiple_choice) — отказ с причиной, опрос в канале анонимный; тот же вопрос за ${DUPLICATE_DAYS} дней — 409 с id прежнего опроса (duplicate_of), не больше ${POLLS_PER_DAY} опроса в сутки и ${POLLS_PER_WEEK} за семь дней — 429 (отклонённые не считаются). Ответ — опрос с id poll-<8 знаков> и rev: он встаёт в post_drafts (kind poll, question, options, plain) и ждёт «да» audience-head или Тёмы — post_approve с этим rev; согласованный, он выходит в /post-approvals.json как {id, kind: "poll", question, options, approved_at}, а юзербот minion2 публикует его один раз. Сам по себе poll в канал ничего не пишет. Ставит только audience-head или Тёма (общая модель прав на команды — отдельная задача); текст поставленного опроса не правится — отклони его и поставь новый. Итоги голосования видны в telegram у поста канала.`,
    schema: z.object({
      question: z.string().describe(`Вопрос опроса: одна строка до ${QUESTION_LIMIT} знаков, без эмодзи`),
      options: z
        .array(z.string())
        .min(OPTIONS_MIN)
        .max(OPTIONS_MAX)
        .describe(
          `Варианты ответа: от ${OPTIONS_MIN} до ${OPTIONS_MAX}, каждый до ${OPTION_LIMIT} знаков, без повторов и эмодзи`,
        ),
      basis: z
        .string()
        .describe(
          "Основание, от 20 знаков: образец (пост канала или карточка конкурента), что хотим узнать, чем отличается от прошлых опросов",
        ),
      quiz: z.boolean().describe("Всегда false: викторины в канале не ставим — true вернёт отказ").optional(),
      multiple_choice: z.boolean().describe("Всегда false: множественного выбора нет — true вернёт отказ").optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: input.question == null ? "" : String(input.question),
          options: input.options,
          basis: input.basis == null ? "" : String(input.basis),
          quiz: input.quiz,
          multiple_choice: input.multiple_choice,
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) =>
      `${d.draft.id}: опрос «${d.draft.question}» (${d.draft.options.length} вар.) ждёт «да» — post_approve с rev ${d.draft.rev}`,
  },
  {
    name: "post_own",
    title: "Текстовый пост без ролика",
    scope: "write",
    brief:
      "Положить в канал на согласование личный текстовый пост без ролика: text блоками и основание. Правила текста — в полном описании.",
    description:
      "Положить в Telegram-канал на согласование личный текстовый пост без ролика (задача №532): text — блоками, как у post_text (первая строка — заголовок, дальше тело; эмодзи только токеном {eN} из docs://tg-emoji, не больше 12, без ⬇️; до 16 строк; весь пост до 1000 знаков), basis — основание от 20 знаков (какая живая деталь стоит в тексте и откуда она, какой пост Тёмы взят за образец). Ролика, ссылок и обложки у поста нет. draft_msg_id — id сообщения Тёмы из tg_drafts с фото или файлом (media: true): пост выйдет с этим медиа, юзербот шлёт то же вложение из @draft_tg, а текст берёт из поста (в фиде поле draft { chat, msg_id }); id, которого нет в последнем tg_drafts или у которого нет медиа, — отказ. publish_at (необязательно) — время выхода по Вене: ГГГГ-ММ-ДДTЧЧ:ММ, не раньше «сейчас» и не дальше 180 дней вперёд (иначе 400); пост с «да» уходит в фид юзерботу, только когда время пришло (до тех пор статус scheduled), так можно планировать вперёд. Не больше одного такого поста в сутки (429, отклонённые не считаются): с publish_at — в сутки по дню выхода по Вене (второй пост на тот же день отказ, на другой день ложится при лежащем в очереди первом), без него — в сутки от создания, как раньше. Ответ — пост с id own-<8 знаков> и rev: он встаёт в post_drafts (kind text) и ждёт «да» audience-head или Тёмы — post_approve с этим rev; согласованный, выходит в /post-approvals.json как обычный пост без links и cover, а юзербот minion2 публикует его один раз. Сайт узнаёт о выходе по тексту в снимке канала. Текст положенного поста не правится — отклони и положи новый (post_text ему отказывает). Кладёт только audience-head или Тёма. Сам по себе post_own в канал ничего не пишет." +
      " " +
      PUBLISH_AT_HELP,
    schema: z.object({
      text: z
        .string()
        .describe(
          "Текст поста блоками: первая строка — заголовок, дальше тело, перевод строки — \\n; эмодзи — только токены {eN} из docs://tg-emoji",
        ),
      basis: z
        .string()
        .describe("Основание, от 20 знаков: какая живая деталь в тексте и откуда она, какой пост Тёмы взят за образец"),
      draft_msg_id: z
        .int()
        .min(1)
        .describe("id сообщения с фото или файлом из tg_drafts: пост выйдет с этим медиа (необязательно)")
        .optional(),
      publish_at: z
        .string()
        .describe(
          "Когда выйти не раньше, по Вене: ГГГГ-ММ-ДДTЧЧ:ММ (например 2026-12-20T18:00; с поясом тоже можно, 2026-12-20T17:00Z). Не раньше «сейчас» и не дальше 180 дней вперёд, иначе отказ. Без поля пост выходит сразу после «да»",
        )
        .optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const draftMsg = input.draft_msg_id == null ? null : Math.round(Number(input.draft_msg_id));
      if (draftMsg !== null) {
        const found = await findDraftMessage(ctx, draftMsg);
        if (found.error) return fail(found.error);
      }
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          own: true,
          text: input.text == null ? "" : String(input.text),
          basis: input.basis == null ? "" : String(input.basis),
          ...(draftMsg === null ? {} : { draft_msg_id: draftMsg }),
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) =>
      `${d.draft.id}: текстовый пост ждёт «да» — post_approve с rev ${d.draft.rev}${d.draft.publish_at ? `; выход не раньше ${d.draft.publish_at}` : ""}`,
  },
  {
    name: "tgedit",
    title: "Правки канала",
    scope: "read",
    ui: { page: "settings.status" },
    brief:
      "Фид правок Telegram-канала: что ждёт движка, что выполнено (с old и new для отката), что пропущено и почему.",
    description: `Фид правок Telegram-канала (/tgedit.json) по итогу движка minion2: что ещё ждёт движка (packages), что выполнено (archive — пакет, пост, действие, дата, исходный old и new для отката), что пропущено или упало с причиной (skipped) и что прошло только сухой прогон (dry); lost — сколько пакетов движок вытеснил из итога, а история отчётов их уже не помнит (они снова в фиде, в архиве их нет). Пакеты — из сборки (PR в data/tgedit/) и правки audience-head своих вышедших анонсов (tgedit_edit, база воркера). Итог движок пишет на NAS, nas-update пересылает его во входящие сайта (вид ${REPORT_KIND}, команда inbox) и, пока NAS не переключён, в отчёты версий проекта ${REPORT_PROJECT}; reported_at — когда пришёл последний.`,
    schema: z.object({}),
    run: async (ctx) => {
      const [built, r, m, own] = await Promise.all([
        ctx.assets("/tgedit.json"),
        ctx.callGo(`/api/versions/${REPORT_PROJECT}?limit=50`),
        ctx.callGo(`/api/inbox/${REPORT_KIND}?limit=50`),
        ctx.callGo("/api/tg-edits"),
      ]);
      if (!built) return fail("фид /tgedit.json сборки не прочитан");
      // правки audience-head (№499) лежат в базе воркера, не в сборке: к пакетам сборки их добавляем, ломаный или с чужим id — отбрасываем.
      // Сбой воркера не должен ронять фид: пакеты сборки отдаются как есть
      const taken = new Set(built.packages.map((p) => p.id));
      const added = (own.ok ? own.data?.packages || [] : []).filter(
        (p) => p && !taken.has(p.id) && !checkPackage(p).length,
      );
      const feed = added.length ? { ...built, packages: [...built.packages, ...added] } : built;
      if (!r.ok) return workerFailed("go", r, { feed });
      // входящие — пока дополнительный источник (№170): сбой /api/inbox не должен возвращать в фид выполненные пакеты
      const inbox = m.ok ? m.data?.history || [] : [];
      return ok(splitFeed(feed, readReports(mergeReportHistory(r.data?.history || [], inbox))));
    },
    summary: (d) =>
      `ждут движка ${d.feed.packages.length} пакетов; выполнено правок ${d.archive.length}, пропущено ${d.skipped.length}${d.lost ? `; итог потерян: ${d.lost}` : ""}${d.reported_at ? ` (итог движка от ${d.reported_at})` : " (итога движка ещё не было)"}`,
  },
  {
    name: "tgedit_edit",
    title: "Правка своего анонса",
    scope: "write",
    grant: "tgedit.edit",
    brief: "Исправить первую строку вышедшего анонса о ролике: id поста, old → new и причина.",
    description:
      "Исправить первую строку вышедшего анонса о ролике без тимлида сайта (решение ceo, задача №499): id поста из post_drafts → decided (status published), post — номер поста в канале (из posts; один — можно не передавать), old — кусок первой строки обычным текстом, как он виден в канале (в постах прежнего вида — после «@da_eto_tyoma »; встречается в посте ровно один раз, без премиум-эмодзи поста), new — его замена, одна строка до 300 знаков с теми же правилами, что у post_text (эмодзи только <tg-emoji> с id из docs://tg-emoji, не больше 3, без ⬇️), basis — основание от 20 знаков. Правка встаёт пакетом в /tgedit.json (вид tgedit: packages), юзербот применит её один раз; итог — в tgedit (archive или skipped с причиной). Другое — удаления, ссылки, чужие посты, ручное «опубликовать» — только пакетом тимлида сайта. Правит Тёма или роль с выданным действием «tgedit.edit» (область own — посты, вышедшие по её «да»; выдаёт Тёма на странице «Права», без grant — отказ с готовой заявкой); не больше 10 правок на пост.",
    schema: z.object({
      id: z.string().describe("id поста из post_drafts → decided (status published)"),
      post: z
        .int()
        .describe("Номер поста в канале (post_drafts → posts); если он один — можно не передавать")
        .optional(),
      old: z.string().describe("Кусок первой строки поста обычным текстом, ровно один раз, без премиум-эмодзи"),
      new: z.string().describe("Замена, одна строка до 300 знаков; эмодзи — только <tg-emoji> из docs://tg-emoji"),
      basis: z.string().describe("Основание, от 20 знаков: что исправлено и по какому правилу"),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      // пакеты сборки уже могли заменить строку поста в канале (№528): воркер их не видит, текст поста для old сверяется с ними (built)
      const built =
        (await ctx.assets("/tgedit.json"))?.packages?.flatMap((p) => (Array.isArray(p?.edits) ? p.edits : [])) || [];
      const r = await ctx.callGo("/api/tg-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          post: input.post,
          built,
          old: input.old == null ? "" : String(input.old),
          new: input.new == null ? "" : String(input.new),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.edit ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) =>
      `пакет ${d.edit.id}: правка поста ${d.edit.post} встала в фид, юзербот применит её один раз (итог — в tgedit)`,
  },
];
