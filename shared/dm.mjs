// The private conversations the team holds through the userbot account (tg_dm), put together from the file the userbot sends
// (inbox kind tg-dm-replies): what the addressee wrote (replies) and what went out from our side (sent — by a role through tg_dm
// or by Tyoma himself in Telegram). One place builds a conversation, so the command that shows it (tg_dm_replies) and the guard
// that stops a second message into an unanswered chat (tg_dm, workers/go/src/tgedits.mjs) read it the same way.

/** Whose message it is, as a role reads it. */
export const US = "us",
  THEM = "them";

const time = (at) => {
  const t = Date.parse(at ?? "");
  return Number.isNaN(t) ? 0 : t;
};
/** Telegram numbers the messages of an account in the order they came, so the id settles two messages of one second. */
const order = (a, b) => time(a.at) - time(b.at) || a.id - b.id;
const message = (m, from) => ({
  id: m.id,
  at: m.at ?? null,
  from,
  text: m.text ?? "",
  ...(m.media ? { media: true } : {}),
});

/**
 * The file's body → conversations, the one with the newest message first:
 * [{ with, last_from, waiting_for, cut, messages }] — messages oldest first, each { id, at, from: "us" | "them", text, media? }.
 * whole — the file carries our side too (body.sent): a file of an older userbot has only the addressees' replies, and then nobody
 * can tell who wrote last, so last_from and waiting_for are null. cut — the userbot left older messages of this chat out.
 */
export function chatsOf(body) {
  const whole = Array.isArray(body?.sent);
  const cut = new Set(Array.isArray(body?.cut) ? body.cut : []);
  const byName = new Map();
  const add = (name, m, from) => {
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(message(m, from));
  };
  for (const r of body?.replies ?? []) add(r.from, r, THEM);
  for (const s of whole ? body.sent : []) add(s.to, s, US);
  const chats = [...byName].map(([name, messages]) => {
    messages.sort(order);
    const last = messages.at(-1);
    return {
      with: name,
      last_from: whole ? last.from : null,
      waiting_for: whole ? (last.from === US ? THEM : US) : null,
      cut: cut.has(name),
      messages,
    };
  });
  chats.sort((a, b) => order(b.messages.at(-1), a.messages.at(-1)));
  return { whole, chats };
}

/**
 * Who wrote last to one addressee, as far as we know: the conversation from the file plus the newest tg_dm of the journal
 * (queuedAt — it may be on its way and not in the file yet). → { from, at } or null when nothing is known about this chat.
 */
export function lastWord(body, name, queuedAt = null) {
  const chat = chatsOf(body).chats.find((c) => c.with === name.toLowerCase());
  const last = chat?.messages.at(-1) ?? null;
  if (queuedAt && (!last || time(queuedAt) > time(last.at))) return { from: US, at: queuedAt };
  // a file without our side knows only what they wrote: their message is the last one we can see
  return last ? { from: last.from, at: last.at } : null;
}
