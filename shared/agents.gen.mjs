// ГЕНЕРИРУЕТСЯ: npm run agents:gen (scripts/agents-gen.mjs) из .github/agents.json — руками не править.
// Только поля для shared/agent-registry.mjs; сверку с .github/agents.json делает tests/role-model.test.mjs.
export default [
  {
    "id": "coding-agent",
    "role": "coding-agent",
    "model": "cloudflare/dynamic/sonnet",
    "models": [
      "cloudflare/dynamic/sonnet",
      "cloudflare/dynamic/haiku"
    ]
  }
];
