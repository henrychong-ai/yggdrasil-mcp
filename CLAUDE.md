# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Maintainer-only operational notes, when present, are in the untracked `CLAUDE.local.md`.

## Project Overview

**Yggdrasil-MCP** is an MCP server for structured planning: `deep_planning` sessions and saved-plan management. It's a fork of Anthropic's `@modelcontextprotocol/server-sequential-thinking` with critical bug fixes. Current version: see `package.json` / `CHANGELOG.md` (v1.2.0 added Claude Desktop Extension `.mcpb` distribution).

| Aspect        | Details                                                                          |
| ------------- | -------------------------------------------------------------------------------- |
| **Package**   | `yggdrasil-mcp`                                                                  |
| **npm**       | https://www.npmjs.com/package/yggdrasil-mcp                                      |
| **Origin**    | Fork of `@modelcontextprotocol/server-sequential-thinking`                       |
| **Upstream**  | https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking |
| **Key Fix**   | Claude Code string coercion bug #3084                                            |
| **Tools**     | `sequential_thinking`, `deep_planning`, `list_plans`, `get_plan`, `promote_plan`, `archive_plans` |
| **Distribution** | npm (`npx -y yggdrasil-mcp`) for Claude Code; `.mcpb` via `packages.henrychong.com/yggdrasil-mcp/` for Claude Desktop |

## Tech Stack

| Layer           | Technology                                             |
| --------------- | ------------------------------------------------------ |
| Language        | TypeScript 7.1 (`typescript@~7.1`)                     |
| Runtime         | Node.js 24                                             |
| MCP SDK         | @modelcontextprotocol/sdk                              |
| Validation      | Zod                                                    |
| Testing         | Vitest + @vitest/coverage-v8                           |
| Linting         | Oxlint (Rust-based, built-in plugins only)             |
| Formatting      | Biome (linter disabled, Prettier-compatible)            |
| Git Hooks       | Husky (gitleaks + lint-staged + public-content gate)   |
| Package Manager | pnpm 12, pinned with its hash in `packageManager`; settings in `pnpm-workspace.yaml` |
| CI/CD           | GitHub Actions (npm publish on v* tags)                 |

### Oxlint Plugin Stack (Zero npm Dependencies)

| Plugin (built-in) | Purpose                                |
| ----------------- | -------------------------------------- |
| eslint (core)     | ~200 core JavaScript rules             |
| typescript        | ~90 TypeScript rules                   |
| unicorn           | ~100 modern JavaScript patterns        |
| oxc (deepscan)    | ~30 bug detection rules                |
| import            | Import validation (sorting via Biome)  |
| promise           | Async/await patterns                   |
| node              | Node.js-specific rules                 |
| vitest            | Test file rules                        |

## Development Commands

```bash
# Install dependencies
pnpm install

# Build (cleans dist/ first)
pnpm build

# Run tests with coverage
pnpm test

# Watch mode for tests
pnpm test:watch

# Lint with Oxlint (zero warnings allowed)
pnpm lint

# Lint with auto-fix
pnpm lint:fix

# Format with Biome
pnpm format

# Check formatting
pnpm format:check

# Full quality check (lint + format + typecheck + public-content gate)
pnpm check

# Public-content gate on its own (see "Public Repository Hygiene")
pnpm public:check

# TypeScript type checking
pnpm typecheck

# Watch mode for TypeScript
pnpm watch

# Build .mcpb (Claude Desktop Extension): hoisted production node_modules, then the bundle check
pnpm build:mcpb

# Check a packed .mcpb: extract it, start the server, initialize + tools/list
# (no argument: the bundle in dist-mcpb/)
pnpm verify:mcpb

# Build .zip (Claude Code / Cowork plugin): manifest + .mcp.json + README, no server code
pnpm build:cowork-plugin

# Build BOTH distribution artefacts
pnpm build:dist

# Validate the MCPB manifest source
pnpm validate:mcpb

# R2 retention prune: dry run, then --apply (needs the maintainer credentials;
# see RELEASE_RUNBOOK.md)
scripts/r2-prune.sh
```

## Project Structure

```
yggdrasil-mcp/
├── index.ts                 # MCP server entry point, tool registration
├── lib.ts                   # SequentialThinkingServer class
├── planning.ts              # DeepPlanningServer class (structured planning sessions)
├── plan-markdown.ts         # The Markdown text of a finished plan, by which the repair knows its file
├── persistence.ts           # Hybrid JSONL + Markdown persistence layer
├── plan-paths.ts            # Paths of the plan files: plain names only, no links
├── index-lock.ts            # Cross-process lock for the plans index
├── coercion.ts              # Safe type coercion helpers (boolean, number, score)
├── __tests__/
│   ├── lib.test.ts                 # Sequential thinking test suite
│   ├── planning.test.ts            # Deep planning test suite
│   ├── persistence.test.ts         # Persistence layer test suite
│   ├── plan-storage.test.ts        # Index lock, index repair and archiving, with real child processes
│   ├── failed-saves.test.ts        # What deep_planning answers when a file cannot be written
│   ├── plan-containment.test.ts    # Nothing outside the plans folder is read, written or moved
│   ├── plan-paths.test.ts          # A link that appears between the check and the open
│   ├── fixtures/index-worker.mjs   # The child process that three of the suites start
│   ├── coercion.test.ts            # Coercion test suite
│   ├── mcpb-manifest.test.ts       # MCPB manifest validation suite (runs `mcpb validate`)
│   ├── cowork-plugin-manifest.test.ts # Cowork plugin manifest validation suite
│   ├── verify-mcpb.test.ts         # Bundle check suite (small bundles zipped at test time)
│   ├── r2-prune.test.ts            # scripts/r2-prune.sh against generated listings (offline)
│   ├── release-channel.test.ts     # Stable or pre-release, and what each uploads to R2 (fake aws)
│   ├── ci-checks.test.ts           # When CI may reuse a pass, the gate, and the workflow around them
│   ├── shutdown.test.ts            # Stops the built server with SIGTERM and SIGINT
│   └── check-public-sanitization.test.ts # Public-content gate suite
├── mcpb/                    # Claude Desktop Extension assets
│   ├── manifest.json        # MCPB manifest (manifest_version 0.3)
│   ├── icon.png             # 256x256 icon
│   ├── README.md            # MCPB build + install docs
│   └── install.html         # End-user install page (served from R2, uploaded by every release)
├── cowork-plugin/           # Claude Code / Cowork plugin assets
│   ├── .claude-plugin/
│   │   └── plugin.json      # Anthropic plugin manifest
│   ├── .mcp.json            # MCP server config (stdio, ${CLAUDE_PLUGIN_ROOT})
│   └── README.md            # Plugin build + install docs
├── scripts/
│   ├── build-mcpb.sh         # .mcpb bundle build (pinned @anthropic-ai/mcpb, hoisted node_modules)
│   ├── verify-mcpb.mjs       # Bundle check: extract, start, initialize + tools/list (pnpm verify:mcpb)
│   ├── build-cowork-plugin.sh # Cowork/Code plugin ZIP build
│   ├── ci-checks.mjs         # CI: may this run reuse an earlier pass, and did the commit pass
│   ├── release-channel.sh    # Says whether a version is stable or a pre-release
│   ├── r2-upload.sh          # R2 upload of a release; only a stable one moves "latest"
│   ├── r2-prune.sh           # R2 retention prune (dry run by default, --apply deletes)
│   └── check-public-sanitization.mjs # Public-content gate (pnpm public:check)
├── dist/                    # Compiled TypeScript output (npm package)
├── dist-mcpb/               # Built .mcpb bundles (gitignored)
├── dist-cowork/             # Built plugin ZIPs (gitignored)
├── plans/                   # Implementation plans (gitignored)
├── .claude/
│   └── settings.json        # Claude Code project settings (gitignored)
├── .github/
│   ├── workflows/
│   │   └── ci-cd.yml        # CI + npm publish on v* tags
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.md    # Bug report template
│   │   ├── feature_request.md # Feature request template
│   │   └── config.yml       # Template chooser config
│   ├── PULL_REQUEST_TEMPLATE.md # PR checklist
│   └── dependabot.yml       # Weekly dependency updates
├── CHANGELOG.md             # Full version history
├── RELEASE_RUNBOOK.md       # Release procedure, failure modes, R2 retention
├── .env.release.example     # Template for the untracked .env.release.local (placeholders only)
├── CONTRIBUTING.md          # Contribution guidelines
├── CODE_OF_CONDUCT.md       # Contributor Covenant v2.1
├── SECURITY.md              # Vulnerability reporting policy
├── .oxlintrc.json           # Oxlint config (eslint core + 7 built-in plugins, zero npm deps)
├── biome.json               # Biome formatter config (linter disabled)
├── tsconfig.json            # TypeScript config (ES2024, NodeNext, strict flag set below)
├── vitest.config.ts         # Vitest configuration
├── .node-version            # Node.js version (24)
├── pnpm-workspace.yaml      # pnpm settings: dependency overrides (not published)
├── LICENSE                  # MIT (Anthropic + Henry Chong)
└── .husky/
    └── pre-commit           # gitleaks staged scan, lint-staged, then the public-content gate
```

## TypeScript Configuration

`typescript` is pinned to the 7.1 line (`~7.1.x`). Add it only with the range: without it, npm's `latest` decides, and that moves to the next minor on its own. At the move from 6.0.3 to 7.1.2 (2026-12-28) the emitted `.js` and `.d.ts` files were identical.

| tsconfig flag | State | What it asks of the code |
| ------------- | ----- | ------------------------ |
| `types: ["node"]`, `lib: ["ES2024"]` | set | Since TypeScript 6 no `@types/*` package loads unless listed; no DOM library |
| `strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noImplicitOverride`, `noFallthroughCasesInSwitch` | on | — |
| `exactOptionalPropertyTypes` | on | An optional property that can receive an explicit `undefined` is declared `name?: T \| undefined` |
| `noPropertyAccessFromIndexSignature` | on | `process.env['NAME']` and `record['key']`: bracket access for index-signature reads |
| `verbatimModuleSyntax`, `isolatedModules` | on | `import type` for type-only imports |

`tsc` does not type-check `__tests__/` or `vitest.config.ts` (both are excluded in `tsconfig.json`); Vitest strips their types without checking them.

## String Coercion Fix (Critical)

**This is the key contribution of this fork.** Fixes Claude Code bug #3084 where MCP parameters are serialized as strings regardless of schema type.

### The Problem

Claude Code serializes all MCP tool parameters as strings:

- `nextThoughtNeeded: true` → `"true"` (string)
- `thoughtNumber: 5` → `"5"` (string)

Using `z.coerce.boolean()` is **dangerous** because it treats any non-empty string as truthy:

- `"false"` → `true` (WRONG!)
- `"0"` → `true` (WRONG!)

### Our Solution

```typescript
// Safe coercion that properly handles "false" → false
const coerceBoolean = (val: unknown): boolean => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  throw new Error(`Cannot coerce "${String(val)}" to boolean`);
};

// Applied via z.preprocess, NOT z.coerce
const booleanSchema = z.preprocess(coerceBoolean, z.boolean());
```

### Schema Architecture

```typescript
// Required schemas
const booleanSchema = z.preprocess(coerceBoolean, z.boolean());
const numberSchema = z.preprocess(coerceNumber, z.number().int().min(1));

// Optional schemas: .optional() MUST be OUTSIDE z.preprocess()
// This is required for correct JSON Schema detection by MCP SDK
const optionalBooleanSchema = z
  .preprocess(
    (val) => (val === undefined || val === null ? undefined : coerceBoolean(val)),
    z.boolean()
  )
  .optional(); // ← OUTSIDE preprocess
```

## Tool Parameters

### Required

| Parameter           | Type    | Description                            |
| ------------------- | ------- | -------------------------------------- |
| `thought`           | string  | Current thinking step content          |
| `nextThoughtNeeded` | boolean | Whether another thought step is needed |
| `thoughtNumber`     | integer | Current thought number (≥1)            |
| `totalThoughts`     | integer | Estimated total thoughts needed (≥1)   |

### Optional

| Parameter           | Type    | Description                                |
| ------------------- | ------- | ------------------------------------------ |
| `isRevision`        | boolean | Whether this revises previous thinking     |
| `revisesThought`    | integer | Which thought number is being reconsidered |
| `branchFromThought` | integer | Branching point thought number             |
| `branchId`          | string  | Branch identifier                          |
| `needsMoreThoughts` | boolean | If more thoughts are needed                |

## deep_planning Tool

Structured planning tool that manages multi-phase planning sessions. It works on its own. `sequential_thinking` is for earlier models only: Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 and later can refuse it (README → Claude model compatibility), so no tool description may tell a model to call it.

### Workflow

```
init → clarify* → explore+ → evaluate+ → finalize → done
```

### Phase Parameters

| Phase        | Required Fields    | Optional Fields                                                                          |
| ------------ | ------------------ | ---------------------------------------------------------------------------------------- |
| **init**     | `problem`          | `planName`, `context`, `constraints` (JSON array string)                                 |
| **clarify**  | `question`         | `answer`                                                                                 |
| **explore**  | `branchId`, `name` | `description`, `pros`, `cons` (JSON array strings)                                       |
| **evaluate** | `branchId`         | `feasibility`, `completeness`, `coherence`, `risk` (0-10), `rationale`, `recommendation` |
| **finalize** | `selectedBranch`   | `steps`, `risks` (JSON array strings), `assumptions`, `successCriteria`, `format`        |

### Evaluation Scoring

Weighted score calculation: `feasibility*0.3 + completeness*0.25 + coherence*0.25 + (10-risk)*0.2`

### Output

Each call returns: `sessionId`, `phase`, `status`, `approachCount`, `evaluationCount`, `validNextPhases`, `message`, and optionally `plan` (in finalize phase).

### Descriptive Naming (v1.1.0)

Pass `planName` during init to generate human-readable session IDs:

- `planName: "auth-refactor"` → session ID `dp-20260315-auth-refactor`, markdown file `20260315-auth-refactor.md`
- No `planName` → random ID `dp-kR3xT9vW`, markdown file `20260315-dp-kR3xT9vW.md`

Duplicate names on the same day are rejected. Names are sanitized to kebab-case (max 60 chars).

## Plan Storage

- **The session logs (`*.jsonl`) are the record; the index is a cache** of them plus the promoted plans, which have no log. Never write code that changes a log other than by appending to it.
- **Every path in the plans folder comes from `pathOf()` in `persistence.ts` or from `plan-paths.ts`**, never from `path.join`: session IDs and file names in tool calls, logs and the index are untrusted. The one exception is `index-lock.ts`, which makes up the names of its own files. Open plan files with `openRegular()` or `readTextSync()` and one of `READ`, `WRITE`, `APPEND` or `REPLACE`: that refuses a link and a pipe. `SECURITY.md` says what remains possible.
- **A step waits for its log entry, and `save()` in `planning.ts` makes the changed copy of the session the current one only after that.** If the entry fails, the answer is an error and nothing has changed. A failed append is checked against the log first: an entry that is whole counts, and if the log cannot be read, the answer says that the result is not known and the session is read again from its log. If only the Markdown file or the index fails, the step counts as saved and the answer names what is missing. Answers take the reason from `whyNotWritten()`, never from an error text of Node, which contains paths.
- **Steps of one server run one after the other** (`runInOrder()`), because each one builds on the session that the last one saved. `promote_plan` and a real run of `archive_plans` take their turn too: otherwise the late index entry of a step brings back what was archived.
- **A new log or Markdown file is published whole** (`createFile()`, `publish()`): written under a temporary name, then given its name with `link()`, which fails if the name is taken. `promote_plan` moves its file the same way. Never clean up a file by its public name: it can be the file of another server by then. A disk without hard links gets an exclusive copy, which can stay in part. Temporary files of killed servers (`yggdrasil-new-*.tmp`) are removed by the first index change after a day. A later log entry starts on a new line if the last line was cut off.
- **Every index write goes through `changeIndex()`** in `persistence.ts`: lock, read, add missing sessions, change, write. Writing the index any other way loses the entries of other processes.
- **The lock (`index-lock.ts`) judges a holder by its process, never by age.** The ticket of a dead process on this machine is removed. A live or unknown holder is waited for, for 10 seconds, then the save fails and the answer says so; the session is added from its log when the index is next used.
- **The repair links a Markdown file only on proof:** its text is what `planToMarkdown()` makes of the logged session, and no other entry has the file. If the file cannot be read, the session gets no entry until it can. That text is the same since 1.0.0. If it has to change, the repair must still know the earlier one.
- **A Claude Code plan is a regular `.md` file that no index entry has and whose name goes with no session log** (`belongsToSession()`): a session that is just being finished has its Markdown file before its index entry.
- **Repair runs on use, not at server start.** File names alone show which logs are missing from the index, so a complete index costs one directory listing. A log with no usable session is read once per process and version.
- **Not repaired:** a finalize update that was lost for a session without a Markdown file, because it was finalized with `format: "json"` or the file could not be written. Nothing reveals it, and the entry stays in progress.
- **Tests use temporary directories only** (`__tests__/test-isolation.test.ts`).

### Known limits

- Repairing a large and badly broken index is slow.
- Some error texts contain the absolute path of the plans folder.
- A folder that has the name of an old lock file blocks saves to the index until it is removed.
- An index entry whose `name` is not text makes the keyword search fail.
- If two servers finalize the same session, the index and `get_plan` keep the first Markdown file, while the last entry of the log is the second plan.
- A Markdown file that was edited is not given back to its session once the index entry is lost. It is no Claude Code plan either while the session log is in the folder, so no list shows it.
- A session log that is damaged, empty or a link hides the Markdown file of the same name from every list if the index entry is lost too.
- A session without an index entry is left out of every list as long as its Markdown file exists but cannot be read.
- If files are moved (`promote_plan`, `archive_plans`) and the index cannot be written after that, the entry still names the old place. If another plan then takes that name, the entry shows the other plan.
- A server that sleeps for over a day while it writes a new file loses its temporary file to another server. The write then fails and is reported.
- An edit in place while `promote_plan` runs goes into the promoted file, without a note.
- `promote_plan` checks that the old file is the one it has promoted, and then removes it. A file that is put in its place in that instant is lost.
- A server that has a session open does not see what another server adds to it.
- An empty `sessionId` continues the active session instead of being refused.
- If a link stands in the place of a Markdown plan and the index could not be saved when the session was finalized, the session stays listed as in progress.
- An index entry can name any file in the plans folder, not only a plan.

## Shutdown

On SIGTERM or SIGINT, `shutDown()` in `index.ts` pauses stdin, and Node exits with code 0 once the running saves and answers are done. After 5 seconds it exits with code 1. This works only while nothing else keeps the process alive: `unref()` any timer or handle that is not work in hand.

## Plan Management Tools (v1.1.0)

### list_plans

List saved plans with unified view of Yggdrasil plans and Claude Code orphans.

| Parameter | Type   | Description                                              |
| --------- | ------ | -------------------------------------------------------- |
| `status`  | enum   | `complete` (finalized or promoted) or `in-progress` (Yggdrasil only) |
| `keyword` | string | Case-insensitive search in name, title and problem text  |
| `source`  | enum   | `yggdrasil` (default), `cc` (Claude Code orphans), `all` |
| `limit`   | number | Max results (default 20, max 50)                         |
| `offset`  | number | Skip first N results (default 0)                         |

### get_plan

Retrieve a saved session by ID. Formats: `markdown` (default) or `jsonl` (full event log).

### promote_plan

Promote a Claude Code plan file to the Yggdrasil index. Renames to `YYYYMMDD-{name}.md` format.

| Parameter  | Type   | Description                                           |
| ---------- | ------ | ----------------------------------------------------- |
| `filename` | string | Current CC plan filename (e.g., `silly-parrot.md`)    |
| `name`     | string | Descriptive name (sanitized to kebab-case)            |

### archive_plans

Move old plans to `archive/YYYY/` subdirectory. Default mode is dry run (preview only). `dryRun: false` needs a filter, and `source: "all"` alone does not count as one. A plan must meet every filter that is given; an empty `sessionIds` is an error. The age of a session is that of its first entry, the age of a Claude Code plan that of its file; without a readable date nothing is old enough. A taken name in the archive gets a number (`archivedAs`); nothing there is overwritten.

| Parameter    | Type    | Description                                            |
| ------------ | ------- | ------------------------------------------------------ |
| `olderThan`  | number  | Archive plans older than N days (at most 100,000,000)  |
| `sessionIds` | string  | JSON array of specific session IDs                     |
| `source`     | enum    | `yggdrasil`, `cc`, `promoted`, `all`                   |
| `dryRun`     | boolean | Preview mode (default: true)                           |

## Upstream Monitoring Protocol

**IMPORTANT**: Periodically check the upstream Anthropic repository for changes.

### When to Check

- When starting a new session in this repo
- Before implementing new features
- When user mentions "check upstream" or "sync with upstream"
- Monthly maintenance reviews

### How to Check

```bash
# View recent commits to upstream
gh api repos/modelcontextprotocol/servers/commits \
  --jq '.[] | select(.commit.message | test("sequential"; "i")) | {sha: .sha[0:7], date: .commit.author.date[0:10], message: .commit.message | split("\n")[0]}'

# Fetch current upstream index.ts
curl -s "https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/sequentialthinking/index.ts" -o /tmp/upstream-st.ts

# Compare with our version
diff -u /tmp/upstream-st.ts index.ts

# Check upstream package.json version
curl -s "https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/sequentialthinking/package.json" | jq '.version'
```

### Applying Upstream Changes

| Rule                   | Rationale                                 |
| ---------------------- | ----------------------------------------- |
| **Never blindly copy** | Upstream lacks our string coercion fix    |
| **Apply selectively**  | Maintain `z.preprocess` wrappers          |
| **Test thoroughly**    | Our fix addresses Claude Code bug #3084   |
| **Document**           | Note upstream version synced to in commit |

## CI/CD Pipeline

### GitHub Actions (`ci-cd.yml`)

| Job                | Trigger           | Node Versions    |
| ------------------ | ----------------- | ---------------- |
| **Look for an earlier pass** (`reuse`) | All pushes, tags | The runner's |
| **Secret scan (gitleaks)** (`secret-scan`) | All pushes, PRs, tags, manual | n/a |
| **Lint-Format-Typecheck-Test-Build** (`build`) | Pushes and tags without a proven earlier pass, PRs, manual | 24.x |
| **Checks passed** (`checks-passed`) | Always: the gate for everything that publishes | The runner's |
| **Publish to npm** | Pushed tags matching `v*`, after the gate | 24.x             |
| **Build & Release Claude Desktop Extension (.mcpb)** | Pushed tags matching `v*`, after the gate | 24.x |

| Event                                              | What runs                                            |
| -------------------------------------------------- | ---------------------------------------------------- |
| First push of a commit                             | Full checks                                          |
| Push to `main` of a commit that passed on a branch | Secret scan; the checks are reused                   |
| Push of a `v*` tag on that commit                  | Secret scan; the checks are reused; then the release |
| Pull request, manual run                           | Full checks, never a release                         |
| "Re-run all jobs"                                  | Full checks; then the release, if it is a tag run    |

**Each commit is checked once.** A release pushes one commit to a branch, to `main` and as a tag. The full checks run on the first push, and the later runs reuse that pass when GitHub's own record proves it. `scripts/ci-checks.mjs` decides, and any doubt means the full checks:

- **The proof** is an earlier run of `ci-cd.yml` in this repository, started by a push of exactly this commit, successful in its first attempt, in which **Lint-Format-Typecheck-Test-Build** and **Checks passed** both succeeded at most 24 hours ago. The limit is there because the runner image and the Node 24 patch version are not pinned.
- **No reuse** when another run of this commit has not finished, or ended after the proof began without passing cleanly (failed, cancelled, or passed only when repeated); when the list of runs is incomplete or not as expected; or when the API answers with an error.
- **Pull requests, manual runs and repeated runs never reuse a pass.** After "Re-run failed jobs", the gate refuses a pass that was reused in the first attempt: use "Re-run all jobs". A publishing job that failed can be repeated alone, because its gate has passed.
- **The secret scan runs every time.** The action scans the commits of the push that started the run, so a pass on a branch does not cover what a push to `main` brings in.
- **A new check job** goes into `needs` of `checks-passed`. The gate then fails unless it succeeded. The job names above are constants in the script; a test compares them with the workflow.
- **To gain the time, let each run finish before the next push.** A tag pushed while the run on `main` is still going gets the full checks.

### npm Publishing

- **Trigger**: Only on pushed version tags (e.g., `v1.2.2`) whose commit passed the checks. A manual run never publishes, not even one started on a tag.
- **Authentication**: **OIDC trusted publisher** (configured on npmjs.org as of v1.2.1) — no `NPM_TOKEN` secret in the repo. The `publish` job declares `id-token: write` permissions and authenticates via the short-lived OIDC token validated by npmjs.org.
- **Provenance**: `npm publish --provenance` emits a Sigstore-signed SLSA build attestation; the npmjs.org package page shows the "Verified" badge.
- **Pre-releases never move "latest"**: not on npm, GitHub or R2. `scripts/release-channel.sh` makes the decision for all three; do not test for a `-` anywhere else.
- **Dist-tag handling**: stable releases (`X.Y.Z`) publish under `latest`. Pre-releases (`X.Y.Z-<id>`, e.g. `1.2.1-rc.0`) publish under `next` instead — protects `npm install yggdrasil-mcp` consumers from accidentally getting pre-release code.
- **Version Check**: Tag must match `package.json` version (verified by the workflow before publish).
- **Install discipline (privileged jobs)**: `pnpm install --frozen-lockfile --ignore-scripts` (no lifecycle scripts under elevated permissions). `cache: 'pnpm'` deliberately dropped from `publish` + `release-mcpb` jobs (cache-poisoning defense — see v1.2.1 changelog).

## R2 Retention Policy (packages.henrychong.com)

On every release that uploads to `packages.henrychong.com/yggdrasil-mcp/`:

1. **Prune versioned artefacts older than 90 days** from the upload date of the new release: `yggdrasil-mcp-X.Y.Z.{mcpb,zip}` and their `.sha256` sidecars.
2. **Always retain the latest version's artefacts**, regardless of age. If every version on R2 is >90 days old, prune all except the latest.
3. **Out of scope — never prune**: `yggdrasil-mcp-latest.{mcpb,zip}`, `yggdrasil-mcp-latest.*.sha256`, any `SHA256SUMS` aggregation files.
4. **Sequence**: prune AFTER the new upload + latest-pointer repoint succeeds. Atomic-add-then-prune; never prune-then-add.
5. **Durable archive**: GitHub Release assets retain all versions indefinitely (`github.com/henrychong-ai/yggdrasil-mcp/releases/download/vX.Y.Z/...`). That is the canonical pin URL for consumers who need a specific historical version; `packages.henrychong.com` is the recency-bounded mirror.
6. **Implementation**: manual today, with `scripts/r2-prune.sh`: dry run by default, `--apply` deletes, both through the S3-compatible API with `curl --aws-sigv4`. `RELEASE_RUNBOOK.md` → "R2 retention" has the two commands and "Maintainer credentials" says how the three variables it reads are supplied. The selection is tested offline in `__tests__/r2-prune.test.ts`. CI-automated step in the `release-mcpb` job is a follow-up.

**Rationale**: bounds R2 storage growth, reduces stable-URL exposure to old known-bad versions, preserves comfortable rollback window. The "keep latest" floor + GitHub Release fallback make this a one-way door we can always unwind from.

## Public Repository Hygiene

This repository is public. Tracked files describe procedures in terms of environment variables and placeholders; where a maintainer's credentials and infrastructure actually live is never recorded here. The same goes for any organisation's internal process (which workspace a bundle is uploaded to, internal announcements, internal repository paths): write "the organisation" here and keep the specifics in private notes.

- **Gate**: `pnpm public:check` (`scripts/check-public-sanitization.mjs`) scans every git-tracked file and fails on a personal home path (`/Users/<name>/`), a secret-manager reference that is not a placeholder (write `op://your-vault/your-item/field`), a named password-manager account host, a tailnet host name, a private server name, private email addresses and infrastructure identifiers, and the names of the maintainer's employer and its related companies (rule `organisation-name`). It also refuses to let `CLAUDE.local.md`, `*.local`, a real `.env*` file, `.claude/` or `plans/` be tracked.
- **Where it runs**: in `pnpm check`, in the pre-commit hook (with `--staged`, against the index) and as the "Public content check" step of the CI build job.
- **Exact private values and organisation names are stored as SHA-256 hashes only.** The gate hashes every 32-hex token, every email address and every run of five or more letters (lower-cased, so a name inside a host name or a hyphenated name is caught) in a file and compares. To cover another identifier or name, add its hash (`printf '%s' '<value>' | shasum -a 256`; a name as one lower-case word), never the value.
- **No file is exempt**, the checker and its test included; the test assembles its forbidden samples at run time. Findings name the file, line and rule and never print the matched text.
- **If the gate fails**: move the detail to an untracked file (`CLAUDE.local.md`, `.env.release.local`) or replace it with a placeholder or variable. Do not weaken a rule, add an exemption or bypass the hook to get a commit through; a wrong rule is fixed in its own reviewed commit.
- `packages.henrychong.com`, the `henrychong.com/yggdrasil-latest` link and the author's name and public address are published on purpose and are not findings.

## Configuration

### Environment Variables

| Variable                  | Default | Purpose                        |
| ------------------------- | ------- | ------------------------------ |
| `DISABLE_THOUGHT_LOGGING` | `false` | Suppress stderr thought output |

### Test Coverage

| File           | Coverage                          |
| -------------- | --------------------------------- |
| coercion.ts    | 100%                              |
| lib.ts         | ~97%                              |
| planning.ts    | ~97%                              |
| persistence.ts | ~97%                              |
| plan-markdown.ts | 100%                            |
| index-lock.ts  | ~98%                              |
| plan-paths.ts  | 100%                              |
| index.ts       | Excluded (MCP server bootstrap)   |
| **Target**     | **90%+ overall** (enforced in CI) |

## Version Policy

**MANDATORY:** Every git commit must increment the version number following semantic versioning:

| Change Type   | Version   | Examples                                        |
| ------------- | --------- | ----------------------------------------------- |
| **Patch (Z)** | x.y.**Z** | Bug fixes, typo corrections, minor improvements |
| **Minor (Y)** | x.**Y**.0 | New features, non-breaking enhancements         |
| **Major (X)** | **X**.0.0 | Breaking changes, architecture changes          |

**Files to Update:**

The version string is duplicated in **four** files — all must move together or the published artefacts disagree with each other:

1. `package.json` — package version
2. `index.ts` — MCP server version (`McpServer({ version: ... })`, line ~20)
3. `mcpb/manifest.json` — MCPB bundle version (`"version"`, line ~5)
4. `cowork-plugin/.claude-plugin/plugin.json` — Cowork plugin version (`"version"`, line ~4)

Plus `CHANGELOG.md` — new entry.

**Verify all four moved before committing** (the cowork-plugin manifest lives
in a HIDDEN directory — a default `rg` sweep skips it, which is exactly how the
v1.2.9 release shipped a 1.2.8 stamp and died on CI):

```bash
rg --hidden -n "$(jq -r .version package.json)" package.json index.ts \
  mcpb/manifest.json cowork-plugin/.claude-plugin/plugin.json | wc -l  # must be 4
```

**Pre-tag gate is `pnpm check && pnpm test` — BOTH.** `pnpm check` does NOT run
the test suite, and the version-parity tests (`__tests__/cowork-plugin-manifest.test.ts`,
`__tests__/mcpb-manifest.test.ts`) are what catch a missed surface before the
tag run does. **Never move/reuse a pushed tag whose CI failed** — ship the next
patch version instead and mark the failed tag DEAD in the CHANGELOG (precedent:
v1.2.9).

⚠️ **Do not bump these by JSON round-trip** (`json.load` → `json.dump`). Python's `json.dump` defaults to `ensure_ascii=True`, which rewrites the em-dashes and arrows in `mcpb/manifest.json`'s `display_name` / `long_description` as `—` / `→` escapes, and its indentation differs from Biome's — producing a large spurious diff that `format:check` then rejects. Use targeted string replacement instead.

## Dependency Maintenance

**pnpm settings live in `pnpm-workspace.yaml`** (since the move to pnpm 12 on 2026-12-24). pnpm 11 and later ignore `package.json#pnpm`, and pnpm 12 fails on a key it does not know. Three defaults to know:

- A release under a day old is held back (`minimumReleaseAge` 1440). `pnpm install --frozen-lockfile` checks this too, so CI rejects a lockfile that holds one. Asking for such a version by its exact number adds it to `minimumReleaseAgeExclude`: commit that only for an urgent security fix, and remove it a day later.
- A dependency with an unreviewed build script fails the install (`strictDepBuilds`). No dependency has one today, so there is no `allowBuilds` list.
- `pnpm-lock.yaml` starts with a second YAML document that records pnpm's own version and binary hashes. Commit it with the rest.

**pnpm is pinned to 12.22.0 on purpose, not to the newest 12.x.** It is the version in Dependabot's updater image, and every npm Dependabot job fails on any other pnpm 12 pin ([dependabot-core #17187](https://github.com/dependabot/dependabot-core/issues/17187)). Until that is fixed, move the pin only when the image moves: a Dependabot job log shows its version as "Installed version of pnpm".

**pnpm overrides do NOT apply to auto-installed peers.** `vite` reaches the tree only as an auto-installed peer of `vitest`, so an override for `vite` alone is silently ignored — resolution stays put even after deleting `pnpm-lock.yaml` and purging the pnpm metadata cache. Any transitive that arrives only as an auto-installed peer must be declared as a **direct devDependency** for its override to bind. Symptom: one override does nothing while every other override in the same block applies.

**Bound every override that shadows an exact upstream pin.** An unbounded `>=X` override can float a transitive to a new major with no error: while `wrangler` was a devDependency, `miniflare` pinned `undici` at exactly `7.28.0` and an unbounded `undici: ">=7.28.0"` override floated the tree to undici **8.9.0**. Prefer `>=X <MAJOR+1` for any override on a package the tooling pins precisely (`fast-uri`).

**Overrides pinning a transitive major need the parent's declared range checked first.** `@hono/node-server >=2.0.5` is only legitimate from MCP SDK 1.30.0, which widened its range to `^1.19.9 || ^2.0.5`.

**`wrangler` is not a devDependency any more** (removed 2026-10-02). Nothing in the repo invokes it: the R2 prune is `scripts/r2-prune.sh` (curl against the S3-compatible API) and the CI upload uses the AWS CLI. Removing it took `miniflare`, `workerd`, `sharp`, `undici` and `ws` out of the tree, so the `sharp`, `undici` and `ws` overrides went with it. An override for a package that is not in `pnpm-lock.yaml` is dead: remove it instead of keeping it "in case". The `esbuild` override went the same way on 2026-12-24, because Vite 8 bundles with Rolldown.

**An optional peer stays in `pnpm-lock.yaml` after its last real consumer has gone.** Vite 8 only lists `esbuild` as an optional peer, yet pnpm kept the locked copy through `pnpm install` and `pnpm dedupe`. To clear one without regenerating the lockfile, remove the packages that peer on it from `package.json` (here `vite`, `vitest` and `@vitest/coverage-v8`), run `pnpm install --lockfile-only`, put them back and run `pnpm install`.

**After `pnpm update`, run a plain `pnpm install`, then the frozen install.** On pnpm 10 the update left the `vite` importer specifier out of step with its override, and the frozen install failed with "1 dependencies are mismatched: vite". pnpm 12.30.1 did not show this when checked on 2026-12-24.

**`node-forge` (GHSA-86w9-cpqp-85rv) is patched from 1.4.1** (checked 2026-10-29): the `node-forge: ">=1.4.1 <2"` override holds the dev-only `@anthropic-ai/mcpb` copy on a patched release. The flaw is in RSA PKCS#1 v1.5 signature verification and is unrelated to the October 2026 eMudhra CA key compromise; the build never relies on a bundle signature. Drop the override once `@anthropic-ai/mcpb` requires 1.4.1 or later.

**`@anthropic-ai/mcpb>zod` puts the bundler on zod 4** (GHSA-mrhx-c7xc-m3w5, patched only in zod 4.6.6). `@anthropic-ai/mcpb` 2.1.2 declares `zod ^3.25.67`, but the schemas it uses mean the same in zod 4. Checked 2026-12-24: 34,000 schema checks on valid and broken manifests gave the same verdicts and issue paths on both majors, and the packed bundle had the same files. (Zod 4 also trims spaces around URLs in its parsed output, which `mcpb pack` does not write.) `__tests__/mcpb-manifest.test.ts` runs `mcpb validate` on good and bad manifests to keep that true. After an `@anthropic-ai/mcpb` update, drop the override if the new release requires zod 4.6.6 or later. Neither the bundler nor its zod copy is in the npm package or the `.mcpb`.

After any override change, regenerate the lockfile and confirm with `pnpm install --frozen-lockfile`.

## Version History

See [CHANGELOG.md](CHANGELOG.md) for the full version history.

## Troubleshooting

### Pre-commit Hook Failures

If lint-staged fails:

1. Run `pnpm lint:fix` to auto-fix issues
2. Run `pnpm format` to format files
3. Stage fixed files and commit again

If the hook stops with "Public content check failed", a staged file carries private detail. The message gives the file, line and rule: see "Public Repository Hygiene". `--no-verify` is not a fix; CI runs the same check.

### npm Publish Skipped

If CI shows "publish skipped - version not higher":

- Increment version in `package.json`
- Also update version in `index.ts` (MCP server version)

### Cowork plugin upload rejected — "invalid characters in path"

Anthropic's Cowork plugin upload validator rejects bundled `node_modules/` trees, even with pnpm's content store flattened via `--node-linker=hoisted`. Tested rejections include paths containing `+` (pnpm peer-dep encoding) **and** standard npm scope paths like `node_modules/@modelcontextprotocol/sdk/...`. The validator appears to reject any nested package metadata, not just pnpm-specific layouts.

**Architecture: use `npx -y` not bundled server.** Matches Anthropic's [reference plugins](https://github.com/anthropics/claude-code/tree/main/plugins) and the canonical example in their [plugins-reference docs](https://code.claude.com/docs/en/plugins-reference#mcp-servers).

`cowork-plugin/.mcp.json`:
```json
{
  "mcpServers": {
    "yggdrasil": {
      "command": "npx",
      "args": ["-y", "yggdrasil-mcp"]
    }
  }
}
```

The plugin ZIP contains only the manifest + `.mcp.json` + README (~2.5 KB total). The server runtime is fetched from npm at first invocation and cached locally.

The `scripts/build-cowork-plugin.sh` script enforces this with a pre-flight `find` check that fails the build if any `+`, `!`, `?`, or `@` characters appear in any staged path. If you see the upload rejected anyway, re-inspect the ZIP:

```bash
unzip -l dist-cowork/yggdrasil-mcp-*.zip | awk '{print $NF}' | grep -oE '[^a-zA-Z0-9./_-]' | sort -u
# Should be empty — any output indicates a build-script regression
```

### .mcpb vs .zip architectural difference

The `.mcpb` (Claude Desktop) **does** bundle `node_modules/` because the MCPB installer doesn't perform the same path-character validation Cowork does. Result: `.mcpb` is about 4 MB (about 2,400 files) while the Cowork `.zip` is ~2.5 KB. The two formats serve different surfaces with different validator strictness.

### .mcpb fails to start — `ERR_MODULE_NOT_FOUND`

**The production install in `scripts/build-mcpb.sh` must keep `--config.node-linker=hoisted`**, and needs its staged copy of `pnpm-workspace.yaml`, which the script removes before packing. `mcpb pack` stores every symlink as a copy of its target. pnpm's default layout is made of symlinks, so packing it left each top-level package without its own dependencies, and the server exited with `Cannot find package 'zod-to-json-schema'`. All ten published bundles, v1.2.0 to v1.2.12, have this fault (13 to 15 MB; v1.2.12 has 8,800 files). The staging directory `build/mcpb/server` starts either way, because its symlinks are still in place: only an extracted bundle shows the fault.

`scripts/verify-mcpb.mjs` (`pnpm verify:mcpb`) is the guard, and the build runs it on every bundle: it extracts the packed file into a temporary directory with no `node_modules` above it, starts the server from the manifest's `mcp_config` and completes `initialize` and `tools/list`. It also fails on pnpm state files and command shims (they record the build machine's paths), on `.env*` and `*.local` files and on an installed devDependency. A failed bundle is deleted. The check runs the extracted bundle under Node; it does not install it into Claude Desktop.
