import offerJson from "../../data/offer.json";
import { LOCALES, type Locale } from "../../shared/i18n.mjs";
import { OfferData, inLocale } from "../../shared/localized.mjs";
import { phrases } from "../i18n";

/**
 * Условия сотрудничества (data/offer.json): порог бюджета, пакеты, доступность, срок ответа, права на ролик, языки, категории
 * брендов, исключения. Пока Тёма поле не заполнил, оно не выводится нигде — ни цифр, ни «по договорённости» мы не придумываем.
 * Каждое поле — на трёх языках ({ ru, en, de }, схема — shared/localized.mjs); offerOf(язык) → объект только с заполненными
 * полями или null, если не заполнено ничего.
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
/** Немецкого поля нет — берём английское: условия на английском лучше, чем никаких. */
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

/** Подписи условий для текстов (llms.txt, страницы) на каждом языке сайта — из каталога src/i18n/<язык>/offer.json. */
export const OFFER_LABELS = Object.fromEntries(LOCALES.map((l) => [l, phrases("offer", l).labels])) as Record<
  OfferLang,
  Record<keyof Offer, string>
>;

/** Условия одной строкой на поле: «Бюджет: от … €» — для llms.txt. */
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
