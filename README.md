# Yggdrasil MCP

<p align="center">
  <img src="https://assets.henrychong.com/yggdrasil/yggdrasil-mcp-logo-readme.png" alt="Yggdrasil MCP Logo" width="600" />
</p>

[![npm version](https://img.shields.io/npm/v/yggdrasil-mcp.svg)](https://www.npmjs.com/package/yggdrasil-mcp)
[![CI](https://github.com/henrychong-ai/yggdrasil-mcp/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/henrychong-ai/yggdrasil-mcp/actions/workflows/ci-cd.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-green.svg)](https://nodejs.org/)

**Structured planning MCP server** — explore several approaches, score them, and save the plan.

> [!WARNING]
> **Don't use `sequential_thinking` with newer Claude models.** Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 and later can refuse it, in Claude Code and every other client. The other five tools, including `deep_planning`, still work. See [Claude model compatibility](#claude-model-compatibility).

A fork of Anthropic's `@modelcontextprotocol/server-sequential-thinking` with critical bug fixes, structured planning sessions, and saved-plan management.

## Why Yggdrasil?

In Norse mythology, Yggdrasil is the World Tree connecting all realms. This MCP embodies that metaphor:

- **Branches** = Different reasoning paths through possibility space
- **Roots** = Deep foundational analysis (first principles)
- **Connections** = Links between thoughts, revisions, and evaluations

## Claude model compatibility

| Tool | Newer Claude models (listed below) | Other models |
| --- | --- | --- |
| `sequential_thinking` | **Not supported.** The model can refuse the request | Works |
| `deep_planning` | Works | Works |
| `list_plans`, `get_plan`, `promote_plan`, `archive_plans` | Work | Work |

The five working tools were last checked in Claude Code with Claude Opus 5.6 on 22 December 2026.

### Affected models

| Family | Affected from | Models as of December 2026 |
| --- | --- | --- |
| Claude Fable | Fable 5 or later | 5, 5.1, 5.2 |
| Claude Mythos | Mythos 5 or later | 5, 5.1, 5.2 |
| Claude Opus | Opus 5 or later | 5, 5.5, 5.6 |
| Claude Sonnet | Sonnet 5.5 or later | 5.5, 5.6 |
| Claude Haiku | Haiku 5.5 or later | 5.5 |

The model list comes from [Anthropic's documentation](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/categories#reasoning-extraction). "Or later" is our assumption that future models will keep this safeguard. Earlier models, such as Claude Sonnet 5, Opus 4.8 and Haiku 4.5, are not on Anthropic's list.

### Why `sequential_thinking` is refused

`sequential_thinking` asks the model to write each step of its thinking into the `thought` parameter. Newer Claude models have a safeguard against reproducing their internal reasoning outside their own thinking blocks. Anthropic calls this refusal category `reasoning_extraction`, and its documentation lists reasoning requested through a tool input or a tool description as a cause.

- **It comes from the model, not from this server or your client.** Reinstalling or updating Yggdrasil doesn't fix it.
- **It doesn't happen every time.** A call can succeed and a later one can be refused, which stops the response partway through a task.
- **In Claude Code, it appears as an API error** saying that the model's safeguards flagged the message.

`deep_planning` records conclusions instead: the options, their pros and cons, scores, and implementation steps. Keep its `rationale` field to a short justification, not a step-by-step account of the model's thinking.

### What to use instead

- **For deeper reasoning:** use the model's built-in thinking. In Claude Code, raise the effort level with `/effort`.
- **For structured planning:** use `deep_planning` on its own. Before v1.3.0, its tool description suggested using `sequential_thinking` between phases; ignore that on the affected models.
- **If your `CLAUDE.md` has the older `s1`/`s2`/`s3` block from this README:** replace it with the [current block](#recommended-claudemd-configuration).

## Key Features

- **6 MCP tools** — `sequential_thinking`, `deep_planning`, `list_plans`, `get_plan`, `promote_plan`, `archive_plans`
- **Descriptive plan naming** — Optional `planName` parameter generates `dp-YYYYMMDD-{name}` session IDs with duplicate detection
- **Plan lifecycle management** — Promote Claude Code orphan plans, archive old plans, unified discovery across both systems
- **deep_planning tool** — Structured multi-phase planning sessions (init → clarify → explore → evaluate → finalize)
- **Session resumption** — Resume planning sessions by ID with JSONL persistence
- **Hybrid persistence** — JSONL event log + Markdown plan export with JSON index
- **String coercion fix** — Fixes Claude Code bug #3084 where MCP parameters are incorrectly serialized as strings
- **Oxlint + Biome** — 50-100x faster linting, zero-config formatting
- **`sequential_thinking` tool** — Step-by-step reasoning with revision and branching, for [models that support it](#claude-model-compatibility)
- Break down complex problems into manageable steps
- Revise and refine thoughts as understanding deepens
- Branch into alternative paths of reasoning
- Adjust the total number of thoughts dynamically
- Generate and verify solution hypotheses

## Installation

### Claude Desktop (recommended — one-click install)

Yggdrasil ships as a Claude Desktop Extension (`.mcpb`):

1. Download the latest `.mcpb`:
   [`packages.henrychong.com/yggdrasil-mcp/yggdrasil-mcp-latest.mcpb`](https://packages.henrychong.com/yggdrasil-mcp/yggdrasil-mcp-latest.mcpb)
2. Double-click the file — Claude Desktop opens an install dialog → click **Install**
3. Restart Claude Desktop

Requires Claude Desktop 1.8000 or later (bundles Node.js 24+).

Optionally verify integrity by comparing the SHA256 against [`SHA256SUMS`](https://packages.henrychong.com/yggdrasil-mcp/SHA256SUMS):

```bash
shasum -a 256 ~/Downloads/yggdrasil-mcp-*.mcpb
```

For an older version, use its [GitHub Release](https://github.com/henrychong-ai/yggdrasil-mcp/releases), which keeps every published bundle. `packages.henrychong.com` keeps the latest version and those from about the last 90 days.

### Claude Cowork / Claude Code (plugin ZIP)

For Cowork / Code, install the plugin ZIP:

```bash
# Claude Code: load the plugin from its URL, for this session only
claude --plugin-url https://packages.henrychong.com/yggdrasil-mcp/yggdrasil-mcp-latest.zip

# Or from a downloaded ZIP
claude --plugin-dir ~/Downloads/yggdrasil-mcp-latest.zip
```

**For Cowork org admins (Teams / Enterprise):** upload the ZIP via `Organization settings → Plugins → Add plugins → Upload a file`. All team members get the tools without further action.

### Teams / Enterprise org admins

If your Claude workspace is on a Teams or Enterprise plan, an Owner can distribute Yggdrasil organisation-wide:

| Surface | Where | Artefact |
|---|---|---|
| Claude Desktop | Organization settings → Connectors → Desktop → Add custom extension | `.mcpb` |
| Claude Cowork | Organization settings → Plugins → Add plugins → Upload a file | `.zip` |

Both surface artefacts are attached to every GitHub Release. Mobile / browser-only Cowork remain out of scope (stdio MCP architecturally cannot reach those surfaces).

### Claude Code

```bash
claude mcp add --scope user yggdrasil "npx -y yggdrasil-mcp"
```

Or add to `~/.claude.json`:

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

### Claude Desktop

Add to your Claude Desktop config:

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

### Local Development

```json
{
  "mcpServers": {
    "yggdrasil": {
      "command": "node",
      "args": ["/path/to/yggdrasil-mcp/dist/index.js"]
    }
  }
}
```

## Recommended: CLAUDE.md Configuration

After installing the MCP server, add one of the blocks below to your `~/.claude/CLAUDE.md` (global instructions).

### Why this matters

Yggdrasil tools are **deferred tools** in Claude Code: their full schemas are not loaded until explicitly fetched. The block tells Claude Code when to use the tools and to load them first. It also keeps newer Claude models away from `sequential_thinking`, which they [can refuse](#claude-model-compatibility).

### Newer Claude models

Use this block with Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 or later:

````markdown
## Structured Planning (Yggdrasil MCP)

Use `deep_planning` for structured planning that needs to track state across phases:
`init → clarify → explore → evaluate → finalize`

Best for: Architecture decisions, multi-approach evaluation, implementation planning with scored trade-offs.

- The tool is deferred: load via `ToolSearch` query `select:mcp__yggdrasil__deep_planning` before first use.
- Record conclusions only. Keep `rationale` to a short justification.
- Do not call `sequential_thinking`, even where a tool description suggests it.
````

### Earlier Claude models only

This block adds the `s1`, `s2` and `s3` shorthand triggers for `sequential_thinking`. Don't use it if you ever switch to one of the [affected models](#affected-models).

````markdown
## Structured Reasoning (Yggdrasil MCP)

### sequential_thinking — Reflective Problem-Solving

**MANDATORY Trigger:** When `s1`, `s2`, or `s3` appears ANYWHERE in user input:
1. Load via `ToolSearch` query `select:mcp__yggdrasil__sequential_thinking`
2. Invoke with appropriate `totalThoughts`
3. Complete the full chain before responding

| Trigger | totalThoughts | Use Case |
|---------|---------------|----------|
| **s1** | 3-5 | Quick analysis, simple decisions |
| **s2** | 6-10 | Detailed analysis, multi-factor problems |
| **s3** | 12-20 | Comprehensive analysis, complex systems |

### deep_planning — Multi-Phase Planning Sessions

Use for structured planning that needs to track state across phases:
`init → clarify → explore → evaluate → finalize`

Best for: Architecture decisions, multi-approach evaluation, implementation planning with scored trade-offs.

Both tools are deferred — load via `ToolSearch` before first use.
````

### ToolSearch (Recommended)

Yggdrasil tools are registered as **deferred tools** in Claude Code. This means their parameter schemas are not available until fetched via `ToolSearch`. The CLAUDE.md configuration above handles this automatically, but if you want to invoke a tool directly, use:

```
ToolSearch query: "select:mcp__yggdrasil__deep_planning"
```

On earlier Claude models, `select:mcp__yggdrasil__sequential_thinking` loads `sequential_thinking` in the same way.

This fetches the full schema and makes the tool callable for the rest of the session.

### Verification

After setup, ask Claude Code to plan something small with `deep_planning`. You should see it invoke `ToolSearch` and then call `deep_planning`, starting with the `init` phase.

If you use the block for earlier models, type `s1` followed by a question. Claude Code should call `sequential_thinking` with 3-5 thoughts.

## Tool: sequential_thinking

Facilitates a detailed, step-by-step thinking process for problem-solving and analysis.

> [!WARNING]
> Not supported on Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 or later. See [Claude model compatibility](#claude-model-compatibility).

### Parameters

#### Required

| Parameter           | Type    | Description                            |
| ------------------- | ------- | -------------------------------------- |
| `thought`           | string  | The current thinking step              |
| `nextThoughtNeeded` | boolean | Whether another thought step is needed |
| `thoughtNumber`     | integer | Current thought number (≥1)            |
| `totalThoughts`     | integer | Estimated total thoughts needed (≥1)   |

#### Optional

| Parameter           | Type    | Description                            |
| ------------------- | ------- | -------------------------------------- |
| `isRevision`        | boolean | Whether this revises previous thinking |
| `revisesThought`    | integer | Which thought is being reconsidered    |
| `branchFromThought` | integer | Branching point thought number         |
| `branchId`          | string  | Branch identifier                      |
| `needsMoreThoughts` | boolean | If more thoughts are needed            |

### Output

```json
{
  "thoughtNumber": 3,
  "totalThoughts": 5,
  "nextThoughtNeeded": true,
  "branches": ["branch-a"],
  "thoughtHistoryLength": 3
}
```

## Tool: deep_planning

Structured planning tool that manages multi-phase planning sessions and tracks their state. It works on its own, including on [newer Claude models](#claude-model-compatibility).

### Workflow

```
init → clarify* → explore+ → evaluate+ → finalize → done
```

### Parameters

| Parameter         | Type   | Phases           | Description                                          |
| ----------------- | ------ | ---------------- | ---------------------------------------------------- |
| `phase`           | enum   | All              | `init`, `clarify`, `explore`, `evaluate`, `finalize` |
| `problem`         | string | init             | Problem statement                                    |
| `planName`        | string | init             | Descriptive name → `dp-YYYYMMDD-{name}` session ID  |
| `context`         | string | init             | Additional background                                |
| `constraints`     | string | init             | JSON array of constraint strings                     |
| `question`        | string | clarify          | Clarifying question                                  |
| `answer`          | string | clarify          | Answer to the question                               |
| `branchId`        | string | explore/evaluate | Unique approach identifier                           |
| `name`            | string | explore          | Short approach name                                  |
| `description`     | string | explore          | Detailed approach description                        |
| `pros`/`cons`     | string | explore          | JSON arrays of strings                               |
| `feasibility`     | number | evaluate         | Score 0-10                                           |
| `completeness`    | number | evaluate         | Score 0-10                                           |
| `coherence`       | number | evaluate         | Score 0-10                                           |
| `risk`            | number | evaluate         | Score 0-10 (lower is better)                         |
| `rationale`       | string | evaluate         | Short justification for the scores                   |
| `recommendation`  | string | evaluate         | `pursue`, `refine`, or `abandon`                     |
| `selectedBranch`  | string | finalize         | Branch ID of chosen approach                         |
| `steps`           | string | finalize         | JSON array of step objects                           |
| `risks`           | string | finalize         | JSON array of risk objects                           |
| `assumptions`     | string | finalize         | JSON array of strings                                |
| `successCriteria` | string | finalize         | JSON array of strings                                |
| `format`          | string | finalize         | `markdown` (default) or `json`                       |

### Output

```json
{
  "sessionId": "dp-abc123",
  "phase": "explore",
  "status": "ok",
  "approachCount": 2,
  "evaluationCount": 0,
  "validNextPhases": ["explore", "evaluate", "clarify"],
  "message": "Approach recorded..."
}
```

## Plan Management Tools

Plans are saved in `~/.claude/plans/`, in your Claude Code `plansDirectory` if you set one, or in `YGGDRASIL_PLANS_DIR`. Each session has its own log, `<session ID>.jsonl`. `yggdrasil-plans-index.json` lists the sessions and promoted plans.

- **Several clients can share the directory.** Saves to the index wait for each other, so they do not overwrite each other's entries. Versions before 2.0.0 don't take part in this: restart every client after you update.
- **A failed save is reported.** If a `deep_planning` step cannot be saved, the answer is an error that says why, and you can send the same step again. `finalize` still gives you the plan. If a write fails and the log cannot be read either, the answer says that the result is not known. If only the Markdown file or the index could not be written, the answer says so, and the plan is in the session log. If both are missing, `list_plans` can go on showing the plan as in progress. An existing Markdown file is never replaced.
- **The index repairs itself.** A session that is on disk but missing from the index is added back the next time you use a plan tool or save a plan. It gets its Markdown file back only if the text is still exactly that of its plan; otherwise `get_plan` returns the log, and the file stays in the directory without being listed. Session files are only read, never changed.
- **Plan files stay in the directory.** Session IDs and file names must be plain names, and symbolic links in the directory are not followed. The directory itself may be a link. See [SECURITY.md](SECURITY.md#plan-files).
- **A damaged index is kept** as `yggdrasil-plans-index.damaged-….json` before it is replaced. Promoted plans that can still be read from it are carried over. Any others keep their Markdown file, and you can promote them again.

### list_plans

List saved plans with unified view of Yggdrasil plans and Claude Code orphans. Supports pagination, source filtering, and keyword search.

| Parameter | Type   | Description                                              |
| --------- | ------ | -------------------------------------------------------- |
| `status`  | enum   | `complete` (finalized or promoted) or `in-progress` (Yggdrasil only) |
| `keyword` | string | Case-insensitive search in name, title and problem text  |
| `source`  | enum   | `yggdrasil` (default), `cc` (Claude Code orphans), `all` |
| `limit`   | number | Max results (default 20, max 50)                         |
| `offset`  | number | Skip first N results (default 0)                         |

### get_plan

Retrieve a saved session by ID. Formats: `markdown` (default, finalized plans) or `jsonl` (full event log).

### promote_plan

Promote a Claude Code plan file to the Yggdrasil index. Renames the file to `YYYYMMDD-{name}.md` format and adds it to the index for unified discovery. Includes path traversal protection.

| Parameter  | Type   | Description                                           |
| ---------- | ------ | ----------------------------------------------------- |
| `filename` | string | Current CC plan filename (e.g., `silly-parrot.md`)    |
| `name`     | string | Descriptive name (sanitized to kebab-case)            |

### archive_plans

Archive old plans by moving files to `archive/YYYY/` subdirectory. Supports archiving both Yggdrasil index entries and Claude Code orphan files. Default mode is dry run (preview only).

With `dryRun: false`, a filter is required: `olderThan`, `sessionIds`, or a `source` of `yggdrasil`, `cc` or `promoted`. `all` selects every plan, so it needs `olderThan` or `sessionIds` as well. Filters add up: a plan must meet all that are given, and `skipped` says why a plan from `sessionIds` was left out. An empty `sessionIds` is an error. A Claude Code plan is as old as its last change, whatever date its name has. An archived file is never overwritten: if the name is taken, the new file gets a number, and the result gives the new names in `archivedAs`.

| Parameter    | Type    | Description                                            |
| ------------ | ------- | ------------------------------------------------------ |
| `olderThan`  | number  | Archive plans older than N days (at most 100,000,000)  |
| `sessionIds` | string  | JSON array of specific session IDs                     |
| `source`     | enum    | `yggdrasil`, `cc`, `promoted`, `all`                   |
| `dryRun`     | boolean | Preview mode (default: true)                           |

## Use Cases

Yggdrasil is designed for:

- **Complex problem decomposition** — Break down multi-step problems
- **Iterative planning** — Design with room for revision
- **Course correction** — Analysis that adapts as understanding deepens
- **Scope discovery** — Problems where the full scope isn't clear initially
- **Context maintenance** — Tasks requiring state across multiple steps
- **Information filtering** — Situations where irrelevant details need filtering

## Configuration

### Environment Variables

| Variable                  | Default | Description                    |
| ------------------------- | ------- | ------------------------------ |
| `DISABLE_THOUGHT_LOGGING` | `false` | Suppress stderr thought output |
| `YGGDRASIL_PLANS_DIR`     | —       | Directory for saved plans      |

## The String Coercion Fix

This fork addresses a critical bug in Claude Code (#3084) where MCP parameters are serialized as strings regardless of their schema type.

### The Problem

```typescript
// Claude Code sends:
{ nextThoughtNeeded: "true", thoughtNumber: "5" }

// Instead of:
{ nextThoughtNeeded: true, thoughtNumber: 5 }
```

Using `z.coerce.boolean()` is **dangerous**:

```typescript
z.coerce.boolean().parse('false'); // Returns TRUE! (non-empty string = truthy)
```

### Our Solution

```typescript
// Safe coercion that correctly handles "false" → false
const coerceBoolean = (val: unknown): boolean => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (val.toLowerCase() === 'true') return true;
    if (val.toLowerCase() === 'false') return false;
  }
  throw new Error(`Cannot coerce "${val}" to boolean`);
};

// Applied via z.preprocess (NOT z.coerce)
const booleanSchema = z.preprocess(coerceBoolean, z.boolean());
```

## Development

```bash
# Install dependencies
pnpm install

# Build
pnpm build

# Run tests
pnpm test

# Lint
pnpm lint

# Format
pnpm format

# Full quality check
pnpm check

# Watch mode
pnpm watch
```

### Requirements

- Node.js >=24
- pnpm (corepack-managed via `packageManager` field)

## Upstream

This is a fork of [@modelcontextprotocol/server-sequential-thinking](https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking).

We periodically sync relevant changes from upstream while maintaining our string coercion fix and additional features.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the full version history.

## License

MIT License — see [LICENSE](LICENSE) file for details.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

1. All tests pass (`pnpm test`)
2. Linting passes (`pnpm lint`)
3. Code is formatted (`pnpm format`)
4. Version is incremented appropriately
