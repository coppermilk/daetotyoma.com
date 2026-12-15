// Tyoma's «acknowledged» and «closed» marks on Today alerts and Queue errors (site KV, one key). A mark is a number (acknowledged until
// that time: the former «acknowledge for a day») or { closed, sig } — closed: the row is not shown while the cause is the same (sig —
// its fingerprint: error time, commit, state). The cause changed — the alert lights up again by itself.
import { t } from "../../shared/phrases/admin.mjs";

export const ACKS_KEY = "today:acks";
export const ACK_MS = 24 * 3_600_000;
/** A closed mark lasts no longer than this: a forgotten mark does not hide a breakage forever. */
export const CLOSE_MS = 90 * 86_400_000;
const KEY_RE = /^[a-z]+:[\w.:-]{1,120}$/i;
const sigOf = (sig) => String(sig ?? "").slice(0, 160);

/** Whether a row with this mark and this cause fingerprint is hidden. */
export function isHidden(mark, sig = "", now = Date.now()) {
  if (typeof mark === "number") return mark > now;
  return (
    !!mark && typeof mark === "object" && Number(mark.closed) + CLOSE_MS > now && String(mark.sig ?? "") === sigOf(sig)
  );
}
/** Marks without expired ones: the store does not accumulate a tail. */
export const pruneAcks = (acks = {}, now = Date.now()) =>
  Object.fromEntries(
    Object.entries(acks || {}).filter(
      ([k, m]) =>
        KEY_RE.test(k) &&
        (typeof m === "number" ? m > now : !!m && typeof m === "object" && Number(m.closed) + CLOSE_MS > now),
    ),
  );
export async function readAcks(env) {
  try {
    return pruneAcks((await env?.ADMIN_KV?.get(ACKS_KEY, "json")) || {});
  } catch {
    return {};
  }
}
/**
 * Set or remove a mark: mode — "ack" (acknowledge for a day) · "close" (close while the cause sig is the same) · "open" (bring back).
 * The result is a phrase for the message.
 */
export async function setMark(env, key, mode, { sig = "", now = Date.now() } = {}) {
  if (!env?.ADMIN_KV) return t("today.ackNoStorage");
  if (!KEY_RE.test(String(key || ""))) return t("today.ackNoRow");
  const acks = await readAcks(env);
  if (mode === "ack") acks[key] = now + ACK_MS;
  else if (mode === "close") acks[key] = { closed: now, sig: sigOf(sig) };
  else delete acks[key];
  await env.ADMIN_KV.put(ACKS_KEY, JSON.stringify(acks), { expirationTtl: Math.round(CLOSE_MS / 1000) });
  return mode === "ack" ? t("today.ackDay") : mode === "close" ? t("today.ackClosed") : t("today.ackReopened");
}
