// The one source of the site's addresses and names — for the site, Pages functions, the go and social workers, the build and
// scripts. Everything comes from data/links.json (Tyoma edits it): the link domain, the shortener address, social profiles. The
// rest is derived: the site — https://<domain>, the feed worker — https://social.<domain>, the profile link page —
// https://link.<domain>/. Cloudflare variables, wrangler.toml and code no longer hold these values: a new domain or profile is
// an edit of data/links.json (docs/SECRETS.md, «Один источник»). There are no secrets here and there cannot be.
// Fields of data/links.json reach this file through shared/links.gen.mjs (npm run site): the Pages Functions bundler does not
// read JSON with an import attribute.
import raw from "./links.gen.mjs";

const clean = (v) => String(v ?? "").trim();

/** Domain of the site and short links (daetotyoma.com): it also identifies "our" addresses in posts and link subdomains. */
export const LINK_DOMAIN = clean(raw.domain).toLowerCase();
/** The site (Cloudflare Pages), without a trailing slash. */
export const SITE_URL = `https://${LINK_DOMAIN}`;
/** The shortener (go worker). */
export const GO_URL = clean(raw.go).replace(/\/+$/, "");
/** The shortener host (go.<domain>): internal, never shown or handed out to people ("go." reads as AI slop). */
export const GO_HOST = GO_URL.replace(/^https?:\/\//, "")
  .replace(/[/:?#].*$/, "")
  .toLowerCase();
// no new URL: this file also goes into MCP app windows, whose build a test checks for "url(" (external files)
const GO_ADDRESS_RE = /^https?:\/\/([^/:?#\s]+)(?::\d+)?(\/[^\s]*)?$/i;
/** An address on the internal go. host? Such links keep working, but they are not created or shown. */
export const isGoAddress = (s) => GO_ADDRESS_RE.exec(String(s).trim())?.[1].toLowerCase() === GO_HOST;
/** Service subdomains of the zone (besides go and short links): the link page, the site alias, the feed worker. A new service
 *  subdomain goes here and the go worker is redeployed: the `*.<domain>/*` wildcard route catches all subdomains, and without
 *  this entry the shortener answers instead of the service. */
export const SERVICE_SUBDOMAINS = Object.freeze({ links: "link", site: "www", social: "social" });
/** The same subdomains as a list: the go worker passes them to the origin as is and never takes them for short names. */
export const PASS_HOSTS = new Set(Object.values(SERVICE_SUBDOMAINS));
/** The network feed worker (social worker). */
export const SOCIAL_URL = `https://${SERVICE_SUBDOMAINS.social}.${LINK_DOMAIN}`;
/** The link page from the TikTok profile (Pages, the link. subdomain). */
export const LINKS_URL = `https://${SERVICE_SUBDOMAINS.links}.${LINK_DOMAIN}/`;
// Telegram channel without the address and @: da_eto_tyoma.
export const TELEGRAM_CHANNEL = clean(raw.telegram)
  .replace(/^https?:\/\/t\.me\//, "")
  .replace(/^@/, "")
  .replace(/\/.*$/, "");
/** Tyoma's Revolut for the donation page (/donate/): only an https address, otherwise empty — and the page is not built (shared/pages.mjs). */
export const DONATE_URL = /^https:\/\/\S+$/.test(clean(raw.donate)) ? clean(raw.donate) : "";
/** Profiles the site links to through go.<domain>/<name>: name → address. Empty addresses are left out. */
export const PROFILES = Object.freeze(
  Object.fromEntries(
    Object.entries({
      tiktok: raw.tiktok,
      telegram: raw.telegram,
      youtube: raw.youtube,
      instagram: raw.instagram,
      pinterest: raw.pinterest,
      letterboxd: raw.letterboxd,
    })
      .map(([name, url]) => [name, clean(url)])
      .filter(([, url]) => url),
  ),
);
