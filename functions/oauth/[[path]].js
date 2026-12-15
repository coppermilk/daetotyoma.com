// The MCP authorization server: /oauth/register, /oauth/authorize (the sign-in screen with the admin password), /oauth/token,
// /oauth/revoke. Code — functions/_lib/oauth.mjs, data — the go worker (/api/oauth/*), rules — shared/oauth.mjs, description — docs/MCP.md.
import { handleOAuthHttp } from "../_lib/oauth.mjs";

export async function onRequest({ request, env }) {
  return handleOAuthHttp(request, env);
}
