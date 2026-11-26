import type { APIRoute } from 'astro';
import { mediaKit } from '../lib/mediakit';
import { SITE_URL } from '../../shared/site.mjs';

/**
 * /media-kit.json — медиакит для машин (ассистентов брендов, студий и кастингов): те же цифры, что на главной и в «Коллаборациях»,
 * сильные стороны, форматы, профили, демография из снимка TikTok Studio, фильм, контакты и страницы. Публично, без пароля.
 * Сборка — src/lib/mediakit.ts → mediaKit(): те же данные показывает страница /media-kit/ (по-английски, для людей).
 */
export const GET: APIRoute = async ({ site }) => {
  const kit = await mediaKit((site ?? new URL(SITE_URL)).href.replace(/\/$/, ''));
  return new Response(JSON.stringify(kit, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
