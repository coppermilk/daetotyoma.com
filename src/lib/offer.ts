import offerJson from "../../data/offer.json";
import { LOCALES, type Locale } from "../../shared/i18n.mjs";
import { OfferData, inLocale } from "../../shared/localized.mjs";
import { phrases } from "../i18n";

/**
 * Collaboration terms (data/offer.json): budget threshold, packages, availability, response time, video rights, languages,
 * brand categories, exclusions. Until Tyoma fills a field it is shown nowhere — we invent neither numbers nor "negotiable".
 * Every field is in three languages ({ ru, en, de }, schema in shared/localized.mjs); offerOf(locale) → an object with only
 * the filled fields, or null if nothing is filled.
 */
export type OfferLang = Locale;
export interface OfferPackage {
  name: string;
  text: string;
  price: string;
}
export interface Offer {
  price_from?: string;
  packages?: OfferPackage[];
  availability?: string;
  turnaround?: string;
  response_time?: string;
  rights?: string;
  languages?: string[];
  brand_categories?: string[];
  exclusions?: string;
}
const raw = OfferData.parse(offerJson);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** No German field — take the English one: terms in English are better than none. */
const FALLBACK: Record<OfferLang, OfferLang[]> = { ru: [], en: [], de: ["en"] };

export function offerOf(lang: OfferLang): Offer | null {
  const pick = (field: Record<OfferLang, string>) => str(inLocale(field, lang, FALLBACK[lang]));
  const list = (field: Record<OfferLang, string[]>) => inLocale(field, lang, FALLBACK[lang]).map(str).filter(Boolean);
  const packages = raw.packages
    .map((p) => ({ name: pick(p.name), text: pick(p.text), price: pick(p.price) }))
    .filter((p) => p.name);
  const out: Offer = {
    ...(pick(raw.price_from) ? { price_from: pick(raw.price_from) } : {}),
    ...(packages.length ? { packages } : {}),
    ...(pick(raw.availability) ? { availability: pick(raw.availability) } : {}),
    ...(pick(raw.turnaround) ? { turnaround: pick(raw.turnaround) } : {}),
    ...(pick(raw.response_time) ? { response_time: pick(raw.response_time) } : {}),
    ...(pick(raw.rights) ? { rights: pick(raw.rights) } : {}),
    ...(list(raw.languages).length ? { languages: list(raw.languages) } : {}),
    ...(list(raw.brand_categories).length ? { brand_categories: list(raw.brand_categories) } : {}),
    ...(pick(raw.exclusions) ? { exclusions: pick(raw.exclusions) } : {}),
  };
  return Object.keys(out).length ? out : null;
}

/** Labels of the terms for texts (llms.txt, pages) in each site language — from the src/i18n/<locale>/offer.json catalog. */
export const OFFER_LABELS = Object.fromEntries(LOCALES.map((l) => [l, phrases("offer", l).labels])) as Record<
  OfferLang,
  Record<keyof Offer, string>
>;

/** Terms as one line per field: «Бюджет: от … €» — for llms.txt. */
export function offerLines(lang: OfferLang): string[] {
  const o = offerOf(lang);
  if (!o) return [];
  const L = OFFER_LABELS[lang];
  return (Object.keys(o) as (keyof Offer)[]).map((k) => {
    const v = o[k];
    const text =
      k === "packages"
        ? (v as OfferPackage[]).map((p) => [p.name, p.text, p.price].filter(Boolean).join(" — ")).join("; ")
        : Array.isArray(v)
          ? v.join(", ")
          : String(v);
    return `${L[k]}: ${text}`;
  });
}
