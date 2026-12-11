// Сети дата-центров по номеру автономной системы (ASN): переход оттуда — робот (bot=1), даже с языком и браузерным User-Agent.
// Сканеры, загрузчики ссылок и прокси предпросмотра живут на серверах хостингов и облаков; люди с телефона приходят из сетей
// операторов. Выборка clicks 20–25.11.2026 (1000 строк): из 461 «перехода людей» 339 — из сетей ниже (#420, №105).
// Номер — из request.cf.asn; имя в комментарии — cf.asOrganization из тех же строк clicks (Cloudflare берёт его из реестров RIR).
// Сеть, которую по номеру не закрыть (транзит, где и обычные клиенты), — по имени организации: HOSTING_ORGS.
// Не входят: сети операторов связи и домашних провайдеров, Cloudflare (WARP) и Akamai 36183 (iCloud Private Relay) — за ними люди.
// Тест — tests/bots.test.mjs; описание поля `bot` — README воркера.
export const HOSTING_ASNS = new Set([
  // облака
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
  // хостинги и выделенные серверы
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
  // сканеры интернета и прокси предпросмотра
  211298, // Driftnet
  398324, // Censys
  209334, // Modat
  213412, // ONYPHE
  209366, // SEMrush
  32934, // Meta (загрузчик ссылок)
  62041, // Telegram (предпросмотр ссылок)
]);

// Подстроки имени сети (cf.asOrganization, без учёта регистра). AS3356 — транзит Lumen: номер общий с обычными клиентами,
// а сканер приходит под именем «Palo Alto Networks, Inc» (Chrome 79/83, Даллас, 5 переходов за 11 с 26.11.2026, #564, №130).
export const HOSTING_ORGS = ["palo alto networks"];

/** true — сеть хостинга, облака или сканера: по номеру (cf.asn) или по имени (cf.asOrganization); пустые — нет (решают другие правила). */
export const hostingNet = (asn, org) => {
  if (HOSTING_ASNS.has(Number(asn))) return true;
  const name = String(org ?? "").toLowerCase();
  return name !== "" && HOSTING_ORGS.some((part) => name.includes(part));
};
