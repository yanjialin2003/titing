import {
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

function clampCompletion(value: number): number {
  return Math.max(0, Math.min(100, value));
}
