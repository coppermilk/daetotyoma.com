// Один источник адресов и имён сайта — для сайта, функций Pages, воркеров go и social, сборки и скриптов.
// Всё берётся из data/links.json (его правит Тёма): домен ссылок, адрес сокращателя, профили соцсетей. Остальное выводится из них:
// сайт — https://<домен>, воркер фидов — https://social.<домен>, страница ссылок из профиля — https://link.<домен>/.
// В переменных Cloudflare, в wrangler.toml и в коде этих значений больше нет: новый домен или профиль — правка data/links.json
// (docs/SECRETS.md, «Один источник»). Секретов здесь нет и быть не может.
// Поля data/links.json сюда попадают через shared/links.gen.mjs (npm run site): сборщик Pages Functions не читает JSON с атрибутом импорта.
import raw from "./links.gen.mjs";

const clean = (v) => String(v ?? "").trim();

/** Домен сайта и коротких ссылок (daetotyoma.com): по нему же узнают «свои» адреса в постах и поддомены ссылок. */
export const LINK_DOMAIN = clean(raw.domain).toLowerCase();
/** Сайт (Cloudflare Pages), без косой черты в конце. */
export const SITE_URL = `https://${LINK_DOMAIN}`;
/** Сокращатель (воркер go). */
export const GO_URL = clean(raw.go).replace(/\/+$/, "");
/** Хост сокращателя (go.<домен>): служебный, людям его не показываем и не выдаём (решение Тёмы 08.12.2026: «go.» — флаг нейрослопа). */
export const GO_HOST = GO_URL.replace(/^https?:\/\//, "").replace(/[/:?#].*$/, "").toLowerCase();
/** Публичный адрес коротких имён без сети (своё имя, tg-collabs): telegram.<домен>/<имя>, пока у имени нет своего поддомена. */
export const SHORT_URL = `https://telegram.${LINK_DOMAIN}`;
// без new URL: этот файл попадает и в окна MCP Apps, а их сборку проверяет тест на «url(» (внешние файлы)
const GO_ADDRESS_RE = /^https?:\/\/([^/:?#\s]+)(?::\d+)?(\/[^\s]*)?$/i;
/** Адрес на служебном хосте go.? Такие ссылки продолжают работать, но их не создают и не показывают. */
export const isGoAddress = (s) => GO_ADDRESS_RE.exec(String(s).trim())?.[1].toLowerCase() === GO_HOST;
/** Адрес для показа людям: хост go. заменён на SHORT_URL (путь и метка сохранены), остальные адреса — как есть. */
export const shownAddress = (s) => (isGoAddress(s) ? `${SHORT_URL}${GO_ADDRESS_RE.exec(String(s).trim())[2] || ""}` : String(s));
/** Поддомены сервисов зоны (кроме go и коротких ссылок): страница ссылок, алиас сайта, воркер фидов. Новый поддомен сервиса — сюда
 *  и передеплоить воркер go: wildcard-маршрут `*.<домен>/*` ловит все поддомены, и без этой записи вместо сервиса ответит сокращатель. */
export const SERVICE_SUBDOMAINS = Object.freeze({ links: "link", site: "www", social: "social" });
/** Те же поддомены списком: воркер go отдаёт их origin'у как есть и не занимает под короткие имена. */
export const PASS_HOSTS = new Set(Object.values(SERVICE_SUBDOMAINS));
/** Воркер фидов сетей (воркер social). */
export const SOCIAL_URL = `https://${SERVICE_SUBDOMAINS.social}.${LINK_DOMAIN}`;
/** Страница ссылок из профиля TikTok (Pages, поддомен link.). */
export const LINKS_URL = `https://${SERVICE_SUBDOMAINS.links}.${LINK_DOMAIN}/`;
/** Канал Telegram без адреса и @: da_eto_tyoma. */
export const TELEGRAM_CHANNEL = clean(raw.telegram).replace(/^https?:\/\/t\.me\//, "").replace(/^@/, "").replace(/\/.*$/, "");
/** Revolut Тёмы для страницы донатов (/donate/): только https-адрес, иначе пусто — и страница не собирается (shared/pages.mjs). */
export const DONATE_URL = /^https:\/\/\S+$/.test(clean(raw.donate)) ? clean(raw.donate) : "";
/** Профили, на которые сайт ведёт через go.<домен>/<имя>: имя → адрес. Пустые адреса не попадают. */
export const PROFILES = Object.freeze(Object.fromEntries(
  Object.entries({ tiktok: raw.tiktok, telegram: raw.telegram, youtube: raw.youtube, instagram: raw.instagram, pinterest: raw.pinterest, letterboxd: raw.letterboxd })
    .map(([name, url]) => [name, clean(url)]).filter(([, url]) => url),
));
