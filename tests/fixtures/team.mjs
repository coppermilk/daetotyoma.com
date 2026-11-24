// Тестовый состав команды: снимок схемы Тёмы 24.11.2026 (отделы и роли). В коде сайта списков отделов и ролей нет — они живут в
// базе и заводятся в «Штате» (решение 24.11.2026: «департаменты полностью настраиваемые и конструируемые с админки»); здесь — только
// данные для тестов графа и правил подчинения на правдоподобном большом штате.

export const DEPARTMENTS = [
  { id: "hq", name: "Штаб", note: "деньги и решения" },
  { id: "revenue", name: "Доход", note: "главный центр прибыли" },
  { id: "audience", name: "Аудитория", note: "рост" },
  { id: "content", name: "Контент", note: "" },
  { id: "site", name: "Сайт", note: "" },
];

export const CHART = [
  // Штаб — деньги и решения
  { id: "strateg", name: "Стратег-CEO", dept: "hq", phase: 1, mode: "agent", kind: "ceo", reports_to: "admin" },
  { id: "fincontrol", name: "Финконтролёр", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg" },
  { id: "steuerberater", name: "Бухгалтер / Steuerberater", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg" },
  { id: "lawyer", name: "Юрист", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg" },
  // Доход — главный центр прибыли
  { id: "revenue-head", name: "Руководитель дохода", dept: "revenue", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg" },
  { id: "partnerships", name: "Менеджер по партнёрствам", dept: "revenue", phase: 1, mode: "agent", kind: "worker", reports_to: "revenue-head" },
  { id: "brand-research", name: "Ресёрчер брендов и питчей", dept: "revenue", phase: 1, mode: "agent", kind: "worker", reports_to: "revenue-head" },
  { id: "merch", name: "Мерч", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head" },
  { id: "support", name: "Прямая поддержка аудитории", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head" },
  { id: "events", name: "Мероприятия и актёрство", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head" },
  // Аудитория — рост
  { id: "audience-head", name: "Руководитель аудитории", dept: "audience", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg" },
  { id: "brand-strategist", name: "Бренд-стратег", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head" },
  { id: "channel-scout", name: "Ищейка каналов", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head" },
  { id: "analyst", name: "Аналитик", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head" },
  { id: "smm", name: "SMM и комьюнити", dept: "audience", phase: 2, mode: "agent", kind: "worker", reports_to: "audience-head" },
  { id: "creative-junior", name: "Креативный младший", dept: "audience", phase: 2, mode: "agent", kind: "worker", reports_to: "audience-head" },
  // Контент
  { id: "content-head", name: "Руководитель контента", dept: "content", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg" },
  { id: "editor", name: "Монтажёр", dept: "content", phase: 1, mode: "agent", kind: "worker", reports_to: "content-head" },
  { id: "writers-room", name: "Сценарный стол", dept: "content", phase: 1, mode: "agent", kind: "worker", reports_to: "content-head" },
  { id: "producer", name: "Продюсер", dept: "content", phase: 2, mode: "agent", kind: "worker", reports_to: "content-head" },
  { id: "designer", name: "Дизайнер", dept: "content", phase: 2, mode: "agent", kind: "worker", reports_to: "content-head" },
  { id: "film-director", name: "Режиссёр-постановщик", dept: "content", phase: 3, mode: "agent", kind: "worker", reports_to: "content-head" },
  // Сайт
  { id: "site-lead", name: "Тимлид сайта", dept: "site", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg" },
  { id: "astro-dev", name: "Разработчик Astro", dept: "site", phase: 1, mode: "agent", kind: "worker", reports_to: "site-lead" },
  { id: "site-security", name: "Безопасник", dept: "site", phase: 1, mode: "agent", kind: "controller", reports_to: "site-lead" },
  { id: "architect", name: "Страж архитектуры", dept: "site", phase: 1, mode: "agent", kind: "controller", reports_to: "site-lead" },
];
