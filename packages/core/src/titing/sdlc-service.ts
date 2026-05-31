import {
  GoalReport,
  HumanReview,
  PRRevisionRecord,
  PullRequestRecord,
  ReleaseReviewRecord,
  RiskReport,
  WorkflowArtifact,
  WorkflowArtifactType,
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

export type CompletePrRevisionVerificationInput = {
  revisionId: string;
  pullRequestId: string;
  originalGoalArtifactPath: string;
  originalGoalReport: GoalReport;
  revisionGoalReport: GoalReport;
  riskReport: RiskReport;
  riskMarkdown: string;
  scopeExpanded?: boolean;
};

export type TaskSdlcView = {
  currentPhase: WorkflowPhaseRecord | null;
  artifacts: WorkflowArtifact[];
  pullRequest: PullRequestRecord | null;
  revisions: PRRevisionRecord[];
  releaseReview: ReleaseReviewRecord | null;
  artifactsByType: Partial<Record<WorkflowArtifactType, WorkflowArtifact[]>>;
  pendingHumanReview: HumanReview | null;
  latestReports: {
    goalReport: WorkflowArtifact | null;
    riskReport: WorkflowArtifact | null;
  };
};

export type RecordWorkflowArtifactInput = {
  type: WorkflowArtifactType;
  path?: string;
  schemaVersion?: number;
  metadata?: Record<string, unknown>;
};

export class SdlcService {
  constructor(
    private readonly deps: ServiceDependencies,
    private readonly config: ServiceConfig
  ) {}

  async approveDesignGoal(taskId: string, reason = "Design goal approved"): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    if (current.phase !== "WaitingDesignApproval") {
      throw new Error("Design and goal approval requires WaitingDesignApproval phase");
    }
    requireArtifactTypes(await this.deps.workflowArtifacts.findByTaskId(taskId), ["design", "goal"]);
    const phase = await this.upsertPhase(taskId, "GoalExecution", reason, current);
    await this.publishReviewDecision(taskId, "review.approved", phase, reason);
    return phase;
  }

  async requestDesignRevision(taskId: string, reason = "Design revision requested"): Promise<WorkflowPhaseRecord> {
    const phase = await this.transition(taskId, "DesignRevision", reason);
    await this.publishReviewDecision(taskId, "review.changes_requested", phase, reason);
    return phase;
  }

  async rejectTask(taskId: string, reason = "Task rejected"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Rejected", reason);
  }

  async requestDesignGoalApproval(
    taskId: string,
    reason = "Design and goal ready for approval"
  ): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    assertValidWorkflowPhaseTransition(current.phase, "WaitingDesignApproval");
    const artifacts = await this.deps.workflowArtifacts.findByTaskId(taskId);
    requireArtifactTypes(artifacts, ["design", "goal"]);
    const phase = await this.upsertPhase(taskId, "WaitingDesignApproval", reason, current);
    await this.createOrReuseHumanReview(taskId, "design_goal_approval", reason);
    await this.publishReviewRequested(taskId, "design_goal_approval", phase, artifacts, reason);
    return phase;
  }

  async recordArtifact(taskId: string, input: RecordWorkflowArtifactInput): Promise<WorkflowArtifact> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      throw new NotFoundError(`Task ${taskId} not found`);
    }
    const now = this.config.now();
    const artifact: WorkflowArtifact = {
      id: this.config.createId(),
      taskId,
      repo: task.repo,
      branch: task.branch,
      type: input.type,
      path: input.path ?? defaultArtifactPath(taskId, input.type),
      schemaVersion: input.schemaVersion ?? 1,
      metadata: input.metadata ?? {},
      createdAt: now,
      updatedAt: now
    };
    await this.deps.workflowArtifacts.upsert(artifact);
    await this.publishWorkflowArtifactEvent(task, artifact, "workflow.artifact_created");
    return artifact;
  }

  async recordGoalReport(taskId: string, report: GoalReport): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    const complete = report.completion >= 100 && report.failed.length === 0 && report.constraintViolations.length === 0;
    await this.recordArtifact(taskId, {
      type: "goal_report",
      metadata: {
        goalReportId: report.id,
        goalId: report.goalId,
        completion: report.completion,
        failed: report.failed,
        constraintViolations: report.constraintViolations
      }
    });
    await this.publishGoalVerified(taskId, report, complete);
    const nextPhase = this.nextGoalReportPhase(current.phase, complete);
    assertValidWorkflowPhaseTransition(current.phase, nextPhase);
    return this.upsertPhase(taskId, nextPhase, complete ? "Goal report passed" : "Goal report has gaps", current);
  }

  async recordRiskReport(taskId: string, report: RiskReport, markdown: string): Promise<WorkflowArtifact> {
    const artifact = await this.recordArtifact(taskId, {
      type: "risk_report",
      path: report.artifactPath,
      metadata: {
        riskReportId: report.id,
        summary: {
          high: report.high.length,
          medium: report.medium.length,
          low: report.low.length
        },
        markdown
      }
    });
    await this.publishRiskReported(taskId, report);
    return artifact;
  }

  async createOrUpdatePullRequest(taskId: string): Promise<PullRequestRecord> {
    const current = await this.getCurrentPhase(taskId);
    if (current.phase !== "CreatePullRequest" && current.phase !== "UpdatePullRequest") {
      throw new Error(`Pull request creation requires CreatePullRequest or UpdatePullRequest phase`);
    }
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      throw new NotFoundError(`Task ${taskId} not found`);
    }
    const artifacts = await this.deps.workflowArtifacts.findByTaskId(taskId);
    const goalReport = latestArtifactByType(artifacts, "goal_report");
    if (!goalReport) {
      throw new Error("Missing required workflow artifacts: goal_report");
    }
    const riskReport = latestArtifactByType(artifacts, "risk_report");
    if (!riskReport) {
      throw new Error("Missing required workflow artifacts: risk_report");
    }

    const existing = await this.deps.pullRequests.findByTaskId(taskId);
    const goalCompletion = readNumber(goalReport.metadata.completion, 0);
    const riskSummary = readRiskSummary(riskReport.metadata.summary);
    const targetBranch = readTargetBranch(task.metadata);
    const body = renderPullRequestBody({
      taskTitle: task.title,
      goalCompletion,
      riskSummary,
      artifacts
    });
    const platform = this.deps.runtime.selectPullRequestPlatformPlugin();
    const now = this.config.now();
    const isUpdate = Boolean(existing);
    const remote = existing
      ? (await platform.updatePullRequest({ pullRequestUrl: existing.url, body }), {
        url: existing.url,
        provider: existing.provider
      })
      : await platform.createPullRequest({
        taskId,
        title: task.title,
        body,
        sourceBranch: task.branch,
        targetBranch
      });
    const record: PullRequestRecord = {
      id: existing?.id ?? this.config.createId(),
      taskId,
      provider: remote.provider,
      url: remote.url,
      sourceBranch: task.branch,
      targetBranch,
      status: "waiting_review",
      goalCompletion,
      riskSummary,
      lastSyncedAt: now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    await this.deps.pullRequests.upsert(record);
    await this.recordArtifact(taskId, {
      type: "pr_description",
      metadata: {
        pullRequestId: record.id,
        pullRequestUrl: record.url,
        body
      }
    });
    await this.publishPullRequestChanged(task, record, isUpdate ? "pr.updated" : "pr.created");
    await this.upsertPhase(taskId, "WaitingPRReview", "Pull request ready for review", current);
    return record;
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
    const phase = await this.upsertPhase(taskId, "PRRevision", "PR revision started", current);
    await this.publishRevisionCreated(taskId, revision, phase);
    return revision;
  }

  async syncPullRequestFeedback(taskId: string): Promise<void> {
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    if (!pullRequest) {
      throw new Error("Pull request feedback sync requires an existing pull request");
    }
    const platform = this.deps.runtime.selectPullRequestPlatformPlugin();
    const feedback = await platform.syncFeedback(pullRequest.url);
    const current = await this.getCurrentPhase(taskId);
    await this.publishPullRequestFeedbackSynced(taskId, pullRequest, feedback.length, current);
  }

  async requestReleaseReview(taskId: string, reason = "Release review requested"): Promise<WorkflowPhaseRecord> {
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    if (!pullRequest) {
      throw new Error("Release review requires an existing pull request");
    }
    const phase = await this.transition(taskId, "WaitingReleaseApproval", reason);
    await this.createOrReuseHumanReview(taskId, "release_approval", reason);
    await this.publishReviewRequested(taskId, "release_approval", phase, [], reason);
    await this.publishReleaseReviewRequested(taskId, pullRequest, phase, reason);
    return phase;
  }

  async completePrRevisionVerification(
    taskId: string,
    input: CompletePrRevisionVerificationInput
  ): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    if (current.phase !== "GoalVerificationAfterRevision") {
      throw new Error("PR revision completion requires GoalVerificationAfterRevision phase");
    }
    if (input.scopeExpanded) {
      throw new Error("PR revision cannot expand task scope beyond reviewer feedback");
    }
    assertCompleteGoalReport(input.originalGoalReport, "Original goal report");
    assertCompleteGoalReport(input.revisionGoalReport, "Revision goal report");

    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    if (!pullRequest || pullRequest.id !== input.pullRequestId) {
      throw new Error("PR revision cannot create or switch pull requests");
    }
    const revisions = await this.deps.prRevisions.findByPullRequestId(input.pullRequestId);
    const revision = revisions.find((item) => item.id === input.revisionId);
    if (!revision) {
      throw new NotFoundError(`PR revision ${input.revisionId} for task ${taskId} not found`);
    }
    const artifacts = await this.deps.workflowArtifacts.findByTaskId(taskId);
    const goalArtifact = latestArtifactByType(artifacts, "goal");
    if (!goalArtifact || goalArtifact.path !== input.originalGoalArtifactPath) {
      throw new Error("PR revision cannot change original goal artifact path");
    }

    const completedRevision: PRRevisionRecord = {
      ...revision,
      status: "completed",
      updatedAt: this.config.now()
    };
    await this.deps.prRevisions.upsert(completedRevision);
    await this.recordArtifact(taskId, {
      type: "revision_report",
      path: `docs/titing/${taskId}/revisions/revision_report_${revision.id}.json`,
      metadata: {
        revisionId: revision.id,
        pullRequestId: pullRequest.id,
        originalGoalReportId: input.originalGoalReport.id,
        revisionGoalReportId: input.revisionGoalReport.id,
        constraints: revision.constraints,
        feedback: revision.feedback,
        requiredChanges: revision.requiredChanges
      }
    });
    await this.recordGoalReport(taskId, input.revisionGoalReport);
    await this.recordRiskReport(taskId, input.riskReport, input.riskMarkdown);
    const next = await this.createOrUpdatePullRequest(taskId);
    const phase = await this.getCurrentPhase(taskId);
    await this.publishRevisionVerified(taskId, completedRevision, next, phase);
    return phase;
  }

  async rejectPullRequest(taskId: string, reason = "Pull request rejected"): Promise<WorkflowPhaseRecord> {
    return this.transition(taskId, "Rejected", reason);
  }

  async approveRelease(taskId: string, reason = "Release approved"): Promise<WorkflowPhaseRecord> {
    return this.recordReleaseDecision(taskId, "approved", "Done", reason);
  }

  async deferRelease(taskId: string, reason = "Release deferred"): Promise<WorkflowPhaseRecord> {
    return this.recordReleaseDecision(taskId, "deferred", "ReleaseDeferred", reason);
  }

  async rejectRelease(taskId: string, reason = "Release rejected"): Promise<WorkflowPhaseRecord> {
    return this.recordReleaseDecision(taskId, "rejected", "Rejected", reason);
  }

  async getTaskSdlcView(taskId: string): Promise<TaskSdlcView> {
    const currentPhase = await this.deps.workflowPhases.findCurrentByTaskId(taskId);
    const artifacts = await this.deps.workflowArtifacts.findByTaskId(taskId);
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    const revisions = pullRequest ? await this.deps.prRevisions.findByPullRequestId(pullRequest.id) : [];
    const releaseReview = await this.deps.releaseReviews.findLatestByTaskId(taskId);
    const latestHumanReview = await this.deps.humanReviews.getLatestByTask(taskId);
    return {
      currentPhase,
      artifacts,
      pullRequest,
      revisions,
      releaseReview,
      artifactsByType: groupArtifactsByType(artifacts),
      pendingHumanReview: latestHumanReview?.status === "pending" ? latestHumanReview : null,
      latestReports: {
        goalReport: latestArtifactByType(artifacts, "goal_report"),
        riskReport: latestArtifactByType(artifacts, "risk_report")
      }
    };
  }

  private async recordReleaseDecision(
    taskId: string,
    decision: ReleaseReviewRecord["decision"],
    phase: WorkflowPhase,
    reason: string
  ): Promise<WorkflowPhaseRecord> {
    const pullRequest = await this.deps.pullRequests.findByTaskId(taskId);
    if (!pullRequest) {
      throw new Error("Release review requires an existing pull request");
    }
    const now = this.config.now();
    const releaseReview: ReleaseReviewRecord = {
      id: this.config.createId(),
      taskId,
      pullRequestId: pullRequest.id,
      decision,
      reason,
      createdAt: now,
      updatedAt: now
    };
    await this.deps.releaseReviews.upsert(releaseReview);
    const next = await this.transition(taskId, phase, reason);
    await this.publishReleaseReviewed(taskId, releaseReview, next);
    return next;
  }

  private async transition(taskId: string, to: WorkflowPhase, reason: string): Promise<WorkflowPhaseRecord> {
    const current = await this.getCurrentPhase(taskId);
    assertValidWorkflowPhaseTransition(current.phase, to);
    return this.upsertPhase(taskId, to, reason, current);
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

  private async upsertPhase(
    taskId: string,
    phase: WorkflowPhase,
    reason: string,
    previous: WorkflowPhaseRecord | null = null
  ): Promise<WorkflowPhaseRecord> {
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
    await this.publishWorkflowPhaseChanged(record, previous, reason);
    return record;
  }

  private async publishWorkflowPhaseChanged(
    record: WorkflowPhaseRecord,
    previous: WorkflowPhaseRecord | null,
    reason: string
  ): Promise<void> {
    const task = await this.deps.tasks.getById(record.taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType: "workflow.phase_changed",
      message: "Workflow phase changed",
      data: {
        schemaVersion: 1,
        workflowPhase: record.phase,
        previousWorkflowPhase: previous?.phase,
        phaseStatus: record.status,
        reason,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishWorkflowArtifactEvent(
    task: { id: string; traceId: string },
    artifact: WorkflowArtifact,
    eventType: "workflow.artifact_created" | "workflow.artifact_updated"
  ): Promise<void> {
    const current = await this.deps.workflowPhases.findCurrentByTaskId(task.id);
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType,
      message: "Workflow artifact recorded",
      data: {
        schemaVersion: 1,
        workflowPhase: current?.phase,
        workflowArtifactType: artifact.type,
        artifactPath: artifact.path,
        artifactId: artifact.id,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishGoalVerified(taskId: string, report: GoalReport, satisfied: boolean): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const current = await this.deps.workflowPhases.findCurrentByTaskId(taskId);
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType: satisfied ? "goal.verified" : "goal.gap_detected",
      message: satisfied ? "Goal verified" : "Goal gaps detected",
      data: {
        schemaVersion: 1,
        workflowPhase: current?.phase,
        goalId: report.goalId,
        goalReportId: report.id,
        completion: report.completion,
        satisfied,
        failed: report.failed,
        constraintViolations: report.constraintViolations,
        gapAnalysis: report.gapAnalysis,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishReviewRequested(
    taskId: string,
    requestType: "design_goal_approval" | "pr_review_feedback" | "release_approval",
    phase: WorkflowPhaseRecord,
    artifacts: WorkflowArtifact[],
    reason: string
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType: "review.requested",
      message: "Human review requested",
      data: {
        schemaVersion: 1,
        requestType,
        workflowPhase: phase.phase,
        artifactPaths: artifacts.map((artifact) => artifact.path),
        reason,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishReviewDecision(
    taskId: string,
    eventType: "review.approved" | "review.changes_requested",
    phase: WorkflowPhaseRecord,
    reason: string
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType,
      message: eventType === "review.approved" ? "Human review approved" : "Human review requested changes",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        reason,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishRevisionCreated(
    taskId: string,
    revision: PRRevisionRecord,
    phase: WorkflowPhaseRecord
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType: "revision.created",
      message: "PR revision created",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        revisionId: revision.id,
        pullRequestId: revision.pullRequestId,
        artifactPath: revision.artifactPath,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishPullRequestFeedbackSynced(
    taskId: string,
    pullRequest: PullRequestRecord,
    feedbackCount: number,
    phase: WorkflowPhaseRecord
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType: "pr.feedback_synced",
      message: "Pull request feedback synced",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        pullRequestId: pullRequest.id,
        pullRequestUrl: pullRequest.url,
        feedbackCount,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishReleaseReviewRequested(
    taskId: string,
    pullRequest: PullRequestRecord,
    phase: WorkflowPhaseRecord,
    reason: string
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType: "release.review_requested",
      message: "Release review requested",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        pullRequestId: pullRequest.id,
        pullRequestUrl: pullRequest.url,
        reason,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishRiskReported(taskId: string, report: RiskReport): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const current = await this.deps.workflowPhases.findCurrentByTaskId(taskId);
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType: "risk.reported",
      message: "Risk report recorded",
      data: {
        schemaVersion: 1,
        workflowPhase: current?.phase,
        riskReportId: report.id,
        artifactPath: report.artifactPath,
        summary: {
          high: report.high.length,
          medium: report.medium.length,
          low: report.low.length
        },
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishPullRequestChanged(
    task: { id: string; traceId: string },
    pullRequest: PullRequestRecord,
    eventType: "pr.created" | "pr.updated"
  ): Promise<void> {
    const current = await this.deps.workflowPhases.findCurrentByTaskId(task.id);
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId: task.id,
      eventType,
      message: eventType === "pr.created" ? "Pull request created" : "Pull request updated",
      data: {
        schemaVersion: 1,
        workflowPhase: current?.phase,
        pullRequestId: pullRequest.id,
        pullRequestUrl: pullRequest.url,
        provider: pullRequest.provider,
        goalCompletion: pullRequest.goalCompletion,
        riskSummary: pullRequest.riskSummary,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId: task.id
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishRevisionVerified(
    taskId: string,
    revision: PRRevisionRecord,
    pullRequest: PullRequestRecord,
    phase: WorkflowPhaseRecord
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType: "revision.verified",
      message: "PR revision verified",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        revisionId: revision.id,
        pullRequestId: pullRequest.id,
        pullRequestUrl: pullRequest.url,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async publishReleaseReviewed(
    taskId: string,
    releaseReview: ReleaseReviewRecord,
    phase: WorkflowPhaseRecord
  ): Promise<void> {
    const task = await this.deps.tasks.getById(taskId);
    if (!task) {
      return;
    }
    const eventId = this.config.createId();
    await this.deps.events.publish({
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId: task.traceId,
      taskId,
      eventType: releaseReview.decision === "approved" ? "release.approved" : `release.${releaseReview.decision}`,
      message: "Release review recorded",
      data: {
        schemaVersion: 1,
        workflowPhase: phase.phase,
        releaseReviewId: releaseReview.id,
        pullRequestId: releaseReview.pullRequestId,
        decision: releaseReview.decision,
        reason: releaseReview.reason,
        correlation: {
          correlationId: this.config.createId(),
          eventId,
          traceId: task.traceId,
          taskId
        }
      },
      createdAt: this.config.now()
    });
  }

  private async createOrReuseHumanReview(taskId: string, requestType: string, reason: string): Promise<HumanReview> {
    const existing = await this.deps.humanReviews.getLatestByTask(taskId);
    if (existing?.requestType === requestType && existing.status === "pending") {
      return existing;
    }
    const now = this.config.now();
    const review: HumanReview = {
      id: this.config.createId(),
      taskId,
      executionId: null,
      requestType,
      reason,
      externalThreadRef: null,
      responseSummary: null,
      status: "pending",
      createdAt: now,
      updatedAt: now
    };
    await this.deps.humanReviews.create(review);
    return review;
  }
}

function requireArtifactTypes(artifacts: WorkflowArtifact[], requiredTypes: WorkflowArtifactType[]): void {
  const types = new Set(artifacts.map((artifact) => artifact.type));
  const missing = requiredTypes.filter((type) => !types.has(type));
  if (missing.length > 0) {
    throw new Error(`Missing required workflow artifacts: ${missing.join(", ")}`);
  }
}

function defaultArtifactPath(taskId: string, type: WorkflowArtifactType): string {
  return `docs/titing/${taskId}/${defaultArtifactFilename(type)}`;
}

function defaultArtifactFilename(type: WorkflowArtifactType): string {
  switch (type) {
    case "design":
      return "design.md";
    case "goal":
      return "goal.yaml";
    case "goal_report":
      return "goal_report.json";
    case "risk_report":
      return "risk_report.md";
    case "pr_description":
      return "pr.md";
    case "revision":
      return "revisions/pr_revision.md";
    case "revision_report":
      return "revisions/revision_report.json";
    case "release_note":
      return "release_note.md";
    case "code":
      return "code";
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

function assertCompleteGoalReport(report: GoalReport, label: string): void {
  if (report.completion < 100 || report.failed.length > 0 || report.constraintViolations.length > 0) {
    throw new Error(`${label} must pass before PR revision completion`);
  }
}

function latestArtifactByType(artifacts: WorkflowArtifact[], type: WorkflowArtifactType): WorkflowArtifact | null {
  return artifacts
    .filter((artifact) => artifact.type === type)
    .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())[0] ?? null;
}

function groupArtifactsByType(artifacts: WorkflowArtifact[]): Partial<Record<WorkflowArtifactType, WorkflowArtifact[]>> {
  return artifacts.reduce<Partial<Record<WorkflowArtifactType, WorkflowArtifact[]>>>((result, artifact) => {
    result[artifact.type] = [...(result[artifact.type] ?? []), artifact];
    return result;
  }, {});
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readRiskSummary(value: unknown): PullRequestRecord["riskSummary"] {
  const summary = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    high: readNumber(summary.high, 0),
    medium: readNumber(summary.medium, 0),
    low: readNumber(summary.low, 0)
  };
}

function readTargetBranch(metadata: Record<string, unknown>): string {
  const titing = metadata.titing && typeof metadata.titing === "object"
    ? metadata.titing as Record<string, unknown>
    : {};
  const pullRequest = titing.pullRequest && typeof titing.pullRequest === "object"
    ? titing.pullRequest as Record<string, unknown>
    : {};
  return typeof pullRequest.targetBranch === "string" && pullRequest.targetBranch.trim()
    ? pullRequest.targetBranch.trim()
    : "main";
}

function renderPullRequestBody(input: {
  taskTitle: string;
  goalCompletion: number;
  riskSummary: PullRequestRecord["riskSummary"];
  artifacts: WorkflowArtifact[];
}): string {
  const artifactLines = input.artifacts
    .map((artifact) => `- ${artifact.type}: ${artifact.path}${formatArtifactSummary(artifact)}`)
    .sort();
  return [
    `# ${input.taskTitle}`,
    "",
    `Goal completion: ${input.goalCompletion}%`,
    `Risk summary: high=${input.riskSummary.high}, medium=${input.riskSummary.medium}, low=${input.riskSummary.low}`,
    "",
    "## Artifacts",
    ...artifactLines
  ].join("\n");
}

function formatArtifactSummary(artifact: WorkflowArtifact): string {
  const goalReportId = artifact.metadata.goalReportId;
  const riskReportId = artifact.metadata.riskReportId;
  if (typeof goalReportId === "string") {
    return ` (${goalReportId})`;
  }
  if (typeof riskReportId === "string") {
    return ` (${riskReportId})`;
  }
  return "";
}
