// Names for keys the go worker answers with (phase 3, step M4: the worker says a key, the edge names it). A leaf module: the
// commands of the registry and the admin pages both import it, so it imports nothing of theirs (ui.mjs imports commands.mjs).
// The names are phrases of shared/phrases/<language>/admin/labels.mjs, read in the language of the request each time one is
// asked for: an MCP answer outside a page speaks the default language, as before.
import { t } from "../../shared/phrases/admin.mjs";

/**
 * An object whose every name is a phrase read when it is asked for: keys — { name: "area.key" } (or a list of keys); into —
 * the object to put the names on (an array for a list). Spread, JSON and Object.hasOwn see the names as plain fields.
 * @template {object} [T=Record<string, string>]
 * @param {Record<string, string> | string[]} keys
 * @param {T} [into]
 * @returns {T}
 */
export const phraseNames = (keys, into = /** @type {T} */ ({})) =>
  Object.defineProperties(
    into,
    Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, { get: () => t(key), enumerable: true }])),
  );

/** Devices as the worker counts them (by_device, by_device_os, a visitor's device). @type {Record<string, string>} */
export const DEVICE_NAMES = phraseNames({
  phone: "labels.devicePhone",
  mobile: "labels.devicePhone",
  tablet: "labels.deviceTablet",
  desktop: "labels.deviceDesktop",
  "—": "labels.deviceUnknown",
});

/** A device with its OS as the worker counts them (by_device_os): "phone · iOS 17" → "телефон · iOS 17". */
export const deviceOsName = (key) => {
  const text = String(key),
    at = text.indexOf(" · ");
  const device = at < 0 ? text : text.slice(0, at);
  return `${Object.hasOwn(DEVICE_NAMES, device) ? DEVICE_NAMES[device] : device}${at < 0 ? "" : text.slice(at)}`;
};

/** How a role does its work (MODES of shared/org.mjs): its word and its letters ([А] / [Ч] / [А+Ч] in Tyoma's scheme). */
export const MODE_NAMES = phraseNames({
  agent: "labels.modeAgent",
  human: "labels.modeHuman",
  mixed: "labels.modeMixed",
});
export const MODE_SHORT = phraseNames({
  agent: "labels.modeAgentShort",
  human: "labels.modeHumanShort",
  mixed: "labels.modeMixedShort",
});
/** The rights of a kind of role in words, without kind labels (controller, lead, worker are disputed words). The code still lives
 *  on the kind (shared/org.mjs): this is only the text of the interface and the documents; the command team gives it to agents. */
export const RIGHTS = phraseNames({
  owner: "labels.rightsOwner",
  ceo: "labels.rightsCeo",
  lead: "labels.rightsLead",
  worker: "labels.rightsWorker",
  controller: "labels.rightsController",
  human: "labels.rightsHuman",
  service: "labels.rightsService",
});
/** A kind of role in words for the head of a column of the matrix of rights (ACCESS_KINDS of shared/access.mjs). */
export const KIND_WORDS = phraseNames({
  ceo: "labels.kindCeo",
  lead: "labels.kindLead",
  worker: "labels.kindWorker",
  controller: "labels.kindController",
  service: "labels.kindService",
});
/** What an action that can be granted does (ACTIONS of shared/grants.mjs: the id is the key). */
export const ACTION_TITLES = phraseNames({
  "tgedit.edit": "labels.actionTgeditEdit",
  "tg.pin": "labels.actionTgPin",
  "tg.about": "labels.actionTgAbout",
  "tg.dm": "labels.actionTgDm",
  "tg.dm_read": "labels.actionTgDmRead",
  post_text: "labels.actionPostText",
  post_own: "labels.actionPostOwn",
  poll: "labels.actionPoll",
  post_approve: "labels.actionPostApprove",
  grant_give: "labels.actionGrantGive",
  drive_read: "labels.actionDriveRead",
  drive_search: "labels.actionDriveSearch",
});

/** Goals of the behaviour summary by key (goalsOf in workers/go/src/behavior.mjs). */
const GOAL_TITLES = phraseNames({
  brief: "labels.goalBrief",
  contact: "labels.goalContact",
  telegram: "labels.goalTelegram",
  tiktok: "labels.goalTiktok",
  youtube: "labels.goalYoutube",
  letterboxd: "labels.goalLetterboxd",
  video: "labels.goalVideo",
  donate: "labels.goalDonate",
  site: "labels.goalSite",
});
/** A goal's name; a key the site does not know yet (the worker is newer) shows as it is. */
export const goalTitle = (key) => (Object.hasOwn(GOAL_TITLES, key) ? GOAL_TITLES[key] : key);

/** The behaviour summary with each goal named (title), as the commands behavior and site give it to pages and agents. */
export const namedBehavior = (b) =>
  b && Array.isArray(b.goals) ? { ...b, goals: b.goals.map((g) => ({ ...g, title: goalTitle(g.key) })) } : b;

/** A link's summary with its devices named in by_device_os, as the command link gives it to pages and agents. */
export const namedLink = (d) =>
  d && Array.isArray(d.by_device_os)
    ? { ...d, by_device_os: d.by_device_os.map((x) => ({ ...x, key: deviceOsName(x.key) })) }
    : d;
