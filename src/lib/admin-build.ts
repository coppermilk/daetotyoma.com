// The language of the admin pages this build renders (docs/ARCHITECTURE.md, phase 3, step M5): Russian; the pseudo-locale
// only in the pseudo build (scripts/admin-pseudo-build.mjs sets ADMIN_BUILD_LOCALE=qps together with ADMIN_PSEUDO=1), which
// shows what of the build pages is still written in code. Every admin page of the build imports this module first: it sets
// the language before anything is rendered (tests/admin-i18n.test.mjs).
import { setBuildLocale } from "../../shared/phrases/admin.mjs";
import { PSEUDO, markContent } from "../../shared/pseudo.mjs";

export const BUILD_LOCALE =
  process.env.ADMIN_BUILD_LOCALE === PSEUDO && process.env.ADMIN_PSEUDO === "1" ? PSEUDO : "ru";
setBuildLocale(BUILD_LOCALE);

/** Data a build page shows (titles of videos and documents, names, what networks wrote): in the pseudo build its Cyrillic is
 *  marked as content, as the admin's functions mark what workers send (shared/pseudo.mjs); in the real build it is as it came. */
export const fromData = <T>(value: T): T => (BUILD_LOCALE === PSEUDO ? markContent(value) : value);
