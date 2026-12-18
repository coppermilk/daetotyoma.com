// The rule «who edits whose brief» in words — one sentence per row of BRIEF_RIGHTS (shared/brief-rights.mjs). Commands, MCP
// instructions and the routine prompt include these sentences; do not write the rule again by hand anywhere else.
import { BRIEF_RIGHTS } from "../../brief-rights.mjs";

const SENTENCES = {
  owner: "Тёма правит любой бриф (team_brief или «Штат»)",
  ceo: "ceo — любой, включая свой (team_brief)",
  boss: "руководитель — брифы прямых подчинённых (brief_propose)",
  role: "роль — свой бриф и бриф прямого подчинённого (brief_propose)",
};
const NOT_GRANTABLE = "через grant_give бриф не выдаётся";

export const BRIEF_RULE_SENTENCES = SENTENCES;
export const BRIEF_RULE_NOT_GRANTABLE = NOT_GRANTABLE;
/** The whole rule in one line: «Бриф правят: …; …; через grant_give бриф не выдаётся». */
export const BRIEF_RULE = `Кто чей бриф правит: ${BRIEF_RIGHTS.map((row) => SENTENCES[row.id]).join("; ")}; ${NOT_GRANTABLE}.`;
