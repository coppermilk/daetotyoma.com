// How the site build signs its reads of closed addresses (the list of short links from the worker go, the account
// insights from the worker social, the previous post feed of the site): with its own narrow key, BUILD_KEY, which
// opens only those three GET addresses. Until the key is set in the build environment the admin password is used,
// as before (docs/SECRETS.md, «Build and scripts»).

/** Authorization header value, or "" when the build has neither the key nor the password. */
export function buildAuth(env = process.env) {
  const key = String(env.BUILD_KEY || "").trim();
  if (key) return `Bearer ${key}`;
  const password = String(env.DASHBOARD_PASSWORD || "").trim();
  return password ? `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` : "";
}
