// Общий файл стилей админки для тестов: public/admin/assets/admin.css одной строкой без переносов и отступов —
// так регулярки тестов видят «.a{…}.b{…}» подряд, как раньше в строках CSS модулей.
import fs from 'node:fs';
export const ADMIN_CSS_PATH = new URL('../../public/admin/assets/admin.css', import.meta.url);
export const ADMIN_CSS_RAW = fs.readFileSync(ADMIN_CSS_PATH, 'utf8');
export const ADMIN_CSS = ADMIN_CSS_RAW.replace(/\n\s*/g, '');
