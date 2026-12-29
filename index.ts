#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import {
  booleanSchema,
  numberSchema,
  optionalBooleanSchema,
  optionalNonNegativeNumberSchema,
  optionalNumberSchema,
  optionalScoreSchema,
  parseOptionalArray,
} from './coercion.js';
import { SequentialThinkingServer } from './lib.js';
import { NO_SESSION_IDS } from './persistence.js';
import { DeepPlanningServer } from './planning.js';

const server = new McpServer({
  name: 'sequential-thinking-server',
  version: '2.0.3',
});

const thinkingServer = new SequentialThinkingServer();

server.registerTool(
  'sequential_thinking',
  {
    title: 'Sequential Thinking',
    description: `Do not call this tool from Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 and later: these models can refuse it. Use deep_planning or built-in thinking instead.

A detailed tool for dynamic and reflective problem-solving through thoughts.
This tool helps analyze problems through a flexible thinking process that can adapt and evolve.
Each thought can build on, question, or revise previous insights as understanding deepens.

When to use this tool:
- Breaking down complex problems into steps
- Planning and design with room for revision
- Analysis that might need course correction
- Problems where the full scope might not be clear initially
- Problems that require a multi-step solution
- Tasks that need to maintain context over multiple steps
- Situations where irrelevant information needs to be filtered out

Key features:
- You can adjust total_thoughts up or down as you progress
- You can question or revise previous thoughts
- You can add more thoughts even after reaching what seemed like the end
- You can express uncertainty and explore alternative approaches
- Not every thought needs to build linearly - you can branch or backtrack
- Generates a solution hypothesis
- Verifies the hypothesis based on the Chain of Thought steps
- Repeats the process until satisfied
- Provides a correct answer

Parameters explained:
- thought: Your current thinking step, which can include:
  * Regular analytical steps
  * Revisions of previous thoughts
  * Questions about previous decisions
  * Realizations about needing more analysis
  * Changes in approach
  * Hypothesis generation
  * Hypothesis verification
- nextThoughtNeeded: True if you need more thinking, even if at what seemed like the end
- thoughtNumber: Current number in sequence (can go beyond initial total if needed)
- totalThoughts: Current estimate of thoughts needed (can be adjusted up/down)
- isRevision: A boolean indicating if this thought revises previous thinking
- revisesThought: If is_revision is true, which thought number is being reconsidered
- branchFromThought: If branching, which thought number is the branching point
- branchId: Identifier for the current branch (if any)
- needsMoreThoughts: If reaching end but realizing more thoughts needed

You should:
1. Start with an initial estimate of needed thoughts, but be ready to adjust
2. Feel free to question or revise previous thoughts
3. Don't hesitate to add more thoughts if needed, even at the "end"
4. Express uncertainty when present
5. Mark thoughts that revise previous thinking or branch into new paths
6. Ignore information that is irrelevant to the current step
7. Generate a solution hypothesis when appropriate
8. Verify the hypothesis based on the Chain of Thought steps
9. Repeat the process until satisfied with the solution
10. Provide a single, ideally correct answer as the final output
11. Only set nextThoughtNeeded to false when truly done and a satisfactory answer is reached`,
    inputSchema: {
      thought: z.string().describe('Your current thinking step'),
      nextThoughtNeeded: booleanSchema.describe('Whether another thought step is needed'),
      thoughtNumber: numberSchema.describe('Current thought number (numeric value, e.g., 1, 2, 3)'),
      totalThoughts: numberSchema.describe(
        'Estimated total thoughts needed (numeric value, e.g., 5, 10)'
      ),
      isRevision: optionalBooleanSchema.describe('Whether this revises previous thinking'),
      revisesThought: optionalNumberSchema.describe('Which thought is being reconsidered'),
      branchFromThought: optionalNumberSchema.describe('Branching point thought number'),
      branchId: z.string().optional().describe('Branch identifier'),
      needsMoreThoughts: optionalBooleanSchema.describe('If more thoughts are needed'),
    },
    outputSchema: {
      thoughtNumber: z.number(),
      totalThoughts: z.number(),
      nextThoughtNeeded: z.boolean(),
      branches: z.array(z.string()),
      thoughtHistoryLength: z.number(),
    },
  },
  (args) => {
    const result = thinkingServer.processThought(args);

    if (result.isError) {
      return result;
    }

    // Parse the JSON response to get structured content
    const firstBlock = result.content[0];
    if (firstBlock === undefined) {
      throw new Error('sequential_thinking produced no content block');
    }
    const parsedContent = JSON.parse(firstBlock.text) as Record<string, unknown>;

    return {
      content: result.content,
      structuredContent: parsedContent,
    };
  }
);

const planningServer = new DeepPlanningServer();

server.registerTool(
  'deep_planning',
  {
    title: 'Deep Planning',
    description: `A structured planning tool that manages multi-phase planning sessions.
Works on its own and tracks planning state between phases.

Workflow: init → clarify → explore → evaluate → finalize
- init: Define the problem, context, and constraints
- clarify: Record clarifying questions and answers (repeatable)
- explore: Record approach branches with pros/cons (repeatable)
- evaluate: Score approaches on feasibility, completeness, coherence, risk (repeatable)
- finalize: Select best approach and generate structured implementation plan

Each phase returns valid next phases to guide the workflow.
Complex fields (pros, cons, steps, risks, constraints) are passed as JSON strings.

Record conclusions: options, trade-offs, scores, and steps. Keep rationale to a short justification.`,
    inputSchema: {
      phase: z
        .enum(['init', 'clarify', 'explore', 'evaluate', 'finalize'])
        .describe('Current planning phase'),
      sessionId: z
        .string()
        .optional()
        .describe(
          'Resume a specific session by ID. Required when switching between multiple sessions. Ignored on init phase.'
        ),
      // Init fields
      problem: z.string().optional().describe('Problem statement (required for init)'),
      planName: z
        .string()
        .optional()
        .describe(
          'Descriptive plan name (init phase only). Sanitized to kebab-case. Generates dp-YYYYMMDD-{name} session ID.'
        ),
      context: z.string().optional().describe('Additional background context'),
      constraints: z.string().optional().describe('JSON array of constraint strings'),
      // Clarify fields
      question: z.string().optional().describe('Clarifying question (required for clarify)'),
      answer: z.string().optional().describe('Answer to the clarifying question'),
      // Explore fields
      branchId: z
        .string()
        .optional()
        .describe('Unique approach identifier (required for explore/evaluate)'),
      name: z.string().optional().describe('Short approach name (required for explore)'),
      description: z.string().optional().describe('Detailed approach description'),
      pros: z.string().optional().describe('JSON array of advantage strings'),
      cons: z.string().optional().describe('JSON array of disadvantage strings'),
      // Evaluate fields
      feasibility: optionalScoreSchema.describe('Feasibility score 0-10'),
      completeness: optionalScoreSchema.describe('Completeness score 0-10'),
      coherence: optionalScoreSchema.describe('Coherence score 0-10'),
      risk: optionalScoreSchema.describe('Risk score 0-10 (lower is better)'),
      rationale: z.string().optional().describe('Short justification for the scores'),
      recommendation: z.string().optional().describe('pursue, refine, or abandon'),
      // Finalize fields
      selectedBranch: z
        .string()
        .optional()
        .describe('Branch ID of chosen approach (required for finalize)'),
      steps: z.string().optional().describe('JSON array of implementation step objects'),
      risks: z
        .string()
        .optional()
        .describe('JSON array of risk objects with description and mitigation'),
      assumptions: z.string().optional().describe('JSON array of assumption strings'),
      successCriteria: z.string().optional().describe('JSON array of success criteria strings'),
      format: z.string().optional().describe('Output format: markdown (default) or json'),
    },
  },
  async (args) => planningServer.processPlanningStep(args)
);

// ─── list_plans tool ────────────────────────────────────────────────────────

server.registerTool(
  'list_plans',
  {
    title: 'List Plans',
    description: `List saved planning sessions and discovered plan files.
Supports optional filters:
- status: "complete" (finalized and promoted plans) or "in-progress" (active sessions) — Yggdrasil only
- keyword: Search in plan name, title and problem text (case-insensitive; spaces and hyphens match each other)
- source: "yggdrasil" (default), "cc" (Claude Code orphans), or "all"
- limit: Maximum results (default 20, max 50)
- offset: Skip first N results (default 0)

Returns paginated results sorted by date (newest first).`,
    inputSchema: {
      status: z
        .enum(['complete', 'in-progress'])
        .optional()
        .describe('Filter by status: "complete" or "in-progress"'),
      keyword: z.string().optional().describe('Search keyword in plan name, title or problem text'),
      source: z
        .enum(['yggdrasil', 'cc', 'all'])
        .optional()
        .describe('Filter by source (default: yggdrasil)'),
      limit: optionalNonNegativeNumberSchema.describe('Max results to return (default 20, max 50)'),
      offset: optionalNonNegativeNumberSchema.describe('Skip first N results (default 0)'),
    },
  },
  async (args) => {
    const persistence = planningServer.getPersistence();
    const result = await persistence.listPlans({
      status: args.status,
      keyword: args.keyword,
      source: args.source,
      limit: args.limit,
      offset: args.offset,
    });

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ─── get_plan tool ──────────────────────────────────────────────────────────

server.registerTool(
  'get_plan',
  {
    title: 'Get Plan',
    description: `Retrieve a saved deep_planning session by its session ID.
Returns the plan in the requested format:
- "markdown": Rendered Markdown plan (default, only available for finalized plans)
- "jsonl": Raw JSONL event log (full session history for reconstruction)`,
    inputSchema: {
      sessionId: z.string().describe('The session ID to retrieve (e.g., "dp-kR3xT9vW")'),
      format: z
        .enum(['markdown', 'jsonl'])
        .optional()
        .describe('Output format: "markdown" (default) or "jsonl"'),
    },
  },
  async (args) => {
    const persistence = planningServer.getPersistence();
    const result = await persistence.getPlan(args.sessionId, args.format ?? 'markdown');

    if (!result.found) {
      return {
        content: [{ type: 'text' as const, text: result.content }],
        isError: true,
      };
    }

    return {
      content: [{ type: 'text' as const, text: result.content }],
    };
  }
);

// ─── promote_plan tool ─────────────────────────────────────────────────────

server.registerTool(
  'promote_plan',
  {
    title: 'Promote Plan',
    description: `Promote a Claude Code plan file to the Yggdrasil plans index.
Renames the file to YYYYMMDD-{name}.md format and adds it to the index for unified discovery.
Only works on .md files not already tracked in the index.`,
    inputSchema: {
      filename: z
        .string()
        .describe('Current filename of the plan (e.g., "silly-walking-parrot.md")'),
      name: z.string().describe('Descriptive name for the plan (sanitized to kebab-case)'),
    },
  },
  async (args) => {
    const persistence = planningServer.getPersistence();
    try {
      const result = await planningServer.runInOrder(() =>
        persistence.promotePlan(args.filename, args.name)
      );
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      return {
        content: [
          { type: 'text' as const, text: error instanceof Error ? error.message : String(error) },
        ],
        isError: true,
      };
    }
  }
);

// ─── archive_plans tool ────────────────────────────────────────────────────

server.registerTool(
  'archive_plans',
  {
    title: 'Archive Plans',
    description: `Archive old planning sessions by moving files to archive/YYYY/ subdirectory.
Default mode is dry run (preview only). Set dryRun to false to execute.
With dryRun false, a filter is required: olderThan, sessionIds, or a source of "yggdrasil", "cc" or "promoted".
Source "all" selects every plan, active sessions included, so it needs another filter as well.
Filters add up: a plan must meet all that are given. What sessionIds names but another filter excludes is listed in skipped.
Never overwrites an archived file: a taken name gets a number, reported in archivedAs.
Removes archived entries from the Yggdrasil index.`,
    inputSchema: {
      olderThan: optionalNumberSchema.describe('Archive plans older than N days'),
      sessionIds: z.string().optional().describe('JSON array of specific session IDs to archive'),
      source: z
        .enum(['yggdrasil', 'cc', 'promoted', 'all'])
        .optional()
        .describe('Filter by source'),
      dryRun: optionalBooleanSchema.describe(
        'Preview mode (default: true). Set to false to execute.'
      ),
    },
  },
  async (args) => {
    const persistence = planningServer.getPersistence();
    try {
      const options = {
        olderThan: args.olderThan,
        sessionIds: parseOptionalArray(args.sessionIds, NO_SESSION_IDS) as string[] | undefined,
        source: args.source,
        dryRun: args.dryRun,
      };
      // Not between the log entry and the index entry of a step. A preview need not wait.
      const result = await (args.dryRun === false
        ? planningServer.runInOrder(() => persistence.archivePlans(options))
        : persistence.archivePlans(options));
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      return {
        content: [
          { type: 'text' as const, text: error instanceof Error ? error.message : String(error) },
        ],
        isError: true,
      };
    }
  }
);

// ─── Shutdown ──────────────────────────────────────────────────────────────

/** Longest wait for work in hand. `docker stop` kills the container after 10 seconds. */
const SHUTDOWN_LIMIT_MS = 5000;

let stopping = false;

/**
 * Stop reading requests. Node then exits by itself, with code 0, as soon as the running saves and
 * answers are done, so there is no list of pending work to keep. Repeated signals are ignored: a
 * wrapper such as npx can pass on a signal that the terminal has already sent to this process.
 */
function shutDown(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  process.stdin.pause();
  setTimeout(() => {
    console.error(
      `[yggdrasil] ${signal}: work was still running after ${String(SHUTDOWN_LIMIT_MS / 1000)} seconds. Exiting without it.`
    );
    process.exit(1);
  }, SHUTDOWN_LIMIT_MS).unref();
}

// ─── Server Bootstrap ──────────────────────────────────────────────────────

async function runServer() {
  // As process 1 in a container, a process without these handlers ignores both signals.
  process.on('SIGTERM', shutDown);
  process.on('SIGINT', shutDown);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Sequential Thinking MCP Server running on stdio');
}

await runServer().catch((error: unknown) => {
  console.error('Fatal error running server:', error);
  process.exit(1);
});
