# musicbrainz-mcp-server - Directory Structure

Generated on: 2026-12-30 07:36:02

```text
musicbrainz-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── musicbrainz-guide/
│       ├── references/
│       │   └── query-syntax.md
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── entity.resource.ts
│   │   │       └── index.ts
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _pagination.ts
│   │           ├── _shared.ts
│   │           ├── browse-entities.tool.ts
│   │           ├── get-artist.tool.ts
│   │           ├── get-cover-art.tool.ts
│   │           ├── get-label.tool.ts
│   │           ├── get-recording.tool.ts
│   │           ├── get-release-group.tool.ts
│   │           ├── get-release.tool.ts
│   │           ├── get-work.tool.ts
│   │           ├── index.ts
│   │           ├── lookup-identifier.tool.ts
│   │           ├── release-edition.ts
│   │           └── search-entities.tool.ts
│   ├── services/
│   │   ├── cover-art/
│   │   │   └── cover-art-service.ts
│   │   ├── listenbrainz/
│   │   │   └── listenbrainz-service.ts
│   │   ├── musicbrainz/
│   │   │   ├── mbid.ts
│   │   │   ├── musicbrainz-service.ts
│   │   │   ├── release-appearances.ts
│   │   │   ├── types.ts
│   │   │   ├── url-identifier.ts
│   │   │   ├── url-relations.ts
│   │   │   └── work-relations.ts
│   │   └── rethrow-upstream-error.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── bundle-agent-docs.test.ts
│   ├── services/
│   │   ├── cover-art-http.test.ts
│   │   ├── cover-art-service.test.ts
│   │   ├── listenbrainz-service.test.ts
│   │   ├── musicbrainz-http.test.ts
│   │   ├── musicbrainz-service.test.ts
│   │   └── rate-limiter.test.ts
│   └── tools/
│       ├── browse-entities.test.ts
│       ├── contract-boundary.test.ts
│       ├── framework-upgrade.test.ts
│       ├── get-artist.test.ts
│       ├── get-cover-art-verification.test.ts
│       ├── get-cover-art.test.ts
│       ├── get-recording.test.ts
│       ├── get-release-group-cover-art.test.ts
│       ├── get-release-group.test.ts
│       ├── get-release.test.ts
│       ├── get-work.test.ts
│       ├── lookup-error-contract.test.ts
│       ├── lookup-identifier.test.ts
│       ├── lookup-url.test.ts
│       ├── mbid-input.test.ts
│       ├── metadata-contract.test.ts
│       ├── pagination.test.ts
│       ├── query-wire.test.ts
│       ├── release-wire.test.ts
│       ├── search-entities.test.ts
│       ├── shared-rendering.test.ts
│       └── upstream-redirects.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
