import offerJson from "../../data/offer.json";

/**
 * Условия сотрудничества (data/offer.json): порог бюджета, пакеты, доступность, срок ответа, права на ролик, языки, категории
 * брендов, исключения. Пока Тёма поле не заполнил, оно не выводится нигде — ни цифр, ни «по договорённости» мы не придумываем.
 * offerOf('ru'|'en') → объект только с заполненными полями или null, если не заполнено ничего.
 */
export type OfferLang = "ru" | "en" | "de";
export interface OfferPackage {
  name: string;
  text: string;
  price: string;
}
export interface Offer {
  price_from?: string;
  packages?: OfferPackage[];
  availability?: string;
  response_time?: string;
  rights?: string;
  languages?: string[];
  brand_categories?: string[];
  exclusions?: string;
}
const raw = offerJson as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

export function offerOf(lang: OfferLang): Offer | null {
  // немецкого поля нет — берём английское: условия на английском лучше, чем никаких
  const key = (k: string) => (lang === "ru" ? k : `${k}_${lang}`);
  const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : str(v) !== "");
  const field = (k: string) => (filled(raw[key(k)]) || lang !== "de" ? raw[key(k)] : raw[`${k}_en`]);
  const pick = (k: string) => str(field(k));
  const packages = (Array.isArray(raw.packages) ? raw.packages : [])
    .map((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      const f = (k: string) => str(o[key(k)]) || (lang === "de" ? str(o[`${k}_en`]) : "");
      return { name: f("name"), text: f("text"), price: f("price") };
    })
    .filter((p) => p.name);
  const out: Offer = {
    ...(pick("price_from") ? { price_from: pick("price_from") } : {}),
    ...(packages.length ? { packages } : {}),
    ...(pick("availability") ? { availability: pick("availability") } : {}),
    ...(pick("response_time") ? { response_time: pick("response_time") } : {}),
    ...(pick("rights") ? { rights: pick("rights") } : {}),
    ...(list(field("languages")).length ? { languages: list(field("languages")) } : {}),
    ...(list(field("brand_categories")).length ? { brand_categories: list(field("brand_categories")) } : {}),
    ...(pick("exclusions") ? { exclusions: pick("exclusions") } : {}),
  };
  return Object.keys(out).length ? out : null;
}

/** Подписи условий для текстов (llms.txt, страницы): русские и английские. */
export const OFFER_LABELS: Record<OfferLang, Record<keyof Offer, string>> = {
  ru: {
    price_from: "Бюджет",
    packages: "Пакеты",
    availability: "Доступность",
    response_time: "Срок ответа",
    rights: "Права на ролик",
    languages: "Языки",
    brand_categories: "Категории брендов",
    exclusions: "Исключения",
  },
  de: {
    price_from: "Budget",
    packages: "Pakete",
    availability: "Verfügbarkeit",
    response_time: "Antwortzeit",
    rights: "Nutzungsrechte",
    languages: "Sprachen",
    brand_categories: "Markenkategorien",
    exclusions: "Ausnahmen",
  },
  en: {
    price_from: "Budget",
    packages: "Packages",
    availability: "Availability",
    response_time: "Response time",
    rights: "Usage rights",
    languages: "Languages",
    brand_categories: "Brand categories",
    exclusions: "Not accepted",
  },
};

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
