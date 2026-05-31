import {
  EvaluationReport,
  GoalDefinition,
  GoalReport,
  WorkflowArtifact
} from "@titing/plugin-api";

export type BuildGoalReportInput = {
  id: string;
  now: Date;
  goal: GoalDefinition;
  artifacts: WorkflowArtifact[];
  passedCriteria: string[];
  constraintViolations: string[];
};

export type BuildGoalReportFromEvaluationInput = {
  id: string;
  now: Date;
  goal: GoalDefinition;
  artifacts: WorkflowArtifact[];
  evaluation: EvaluationReport;
};

type GoalCriterionEvidence = {
  criterionId: string;
  status: "passed" | "failed" | "needs_human";
  source?: string;
  detail?: string;
};

export function buildGoalReport(input: BuildGoalReportInput): GoalReport {
  const passed = input.goal.acceptanceCriteria
    .filter((criterion) => input.passedCriteria.includes(criterion.id))
    .map((criterion) => criterion.id);
  const failed = input.goal.acceptanceCriteria
    .filter((criterion) => !input.passedCriteria.includes(criterion.id))
    .map((criterion) => criterion.id);
  const artifactTypes = new Set(input.artifacts.map((artifact) => artifact.type));
  const deliverables = Object.fromEntries(
    input.goal.deliverables.map((deliverable) => [
      deliverable,
      artifactTypes.has(deliverable) ? "present" : "missing"
    ])
  ) as GoalReport["deliverables"];
  const missingDeliverables = Object.entries(deliverables)
    .filter(([, status]) => status === "missing")
    .map(([deliverable]) => deliverable);
  const totalChecks = input.goal.acceptanceCriteria.length + input.goal.deliverables.length + input.goal.constraints.length;
  const passedChecks = passed.length + (input.goal.deliverables.length - missingDeliverables.length) + (input.goal.constraints.length - input.constraintViolations.length);
  const rawCompletion = totalChecks === 0 ? 100 : Math.round((passedChecks / totalChecks) * 100);
  const completion = clampCompletion(rawCompletion);
  const nextActions = [
    ...failed.map((criterionId) => `Satisfy acceptance criterion ${criterionId}`),
    ...missingDeliverables.map((deliverable) => `Generate deliverable ${deliverable}`),
    ...input.constraintViolations.map((violation) => `Resolve constraint violation: ${violation}`)
  ];

  return {
    id: input.id,
    taskId: input.goal.taskId,
    goalId: input.goal.id,
    completion,
    passed,
    failed,
    constraintViolations: [...input.constraintViolations],
    deliverables,
    gapAnalysis: nextActions.length > 0
      ? {
          reason: "Goal is not fully satisfied",
          nextActions
        }
      : null,
    createdAt: input.now
  };
}

export function buildGoalReportFromEvaluation(input: BuildGoalReportFromEvaluationInput): GoalReport {
  const evidence = readGoalCriterionEvidence(input.evaluation.evidence);
  const passedCriteria = evidence
    .filter((item) => item.status === "passed")
    .map((item) => item.criterionId);
  return buildGoalReport({
    id: input.id,
    now: input.now,
    goal: input.goal,
    artifacts: input.artifacts,
    passedCriteria,
    constraintViolations: readConstraintViolations(input.evaluation.evidence)
  });
}

function clampCompletion(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function readGoalCriterionEvidence(evidence: Record<string, unknown>): GoalCriterionEvidence[] {
  const raw = evidence.goalCriteria;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      criterionId: typeof item.criterionId === "string" ? item.criterionId : "",
      status: isEvidenceStatus(item.status) ? item.status : "failed",
      source: typeof item.source === "string" ? item.source : undefined,
      detail: typeof item.detail === "string" ? item.detail : undefined
    }))
    .filter((item) => item.criterionId.length > 0);
}

function readConstraintViolations(evidence: Record<string, unknown>): string[] {
  const raw = evidence.constraintViolations;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function isEvidenceStatus(value: unknown): value is GoalCriterionEvidence["status"] {
  return value === "passed" || value === "failed" || value === "needs_human";
}
