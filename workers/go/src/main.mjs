// Вход воркера go (wrangler.toml → main): обработчики — index.mjs, Workflow задач MCP — flow.mjs. Отдельный файл, чтобы у главного
// модуля были только default и класс Workflow: index.mjs экспортирует ещё константы и функции для тестов, а рантайм Cloudflare
// разбирает каждый именованный экспорт главного модуля как точку входа.
export { default } from "./index.mjs";
export { McpTaskFlow } from "./flow.mjs";
export { Internal } from "./internal.mjs";
