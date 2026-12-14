// Names for keys the go worker answers with (phase 3, step M4: the worker says a key, the edge names it). A leaf module: the
// commands of the registry and the admin pages both import it, so it imports nothing of theirs (ui.mjs imports commands.mjs).

/** Devices as the worker counts them (by_device, by_device_os, a visitor's device). */
export const DEVICE_NAMES = {
  phone: "телефон",
  mobile: "телефон",
  tablet: "планшет",
  desktop: "компьютер",
  "—": "неизвестно",
};

/** A device with its OS as the worker counts them (by_device_os): "phone · iOS 17" → "телефон · iOS 17". */
export const deviceOsName = (key) => {
  const text = String(key),
    at = text.indexOf(" · ");
  const device = at < 0 ? text : text.slice(0, at);
  return `${Object.hasOwn(DEVICE_NAMES, device) ? DEVICE_NAMES[device] : device}${at < 0 ? "" : text.slice(at)}`;
};

/** Goals of the behaviour summary by key (goalsOf in workers/go/src/behavior.mjs). */
const GOAL_TITLES = {
  brief: "Отправить бриф",
  contact: "Написать на почту",
  telegram: "Перейти в Telegram",
  tiktok: "Перейти в TikTok",
  youtube: "Перейти на YouTube",
  letterboxd: "Открыть фильм на Letterboxd",
  video: "Открыть ролик по короткой ссылке",
  donate: "Поддержать через Revolut",
  site: "Со «Ссылок» на сайт",
};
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
