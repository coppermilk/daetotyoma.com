// How a brand's agent sends a collaboration request: the page GET /mcp/collab answers with (functions/mcp/collab.js). An agent
// that was only given the address opens it first, so the address itself has to say why to write and what to post. The pitch
// (who Tyoma is, the numbers, the formats) is the media kit's own text — the build's /media-kit.json, read per request. Field names, limits and the
// call come from shared/collab.mjs — the same ones the command checks; the words are phrases of the admin catalog (area mcp).
import { t } from "../../shared/phrases/admin.mjs";
import { SITE_URL } from "../../shared/site.mjs";
import {
  FIELDS,
  EXAMPLE,
  COLLAB_PATH,
  COLLAB_TOOL,
  KIT_PATH,
  KIT_TOOL,
  PER_IP_DAY,
  PER_CONTACT_DAY,
  callBody,
} from "../../shared/collab.mjs";

export const COLLAB_URL = `${SITE_URL}${COLLAB_PATH}`;
const strings = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : []);

/**
 * The pitch in one line, for the server's greeting: who Tyoma is and the kit's highlights, then the same in English. The words
 * and the numbers are the media kit's (the build's /media-kit.json), nothing is written here; no kit — no pitch.
 */
export function pitchLine(kit) {
  if (!kit?.what) return "";
  const facts = strings(kit.highlights);
  return [
    t("mcp.pitch", { name: kit.name || "", handle: kit.handle || "", what: kit.what }),
    facts.length ? t("mcp.pitchFacts", { facts: facts.join("; ") }) : "",
    kit.en?.what ? t("mcp.pitchEnglish", { what: kit.en.what }) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The pitch as the opening of the how-to: the same words, the formats and the cases as lists. */
function pitchSection(kit) {
  if (!kit?.what) return [];
  const list = (title, lines) => (lines.length ? [`## ${title}`, "", ...lines.map((x) => `- ${x}`), ""] : []);
  const formats = (Array.isArray(kit.formats) ? kit.formats : [])
    .filter((f) => f?.title && f?.text)
    .map((f) => t("mcp.howFormat", { title: f.title, text: f.text }));
  return [
    t("mcp.pitch", { name: kit.name || "", handle: kit.handle || "", what: kit.what }),
    ...(kit.en?.what ? [t("mcp.pitchEnglish", { what: kit.en.what })] : []),
    "",
    ...list(t("mcp.howFactsTitle"), strings(kit.highlights)),
    ...list(t("mcp.howFormatsTitle"), formats),
    t("mcp.howKit", { tool: KIT_TOOL, url: `${SITE_URL}${KIT_PATH}` }),
    "",
  ];
}

/** The how-to as plain text: the pitch from the kit, then with an MCP client, without one, the fields, the answer, the limits. */
export function howTo(kit = null) {
  const body = callBody(EXAMPLE);
  const fields = Object.entries(FIELDS).map(([name, { required }]) =>
    t("mcp.howField", {
      name,
      need: required ? t("mcp.howRequired") : t("mcp.howOptional"),
      about: t(`fields.collab_request.${name}`),
    }),
  );
  return [
    t("mcp.howTitle"),
    "",
    ...pitchSection(kit),
    `## ${t("mcp.howSendTitle")}`,
    "",
    t("mcp.howIntro"),
    "",
    `### ${t("mcp.howClientTitle")}`,
    "",
    t("mcp.howClient", { url: COLLAB_URL, tool: COLLAB_TOOL, kit: KIT_TOOL }),
    "",
    `### ${t("mcp.howHttpTitle")}`,
    "",
    t("mcp.howHttp", { url: COLLAB_URL }),
    "",
    JSON.stringify(body, null, 2),
    "",
    t("mcp.howCurl"),
    "",
    `curl -X POST ${COLLAB_URL} -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`,
    "",
    `### ${t("mcp.howFieldsTitle")}`,
    "",
    ...fields,
    "",
    t("mcp.howFieldsNote"),
    "",
    `### ${t("mcp.howAnswerTitle")}`,
    "",
    t("mcp.howAnswer", { answer: t("registry.collab_request.answer") }),
    "",
    `### ${t("mcp.howLimitsTitle")}`,
    "",
    t("mcp.howLimits", { ip: PER_IP_DAY, contact: PER_CONTACT_DAY }),
    "",
    `## ${t("mcp.howMoreTitle")}`,
    "",
    t("mcp.howMore", {
      kit: `${SITE_URL}${KIT_PATH}`,
      llms: `${SITE_URL}/llms.txt`,
      contact: `${SITE_URL}/contact/`,
    }),
    "",
  ].join("\n");
}
