import {
  GoalReport,
  PRRevisionRecord,
  PullRequestRecord,
  WorkflowArtifact,
  WorkflowPhase,
  WorkflowPhaseRecord,
  WorkflowPhaseStatus
} from "@titing/plugin-api";
import { NotFoundError } from "./errors";
import { ServiceConfig, ServiceDependencies } from "./service-shared";
import { assertValidWorkflowPhaseTransition } from "./sdlc-state-machine";

const PR_REVISION_CONSTRAINTS = [
  "Do not modify original goal.yaml",
  "Do not expand task scope",
  "Do not open a new PR",
  "Only address reviewer feedback"
];

export type StartPrRevisionInput = {
  pullRequestId: string;
  source?: PRRevisionRecord["source"];
  feedback?: string[];
  requiredChanges?: PRRevisionRecord["requiredChanges"];
  constraints?: string[];
  artifactPath?: string;
};

export type TaskSdlcView = {
  currentPhase: WorkflowPhaseRecord | null;
  artifacts: WorkflowArtifact[];
  pullRequest: PullRequestRecord | null;
  revisions: PRRevisionRecord[];
};

export class SdlcService {
  constructor(
    private readonly deps: ServiceDependencies,
    private readonly config: ServiceConfig
  ) {}

  async approveDesignGoal(taskId: string, reason = "Design goal approved"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "GoalExecution", reason);
  }

  async requestDesignRevision(taskId: string, reason = "Design revision requested"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "DesignRevision", reason);
  }

  async rejectTask(taskId: string, reason = "Task rejected"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Rejected", reason);
  }

  async recordGoalReport(taskId: string, report: GoalReport): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    const complete = report.completion >= 100 && report.failed.length === 0 && report.constraintViolations.length === 0;
    const nextPhase = this.nextGoalReportPhase(current.phase, complete);
    assertValidWorkflowPhaseTransition(current.phase, nextPhase);
    return this.upsertPhase(taskId, nextPhase, complete ? "Goal report passed" : "Goal report has gaps");
  }

  async startPrRevision(taskId: string, input: StartPrRevisionInput): Promise<PRRevisionRecord> {
    const current = await this.getCurrentPhase(taskId);
    assertValidWorkflowPhaseTransition(current.phase, "PRRevision");
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    if (!pullRequest || pullRequest.id !== input.pullRequestId) {
      throw new NotFoundError(`Pull request ${input.pullRequestId} for task ${taskId} not found`);
    }

    const now = this.config.now();
    const revision: PRRevisionRecord = {
      id: this.config.createId(),
      taskId,
      pullRequestId: input.pullRequestId,
      source: input.source ?? "task_board_comment",
      status: "pending",
      feedback: input.feedback ?? [],
      requiredChanges: input.requiredChanges ?? [],
      constraints: mergeConstraints(input.constraints ?? []),
      artifactPath: input.artifactPath ?? `docs/titing/${taskId}/pr-revision.yaml`,
      createdAt: now,
      updatedAt: now
    };
    await this.deps.prRevisions.upsert(revision);
    await this.upsertPhase(taskId, "PRRevision", "PR revision started");
    return revision;
  }

  async rejectPullRequest(taskId: string, reason = "Pull request rejected"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Rejected", reason);
  }

  async approveRelease(taskId: string, reason = "Release approved"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Done", reason);
  }

  async deferRelease(taskId: string, reason = "Release deferred"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "ReleaseDeferred", reason);
  }

  async rejectRelease(taskId: string, reason = "Release rejected"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Rejected", reason);
  }

  async getTaskSdlcView(taskId: string): Promise<TaskSdlcView> {
    const currentPhase = await this.deps.workflowPhases.findCurrentByTaskId(taskId);
    const artifacts = await this.deps.workflowArtifacts.findByTaskId(taskId);
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    const revisions = pullRequest ? await this.deps.prRevisions.findByPullRequestId(pullRequest.id) : [];
    return {
      currentPhase,
      artifacts,
      pullRequest,
      revisions
    };
  }

  private async transition(taskId: string, to: WorkflowPhase, reason: string): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    assertValidWorkflowPhaseTransition(current.phase, to);
    return this.upsertPhase(taskId, to, reason);
  }

  private async getCurrentPhase(taskId: string): Promise<WorkflowPhaseRecord> {
    const current = await this.deps.workflowPhases.findCurrentByTaskId(taskId);
    if (!current) {
      throw new NotFoundError(`Current workflow phase for task ${taskId} not found`);
    }
    return current;
  }

  private nextGoalReportPhase(from: WorkflowPhase, complete: boolean): WorkflowPhase {
    if (from === "GoalVerificationAfterRevision") {
      return complete ? "UpdatePullRequest" : "PRRevision";
    }
    return complete ? "CreatePullRequest" : "GoalExecution";
  }

  private async upsertPhase(taskId: string, phase: WorkflowPhase, reason: string): Promise<WorkflowPhaseRecord> {
    const now = this.config.now();
    const record: WorkflowPhaseRecord = {
      id: this.config.createId(),
      taskId,
      phase,
      status: statusForPhase(phase),
      reason,
      createdAt: now,
      updatedAt: now
    };
    await this.deps.workflowPhases.upsert(record);
    return record;
  }
}

function statusForPhase(phase: WorkflowPhase): WorkflowPhaseStatus {
  if (phase === "Rejected") {
    return "rejected";
  }
  if (phase === "Done") {
    return "completed";
  }
  if (phase === "ReleaseDeferred") {
    return "deferred";
  }
  if (phase === "WaitingDesignApproval" || phase === "WaitingPRReview" || phase === "WaitingReleaseApproval") {
    return "waiting";
  }
  return "active";
}

function mergeConstraints(input: string[]): string[] {
  return [...new Set([...input, ...PR_REVISION_CONSTRAINTS])];
}
