// /links/ on the main domain → link.daetotyoma.com (one version of the «Links» page; the site only links there).
// On the link. subdomain itself the root serves this page (functions/index.js), and this path serves the same build as is.
import { LINKS_URL } from "../../shared/site.mjs";
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if (/^link\./i.test(url.hostname)) return env.ASSETS.fetch(request);
  return Response.redirect(LINKS_URL, 301);
}
