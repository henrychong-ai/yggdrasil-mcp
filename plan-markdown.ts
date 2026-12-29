/**
 * The Markdown text of a finished plan.
 *
 * The text follows from the session alone. That is how the index repair knows the Markdown file of a
 * session: it holds exactly this text. The text is the same in every version since 1.0.0, so a
 * change here means that the files of earlier versions are no longer recognised.
 */
import type { Approach, Evaluation, PlanningSession, PlanStep } from './planning.js';

function buildHeaderSection(session: PlanningSession, selectedName: string): string[] {
  const lines = [`# Plan: ${selectedName}`, '', '## Problem', session.problem, ''];

  if (session.context) {
    lines.push('## Context', session.context, '');
  }

  if (session.constraints.length > 0) {
    lines.push('## Constraints', ...session.constraints.map((c) => `- ${c}`), '');
  }

  if (session.clarifications.length > 0) {
    lines.push(
      '## Clarifications',
      '',
      '| Question | Answer |',
      '|----------|--------|',
      ...session.clarifications.map((c) => `| ${c.question} | ${c.answer ?? 'Pending'} |`),
      ''
    );
  }

  return lines;
}

function buildSelectedApproachSection(
  selected: Approach | undefined,
  selectedEval: Evaluation | undefined
): string[] {
  const lines = [`## Selected Approach: ${selected?.name ?? 'N/A'}`, ''];

  if (selectedEval) {
    lines.push(
      `**Score:** ${selectedEval.weightedScore.toFixed(2)}/10`,
      `**Rationale:** ${selectedEval.rationale}`,
      `**Recommendation:** ${selectedEval.recommendation}`,
      '',
      '| Criterion | Score |',
      '|-----------|-------|',
      `| Feasibility | ${selectedEval.scores.feasibility}/10 |`,
      `| Completeness | ${selectedEval.scores.completeness}/10 |`,
      `| Coherence | ${selectedEval.scores.coherence}/10 |`,
      `| Risk | ${selectedEval.scores.risk}/10 |`,
      ''
    );
  }

  if (selected?.pros && selected.pros.length > 0) {
    lines.push('**Pros:**', ...selected.pros.map((p) => `- ${p}`), '');
  }

  if (selected?.cons && selected.cons.length > 0) {
    lines.push('**Cons:**', ...selected.cons.map((c) => `- ${c}`), '');
  }

  return lines;
}

function buildRejectedSection(rejected: Approach[], evaluations: Evaluation[]): string[] {
  if (rejected.length === 0) return [];

  const lines = ['## Rejected Approaches', ''];
  for (const r of rejected) {
    const rEval = evaluations.find((e) => e.branchId === r.branchId);
    lines.push(`### ${r.name}`);
    if (rEval) {
      lines.push(
        `**Score:** ${rEval.weightedScore.toFixed(2)}/10 | **Recommendation:** ${rEval.recommendation}`,
        `**Rationale:** ${rEval.rationale}`
      );
    }
    lines.push('');
  }

  return lines;
}

function buildStepsSection(steps: PlanStep[]): string[] {
  if (steps.length === 0) return [];

  const lines = ['## Implementation Steps', ''];
  for (const [index, step] of steps.entries()) {
    lines.push(`### Step ${String(index + 1)}: ${step.title}`, step.description);
    if (step.files && step.files.length > 0) {
      lines.push(`- **Files:** ${step.files.join(', ')}`);
    }
    if (step.dependencies && step.dependencies.length > 0) {
      lines.push(`- **Depends on:** Step ${step.dependencies.join(', Step ')}`);
    }
    if (step.complexity) {
      lines.push(`- **Complexity:** ${step.complexity}`);
    }
    lines.push('');
  }

  return lines;
}

function buildFooterSection(session: PlanningSession): string[] {
  const lines: string[] = [];

  if (session.risks.length > 0) {
    lines.push(
      '## Risks',
      '',
      '| Risk | Mitigation |',
      '|------|------------|',
      ...session.risks.map((r) => `| ${r.description} | ${r.mitigation} |`),
      ''
    );
  }

  if (session.assumptions.length > 0) {
    lines.push('## Assumptions', ...session.assumptions.map((a) => `- ${a}`), '');
  }

  if (session.successCriteria.length > 0) {
    lines.push('## Success Criteria', ...session.successCriteria.map((c) => `- [ ] ${c}`), '');
  }

  return lines;
}

export function planToMarkdown(session: PlanningSession): string {
  const selected = session.approaches.find((a) => a.branchId === session.selectedApproach);
  const selectedEval = session.evaluations.find((e) => e.branchId === session.selectedApproach);
  const rejected = session.approaches.filter((a) => a.branchId !== session.selectedApproach);

  return [
    ...buildHeaderSection(session, selected?.name ?? 'Untitled'),
    ...buildSelectedApproachSection(selected, selectedEval),
    ...buildRejectedSection(rejected, session.evaluations),
    ...buildStepsSection(session.steps),
    ...buildFooterSection(session),
  ].join('\n');
}
