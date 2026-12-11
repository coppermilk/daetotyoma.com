// Tests do not call the network. Before this guard a test that drove the admin router without stubbing fetch sent a
// real request to the production worker (found in the worker's logs on 11.12.2026: PUT /api/versions/minion2-nas and
// POST /api/team/presence with the test password, answered 401, about 300 a week from CI). The guard refuses every
// fetch to a host that is not this machine; a test that needs an answer stubs globalThis.fetch itself, as before, and
// gets the guard back when it restores the previous function.
const real = globalThis.fetch;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The address of a fetch call: a string, a URL or a Request. */
const addressOf = (input) => new URL(typeof input === "string" || input instanceof URL ? input : input.url);

export function guardedFetch(input, init) {
  let url;
  try {
    url = addressOf(input);
  } catch {
    return real(input, init); // not an address: let fetch report it the usual way
  }
  if ((url.protocol === "http:" || url.protocol === "https:") && !LOCAL.has(url.hostname))
    return Promise.reject(
      new TypeError(`fetch to ${url.host} refused: tests do not call the network (tests/setup/no-network.mjs)`),
    );
  return real(input, init);
}

globalThis.fetch = guardedFetch;
