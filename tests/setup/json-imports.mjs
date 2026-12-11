// The worker social imports data/comment-bank.json without an import attribute (that is how wrangler bundles it, and
// the Pages bundler does not understand the attribute at all). Node refuses such an import, so a test that needs the
// worker's handler registers this loader first and then imports the worker dynamically.
import { register } from "node:module";

const hook = `import { readFile } from "node:fs/promises"; import { fileURLToPath } from "node:url";
export async function load(url, context, next) {
  if (!url.startsWith("file:") || !url.endsWith(".json") || context.importAttributes?.type) return next(url, context);
  return { format: "module", shortCircuit: true, source: "export default " + (await readFile(fileURLToPath(url), "utf8")) };
}`;

let registered = false;
/** Let Node load attribute-less JSON imports as modules. Safe to call more than once. */
export function allowJsonImports() {
  if (registered) return;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
  registered = true;
}
