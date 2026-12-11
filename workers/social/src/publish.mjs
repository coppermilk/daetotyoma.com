// Автопостинг, этап 2 (план #1546, задача №427): публикация роликов очереди в сети. Раз в час воркер берёт записи, чьё время
// пришло, и ведёт каждую сеть ролика своим шагом: YouTube — одна загрузка, Instagram и Facebook — «отдать файл → дождаться
// обработки → опубликовать». Состояние сети — в записи очереди (posts[сеть]: status, tries, ref, url, error), поэтому работа
// переживает запуск: что не успело обработаться за этот час, доводит следующий. Ошибка сети — повтор в следующем запуске,
// не больше MAX_TRIES; что повтором не лечится (ролик длиннее предела сети, нет права) — ошибка сразу и словами.
// Настройки сетей — как у Тёмы в Repurpose (№409): YouTube — публично, категория Entertainment; Instagram — обычный Reel в
// ленту (share_to_feed, без trial_params); Facebook — Reel страницы, не длиннее предела из справочника сетей; Threads — видеопост
// аккаунта (свой вход — threads.mjs). Видео — как есть.
// Meta забирает файл сама по публичному адресу: воркер отдаёт его из R2 по ссылке с одноразовым ключом записи (fileResponse).
import { NETWORK, networkName, captionLimit } from "../../../shared/networks.mjs";
import { THREADS_GRAPH } from "./threads.mjs";

export const MAX_TRIES = 3;
export const POLL_MS = 15_000; // как часто спрашивать сеть, обработан ли ролик
export const WAIT_MS = 6 * 60_000; // сколько один запуск ждёт обработку; дольше — доведёт следующий
export const LOCK_KEY = "autopost:publishing";
const LOCK_TTL = 15 * 60; // секунд: запуск по расписанию живёт не дольше
const DAY_MS = 86_400_000;
const GRAPH = "https://graph.facebook.com/v27.0";
const YT_UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";
export const YT_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YT_CATEGORY_ENTERTAINMENT = "24";
const YT_TITLE_MAX = 100;

/**
 * Ошибка публикации. retry: false — повтор не поможет (предел сети, нет права): сеть сразу получает статус «ошибка».
 * restart: true — сеть сама забраковала уже отданный ролик: повтор начинает с начала. Без него сбой во время ожидания
 * (сеть не ответила на вопрос «готово?») оставляет ролик в обработке: начать заново значило бы выложить его второй раз.
 */
export class PublishError extends Error {
  constructor(message, { retry = true, restart = false } = {}) {
    super(message);
    this.retry = retry;
    this.restart = restart;
  }
}

const chars = (s, max) => [...String(s ?? "")].slice(0, max).join("");
/** Подпись ролика для сети: своя, если задана, иначе общая — не длиннее предела сети. */
export const captionFor = (item, network) =>
  chars(item.captions?.[network] || item.caption || "", captionLimit(network));
/** Заголовок YouTube — первая строка подписи без угловых скобок (YouTube их не принимает), не длиннее 100 знаков. */
export const youtubeTitle = (item) =>
  chars(
    String(item.caption || item.name || "")
      .split("\n")[0]
      .replace(/[<>]/g, "")
      .trim(),
    YT_TITLE_MAX,
  ) || "Видео";

async function readJson(res) {
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}
/** Запрос к сети с разбором ответа; ошибка сети — PublishError с её словами и кодом. */
async function call(fetchImpl, label, url, init) {
  const res = await fetchImpl(url, init);
  const data = await readJson(res);
  if (!res.ok || data?.error)
    throw new PublishError(
      `${label}: ${String(data?.error?.message || data?.error_description || data?.raw || `ответ ${res.status}`).slice(0, 300)}`,
      { retry: res.status !== 401 && res.status !== 403 },
    );
  return { data, res };
}
const form = (params) => ({ method: "POST", body: new URLSearchParams(params) });
/** Ролик длиннее предела сети (справочник, max_seconds) — ошибка словами до похода в сеть; длина неизвестна — решит сама сеть. */
function checkLength(item, network) {
  const limit = NETWORK[network].max_seconds;
  if (limit && item.duration != null && item.duration > limit)
    throw new PublishError(
      `Ролик длиннее ${limit} секунд (${Math.round(item.duration)} с): ${networkName(network)} такой не берёт`,
      { retry: false },
    );
}

// ---------- длина ролика (MP4/MOV) ----------

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u64 = (b, o) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
const boxType = (b, o) => String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
const MOOV_HEAD = 4096; // mvhd стоит в начале moov: целиком moov читать незачем

/**
 * Длина MP4/MOV в секундах: коробка moov → mvhd (timescale, duration). read(offset, length) → Uint8Array — чтение куска файла.
 * Не MP4, файл оборван или коробки нет — null: длину тогда оценит сама сеть.
 */
export async function mp4Duration(read, size) {
  for (let offset = 0, guard = 0; offset + 8 <= size && guard < 64; guard++) {
    const head = await read(offset, 16);
    if (!head || head.length < 8) return null;
    const short = u32(head, 0),
      type = boxType(head, 0);
    const length = short === 1 && head.length >= 16 ? u64(head, 8) : short === 0 ? size - offset : short;
    if (length < 8) return null;
    if (type === "moov") {
      const moov = await read(offset, Math.min(length, MOOV_HEAD));
      for (let o = 8; moov && o + 8 <= moov.length;) {
        const len = u32(moov, o);
        if (boxType(moov, o) === "mvhd") {
          const v1 = moov[o + 8] === 1,
            at = o + 12 + (v1 ? 16 : 8);
          if (at + (v1 ? 12 : 8) > moov.length) return null;
          const timescale = u32(moov, at),
            duration = v1 ? u64(moov, at + 4) : u32(moov, at + 4);
          return timescale ? duration / timescale : null;
        }
        if (len < 8) return null;
        o += len;
      }
      return null;
    }
    offset += length;
  }
  return null;
}

// ---------- сети ----------
// Шаг сети: step(ctx, post) → { status: "processing", ref } (ждём обработку; ref — id на стороне сети) или
// { status: "published", id, url }. ctx: { env, item, caption, fileUrl, fetchImpl, access } — access даёт index.mjs (токены).

const youtube = {
  /** Права и токен: { token } или PublishError словами — что сделать Тёме. */
  async step({ env, item, caption, fetchImpl, access }) {
    const google = await access.google();
    if (!google?.token)
      throw new PublishError("YouTube не подключён: войдите через /login/youtube?upload=1", { retry: false });
    if (!String(google.scope || "").includes(YT_UPLOAD_SCOPE))
      throw new PublishError(
        "У входа YouTube нет права загружать видео: войдите через /login/youtube?upload=1 и оставьте все галочки",
        { retry: false },
      );
    const file = await env.AUTOPOST.get(item.key);
    if (!file) throw new PublishError("Файл ролика пропал из хранилища", { retry: false });
    const mime = file.httpMetadata?.contentType || "video/mp4";
    // Shorts YouTube определяет сам — по вертикальному кадру и длине до 3 минут; отдельного флага у загрузки нет
    const meta = {
      snippet: { title: youtubeTitle(item), description: caption, categoryId: YT_CATEGORY_ENTERTAINMENT },
      status: { privacyStatus: "public" },
    };
    const { res: session } = await call(
      fetchImpl,
      "YouTube, начало загрузки",
      `${YT_UPLOAD}?uploadType=resumable&part=snippet,status`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${google.token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": mime,
          "X-Upload-Content-Length": String(file.size),
        },
        body: JSON.stringify(meta),
      },
    );
    const uploadUrl = session.headers.get("location");
    if (!uploadUrl) throw new PublishError("YouTube не выдал адрес загрузки");
    // поток известной длины: без неё тело уйдёт кусками, а Google ждёт Content-Length
    const body =
      typeof FixedLengthStream === "function" ? file.body.pipeThrough(new FixedLengthStream(file.size)) : file.body;
    const { data } = await call(fetchImpl, "YouTube, загрузка", uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mime },
      body,
      duplex: "half",
    });
    if (!data.id) throw new PublishError("YouTube не вернул id ролика");
    return { status: "published", id: data.id, url: `https://www.youtube.com/shorts/${data.id}` };
  },
};

const instagram = {
  async step({ caption, fileUrl, fetchImpl, access }, post) {
    const ig = await access.instagram();
    if (!ig?.auth) throw new PublishError("Instagram не подключён: войдите через /login/instagram", { retry: false });
    if (ig.scopes && !ig.scopes.includes("instagram_content_publish"))
      throw new PublishError(
        "У входа Instagram нет права публикации (instagram_content_publish): добавьте его в конфигурацию входа Meta и войдите через /login/instagram",
        { retry: false },
      );
    if (!post.ref) {
      // обычный Reel в ленту: share_to_feed включён, trial_params не шлём (Trial Reel бывает только с ним)
      const { data } = await call(
        fetchImpl,
        "Instagram, контейнер",
        `${GRAPH}/${ig.user_id}/media`,
        form({ media_type: "REELS", video_url: fileUrl, caption, share_to_feed: "true", ...ig.auth }),
      );
      if (!data.id) throw new PublishError("Instagram не вернул id контейнера");
      return { status: "processing", ref: data.id };
    }
    const { data: state } = await call(
      fetchImpl,
      "Instagram, обработка",
      `${GRAPH}/${post.ref}?${new URLSearchParams({ fields: "status_code,status", ...ig.auth })}`,
    );
    if (state.status_code === "IN_PROGRESS") return { status: "processing", ref: post.ref };
    // media_publish прошёл у Meta, а ответ не дошёл: контейнер уже опубликован — второй Reel не создаём
    if (state.status_code === "PUBLISHED") return { status: "published", id: post.ref, url: null };
    if (state.status_code !== "FINISHED")
      throw new PublishError(
        `Instagram не обработал ролик: ${state.status || state.status_code || "причина не названа"}`,
        { restart: true },
      );
    const { data: done } = await call(
      fetchImpl,
      "Instagram, публикация",
      `${GRAPH}/${ig.user_id}/media_publish`,
      form({ creation_id: post.ref, ...ig.auth }),
    );
    if (!done.id) throw new PublishError("Instagram не вернул id поста");
    const link = await call(
      fetchImpl,
      "Instagram, ссылка",
      `${GRAPH}/${done.id}?${new URLSearchParams({ fields: "permalink", ...ig.auth })}`,
    ).catch(() => null);
    return { status: "published", id: done.id, url: link?.data?.permalink || null };
  },
};

const FB_FAILED = ["error", "upload_failed", "expired"];
const facebook = {
  async step({ item, caption, fileUrl, fetchImpl, access }, post) {
    checkLength(item, "facebook");
    const page = await access.facebook();
    if (!page?.token)
      throw new PublishError(
        page?.error ||
          "Facebook не подключён: добавьте права страницы в конфигурацию входа Meta и войдите через /login/instagram",
        { retry: false },
      );
    const edge = `${GRAPH}/${page.id}/video_reels`;
    if (!post.ref) {
      const { data: start } = await call(
        fetchImpl,
        "Facebook, начало загрузки",
        edge,
        form({ upload_phase: "start", ...page.auth }),
      );
      if (!start.video_id || !start.upload_url) throw new PublishError("Facebook не выдал адрес загрузки");
      await call(fetchImpl, "Facebook, загрузка", start.upload_url, {
        method: "POST",
        headers: { Authorization: `OAuth ${page.token}`, file_url: fileUrl },
      });
      await call(
        fetchImpl,
        "Facebook, публикация",
        edge,
        form({
          upload_phase: "finish",
          video_id: start.video_id,
          video_state: "PUBLISHED",
          description: caption,
          ...page.auth,
        }),
      );
      return { status: "processing", ref: start.video_id };
    }
    const { data } = await call(
      fetchImpl,
      "Facebook, обработка",
      `${GRAPH}/${post.ref}?${new URLSearchParams({ fields: "status,permalink_url", ...page.auth })}`,
    );
    const s = data.status || {},
      phases = [s.uploading_phase, s.processing_phase, s.publishing_phase].filter(Boolean);
    const broken = phases.find((p) => p.status === "error");
    if (broken || FB_FAILED.includes(s.video_status))
      throw new PublishError(
        `Facebook не обработал ролик: ${broken?.errors?.[0]?.message || broken?.error?.message || s.video_status || "причина не названа"}`,
        { restart: true },
      );
    if (s.publishing_phase?.status !== "complete") return { status: "processing", ref: post.ref };
    const link = data.permalink_url
      ? new URL(data.permalink_url, "https://www.facebook.com").href
      : `https://www.facebook.com/reel/${post.ref}`;
    return { status: "published", id: post.ref, url: link };
  },
};

const threads = {
  async step({ item, caption, fileUrl, fetchImpl, access }, post) {
    checkLength(item, "threads");
    const th = await access.threads();
    if (!th?.token) throw new PublishError("Threads не подключён: войдите через /login/threads", { retry: false });
    const api = `${THREADS_GRAPH}/v1.0`,
      auth = { access_token: th.token };
    if (!post.ref) {
      const { data } = await call(
        fetchImpl,
        "Threads, контейнер",
        `${api}/${th.user_id}/threads`,
        form({ media_type: "VIDEO", video_url: fileUrl, text: caption, ...auth }),
      );
      if (!data.id) throw new PublishError("Threads не вернул id контейнера");
      return { status: "processing", ref: data.id };
    }
    const { data: state } = await call(
      fetchImpl,
      "Threads, обработка",
      `${api}/${post.ref}?${new URLSearchParams({ fields: "status,error_message", ...auth })}`,
    );
    if (state.status === "IN_PROGRESS") return { status: "processing", ref: post.ref };
    if (state.status !== "FINISHED")
      throw new PublishError(
        `Threads не обработал ролик: ${state.error_message || state.status || "причина не названа"}`,
        { restart: true },
      );
    const { data: done } = await call(
      fetchImpl,
      "Threads, публикация",
      `${api}/${th.user_id}/threads_publish`,
      form({ creation_id: post.ref, ...auth }),
    );
    if (!done.id) throw new PublishError("Threads не вернул id поста");
    const link = await call(
      fetchImpl,
      "Threads, ссылка",
      `${api}/${done.id}?${new URLSearchParams({ fields: "permalink", ...auth })}`,
    ).catch(() => null);
    return { status: "published", id: done.id, url: link?.data?.permalink || null };
  },
};

const PIN_API = "https://api.pinterest.com/v5";
export const PIN_WRITE_SCOPE = "pins:write";
const PIN_TITLE_MAX = 100;
const PIN_BOUNDARY = "----autopostpin";
const encoder = new TextEncoder();
/**
 * Загрузка файла на адрес, который выдал Pinterest (форма в стиле S3: поля из ответа, файл — последним). Тело собирается потоком
 * известной длины: ролик до гигабайта целиком в память воркера не помещается.
 */
function pinUploadBody(fields, file) {
  const head = encoder.encode(
    Object.entries(fields)
      .map(([k, v]) => `--${PIN_BOUNDARY}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
      .join("") +
      `--${PIN_BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="video.mp4"\r\nContent-Type: video/mp4\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${PIN_BOUNDARY}--\r\n`);
  const length = head.length + file.size + tail.length;
  const parts = new ReadableStream({
    async start(c) {
      c.enqueue(head);
      const r = file.body.getReader();
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        c.enqueue(value);
      }
      c.enqueue(tail);
      c.close();
    },
  });
  return {
    body: typeof FixedLengthStream === "function" ? parts.pipeThrough(new FixedLengthStream(length)) : parts,
    length,
  };
}

const pinterest = {
  /** Видеопин: зарегистрировать загрузку и отдать файл → дождаться обработки → создать пин на первой доске аккаунта. */
  async step({ env, item, caption, fetchImpl, access }, post) {
    const pin = await access.pinterest();
    if (!pin?.token)
      throw new PublishError("Pinterest не подключён: войдите через /login/pinterest?publish=1", { retry: false });
    if (!String(pin.scope || "").includes(PIN_WRITE_SCOPE))
      throw new PublishError(
        `У входа Pinterest нет права создавать пины (${PIN_WRITE_SCOPE}): войдите через /login/pinterest?publish=1`,
        { retry: false },
      );
    const headers = { Authorization: `Bearer ${pin.token}` },
      json = { ...headers, "Content-Type": "application/json" };
    if (!post.ref) {
      const file = await env.AUTOPOST.get(item.key);
      if (!file) throw new PublishError("Файл ролика пропал из хранилища", { retry: false });
      const { data: media } = await call(fetchImpl, "Pinterest, начало загрузки", `${PIN_API}/media`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ media_type: "video" }),
      });
      if (!media.media_id || !media.upload_url) throw new PublishError("Pinterest не выдал адрес загрузки");
      const upload = pinUploadBody(media.upload_parameters || {}, file);
      await call(fetchImpl, "Pinterest, загрузка", media.upload_url, {
        method: "POST",
        headers: { "Content-Type": `multipart/form-data; boundary=${PIN_BOUNDARY}` },
        body: upload.body,
        duplex: "half",
      });
      return { status: "processing", ref: media.media_id };
    }
    const { data: state } = await call(fetchImpl, "Pinterest, обработка", `${PIN_API}/media/${post.ref}`, { headers });
    if (state.status !== "succeeded") {
      if (state.status === "failed")
        throw new PublishError(`Pinterest не обработал ролик: ${state.failure_code || "причина не названа"}`, {
          restart: true,
        });
      return { status: "processing", ref: post.ref };
    }
    const { data: boards } = await call(fetchImpl, "Pinterest, доски", `${PIN_API}/boards?page_size=1`, { headers });
    const board = boards.items?.[0]?.id;
    if (!board)
      throw new PublishError("На аккаунте Pinterest нет ни одной доски: создайте доску для роликов", { retry: false });
    const title =
      chars(
        String(item.caption || item.name || "")
          .split("\n")[0]
          .trim(),
        PIN_TITLE_MAX,
      ) || "Видео";
    const { data: done } = await call(fetchImpl, "Pinterest, пин", `${PIN_API}/pins`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        board_id: board,
        title,
        description: caption,
        media_source: { source_type: "video_id", media_id: post.ref, cover_image_key_frame_time: 0 },
      }),
    });
    if (!done.id) throw new PublishError("Pinterest не вернул id пина");
    return { status: "published", id: done.id, url: `https://www.pinterest.com/pin/${done.id}/` };
  },
};

/** Сети, в которые воркер умеет публиковать. Остальные сети очереди ждут своих этапов: их посты — «пропущено» с пояснением. */
export const PUBLISHERS = { youtube, instagram, facebook, threads, pinterest };

// ---------- очередь ----------

const FINAL = ["published", "error", "skipped"];
const isLive = (post) => !FINAL.includes(post?.status);
/** Сколько постов сети вышло за последние сутки — для суточного предела сети (справочник сетей, publish_daily). */
export const publishedLastDay = (items, network, now) =>
  items.filter((x) => x.posts?.[network]?.status === "published" && now - Date.parse(x.posts[network].at) < DAY_MS)
    .length;

/** Итог записи по её сетям: идёт публикация, вышла или ошибка (с перечнем сетей и причин). */
export function settle(item) {
  const posts = Object.entries(item.posts || {});
  if (item.networks.some((n) => isLive(item.posts?.[n]))) return { status: "publishing" };
  const failed = posts.filter(([, p]) => p.status === "error");
  if (failed.length)
    return { status: "error", error: failed.map(([n, p]) => `${networkName(n)}: ${p.error}`).join("; ") };
  if (!posts.some(([, p]) => p.status === "published"))
    return { status: "error", error: "Ни в одну из выбранных сетей сервис публиковать ещё не умеет" };
  return { status: "published" };
}

/**
 * Один шаг одной сети: новое состояние поста. Ошибка — окончательная (повтор не поможет или попытки кончились) либо повтор:
 * с начала в следующем запуске (pending) или, если ролик уже у сети и она его не забраковала, тот же вопрос ещё раз (processing).
 */
async function advance(ctx, network, post, now) {
  const at = new Date(now).toISOString();
  try {
    return { ...post, ...(await PUBLISHERS[network].step(ctx, post)), error: null, at };
  } catch (err) {
    const tries = (post.tries || 0) + 1,
      error = String(err?.message || err).slice(0, 400);
    if (err?.retry === false || tries >= MAX_TRIES) return { status: "error", tries, ref: null, error, at };
    return post.ref && !err?.restart
      ? { ...post, tries, error, at }
      : { status: "pending", tries, ref: null, error, at };
  }
}

/**
 * Опубликовать всё, чьё время пришло. deps: read/write очереди, settings, access (токены сетей), fileUrl(item), log(entry),
 * sleep(ms), now(). Возвращает { ok, idle?, published: [...], errors: [...] }. Публикация выключена в настройках — { idle: true }:
 * слияние кода само ничего не публикует, включает Тёма.
 */
export const HELD_NOTE = "создана до включения публикации, не публикуется";
/** Готовая запись, созданная раньше момента включения publish: её ролик мог выйти другим путём, в сети она не уходит. */
export const heldBeforePublish = (x, settings) =>
  x.status === "ready" &&
  !!settings.publish &&
  !!settings.publish_since &&
  !(Date.parse(x.created_at) >= Date.parse(settings.publish_since));

const FETCHES_FILE = new Set(["instagram", "facebook", "threads"]);

export async function publishDue(env, deps) {
  const now = deps.now || (() => Date.now()),
    sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const settings = await deps.settings();
  if (!settings.publish) return { ok: true, idle: true };
  if (!env.AUTOPOST) return { ok: false, error: "У воркера social нет хранилища R2 (привязка AUTOPOST)" };
  if (await env.SOCIAL.get(LOCK_KEY)) return { ok: true, idle: true, busy: true };
  await env.SOCIAL.put(LOCK_KEY, new Date(now()).toISOString(), { expirationTtl: LOCK_TTL });
  const out = { ok: true, published: [], errors: [] };
  // ожидание обработки сетью — один бюджет на запуск, а не на ролик: иначе несколько роликов не влезают в предел запуска
  const runStart = now();
  try {
    const all = await deps.read();
    const due = all
      .filter(
        (x) =>
          (x.status === "ready" || x.status === "publishing") &&
          x.key &&
          Date.parse(x.at) <= now() &&
          !heldBeforePublish(x, settings),
      )
      .sort((a, b) => a.at.localeCompare(b.at));
    for (const queued of due) {
      let item = await deps.patch(queued.id, { status: "publishing", ...(await measure(env, queued)) });
      if (!item) continue;
      for (let round = 0; ; round++) {
        const posts = { ...(item.posts || {}) };
        for (const network of item.networks) {
          const post = posts[network] || { status: "pending", tries: 0 };
          if (!isLive(post)) continue;
          if (!PUBLISHERS[network]) {
            posts[network] = {
              status: "skipped",
              error: "публикация в эту сеть ещё не построена",
              at: new Date(now()).toISOString(),
            };
            continue;
          }
          const cap = NETWORK[network].publish_daily;
          if (cap && publishedLastDay(all, network, now()) >= cap) {
            posts[network] = { ...post, status: "pending", error: `суточный предел сети (${cap}) — выйдет позже` };
            continue;
          }
          // начало шага сети — один раз за запуск: повтор после ошибки ждёт следующего часа, а не бьётся в сеть подряд
          if (round > 0 && post.status !== "processing") continue;
          // ключ файла — только когда сеть сама забирает ролик (Meta): первый шаг такой сети выдаёт его, итог ролика гасит
          if (FETCHES_FILE.has(network) && !item.file_token) {
            item = await deps.patch(item.id, { file_token: crypto.randomUUID().replace(/-/g, "") });
            if (!item) break;
          }
          posts[network] = await advance(
            {
              env,
              item,
              caption: captionFor(item, network),
              fileUrl: deps.fileUrl(item),
              fetchImpl: deps.fetchImpl || fetch,
              access: deps.access,
            },
            network,
            post,
            now(),
          );
          const p = posts[network];
          if (p.status === "published") out.published.push({ id: item.id, network, url: p.url });
          if (p.status === "error") out.errors.push(`${item.name || item.id} → ${networkName(network)}: ${p.error}`);
          // состояние сети — сразу: оборвётся запуск на следующей сети, ролик не уйдёт в эту сеть второй раз
          item = await deps.patch(item.id, { posts });
          if (!item) break;
        }
        if (!item) break;
        item = await deps.patch(item.id, { posts }); // и то, что обошлось без шага сети: «пропущено», предел суток
        if (!item) break;
        const waiting = item.networks.some((n) => item.posts[n]?.status === "processing");
        if (!waiting || now() - runStart + POLL_MS > WAIT_MS) break;
        await sleep(POLL_MS);
      }
      if (!item) continue;
      const verdict = settle(item);
      if (verdict.status === "publishing") continue;
      // файл нужен, пока есть что повторять; после итога копия в хранилище удаляется (как после отмены)
      await env.AUTOPOST.delete(item.key).catch(() => {});
      await deps.patch(item.id, { ...verdict, error: verdict.error || null, key: null, file_token: null });
    }
  } finally {
    await env.SOCIAL.delete(LOCK_KEY).catch(() => {});
  }
  out.ok = !out.errors.length;
  if (out.published.length || out.errors.length) await deps.log?.(out);
  return out;
}

/** Длина ролика — один раз, перед первой публикацией, и только если среди сетей есть сеть с пределом длины (max_seconds). */
async function measure(env, item) {
  if (item.duration !== undefined || !item.size || !item.networks.some((n) => NETWORK[n]?.max_seconds)) return {};
  const read = async (offset, length) => {
    const part = await env.AUTOPOST.get(item.key, { range: { offset, length: Math.min(length, item.size - offset) } });
    return part ? new Uint8Array(await part.arrayBuffer()) : null;
  };
  return { duration: await mp4Duration(read, item.size).catch(() => null) };
}

/**
 * Файл ролика для сети, которая забирает его сама (Meta): GET /autopost/file/<id>/<ключ>. Ключ — случайный, живёт, пока запись
 * публикуется; чужому адрес не угадать, после публикации он не работает. Поддержан Range — сети качают кусками.
 */
export async function fileResponse(env, items, id, token, request) {
  const item = items.find((x) => x.id === id);
  if (
    !item ||
    !item.key ||
    !item.file_token ||
    item.file_token !== token ||
    item.status !== "publishing" ||
    !env.AUTOPOST
  )
    return new Response("not found", { status: 404 });
  const range = String(request.headers.get("range") || "").match(/^bytes=(\d+)-(\d*)$/);
  const from = range ? Number(range[1]) : 0,
    to = range && range[2] ? Math.min(Number(range[2]), item.size - 1) : item.size - 1;
  if (range && (from > to || from >= item.size))
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${item.size}` } });
  const file = await env.AUTOPOST.get(item.key, range ? { range: { offset: from, length: to - from + 1 } } : undefined);
  if (!file) return new Response("not found", { status: 404 });
  const headers = {
    "Content-Type": file.httpMetadata?.contentType || "video/mp4",
    "Content-Length": String(to - from + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex",
  };
  if (range) headers["Content-Range"] = `bytes ${from}-${to}/${item.size}`;
  return new Response(request.method === "HEAD" ? null : file.body, { status: range ? 206 : 200, headers });
}
