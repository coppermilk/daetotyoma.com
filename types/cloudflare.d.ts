// What the Workers runtime adds to the web platform and the type-checked code relies on (npm run typecheck). Kept to the names
// actually used: the full set comes with @cloudflare/workers-types once functions/ and workers/ join the check.

interface CacheStorage {
  /** The data centre's default cache of a Worker. */
  readonly default: Cache;
}

/** Scripts shared by the browser and the server (public/admin/md.js) ask whether `window` exists; on the server it does not. */
declare const window: (typeof globalThis & Record<string, any>) | undefined;
