// OAuth sign-in metadata for MCP (RFC 9728, RFC 8414): /.well-known/oauth-protected-resource[/mcp] and
// /.well-known/oauth-authorization-server. The rest under /.well-known/ is build static as before. Code — functions/_lib/oauth.mjs.
import { wellKnown } from "../_lib/oauth.mjs";

export async function onRequest({ request, env }) {
  return wellKnown(request) || env.ASSETS.fetch(request);
}
