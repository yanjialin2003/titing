import { WorkflowPhase } from "@titing/plugin-api";
import { InvalidTransitionError } from "./errors";

const ALLOWED_WORKFLOW_PHASE_TRANSITIONS: Record<WorkflowPhase, WorkflowPhase[]> = {
  RequirementUnderstanding: ["TechnicalDesign"],
  TechnicalDesign: ["GoalDefinition"],
  GoalDefinition: ["WaitingDesignApproval"],
  WaitingDesignApproval: ["DesignRevision", "GoalExecution", "Rejected"],
  DesignRevision: ["TechnicalDesign"],
  GoalExecution: ["GoalVerification"],
  GoalVerification: ["GoalExecution", "CreatePullRequest"],
  CreatePullRequest: ["WaitingPRReview"],
  WaitingPRReview: ["PRRevision", "WaitingReleaseApproval", "Rejected"],
  PRRevision: ["GoalVerificationAfterRevision"],
  GoalVerificationAfterRevision: ["PRRevision", "UpdatePullRequest"],
  UpdatePullRequest: ["WaitingPRReview"],
  WaitingReleaseApproval: ["ReleaseDeferred", "Rejected", "Done"],
  ReleaseDeferred: ["WaitingReleaseApproval", "Rejected"],
  Rejected: [],
  Done: []
};

export function assertValidWorkflowPhaseTransition(from: WorkflowPhase, to: WorkflowPhase): void {
  if (!ALLOWED_WORKFLOW_PHASE_TRANSITIONS[from]?.includes(to)) {
    throw new InvalidTransitionError(`Illegal workflow phase transition: ${from} -> ${to}`);
  }
}
