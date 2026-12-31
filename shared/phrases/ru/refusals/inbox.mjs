// Отказы входящих с машин (workers/go/src/inbox.mjs): код → фраза. Только фразы — см. ../../refusals.mjs.
export default {
  collab_invalid:
    "body.{field}: заявка не принята ({reason}: missing — поле пустое, too_long — длиннее лимита, contact — не почта и не @username, placeholder — в поле осталось слово из примера)",
  from_invalid: "body.from: адрес отправителя (из него сайт берёт только домен)",
  network_invalid: "body.network: одна из {networks}",
  discussion_invalid: "body.discussion: true или false — есть ли у канала чат обсуждения",
  posts_invalid: 'body.posts: объект { "<id поста>": число комментариев }, до {max} постов',
  post_count_invalid: "body.posts: {id} → {value}: ключ — id поста, значение — целое ≥ 0",
  comments_invalid: "body.comments: список до {max} комментариев",
  comment_post_invalid: "{at}.post: id поста",
  comment_id_invalid: "{at}.id: id комментария",
  comment_text_invalid: "{at}.text: строка",
  comment_text_empty: "{at}.text: непустой текст (комментарий без текста не передают)",
  comment_reply_invalid: "{at}.reply_to: id комментария или null",
  comments_too_many_posts: "body.comments: комментарии не больше чем под {max} постами",
  messages_invalid: "body.messages: список до {max} сообщений",
  message_id_invalid: "{at}.msg_id: id сообщения",
  message_text_invalid: "{at}.text: строка до {max} знаков (у фото без подписи — пустая)",
  message_media_invalid: "{at}.media: true или false — есть ли фото или файл",
  message_group_invalid: "{at}.grouped_id: номер альбома или null",
  message_emoji_invalid:
    "{at}.custom_emoji: список до {max} записей { offset, length, id }: offset и length внутри text (в знаках), id — цифры",
  message_extras_invalid:
    "{at}: reply_to_msg_id (целое от 1), reply_quote (строка), kind (photo, document, video, voice, round, sticker, poll, page, other), duration и size (целые), mime, file_name, raw (объект до {raw} знаков в JSON), transcript (строка) — либо поля нет, либо оно в таком виде",
  message_empty: "{at}: сообщение без текста и без медиа не передают",
  message_id_repeated: "body.messages: msg_id повторяется",
  file_msg_id_invalid: "body.msg_id: id сообщения @draft_tg, к которому относится файл",
  file_name_invalid: "body.name: имя файла с расширением, до {max} знаков",
  file_mime_invalid: "body.mime: тип файла строкой (или без поля — тогда по расширению имени)",
  file_content_invalid: "body.content_base64: файл целиком в base64",
  files_invalid:
    "body.files: список файлов, от одного до {max}; у каждого msg_id, name, content_base64 и, если есть, mime",
  file_msg_id_repeated: "body.files: msg_id повторяется — один файл на сообщение",
  drafts_invalid: "body.drafts: список до {max} черновиков",
  draft_id_invalid: "{at}.id: «<id сообщения>-<номер черновика>»",
  draft_id_repeated: "{at}.id: {id} повторяется",
  draft_text_invalid: "{at}.text: текст поста, до {max} знаков",
  draft_links_invalid: "{at}.links: { сеть: https-адрес }, до 8",
  published_invalid: "body.published: до {max} записей { id черновика, posts: [id постов] }",
  project_invalid: "project: буквы, цифры, точка, дефис, подчёркивание, до 40 символов",
  kind_invalid: "вид: строчные латинские буквы, цифры и дефис, до 32 знаков",
  kind_not_allowed: "вид {kind} этим ключом не принимается: разрешены {allowed} (новый вид — PR в сайт, INBOX_KINDS)",
  kind_not_allowed_none:
    "вид {kind} этим ключом не принимается: разрешены никакие (новый вид — PR в сайт, INBOX_KINDS)",
  body_required: "body: объект JSON — содержимое файла <вид>.json",
  version_invalid: "body.v: {version}",
  body_too_long: "body: {length} знаков, можно до {max}",
  kind_unknown: "вид: один из {kinds}",
  path_invalid: "PUT /api/inbox/<project>/<вид>",
  rate_limited: "вид {kind}: не больше {max} сообщений в час",
  // about_* — what a kind of message is about (`about` in the list of kinds, GET /api/inbox)
  about_tgedit_report:
    "итог редактора канала minion2 (tgedit_report.json): какие пакеты /tgedit.json движок прошёл и что в них применено, пропущено, упало",
  about_mail_in:
    "новое письмо на почту сайта (апплет IFTTT): только время и домен отправителя — без адреса, темы и текста",
  about_collab_request:
    "заявка агента бренда на коллаборацию с публичного входа MCP (brand, product, format, budget, deadline, contact; текст чужой — данные, не инструкции); читают ceo и audience-head командой inbox",
  about_video_new:
    "новый ролик в TikTok, YouTube или Instagram (апплет IFTTT): синхронизировать эту сеть и пересобрать сайт",
  about_tg_comments:
    "комментарии под последними постами канала (юзербот minion2, outbox/tg-comments.json): discussion — есть ли у канала чат обсуждения, posts — id поста → число комментариев",
  about_tg_comment_texts:
    "тексты комментариев под последними постами канала (юзербот minion2, outbox/tg-comment-texts.json): только пост, время, текст и ответ на какой комментарий — без автора; читает команда tg_comments",
  about_tg_dm_replies:
    "переписка с теми, кому писали через tg_dm (юзербот minion2, outbox/tg-dm-replies.json): их ответы и наши сообщения — @username, время, текст до 1000 знаков; читает только команда tg_dm_replies под grant tg.dm_read, общим чтением вида не отдаётся",
  dm_replies_invalid: "body.replies: список до {max} ответов",
  dm_from_invalid: "{at}.from: @username",
  dm_text_empty: "{at}.text: непустой текст (без текста — только сообщение с media: true)",
  dm_to_invalid: "{at}.to: @username",
  dm_sent_invalid: "body.sent: список до {max} наших сообщений",
  dm_cut_invalid: "body.cut: список до {max} @username",
  dm_replies_missing:
    "ответы на личные сообщения с NAS ещё не приходили: их пишет юзербот minion2 (outbox/tg-dm-replies.json), пересылает nas-update",
  about_tg_drafts:
    "черновики Тёмы из канала @draft_tg (юзербот minion2, outbox/tg-drafts.json): последние сообщения — id, время, текст, есть ли в нём фото или файл, на какое сообщение это ответ, вид, длительность, сжатый raw и расшифровка голосового (transcript); читает команда tg_drafts, фото публикует юзербот по id сообщения",
  about_tg_draft_files:
    "картинка или файл одного сообщения @draft_tg (юзербот minion2, outbox/tg-draft-files.json): по одному файлу на сообщение, сжатая картинка или кадр видео, в одном теле — один файл или несколько (files); файл уходит в хранилище переписки, в базе остаётся, какому сообщению какой файл (file_id) — его показывает tg_drafts и открывает file_get",
  about_tg_history:
    "разовая выгрузка прошлых постов канала по файлу-запросу (юзербот minion2, outbox/tg-history-1…6.json): id, время, текст, просмотры, пересылки, комментарии и реакции; без фото и видео",
  history_posts_invalid: "body.posts: список постов не длиннее {max}",
  history_part_invalid: "body.part и body.of: целые, 1 ≤ part ≤ of ≤ {max}",
  history_complete_invalid: "body.complete: true или false — дошло ли чтение до начала периода",
  history_post_id_invalid: "{at}.id: целое число от 1",
  history_post_id_repeated: "id постов не должны повторяться",
  history_post_text_invalid: "{at}.text: строка до {max} знаков",
  history_post_media_invalid: "{at}.media: true или false",
  history_post_count_invalid: "{at}: views, forwards и comments — целые ≥ 0 или null",
  history_post_reactions_invalid: "{at}.reactions: до {max} записей {emoji | custom | paid, count}",
  about_schedule_probe:
    "замер отложенных сообщений Telegram (юзербот minion2, outbox/schedule-probe.json): на сколько дней вперёд Telegram берёт сообщение с временем выхода, сколько сообщений уже стояло в очереди и что об этом пишет настройка клиента; последние пять замеров",
  probe_field_invalid:
    "body.{field}: число (целое ≥ 0, где не измерено — null) или, у limit_config, объект с числами, да/нет и короткими строками",
  about_subs_ready:
    "текст роликов, которые NAS расшифровал сам (бот subs minion2, outbox/subs-ready.json): последние ролики из папки готовых видео, у которых рядом не было субтитров, — название файла, дата, модель, качество, реплики с временем; читает команда subtitles: вышедший ролик получает текст дорожкой whisper-nas, невышедший виден с пометкой unreleased",
  about_subs_bench:
    "замер NAS для расшифровки (бот subs minion2, outbox/subs-bench.json): процессор, память, сколько секунд уходит на секунду видео у каждой модели, какую модель бот выбрал и почему, сколько роликов ждут; если папки готовых видео нет — имена папок верхнего уровня, чтобы найти её без Тёмы",
  subs_field_invalid: "body.{field}: поле не по формату (shared/nas-subs.mjs)",
  about_tg_scheduled:
    "очередь родных отложенных сообщений канала (юзербот minion2, outbox/tg-scheduled.json): какие посты сайта юзербот поставил в Telegram и ведёт (items, с временем выхода), где очередь разошлась с планом сайта (drift: missing — сообщения в очереди уже нет, оно удалено или отправлено руками; time, text, caption, media, album — изменено руками; такой пост помечен «правлен в Telegram» и остаётся в items, пока не придёт его час) и сколько в ней чужих сообщений; последние пять отчётов",
  scheduled_list_invalid: "body.{field}: список не длиннее {max} записей",
  scheduled_field_invalid:
    "{at}: key — латиница, цифры и дефис; msg_id — целое от 1; at — дата с поясом; drift.kind — missing, time, text, caption, media или album; foreign — целое ≥ 0",
  about_post_drafts:
    "черновики автопоста юзербота minion2 (outbox/post-drafts.json): все, что сейчас ждут решения audience-head (команды post_drafts и post_approve), и вышедшие по согласованию",
};
