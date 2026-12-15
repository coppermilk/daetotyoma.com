// The "outward" arrow as inline SVG, not the ↗ character (phones draw the character as an emoji picture; Тёма's decision "no
// emoji"). A module of its own without imports: the MCP App windows (src/mcp-apps) take only this from the admin, and a window
// that imported it from html.mjs would carry the admin's catalogs with it. html.mjs re-exports it for the admin's pages.
export const ARROW =
  '<svg class="arrow" width="0.78em" height="0.78em" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 12.5 12.5 3.5M5.5 3.5h7v7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
