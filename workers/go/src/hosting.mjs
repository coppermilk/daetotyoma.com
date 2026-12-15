// Data-centre networks by autonomous system number (ASN): a click from there is a robot (bot=1), even with a language and a browser User-Agent.
// Scanners, link fetchers and preview proxies live on hosting and cloud servers; people on phones come from carrier
// networks. In a sample of 1000 clicks rows, 339 of 461 "human clicks" came from the networks below.
// The number is from request.cf.asn; the name in the comment is cf.asOrganization from the same clicks rows (Cloudflare takes it from the RIR registries).
// A network that cannot be closed by number (transit that ordinary clients also use) — by organisation name: HOSTING_ORGS.
// Not included: carrier and home ISP networks, Cloudflare (WARP) and Akamai 36183 (iCloud Private Relay) — people are behind them.
// Test — tests/bots.test.mjs; the `bot` field is described in the worker README.
export const HOSTING_ASNS = new Set([
  // clouds
  16509,
  14618, // Amazon (AWS)
  8075, // Microsoft (Azure)
  15169,
  396982, // Google, Google Cloud
  31898, // Oracle Cloud
  37963,
  45102, // Alibaba Cloud
  132203,
  45090, // Tencent Cloud
  135377,
  58466, // UCloud
  // hosting and dedicated servers
  14061, // DigitalOcean
  16276, // OVH
  24940,
  212317,
  213230, // Hetzner
  51167, // Contabo
  63949, // Linode (Akamai Cloud)
  20473, // Vultr
  12876, // Scaleway
  47583, // Hostinger
  197540,
  214996, // netcup
  32613,
  30633,
  60781,
  28753, // Leaseweb
  18779, // EGIHosting
  9009, // M247
  212238,
  202015,
  203061,
  209709, // Datacamp / code200 (CDN77)
  209413, // DEDIK SERVICES
  218785, // TC DATACENTER
  50300, // CustodianDC
  62874, // Web2Objects
  48090, // TECHOFF SRV
  210558, // 1337 Services
  211590, // FBW NETWORKS
  213438, // ColocaTel Datacenter
  64286, // LogicWeb
  207990,
  203020, // HostRoyale
  36352, // HostPapa
  51430, // AltusHost
  201814, // MEVSPACE
  202448, // MVPS LTD
  34343, // Eweka
  400529, // Infraly
  // internet scanners and preview proxies
  211298, // Driftnet
  398324, // Censys
  209334, // Modat
  213412, // ONYPHE
  209366, // SEMrush
  32934, // Meta (link fetcher)
  62041, // Telegram (link preview)
]);

// Network name substrings (cf.asOrganization, case-insensitive). AS3356 is Lumen transit: the number is shared with ordinary clients,
// but the scanner comes under the name "Palo Alto Networks, Inc" (Chrome 79/83, Dallas, 5 clicks in 11 s).
export const HOSTING_ORGS = ["palo alto networks"];

/** true — a hosting, cloud or scanner network: by number (cf.asn) or by name (cf.asOrganization); empty ones — no (other rules decide). */
export const hostingNet = (asn, org) => {
  if (HOSTING_ASNS.has(Number(asn))) return true;
  const name = String(org ?? "").toLowerCase();
  return name !== "" && HOSTING_ORGS.some((part) => name.includes(part));
};
