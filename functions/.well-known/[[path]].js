// Метаданные входа через OAuth в MCP (RFC 9728, RFC 8414): /.well-known/oauth-protected-resource[/mcp] и
// /.well-known/oauth-authorization-server. Остальное под /.well-known/ — статика сборки как была. Код — functions/_lib/oauth.mjs.
import { wellKnown } from "../_lib/oauth.mjs";

export async function onRequest({ request, env }) {
  return wellKnown(request) || env.ASSETS.fetch(request);
}
