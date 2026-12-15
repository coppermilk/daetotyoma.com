// Autoposting, stage 2: publishing queue videos to the networks. Once an hour the worker takes the entries whose time has
// come and drives each network of the video by its own step: YouTube — one upload, Instagram and Facebook — "hand over the
// file → wait for processing → publish". The network's state is in the queue entry (posts[network]: status, tries, ref,
// url, error), so the work survives a run: what did not finish processing this hour, the next one completes. A network
// error is retried in the next run, at most MAX_TRIES; what a retry does not cure (video longer than the network's limit,
// no right) is an error at once, in words.
// Network settings as Tyoma has them in Repurpose: YouTube — public, category Entertainment; Instagram — a regular Reel to
// the feed (share_to_feed, without trial_params); Facebook — a page Reel, no longer than the limit from the network
// reference; Threads — an account video post (its own sign-in — threads.mjs). Video as is.
// Meta fetches the file itself from a public address: the worker serves it from R2 by a link with a one-time entry key
// (fileResponse).
import { NETWORK, networkName, captionLimit } from "../../../shared/networks.mjs";
import { refuse, Refused } from "../../../shared/refusal.mjs";
import { phraseOf as said } from "../../../shared/phrases/refusals.mjs";
import { THREADS_GRAPH } from "./threads.mjs";

export const MAX_TRIES = 3;
export const POLL_MS = 15_000; // how often to ask the network whether the video is processed
export const WAIT_MS = 6 * 60_000; // how long one run waits for processing; longer — the next one completes it
export const LOCK_KEY = "autopost:publishing";
const LOCK_TTL = 15 * 60; // seconds: a scheduled run lives no longer than this
const DAY_MS = 86_400_000;
const GRAPH = "https://graph.facebook.com/v27.0";
const YT_UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";
export const YT_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YT_CATEGORY_ENTERTAINMENT = "24";
const YT_TITLE_MAX = 100;

/**
 * A publishing error is a refusal by code and parameters (refuse in shared/refusal.mjs; the phrase is in the catalog, the
 * network's words are a parameter).
 * retry: false — a retry will not help (network limit, no right): the network gets the "error" status at once.
 * restart: true — the network itself rejected a video already handed over: the retry starts from the beginning. Without
 * it a failure while waiting (the network did not answer "ready?") leaves the video in processing: starting over would
 * mean posting it a second time.
 */
export class PublishError extends Refused {
  /**
   * @param {{ error: string, params?: Record<string, string | number> }} refusal
   * @param {{ retry?: boolean, restart?: boolean }} [options]
   */
  constructor(refusal, { retry = true, restart = false } = {}) {
    super(refusal.error, refusal.params);
    this.retry = retry;
    this.restart = restart;
  }
}
const chars = (s, max) => [...String(s ?? "")].slice(0, max).join("");
/** The video caption for a network: its own if set, otherwise the shared one — no longer than the network's limit. */
export const captionFor = (item, network) =>
  chars(item.captions?.[network] || item.caption || "", captionLimit(network));
/** YouTube title — the first line of the caption without angle brackets (YouTube does not accept them), at most 100 characters. */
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
/** Network steps: the step's refusal code when the network gave a reason (its words as a parameter), and when only a response status came. */
const STEP = {
  upload_start: ["publish.upload_start_failed", "publish.upload_start_status"],
  upload: ["publish.upload_failed", "publish.upload_status"],
  container: ["publish.container_failed", "publish.container_status"],
  processing: ["publish.processing_step_failed", "publish.processing_step_status"],
  publication: ["publish.publication_failed", "publish.publication_status"],
  link: ["publish.link_failed", "publish.link_status"],
  boards: ["publish.boards_failed", "publish.boards_status"],
  pin: ["publish.pin_failed", "publish.pin_status"],
};
/**
 * Request to a network with response parsing; a network error is a PublishError: the network's step (network — its name,
 * step — from STEP) and its words or status.
 */
async function call(fetchImpl, network, step, url, init) {
  const res = await fetchImpl(url, init);
  const data = await readJson(res);
  if (!res.ok || data?.error) {
    const message = data?.error?.message || data?.error_description || data?.raw;
    throw new PublishError(
      message
        ? refuse(step[0], { network, message: String(message).slice(0, 300) })
        : refuse(step[1], { network, status: res.status }),
      { retry: res.status !== 401 && res.status !== 403 },
    );
  }
  return { data, res };
}
const form = (params) => ({ method: "POST", body: new URLSearchParams(params) });
/** Video longer than the network's limit (reference, max_seconds) — refusal before going to the network; length unknown — the network decides. */
function checkLength(item, network) {
  const limit = NETWORK[network].max_seconds;
  if (limit && item.duration != null && item.duration > limit)
    throw new PublishError(
      refuse("publish.too_long", { limit, seconds: Math.round(item.duration), network: networkName(network) }),
      { retry: false },
    );
}
/** The network rejected the video: its reason as a parameter; no reason — said so. */
const notProcessed = (network, reason) =>
  reason
    ? refuse("publish.processing_failed", { network, reason: String(reason) })
    : refuse("publish.processing_failed_no_reason", { network });

// ---------- video length (MP4/MOV) ----------

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u64 = (b, o) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
const boxType = (b, o) => String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
const MOOV_HEAD = 4096; // mvhd sits at the start of moov: no need to read the whole moov

/**
 * MP4/MOV length in seconds: box moov → mvhd (timescale, duration). read(offset, length) → Uint8Array — reads a piece of
 * the file. Not MP4, a truncated file or no box — null: the network then judges the length itself.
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

// ---------- networks ----------
// Network step: step(ctx, post) → { status: "processing", ref } (waiting for processing; ref — id on the network's side)
// or { status: "published", id, url }. ctx: { env, item, caption, fileUrl, fetchImpl, access } — access comes from
// index.mjs (tokens).

const youtube = {
  /** Rights and token: { token } or a PublishError — a coded refusal: what Tyoma should do. */
  async step({ env, item, caption, fetchImpl, access }) {
    const google = await access.google();
    if (!google?.token) throw new PublishError(refuse("publish.youtube_not_connected"), { retry: false });
    if (!String(google.scope || "").includes(YT_UPLOAD_SCOPE))
      throw new PublishError(refuse("publish.youtube_upload_scope_missing"), { retry: false });
    const file = await env.AUTOPOST.get(item.key);
    if (!file) throw new PublishError(refuse("publish.file_gone"), { retry: false });
    const mime = file.httpMetadata?.contentType || "video/mp4";
    // YouTube detects Shorts itself — by a vertical frame and length up to 3 minutes; the upload has no separate flag
    const meta = {
      snippet: { title: youtubeTitle(item), description: caption, categoryId: YT_CATEGORY_ENTERTAINMENT },
      status: { privacyStatus: "public" },
    };
    const { res: session } = await call(
      fetchImpl,
      "YouTube",
      STEP.upload_start,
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
    if (!uploadUrl) throw new PublishError(refuse("publish.no_upload_url", { network: "YouTube" }));
    // a stream of known length: without it the body goes in chunks, and Google expects Content-Length
    const body =
      typeof FixedLengthStream === "function" ? file.body.pipeThrough(new FixedLengthStream(file.size)) : file.body;
    const { data } = await call(fetchImpl, "YouTube", STEP.upload, uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mime },
      body,
      duplex: "half",
    });
    if (!data.id) throw new PublishError(refuse("publish.youtube_no_video_id"));
    return { status: "published", id: data.id, url: `https://www.youtube.com/shorts/${data.id}` };
  },
};

const instagram = {
  async step({ caption, fileUrl, fetchImpl, access }, post) {
    const ig = await access.instagram();
    if (!ig?.auth) throw new PublishError(refuse("publish.instagram_not_connected"), { retry: false });
    if (ig.scopes && !ig.scopes.includes("instagram_content_publish"))
      throw new PublishError(refuse("publish.instagram_publish_scope_missing"), { retry: false });
    if (!post.ref) {
      // a regular Reel to the feed: share_to_feed on, trial_params not sent (a Trial Reel happens only with it)
      const { data } = await call(
        fetchImpl,
        "Instagram",
        STEP.container,
        `${GRAPH}/${ig.user_id}/media`,
        form({ media_type: "REELS", video_url: fileUrl, caption, share_to_feed: "true", ...ig.auth }),
      );
      if (!data.id) throw new PublishError(refuse("publish.no_container_id", { network: "Instagram" }));
      return { status: "processing", ref: data.id };
    }
    const { data: state } = await call(
      fetchImpl,
      "Instagram",
      STEP.processing,
      `${GRAPH}/${post.ref}?${new URLSearchParams({ fields: "status_code,status", ...ig.auth })}`,
    );
    if (state.status_code === "IN_PROGRESS") return { status: "processing", ref: post.ref };
    // media_publish went through at Meta but the answer did not arrive: the container is already published — no second Reel
    if (state.status_code === "PUBLISHED") return { status: "published", id: post.ref, url: null };
    if (state.status_code !== "FINISHED")
      throw new PublishError(notProcessed("Instagram", state.status || state.status_code), { restart: true });
    const { data: done } = await call(
      fetchImpl,
      "Instagram",
      STEP.publication,
      `${GRAPH}/${ig.user_id}/media_publish`,
      form({ creation_id: post.ref, ...ig.auth }),
    );
    if (!done.id) throw new PublishError(refuse("publish.no_post_id", { network: "Instagram" }));
    const link = await call(
      fetchImpl,
      "Instagram",
      STEP.link,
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
    // access.facebook() names its own reason as a refusal ({ error: code, params }); no login at all — ours
    if (!page?.token)
      throw new PublishError(page?.error ? refuse(page.error, page.params) : refuse("publish.facebook_not_connected"), {
        retry: false,
      });
    const edge = `${GRAPH}/${page.id}/video_reels`;
    if (!post.ref) {
      const { data: start } = await call(
        fetchImpl,
        "Facebook",
        STEP.upload_start,
        edge,
        form({ upload_phase: "start", ...page.auth }),
      );
      if (!start.video_id || !start.upload_url)
        throw new PublishError(refuse("publish.no_upload_url", { network: "Facebook" }));
      await call(fetchImpl, "Facebook", STEP.upload, start.upload_url, {
        method: "POST",
        headers: { Authorization: `OAuth ${page.token}`, file_url: fileUrl },
      });
      await call(
        fetchImpl,
        "Facebook",
        STEP.publication,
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
      "Facebook",
      STEP.processing,
      `${GRAPH}/${post.ref}?${new URLSearchParams({ fields: "status,permalink_url", ...page.auth })}`,
    );
    const s = data.status || {},
      phases = [s.uploading_phase, s.processing_phase, s.publishing_phase].filter(Boolean);
    const broken = phases.find((p) => p.status === "error");
    if (broken || FB_FAILED.includes(s.video_status))
      throw new PublishError(
        notProcessed("Facebook", broken?.errors?.[0]?.message || broken?.error?.message || s.video_status),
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
    if (!th?.token) throw new PublishError(refuse("publish.threads_not_connected"), { retry: false });
    const api = `${THREADS_GRAPH}/v1.0`,
      auth = { access_token: th.token };
    if (!post.ref) {
      const { data } = await call(
        fetchImpl,
        "Threads",
        STEP.container,
        `${api}/${th.user_id}/threads`,
        form({ media_type: "VIDEO", video_url: fileUrl, text: caption, ...auth }),
      );
      if (!data.id) throw new PublishError(refuse("publish.no_container_id", { network: "Threads" }));
      return { status: "processing", ref: data.id };
    }
    const { data: state } = await call(
      fetchImpl,
      "Threads",
      STEP.processing,
      `${api}/${post.ref}?${new URLSearchParams({ fields: "status,error_message", ...auth })}`,
    );
    if (state.status === "IN_PROGRESS") return { status: "processing", ref: post.ref };
    if (state.status !== "FINISHED")
      throw new PublishError(notProcessed("Threads", state.error_message || state.status), { restart: true });
    const { data: done } = await call(
      fetchImpl,
      "Threads",
      STEP.publication,
      `${api}/${th.user_id}/threads_publish`,
      form({ creation_id: post.ref, ...auth }),
    );
    if (!done.id) throw new PublishError(refuse("publish.no_post_id", { network: "Threads" }));
    const link = await call(
      fetchImpl,
      "Threads",
      STEP.link,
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
 * Upload of the file to the address Pinterest gave (an S3-style form: fields from the answer, the file last). The body is
 * assembled as a stream of known length: a video of up to a gigabyte does not fit whole into the worker's memory.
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
  /** Video pin: register the upload and hand over the file → wait for processing → create a pin on the account's first board. */
  async step({ env, item, caption, fetchImpl, access }, post) {
    const pin = await access.pinterest();
    if (!pin?.token) throw new PublishError(refuse("publish.pinterest_not_connected"), { retry: false });
    if (!String(pin.scope || "").includes(PIN_WRITE_SCOPE))
      throw new PublishError(refuse("publish.pinterest_write_scope_missing", { scope: PIN_WRITE_SCOPE }), {
        retry: false,
      });
    const headers = { Authorization: `Bearer ${pin.token}` },
      json = { ...headers, "Content-Type": "application/json" };
    if (!post.ref) {
      const file = await env.AUTOPOST.get(item.key);
      if (!file) throw new PublishError(refuse("publish.file_gone"), { retry: false });
      const { data: media } = await call(fetchImpl, "Pinterest", STEP.upload_start, `${PIN_API}/media`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ media_type: "video" }),
      });
      if (!media.media_id || !media.upload_url)
        throw new PublishError(refuse("publish.no_upload_url", { network: "Pinterest" }));
      const upload = pinUploadBody(media.upload_parameters || {}, file);
      await call(fetchImpl, "Pinterest", STEP.upload, media.upload_url, {
        method: "POST",
        headers: { "Content-Type": `multipart/form-data; boundary=${PIN_BOUNDARY}` },
        body: upload.body,
        duplex: "half",
      });
      return { status: "processing", ref: media.media_id };
    }
    const { data: state } = await call(fetchImpl, "Pinterest", STEP.processing, `${PIN_API}/media/${post.ref}`, {
      headers,
    });
    if (state.status !== "succeeded") {
      if (state.status === "failed")
        throw new PublishError(notProcessed("Pinterest", state.failure_code), { restart: true });
      return { status: "processing", ref: post.ref };
    }
    const { data: boards } = await call(fetchImpl, "Pinterest", STEP.boards, `${PIN_API}/boards?page_size=1`, {
      headers,
    });
    const board = boards.items?.[0]?.id;
    if (!board) throw new PublishError(refuse("publish.pinterest_no_board"), { retry: false });
    const title =
      chars(
        String(item.caption || item.name || "")
          .split("\n")[0]
          .trim(),
        PIN_TITLE_MAX,
      ) || "Видео";
    const { data: done } = await call(fetchImpl, "Pinterest", STEP.pin, `${PIN_API}/pins`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        board_id: board,
        title,
        description: caption,
        media_source: { source_type: "video_id", media_id: post.ref, cover_image_key_frame_time: 0 },
      }),
    });
    if (!done.id) throw new PublishError(refuse("publish.pinterest_no_pin_id"));
    return { status: "published", id: done.id, url: `https://www.pinterest.com/pin/${done.id}/` };
  },
};

/** Networks the worker can publish to. Other queue networks wait for their stages: their posts are "skipped" with an explanation. */
export const PUBLISHERS = { youtube, instagram, facebook, threads, pinterest };

// ---------- queue ----------

const FINAL = ["published", "error", "skipped"];
const isLive = (post) => !FINAL.includes(post?.status);
/** How many posts of a network came out in the last day — for the network's daily limit (network reference, publish_daily). */
export const publishedLastDay = (items, network, now) =>
  items.filter((x) => x.posts?.[network]?.status === "published" && now - Date.parse(x.posts[network].at) < DAY_MS)
    .length;

/** The entry's result over its networks: publishing, out or error. Failed in some networks — error is one line
 *  "network: reason; …": the worker writes this summary for a person itself (reasons are catalog phrases; as code and
 *  parameters they lie in posts[network]); otherwise error is a refusal code. */
export function settle(item) {
  const posts = Object.entries(item.posts || {});
  if (item.networks.some((n) => isLive(item.posts?.[n]))) return { status: "publishing" };
  const failed = posts.filter(([, p]) => p.status === "error");
  if (failed.length)
    return { status: "error", error: failed.map(([n, p]) => `${networkName(n)}: ${said(p)}`).join("; ") };
  if (!posts.some(([, p]) => p.status === "published"))
    return { status: "error", ...refuse("publish.no_network_supported") };
  return { status: "published" };
}

/**
 * One step of one network: the post's new state. An error is final (a retry will not help or the tries ran out) or a
 * retry: from the beginning in the next run (pending) or, if the video is already at the network and it did not reject
 * it, the same question again (processing).
 */
async function advance(ctx, network, post, now) {
  const at = new Date(now).toISOString();
  const { params: _stale, ...was } = post; // the parameters of an earlier refusal do not outlive it
  try {
    return { ...was, ...(await PUBLISHERS[network].step(ctx, post)), error: null, at };
  } catch (err) {
    const tries = (post.tries || 0) + 1,
      failure = failureOf(err);
    if (err?.retry === false || tries >= MAX_TRIES) return { status: "error", tries, ref: null, ...failure, at };
    return post.ref && !err?.restart
      ? { ...was, tries, ...failure, at }
      : { status: "pending", tries, ref: null, ...failure, at };
  }
}
/** What to write into the post about a failure: our refusal as code and parameters (the network's words in them at most 400 characters), a foreign error in its own words. */
const failureOf = (err) =>
  err instanceof Refused
    ? refuse(
        err.code,
        Object.fromEntries(
          Object.entries(err.params).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 400) : v]),
        ),
      )
    : { error: String(err?.message || err).slice(0, 400) };

/**
 * Publish everything whose time has come. deps: read/write of the queue, settings, access (network tokens), fileUrl(item),
 * log(entry), sleep(ms), now(). Returns { ok, idle?, published: [...], errors: [...] }. Publishing turned off in the
 * settings — { idle: true }: merging code publishes nothing by itself, Tyoma turns it on.
 */
/** A ready entry created before the moment publish was turned on: its video may have come out another way, it does not go to the networks. */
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
  if (!env.AUTOPOST) return { ok: false, ...refuse("autopost.storage_missing") };
  if (await env.SOCIAL.get(LOCK_KEY)) return { ok: true, idle: true, busy: true };
  await env.SOCIAL.put(LOCK_KEY, new Date(now()).toISOString(), { expirationTtl: LOCK_TTL });
  const out = { ok: true, published: [], errors: [] };
  // waiting for network processing is one budget per run, not per video: otherwise several videos do not fit the run's limit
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
              ...refuse("publish.network_not_built"),
              at: new Date(now()).toISOString(),
            };
            continue;
          }
          const cap = NETWORK[network].publish_daily;
          if (cap && publishedLastDay(all, network, now()) >= cap) {
            posts[network] = { ...post, status: "pending", ...refuse("publish.daily_cap", { cap }) };
            continue;
          }
          // a network step starts once per run: a retry after an error waits for the next hour instead of hitting the network in a row
          if (round > 0 && post.status !== "processing") continue;
          // file key — only when the network fetches the video itself (Meta): the first step of such a network issues it, the
          // video's result revokes it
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
          if (p.status === "error") out.errors.push(`${item.name || item.id} → ${networkName(network)}: ${said(p)}`);
          // the network's state is saved at once: if the run breaks on the next network, the video will not go to this one twice
          item = await deps.patch(item.id, { posts });
          if (!item) break;
        }
        if (!item) break;
        item = await deps.patch(item.id, { posts }); // and what got by without a network step: "skipped", the daily limit
        if (!item) break;
        const waiting = item.networks.some((n) => item.posts[n]?.status === "processing");
        if (!waiting || now() - runStart + POLL_MS > WAIT_MS) break;
        await sleep(POLL_MS);
      }
      if (!item) continue;
      const verdict = settle(item);
      if (verdict.status === "publishing") continue;
      // the file is needed while there is something to retry; after the result the stored copy is deleted (as after a cancel)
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

/** Video length — once, before the first publication, and only if some network has a length limit (max_seconds). */
async function measure(env, item) {
  if (item.duration !== undefined || !item.size || !item.networks.some((n) => NETWORK[n]?.max_seconds)) return {};
  const read = async (offset, length) => {
    const part = await env.AUTOPOST.get(item.key, { range: { offset, length: Math.min(length, item.size - offset) } });
    return part ? new Uint8Array(await part.arrayBuffer()) : null;
  };
  return { duration: await mp4Duration(read, item.size).catch(() => null) };
}

/**
 * The video file for a network that fetches it itself (Meta): GET /autopost/file/<id>/<key>. The key is random and lives
 * while the entry is being published; an outsider cannot guess the address, after publishing it does not work. Range is
 * supported — networks download in chunks.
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
