// How a brand's agent sends a collaboration request: the page GET /mcp/collab answers with (functions/mcp/collab.js). An agent
// that was only given the address opens it first, so the address itself has to say what to post. Field names, limits and the
// call come from shared/collab.mjs — the same ones the command checks; the words are phrases of the admin catalog (area mcp).
import { t } from "../../shared/phrases/admin.mjs";
import { SITE_URL } from "../../shared/site.mjs";
import {
  FIELDS,
  EXAMPLE,
  COLLAB_PATH,
  COLLAB_TOOL,
  PER_IP_DAY,
  PER_CONTACT_DAY,
  callBody,
} from "../../shared/collab.mjs";

export const COLLAB_URL = `${SITE_URL}${COLLAB_PATH}`;
/** The how-to as plain text: with an MCP client, without one, the fields, the answer, the limits, where the numbers are. */
export function howTo() {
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
    t("mcp.howIntro"),
    "",
    `## ${t("mcp.howClientTitle")}`,
    "",
    t("mcp.howClient", { url: COLLAB_URL, tool: COLLAB_TOOL }),
    "",
    `## ${t("mcp.howHttpTitle")}`,
    "",
    t("mcp.howHttp", { url: COLLAB_URL }),
    "",
    JSON.stringify(body, null, 2),
    "",
    t("mcp.howCurl"),
    "",
    `curl -X POST ${COLLAB_URL} -H 'Content-Type: application/json' -d '${JSON.stringify(body)}'`,
    "",
    `## ${t("mcp.howFieldsTitle")}`,
    "",
    ...fields,
    "",
    t("mcp.howFieldsNote"),
    "",
    `## ${t("mcp.howAnswerTitle")}`,
    "",
    t("mcp.howAnswer", { answer: t("registry.collab_request.answer") }),
    "",
    `## ${t("mcp.howLimitsTitle")}`,
    "",
    t("mcp.howLimits", { ip: PER_IP_DAY, contact: PER_CONTACT_DAY }),
    "",
    `## ${t("mcp.howMoreTitle")}`,
    "",
    t("mcp.howMore", {
      kit: `${SITE_URL}/media-kit.json`,
      llms: `${SITE_URL}/llms.txt`,
      contact: `${SITE_URL}/contact/`,
    }),
    "",
  ].join("\n");
}
