// The site root. On link.daetotyoma.com (the only address of the «Links» page) the root serves the /links/ page as is: a person sees
// a short address for the TikTok profile. On the main domain the root is served from the build unchanged, and /links/ redirects
// there via functions/links/index.js. The subdomain is attached to the Pages project as a Custom domain (docs/DEPLOY.md); the page's
// canonical is link.daetotyoma.com/, so there are no duplicates for search engines.
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (/^link\./i.test(url.hostname)) return env.ASSETS.fetch(new Request(new URL("/links/", url), request));
  return env.ASSETS.fetch(request);
}
