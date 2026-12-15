// The shared admin stylesheet for tests: public/admin/assets/admin.css as one line without breaks and indents —
// so test regexes see ".a{…}.b{…}" in a row, as in module CSS strings before.
import fs from "node:fs";
export const ADMIN_CSS_PATH = new URL("../../public/admin/assets/admin.css", import.meta.url);
export const ADMIN_CSS_RAW = fs.readFileSync(ADMIN_CSS_PATH, "utf8");
export const ADMIN_CSS = ADMIN_CSS_RAW.replace(/\n\s*/g, "");
