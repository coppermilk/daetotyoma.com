// https://daetotyoma.com/.netlify/functions/tiktok-login
// Тёма открывает эту ссылку один раз, входит в TikTok и нажимает «Разрешить».
// Дальше сайт сам продлевает доступ каждый день.

import crypto from "node:crypto";
import { authorizeUrl } from "../lib/tiktok.mjs";

export default async () => {
  const state = crypto.randomBytes(24).toString("base64url");
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl(state),
      "Set-Cookie": `tiktok_state=${state}; Path=/.netlify/functions/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
};
