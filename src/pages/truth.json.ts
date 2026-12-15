import type { APIRoute } from "astro";
import { computeTruth, publicTruth } from "../lib/truth";

/** /truth.json — единый источник истины для цифр сайта одним файлом: подписчики и просмотры по сетям и всего, за 365 дней, демография
 *  с датой снимка, ролики-кейсы, источники с датами и формулы словами. Те же числа — на главной, в «Коллаборациях», llms.txt,
 *  медиаките, JSON-LD и в админке; расхождение ловит scripts/truth-check.mjs после сборки. Публично, без пароля. */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify(publicTruth(await computeTruth()), null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
