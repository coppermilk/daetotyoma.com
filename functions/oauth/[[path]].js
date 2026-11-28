// Сервер авторизации MCP: /oauth/register, /oauth/authorize (экран входа паролем админки), /oauth/token, /oauth/revoke.
// Код — functions/_lib/oauth.mjs, данные — воркер go (/api/oauth/*), правила — shared/oauth.mjs, описание — docs/MCP.md.
import { handleOAuthHttp } from "../_lib/oauth.mjs";

export async function onRequest({ request, env }) {
  return handleOAuthHttp(request, env);
}
