// Labels of the lightbox for the browser (docs/ARCHITECTURE.md, phase 3, step M2). The lightbox is built by a client script,
// so its phrases travel inside the script file: this module takes only the small `lightbox` area — never src/i18n/index.ts,
// which would pull every catalog of the site into the browser — and picks the language of the page from <html lang>.
import { DEFAULT_LOCALE } from "../../shared/i18n.mjs";
import type { ZoomLabels } from "./lightbox";

const catalogs = import.meta.glob<ZoomLabels>("../i18n/*/lightbox.json", { eager: true, import: "default" });
const labelsOf = (lang: string): ZoomLabels | undefined => catalogs[`../i18n/${lang}/lightbox.json`];

/** A page in a language that has no labels of its own yet keeps the labels of the default language, as it did before. */
export const zoomLabels = (lang: string): ZoomLabels => labelsOf(lang) ?? (labelsOf(DEFAULT_LOCALE) as ZoomLabels);
