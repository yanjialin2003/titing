import {
  AgentRecord,
  AgentRepository,
  EvalResult,
  EvalResultRepository,
  EventSink,
  ExecutionLogRecord,
  ExecutionLogRepository,
  ExecutionPlugin,
  ExecutionRecord,
  ExecutionRepository,
  ExecutionResult,
  GoalReport,
  HumanReview,
  HumanReply,
  NeedsHumanPayload,
  ObservabilityGovernancePlugin,
  PluginConfigRepository,
  PreparedWorkspace,
  PRRevisionRecord,
  PullRequestPlatformPlugin,
  PullRequestRecord,
  ReleaseReviewRecord,
  QualityPlugin,
  RepairGoal,
  RepairGoalRepository,
  RuntimePlugin,
  TaskRepository,
  TaskStatus,
  TaskTransition,
  TaskTransitionRepository,
  TitingTask,
  WorkflowArtifact,
  WorkflowPhaseRecord
} from "@titing/plugin-api";
import { buildGoalReport, buildGoalReportFromEvaluation } from "./goal-verifier";
import { parseGoalYaml } from "./goal-definition";
import { buildRiskReport } from "./risk-report";
import { PluginRuntime } from "./plugin-runtime";
import { TitingServices } from "./services";
import { assertValidWorkflowPhaseTransition } from "./sdlc-state-machine";

describe("TitingServices", () => {
  it("allows the bounded PR revision loop", () => {
    expect(() => assertValidWorkflowPhaseTransition("WaitingPRReview", "PRRevision")).not.toThrow();
    expect(() => assertValidWorkflowPhaseTransition("PRRevision", "GoalVerificationAfterRevision")).not.toThrow();
    expect(() => assertValidWorkflowPhaseTransition("GoalVerificationAfterRevision", "UpdatePullRequest")).not.toThrow();
    expect(() => assertValidWorkflowPhaseTransition("UpdatePullRequest", "WaitingPRReview")).not.toThrow();
    expect(() => assertValidWorkflowPhaseTransition("PRRevision", "GoalDefinition")).toThrow("Illegal workflow phase transition");
  });

  it("builds goal reports from criteria, constraints, and deliverables", () => {
    const report = buildGoalReport({
      id: "report-1",
      now: new Date("2026-05-30T00:00:00.000Z"),
      goal: {
        id: "goal-1",
        taskId: "task-1",
        title: "Fix order query",
        objective: "Orders can be queried reliably",
        acceptanceCriteria: [
          { id: "ac-1", description: "Returns order", verification: "unit_test" },
          { id: "ac-2", description: "Keeps contract", verification: "contract_check" }
        ],
        constraints: ["Do not modify public API"],
        nonGoals: ["Do not optimize performance"],
        deliverables: ["code", "goal_report"],
        successDefinition: [],
        artifactPath: "docs/titing/task-1/goal.yaml",
        createdAt: new Date("2026-05-30T00:00:00.000Z"),
        updatedAt: new Date("2026-05-30T00:00:00.000Z")
      },
      artifacts: [{ id: "artifact-code", taskId: "task-1", repo: "repo-a", branch: "feature/task-1", type: "code", path: "src/order/query.ts", schemaVersion: 1, metadata: {}, createdAt: new Date("2026-05-30T00:00:00.000Z"), updatedAt: new Date("2026-05-30T00:00:00.000Z") }],
      passedCriteria: ["ac-1"],
      constraintViolations: []
    });

    expect(report.completion).toBe(60);
    expect(report.failed).toEqual(["ac-2"]);
    expect(report.deliverables).toEqual({ code: "present", goal_report: "missing" });
    expect(report.gapAnalysis?.nextActions).toContain("Satisfy acceptance criterion ac-2");
    expect(report.gapAnalysis?.nextActions).toContain("Generate deliverable goal_report");
  });

  it("builds goal reports from quality evidence goal criteria", () => {
    const report = buildGoalReportFromEvaluation({
      id: "report-from-quality",
      now: new Date("2026-05-30T00:00:00.000Z"),
      goal: {
        id: "goal-quality",
        taskId: "task-quality",
        title: "Quality-backed goal",
        objective: "Verify evidence",
        acceptanceCriteria: [
          { id: "ac_unit", description: "Unit behavior passes", verification: "unit_test" },
          { id: "ac_manual", description: "Reviewer confirms UX", verification: "manual_review" },
          { id: "ac_contract", description: "Contract remains stable", verification: "contract_check" }
        ],
        constraints: ["Do not change public API"],
        nonGoals: [],
        deliverables: ["code", "goal_report"],
        successDefinition: [],
        artifactPath: "docs/titing/task-quality/goal.yaml",
        createdAt: new Date("2026-05-30T00:00:00.000Z"),
        updatedAt: new Date("2026-05-30T00:00:00.000Z")
      },
      artifacts: [
        { id: "code-artifact", taskId: "task-quality", repo: "repo", branch: "main", type: "code", path: "src/index.ts", schemaVersion: 1, metadata: {}, createdAt: new Date("2026-05-30T00:00:00.000Z"), updatedAt: new Date("2026-05-30T00:00:00.000Z") },
        { id: "report-artifact", taskId: "task-quality", repo: "repo", branch: "main", type: "goal_report", path: "docs/titing/task-quality/goal_report.json", schemaVersion: 1, metadata: {}, createdAt: new Date("2026-05-30T00:00:00.000Z"), updatedAt: new Date("2026-05-30T00:00:00.000Z") }
      ],
      evaluation: {
        score: 70,
        riskLevel: "medium",
        checks: [],
        acceptanceStatus: "failed",
        failureClass: "contract",
        evidence: {
          goalCriteria: [
            { criterionId: "ac_unit", status: "passed", source: "quality", detail: "unit test passed" },
            { criterionId: "ac_manual", status: "needs_human", source: "manual_review", detail: "awaiting reviewer" },
            { criterionId: "ac_contract", status: "failed", source: "quality", detail: "contract check failed" }
          ],
          constraintViolations: ["Public API changed"]
        }
      }
    });

    expect(report.passed).toEqual(["ac_unit"]);
    expect(report.failed).toEqual(["ac_manual", "ac_contract"]);
    expect(report.constraintViolations).toEqual(["Public API changed"]);
    expect(report.gapAnalysis?.nextActions).toEqual(expect.arrayContaining([
      "Satisfy acceptance criterion ac_manual",
      "Satisfy acceptance criterion ac_contract",
      "Resolve constraint violation: Public API changed"
    ]));
  });

  it("builds deterministic risk reports from diff, quality, governance, and test gaps", () => {
    const { report, markdown } = buildRiskReport({
      id: "risk-1",
      taskId: "task-risk",
      now: new Date("2026-05-30T00:00:00.000Z"),
      diff: { filesChanged: 12, insertions: 90, deletions: 45 },
      qualityRiskLevel: "medium",
      qualityChecks: [
        { name: "unit", passed: true, detail: "ok" },
        { name: "contract", passed: false, detail: "response field changed" }
      ],
      governanceFindings: ["secret scan requires review", "diff exceeded policy"],
      riskSuggestions: [
        { level: "low", source: "intelligence", description: "Consider docs update", affectedPaths: ["README.md"] },
        { level: "high", source: "governance", description: "Deployment policy blocked", affectedPaths: ["deploy.yml"] }
      ],
      testGaps: ["No integration test for checkout"]
    });

    expect(report).toEqual({
      id: "risk-1",
      taskId: "task-risk",
      high: [
        "governance: Deployment policy blocked (deploy.yml)",
        "governance: diff exceeded policy",
        "governance: secret scan requires review"
      ],
      medium: [
        "diff: 12 files changed, 90 insertions, 45 deletions",
        "quality: contract failed - response field changed",
        "quality: evaluation risk is medium",
        "test_gap: No integration test for checkout"
      ],
      low: ["intelligence: Consider docs update (README.md)"],
      artifactPath: "docs/titing/task-risk/risk_report.md",
      createdAt: new Date("2026-05-30T00:00:00.000Z")
    });
    expect(markdown).toContain("## High");
    expect(markdown.indexOf("governance: Deployment policy blocked")).toBeLessThan(markdown.indexOf("## Medium"));
    expect(markdown).toContain("- quality: contract failed - response field changed");
  });

  it("clamps goal report completion to zero when constraint violations exceed tracked checks", () => {
    const report = buildGoalReport({
      id: "report-1",
      now: new Date("2026-05-30T00:00:00.000Z"),
      goal: {
        id: "goal-1",
        taskId: "task-1",
        title: "Keep scope tight",
        objective: "Avoid unsafe expansion",
        acceptanceCriteria: [],
        constraints: ["Do not expand scope"],
        nonGoals: [],
        deliverables: [],
        successDefinition: [],
        artifactPath: "docs/titing/task-1/goal.yaml",
        createdAt: new Date("2026-05-30T00:00:00.000Z"),
        updatedAt: new Date("2026-05-30T00:00:00.000Z")
      },
      artifacts: [],
      passedCriteria: [],
      constraintViolations: ["Expanded scope", "Opened unrelated refactor"]
    });

    expect(report.completion).toBe(0);
  });

  it("parses goal.yaml into a GoalDefinition", () => {
    const goal = parseGoalYaml(`
goal:
  schema_version: 1
  id: task_001
  title: Fix order query
  objective: Orders can be queried reliably
  acceptance_criteria:
    - id: ac_001
      description: Order query returns successfully
      verification: unit_test
    - id: ac_002
      description: Response fields remain compatible
      verification: contract_check
  constraints:
    - Do not modify public API
  non_goals:
    - Do not optimize query performance
  deliverables:
    - code
    - goal_report
  success_definition:
    - All acceptance criteria pass
`, "docs/titing/task_001/goal.yaml", new Date("2026-05-30T00:00:00.000Z"));

    expect(goal).toEqual(expect.objectContaining({
      id: "task_001",
      taskId: "task_001",
      title: "Fix order query",
      objective: "Orders can be queried reliably",
      artifactPath: "docs/titing/task_001/goal.yaml",
      acceptanceCriteria: [
        { id: "ac_001", description: "Order query returns successfully", verification: "unit_test" },
        { id: "ac_002", description: "Response fields remain compatible", verification: "contract_check" }
      ],
      constraints: ["Do not modify public API"],
      nonGoals: ["Do not optimize query performance"],
      deliverables: ["code", "goal_report"],
      successDefinition: ["All acceptance criteria pass"]
    }));
  });

  it("rejects goal.yaml with missing acceptance criteria", () => {
    expect(() => parseGoalYaml(`
goal:
  schema_version: 1
  id: task_001
  title: Missing criteria
  objective: Demonstrate validation
  deliverables:
    - code
`, "docs/titing/task_001/goal.yaml")).toThrow("goal.acceptance_criteria must contain at least one criterion");
  });

  it("rejects goal.yaml with duplicate criterion ids", () => {
    expect(() => parseGoalYaml(`
goal:
  schema_version: 1
  id: task_001
  title: Duplicate criteria
  objective: Demonstrate validation
  acceptance_criteria:
    - id: ac_001
      description: First
      verification: unit_test
    - id: ac_001
      description: Second
      verification: contract_check
  deliverables:
    - code
`, "docs/titing/task_001/goal.yaml")).toThrow("goal.acceptance_criteria contains duplicate id ac_001");
  });

  it("rejects goal.yaml with invalid verification values", () => {
    expect(() => parseGoalYaml(`
goal:
  schema_version: 1
  id: task_001
  title: Invalid verification
  objective: Demonstrate validation
  acceptance_criteria:
    - id: ac_001
      description: First
      verification: smoke_test
  deliverables:
    - code
`, "docs/titing/task_001/goal.yaml")).toThrow("Invalid verification for acceptance criterion ac_001");
  });

  it("rejects goal.yaml with missing deliverables", () => {
    expect(() => parseGoalYaml(`
goal:
  schema_version: 1
  id: task_001
  title: Missing deliverables
  objective: Demonstrate validation
  acceptance_criteria:
    - id: ac_001
      description: First
      verification: unit_test
`, "docs/titing/task_001/goal.yaml")).toThrow("goal.deliverables must contain at least one deliverable");
  });

  it("starts PR revisions from the planned Task 5 API body", async () => {
    const harness = createHarness({
      tasks: [],
      executions: [],
      workflowPhases: [createWorkflowPhase({ taskId: "task-1", phase: "WaitingPRReview" })],
      pullRequests: [createPullRequest({ id: "pr-1", taskId: "task-1" })]
    });

    const revision = await harness.services.sdlc.startPrRevision("task-1", {
      pullRequestId: "pr-1",
      feedback: ["Add empty-order coverage"],
      requiredChanges: [{ type: "test", instruction: "Add empty-order coverage" }]
    });

    expect(revision.status).toBe("pending");
    expect(revision.source).toBe("task_board_comment");
    expect(revision.pullRequestId).toBe("pr-1");
    expect(revision.constraints).toEqual(expect.arrayContaining([
      "Do not modify original goal.yaml",
      "Do not expand task scope",
      "Do not open a new PR",
      "Only address reviewer feedback"
    ]));
  });

  it("rejects PR revisions when the requested pull request does not match the task", async () => {
    const harness = createHarness({
      tasks: [],
      executions: [],
      workflowPhases: [createWorkflowPhase({ taskId: "task-1", phase: "WaitingPRReview" })],
      pullRequests: [createPullRequest({ id: "pr-1", taskId: "task-1" })]
    });

    await expect(harness.services.sdlc.startPrRevision("task-1", {
      pullRequestId: "pr-2",
      feedback: ["Wrong PR"],
      requiredChanges: []
    })).rejects.toThrow("Pull request pr-2 for task task-1 not found");
  });

  it("generates a feature branch for manual tasks when branch is omitted", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });
    const now = new Date("2026-05-11T01:02:03.000Z");
    harness.setNow(now);

    const task = await harness.services.createTask({
      title: "Fix build",
      instruction: "Run build and fix errors",
      repo: "https://example.com/repo.git"
    });

    expect(task.branch).toBe(`feature/${formatTestBranchTimestamp(now)}-id-1`);
    expect(task.metadata).toEqual(expect.objectContaining({
      titing: expect.objectContaining({
        branch: expect.objectContaining({
          autoGenerated: true
        })
      })
    }));
    expect(harness.tasks.get(task.id)?.branch).toBe(task.branch);
  });

  it("initializes the SDLC workflow phase when creating a manual task", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });

    const task = await harness.services.createTask({
      title: "Design the checkout fix",
      instruction: "Prepare design and goal artifacts",
      repo: "https://example.com/repo.git"
    });

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({
        taskId: task.id,
        phase: "RequirementUnderstanding",
        status: "active",
        reason: "Task created"
      })
    }));
  });

  it("publishes a workflow phase event when creating a manual task", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });

    const task = await harness.services.createTask({
      title: "Prepare checkout SDLC",
      instruction: "Generate the first SDLC artifacts",
      repo: "https://example.com/repo.git"
    });

    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        traceId: task.traceId,
        eventType: "workflow.phase_changed",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowPhase: "RequirementUnderstanding",
          phaseStatus: "active"
        })
      })
    ]));
  });

  it("publishes a workflow phase event when approving design and goal", async () => {
    const task = createTask({ id: "task-design-review", status: "needs_human" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "WaitingDesignApproval",
        status: "waiting"
      })]
    });

    await harness.services.sdlc.recordArtifact(task.id, { type: "design" });
    await harness.services.sdlc.recordArtifact(task.id, { type: "goal" });
    await harness.services.sdlc.approveDesignGoal(task.id);

    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        traceId: task.traceId,
        eventType: "workflow.phase_changed",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowPhase: "GoalExecution",
          previousWorkflowPhase: "WaitingDesignApproval",
          phaseStatus: "active"
        })
      })
    ]));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        traceId: task.traceId,
        eventType: "review.approved",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowPhase: "GoalExecution"
        })
      })
    ]));
  });

  it("records SDLC artifacts with task-scoped default paths and emits artifact events", async () => {
    const task = createTask({ id: "task-artifacts", status: "created" });
    const harness = createHarness({
      tasks: [task],
      executions: []
    });

    const design = await harness.services.sdlc.recordArtifact(task.id, { type: "design" });
    const goal = await harness.services.sdlc.recordArtifact(task.id, { type: "goal" });
    const report = await harness.services.sdlc.recordArtifact(task.id, {
      type: "goal_report",
      metadata: { completion: 100 }
    });

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      artifacts: expect.arrayContaining([
        expect.objectContaining({ id: design.id, type: "design", path: `docs/titing/${task.id}/design.md` }),
        expect.objectContaining({ id: goal.id, type: "goal", path: `docs/titing/${task.id}/goal.yaml` }),
        expect.objectContaining({ id: report.id, type: "goal_report", path: `docs/titing/${task.id}/goal_report.json` })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        traceId: task.traceId,
        eventType: "workflow.artifact_created",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowArtifactType: "goal_report",
          artifactPath: `docs/titing/${task.id}/goal_report.json`
        })
      })
    ]));
  });

  it("records goal reports as artifacts and advances workflow phase from verification", async () => {
    const task = createTask({ id: "task-goal-report", status: "evaluating" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalVerification"
      })]
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.sdlc.recordGoalReport(task.id, {
      id: "goal-report-1",
      taskId: task.id,
      goalId: task.id,
      completion: 100,
      passed: ["ac_001"],
      failed: [],
      constraintViolations: [],
      deliverables: { code: "present", goal_report: "present" },
      gapAnalysis: null,
      createdAt: new Date("2026-05-30T00:00:00.000Z")
    });

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({ phase: "CreatePullRequest" }),
      artifacts: expect.arrayContaining([
        expect.objectContaining({
          type: "goal_report",
          path: `docs/titing/${task.id}/goal_report.json`,
          metadata: expect.objectContaining({ goalReportId: "goal-report-1", completion: 100 })
        })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "goal.verified",
        data: expect.objectContaining({
          schemaVersion: 1,
          goalId: task.id,
          completion: 100,
          satisfied: true
        })
      })
    ]));
  });

  it("generates a goal report from quality evidence during goal verification", async () => {
    const task = createTask({ id: "task-quality-goal", status: "queued" });
    const now = new Date("2026-05-11T00:00:00.000Z");
    const harness = createHarness({
      tasks: [task],
      executions: [createExecutionResult({ sessionId: "codex:s1" })],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalVerification"
      })],
      workflowArtifacts: [
        {
          id: "goal-artifact",
          taskId: task.id,
          repo: task.repo,
          branch: task.branch,
          type: "goal",
          path: `docs/titing/${task.id}/goal.yaml`,
          schemaVersion: 1,
          metadata: {
            goalDefinition: {
              id: task.id,
              taskId: task.id,
              title: "Quality goal",
              objective: "Quality evidence satisfies the goal",
              acceptanceCriteria: [
                { id: "ac_unit", description: "Unit behavior passes", verification: "unit_test" }
              ],
              constraints: [],
              nonGoals: [],
              deliverables: ["code", "goal_report"],
              successDefinition: [],
              artifactPath: `docs/titing/${task.id}/goal.yaml`,
              createdAt: now,
              updatedAt: now
            }
          },
          createdAt: now,
          updatedAt: now
        },
        {
          id: "code-artifact",
          taskId: task.id,
          repo: task.repo,
          branch: task.branch,
          type: "code",
          path: "src/index.ts",
          schemaVersion: 1,
          metadata: {},
          createdAt: now,
          updatedAt: now
        }
      ],
      qualityResults: [{
        passed: true,
        score: 100,
        riskLevel: "low",
        checks: [{ name: "unit", passed: true, detail: "ok" }],
        report: {
          evidence: {
            goalCriteria: [
              { criterionId: "ac_unit", status: "passed", source: "quality", detail: "unit passed" }
            ]
          }
        }
      }]
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.runSchedulerTick();

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({ phase: "CreatePullRequest" }),
      artifacts: expect.arrayContaining([
        expect.objectContaining({
          type: "goal_report",
          path: `docs/titing/${task.id}/goal_report.json`,
          metadata: expect.objectContaining({ completion: 100 })
        })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "goal.verified",
        data: expect.objectContaining({
          completion: 100,
          satisfied: true
        })
      })
    ]));
  });

  it("registers a risk report artifact during goal verification", async () => {
    const task = createTask({ id: "task-risk-report", status: "queued" });
    const now = new Date("2026-05-11T00:00:00.000Z");
    const harness = createHarness({
      tasks: [task],
      executions: [createExecutionResult({ sessionId: "codex:s1" })],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalVerification"
      })],
      workflowArtifacts: [
        {
          id: "goal-artifact",
          taskId: task.id,
          repo: task.repo,
          branch: task.branch,
          type: "goal",
          path: `docs/titing/${task.id}/goal.yaml`,
          schemaVersion: 1,
          metadata: {
            goalDefinition: {
              id: task.id,
              taskId: task.id,
              title: "Risk goal",
              objective: "Generate risk evidence",
              acceptanceCriteria: [
                { id: "ac_unit", description: "Unit behavior passes", verification: "unit_test" }
              ],
              constraints: [],
              nonGoals: [],
              deliverables: ["code", "goal_report"],
              successDefinition: [],
              artifactPath: `docs/titing/${task.id}/goal.yaml`,
              createdAt: now,
              updatedAt: now
            }
          },
          createdAt: now,
          updatedAt: now
        },
        {
          id: "code-artifact",
          taskId: task.id,
          repo: task.repo,
          branch: task.branch,
          type: "code",
          path: "src/index.ts",
          schemaVersion: 1,
          metadata: {},
          createdAt: now,
          updatedAt: now
        }
      ],
      qualityResults: [{
        passed: true,
        score: 100,
        riskLevel: "medium",
        checks: [{ name: "contract", passed: false, detail: "response field changed" }],
        report: {
          diff: { filesChanged: 2, insertions: 10, deletions: 1 },
          evidence: {
            goalCriteria: [
              { criterionId: "ac_unit", status: "passed", source: "quality", detail: "unit passed" }
            ]
          },
          governance: [{
            findings: ["requires release owner approval"]
          }],
          testGaps: ["Missing smoke test"]
        }
      }]
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.runSchedulerTick();

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      artifacts: expect.arrayContaining([
        expect.objectContaining({
          type: "risk_report",
          path: `docs/titing/${task.id}/risk_report.md`,
          metadata: expect.objectContaining({
            riskReportId: expect.any(String),
            summary: { high: 0, medium: 5, low: 0 }
          })
        })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "risk.reported",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowPhase: "CreatePullRequest",
          summary: { high: 0, medium: 5, low: 0 }
        })
      })
    ]));
  });

  it("creates a pull request from completed goal and risk reports", async () => {
    const task = createTask({ id: "task-pr-create", status: "evaluating" });
    const now = new Date("2026-05-11T00:00:00.000Z");
    const pullRequestCalls: Array<{ title: string; body: string; sourceBranch: string; targetBranch: string }> = [];
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "CreatePullRequest"
      })],
      workflowArtifacts: [
        createWorkflowArtifact({ id: "goal-report-artifact", task, type: "goal_report", path: `docs/titing/${task.id}/goal_report.json`, metadata: { goalReportId: "goal-report-1", completion: 100, failed: [] } }),
        createWorkflowArtifact({ id: "risk-report-artifact", task, type: "risk_report", path: `docs/titing/${task.id}/risk_report.md`, metadata: { riskReportId: "risk-1", summary: { high: 1, medium: 2, low: 3 }, markdown: "# Risk" } })
      ],
      pullRequestPlatform: {
        id: "github-platform",
        kind: "platform",
        priority: 100,
        capabilities: ["pull-request"],
        health: async () => ({ healthy: true, message: "ok" }),
        createPullRequest: async (input) => {
          pullRequestCalls.push(input);
          return { url: "https://example.com/pull/1", provider: "github" };
        },
        updatePullRequest: async () => undefined,
        syncFeedback: async () => []
      }
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.sdlc.createOrUpdatePullRequest(task.id);

    expect(pullRequestCalls).toEqual([
      expect.objectContaining({
        title: task.title,
        sourceBranch: task.branch,
        targetBranch: "main",
        body: expect.stringContaining("Goal completion: 100%")
      })
    ]);
    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({ phase: "WaitingPRReview" }),
      pullRequest: expect.objectContaining({
        provider: "github",
        url: "https://example.com/pull/1",
        sourceBranch: task.branch,
        targetBranch: "main",
        status: "waiting_review",
        goalCompletion: 100,
        riskSummary: { high: 1, medium: 2, low: 3 }
      }),
      artifacts: expect.arrayContaining([
        expect.objectContaining({
          type: "pr_description",
          path: `docs/titing/${task.id}/pr.md`,
          metadata: expect.objectContaining({ pullRequestUrl: "https://example.com/pull/1" })
        })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: task.id, eventType: "pr.created" }),
      expect.objectContaining({
        taskId: task.id,
        eventType: "workflow.phase_changed",
        data: expect.objectContaining({ workflowPhase: "WaitingPRReview" })
      })
    ]));
    expect(now).toBeInstanceOf(Date);
  });

  it("completes PR revision verification with bounded artifacts and PR update", async () => {
    const task = createTask({ id: "task-pr-revision-complete", status: "evaluating" });
    const revision = createPrRevision({
      id: "revision-complete",
      taskId: task.id,
      pullRequestId: "pr-revision"
    });
    const updateCalls: Array<{ pullRequestUrl: string; body: string }> = [];
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalVerificationAfterRevision"
      })],
      workflowArtifacts: [
        createWorkflowArtifact({ id: "goal-artifact", task, type: "goal", path: `docs/titing/${task.id}/goal.yaml` }),
        createWorkflowArtifact({ id: "goal-report-artifact", task, type: "goal_report", path: `docs/titing/${task.id}/goal_report.json`, metadata: { goalReportId: "goal-report-1", completion: 100, failed: [] } }),
        createWorkflowArtifact({ id: "risk-report-artifact", task, type: "risk_report", path: `docs/titing/${task.id}/risk_report.md`, metadata: { riskReportId: "risk-1", summary: { high: 0, medium: 1, low: 0 }, markdown: "# Risk" } }),
        createWorkflowArtifact({ id: "pr-description-artifact", task, type: "pr_description", path: `docs/titing/${task.id}/pr.md`, metadata: { pullRequestUrl: "https://example.com/pr/revision" } })
      ],
      pullRequests: [createPullRequest({
        id: "pr-revision",
        taskId: task.id,
        url: "https://example.com/pr/revision",
        riskSummary: { high: 0, medium: 1, low: 0 }
      })],
      prRevisions: [revision],
      pullRequestPlatform: {
        id: "github-platform",
        kind: "platform",
        priority: 100,
        capabilities: ["pull-request"],
        health: async () => ({ healthy: true, message: "ok" }),
        createPullRequest: async () => ({ url: "https://example.com/unused", provider: "github" }),
        updatePullRequest: async (input) => {
          updateCalls.push(input);
        },
        syncFeedback: async () => []
      }
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.sdlc.completePrRevisionVerification(task.id, {
      revisionId: revision.id,
      pullRequestId: "pr-revision",
      originalGoalArtifactPath: `docs/titing/${task.id}/goal.yaml`,
      originalGoalReport: createGoalReport(task.id, "original-goal-report"),
      revisionGoalReport: createGoalReport(task.id, "revision-goal-report"),
      riskReport: {
        id: "risk-after-revision",
        taskId: task.id,
        high: [],
        medium: ["quality: updated tests"],
        low: [],
        artifactPath: `docs/titing/${task.id}/risk_report.md`,
        createdAt: new Date("2026-05-11T00:00:01.000Z")
      },
      riskMarkdown: "# Risk after revision"
    });

    expect(updateCalls).toEqual([
      expect.objectContaining({
        pullRequestUrl: "https://example.com/pr/revision",
        body: expect.stringContaining("revision-goal-report")
      })
    ]);
    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({ phase: "WaitingPRReview" }),
      revisions: [expect.objectContaining({ id: revision.id, status: "completed" })],
      artifacts: expect.arrayContaining([
        expect.objectContaining({
          type: "revision_report",
          path: `docs/titing/${task.id}/revisions/revision_report_${revision.id}.json`,
          metadata: expect.objectContaining({
            revisionId: revision.id,
            originalGoalReportId: "original-goal-report",
            revisionGoalReportId: "revision-goal-report"
          })
        }),
        expect.objectContaining({
          type: "goal_report",
          metadata: expect.objectContaining({ goalReportId: "revision-goal-report", completion: 100 })
        }),
        expect.objectContaining({
          type: "risk_report",
          metadata: expect.objectContaining({ riskReportId: "risk-after-revision" })
        }),
        expect.objectContaining({
          type: "pr_description",
          metadata: expect.objectContaining({ pullRequestUrl: "https://example.com/pr/revision" })
        })
      ])
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "revision.verified",
        data: expect.objectContaining({
          schemaVersion: 1,
          revisionId: revision.id,
          workflowPhase: "WaitingPRReview"
        })
      })
    ]));
  });

  it("blocks PR revision completion when the goal artifact path changed", async () => {
    const task = createTask({ id: "task-pr-revision-goal-changed", status: "evaluating" });
    const revision = createPrRevision({
      id: "revision-goal-changed",
      taskId: task.id,
      pullRequestId: "pr-goal-changed"
    });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalVerificationAfterRevision"
      })],
      workflowArtifacts: [
        createWorkflowArtifact({ id: "goal-artifact", task, type: "goal", path: `docs/titing/${task.id}/changed-goal.yaml` })
      ],
      pullRequests: [createPullRequest({ id: "pr-goal-changed", taskId: task.id })],
      prRevisions: [revision]
    });

    await expect(harness.services.sdlc.completePrRevisionVerification(task.id, {
      revisionId: revision.id,
      pullRequestId: "pr-goal-changed",
      originalGoalArtifactPath: `docs/titing/${task.id}/goal.yaml`,
      originalGoalReport: createGoalReport(task.id, "original-goal-report"),
      revisionGoalReport: createGoalReport(task.id, "revision-goal-report"),
      riskReport: {
        id: "risk-after-revision",
        taskId: task.id,
        high: [],
        medium: [],
        low: [],
        artifactPath: `docs/titing/${task.id}/risk_report.md`,
        createdAt: new Date("2026-05-11T00:00:01.000Z")
      },
      riskMarkdown: "# Risk"
    })).rejects.toThrow("PR revision cannot change original goal artifact path");
  });

  it("persists release review decisions and exposes the latest review in the SDLC view", async () => {
    const task = createTask({ id: "task-release-review", status: "needs_human" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "WaitingReleaseApproval",
        status: "waiting"
      })],
      pullRequests: [createPullRequest({ id: "pr-release", taskId: task.id })]
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.sdlc.approveRelease(task.id, "release owner approved");

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({ phase: "Done" }),
      releaseReview: expect.objectContaining({
        taskId: task.id,
        pullRequestId: "pr-release",
        decision: "approved",
        reason: "release owner approved"
      })
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "release.approved",
        data: expect.objectContaining({
          schemaVersion: 1,
          workflowPhase: "Done",
          decision: "approved"
        })
      })
    ]));
  });

  it("emits SDLC review, revision, release request, and PR feedback events", async () => {
    const designTask = createTask({ id: "task-event-design", status: "needs_human" });
    const approvalTask = createTask({ id: "task-event-approval", status: "needs_human" });
    const revisionTask = createTask({ id: "task-event-revision", status: "needs_human" });
    const prTask = createTask({ id: "task-event-pr", status: "needs_human" });
    const feedbackCalls: string[] = [];
    const designHarness = createHarness({
      tasks: [designTask],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: designTask.id,
        phase: "WaitingDesignApproval",
        status: "waiting"
      })]
    });
    const approvalHarness = createHarness({
      tasks: [approvalTask],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: approvalTask.id,
        phase: "WaitingDesignApproval",
        status: "waiting"
      })],
      workflowArtifacts: [
        createWorkflowArtifact({ id: "design-artifact", task: approvalTask, type: "design", path: `docs/titing/${approvalTask.id}/design.md` }),
        createWorkflowArtifact({ id: "goal-artifact", task: approvalTask, type: "goal", path: `docs/titing/${approvalTask.id}/goal.yaml` })
      ]
    });
    const revisionHarness = createHarness({
      tasks: [revisionTask],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: revisionTask.id,
        phase: "WaitingPRReview",
        status: "waiting"
      })],
      pullRequests: [createPullRequest({ id: "pr-revision-events", taskId: revisionTask.id, url: "https://example.com/pr/revision-events" })]
    });
    const prHarness = createHarness({
      tasks: [prTask],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: prTask.id,
        phase: "WaitingPRReview",
        status: "waiting"
      })],
      pullRequests: [createPullRequest({ id: "pr-events", taskId: prTask.id, url: "https://example.com/pr/events" })],
      pullRequestPlatform: {
        id: "github-platform",
        kind: "platform",
        priority: 100,
        capabilities: ["pull-request"],
        health: async () => ({ healthy: true, message: "ok" }),
        createPullRequest: async () => ({ url: "https://example.com/unused", provider: "github" }),
        updatePullRequest: async () => undefined,
        syncFeedback: async (pullRequestUrl) => {
          feedbackCalls.push(pullRequestUrl);
          return [{ id: "fb-1", source: "reviewer_comment", body: "Please add coverage", required: true, createdAt: new Date("2026-05-11T00:00:00.000Z") }];
        }
      }
    });

    await designHarness.services.sdlc.requestDesignRevision(designTask.id, "needs changes");
    await approvalHarness.services.sdlc.approveDesignGoal(approvalTask.id);
    await revisionHarness.services.sdlc.startPrRevision(revisionTask.id, { pullRequestId: "pr-revision-events" });
    await prHarness.services.sdlc.syncPullRequestFeedback(prTask.id);
    await prHarness.services.sdlc.requestReleaseReview(prTask.id);

    expect(feedbackCalls).toEqual(["https://example.com/pr/events"]);
    expect([...designHarness.events, ...approvalHarness.events, ...revisionHarness.events, ...prHarness.events]).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: designTask.id, eventType: "review.changes_requested", data: expect.objectContaining({ schemaVersion: 1, workflowPhase: "DesignRevision" }) }),
      expect.objectContaining({ taskId: approvalTask.id, eventType: "review.approved", data: expect.objectContaining({ schemaVersion: 1, workflowPhase: "GoalExecution" }) }),
      expect.objectContaining({ taskId: revisionTask.id, eventType: "revision.created", data: expect.objectContaining({ schemaVersion: 1, workflowPhase: "PRRevision", pullRequestId: "pr-revision-events" }) }),
      expect.objectContaining({ taskId: prTask.id, eventType: "pr.feedback_synced", data: expect.objectContaining({ schemaVersion: 1, workflowPhase: "WaitingPRReview", feedbackCount: 1 }) }),
      expect.objectContaining({ taskId: prTask.id, eventType: "release.review_requested", data: expect.objectContaining({ schemaVersion: 1, workflowPhase: "WaitingReleaseApproval" }) })
    ]));
  });

  it("requests design and goal approval when both artifacts are present", async () => {
    const task = createTask({ id: "task-design-gate", status: "running" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalDefinition"
      })]
    });
    harness.setNow(new Date("2026-05-11T00:00:01.000Z"));

    await harness.services.sdlc.recordArtifact(task.id, { type: "design" });
    await harness.services.sdlc.recordArtifact(task.id, { type: "goal" });

    await harness.services.sdlc.requestDesignGoalApproval(task.id);

    await expect(harness.services.sdlc.getTaskSdlcView(task.id)).resolves.toEqual(expect.objectContaining({
      currentPhase: expect.objectContaining({
        phase: "WaitingDesignApproval",
        status: "waiting"
      })
    }));
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task.id,
        eventType: "review.requested",
        data: expect.objectContaining({
          schemaVersion: 1,
          requestType: "design_goal_approval",
          workflowPhase: "WaitingDesignApproval"
        })
      })
    ]));
    expect(harness.humanReviews.get(task.id)).toEqual(expect.objectContaining({
      taskId: task.id,
      requestType: "design_goal_approval",
      reason: "Design and goal ready for approval",
      status: "pending"
    }));
  });

  it("rejects design approval when required artifacts are missing", async () => {
    const task = createTask({ id: "task-missing-design", status: "needs_human" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "WaitingDesignApproval",
        status: "waiting"
      })]
    });

    await harness.services.sdlc.recordArtifact(task.id, { type: "goal" });

    await expect(harness.services.sdlc.approveDesignGoal(task.id)).rejects.toThrow(
      "Missing required workflow artifacts: design"
    );
  });

  it("rejects design approval outside the waiting approval phase", async () => {
    const task = createTask({ id: "task-not-waiting-design", status: "running" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      workflowPhases: [createWorkflowPhase({
        taskId: task.id,
        phase: "GoalDefinition"
      })]
    });

    await harness.services.sdlc.recordArtifact(task.id, { type: "design" });
    await harness.services.sdlc.recordArtifact(task.id, { type: "goal" });

    await expect(harness.services.sdlc.approveDesignGoal(task.id)).rejects.toThrow(
      "Design and goal approval requires WaitingDesignApproval phase"
    );
  });

  it("preserves an explicit branch after trimming surrounding whitespace", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });

    const task = await harness.services.createTask({
      title: "Release prep",
      instruction: "Prepare release branch",
      repo: "https://example.com/repo.git",
      branch: "  release/1.2  "
    });

    expect(task.branch).toBe("release/1.2");
    expect(task.metadata).toEqual(expect.objectContaining({
      titing: expect.objectContaining({
        branch: expect.objectContaining({
          autoGenerated: false
        })
      })
    }));
  });

  it("generates a feature branch when a pulled task omits branch", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });
    const now = new Date("2026-05-11T01:02:03.000Z");
    harness.setNow(now);

    const ingested = await harness.services.ingestTaskFromIntegration({
      ...createTask({ id: "meegle-source", status: "created" }),
      source: "meegle",
      externalId: "EXT-1",
      branch: "",
      metadata: {}
    }, "meegle");

    expect(ingested).toEqual(expect.objectContaining({
      branch: `feature/${formatTestBranchTimestamp(now)}-id-1`,
      status: "queued"
    }));
    expect(ingested?.metadata).toEqual(expect.objectContaining({
      titing: expect.objectContaining({
        branch: expect.objectContaining({
          autoGenerated: true
        })
      })
    }));
  });

  it("runs execute before evaluating and records task transitions into execution logs", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-1", status: "queued" })],
      executions: [createExecutionResult({ sessionId: "codex:s1" })]
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual(["execute"]);
    expect(harness.qualityPlugin.calls).toEqual(["evaluate"]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual(["queued->running", "running->evaluating", "evaluating->done"]);
    expect(harness.logs.filter((item) => item.eventType === "task.transition").map((item) => item.data.to)).toEqual([
      "running",
      "evaluating",
      "done"
    ]);
  });

  it("fails from the latest task state when execution throws during repair", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-2", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, stderr: "boom", summary: "failed", sessionId: "codex:s1", errorCategory: "command_failed" }),
        new Error("second attempt crashed")
      ],
      qualityResults: [
        {
          passed: false,
          score: 10,
          riskLevel: "medium",
          checks: [{ name: "exit-code", passed: false, detail: "bad" }],
          report: {}
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->evaluating",
      "evaluating->repairing",
      "repairing->failed"
    ]);
    expect(harness.tasks.get("task-2")?.status).toBe("failed");
  });

  it("claims queued tasks atomically across concurrent scheduler ticks", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-3", status: "queued" })],
      executions: [createExecutionResult({ sessionId: "codex:s1" })]
    });

    await Promise.all([harness.services.runSchedulerTick(), harness.services.runSchedulerTick()]);

    expect(harness.executionPlugin.calls).toEqual(["execute"]);
    expect(harness.transitions.filter((item) => item.to === "running")).toHaveLength(1);
  });

  it("uses continueSession on repair iterations when the executor supports it", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "first failed" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "recovered" })
      ],
      qualityResults: [
        {
          passed: false,
          score: 50,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad" }],
          report: { diff: { filesChanged: 1, insertions: 3, deletions: 1 } }
        },
        {
          passed: true,
          score: 100,
          riskLevel: "low",
          checks: [{ name: "build", passed: true, detail: "ok" }],
          report: { diff: { filesChanged: 1, insertions: 5, deletions: 0 } }
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual(["execute", "continue:codex:s1"]);
    expect(harness.tasks.get("task-4")?.status).toBe("done");
  });

  it("fails immediately when workflow prompts are missing or invalid", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4w", status: "queued" })],
      executions: [
        createExecutionResult({
          exitCode: 1,
          errorCategory: "command_failed",
          summary: "Project WORKFLOW_PROMPTS.md is missing or invalid",
          stderr: "Unable to locate WORKFLOW_PROMPTS.md in /tmp/task/repo",
          metadata: {
            workflowStage: "workflow-prompts",
            workflowError: "Unable to locate WORKFLOW_PROMPTS.md in /tmp/task/repo"
          }
        })
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-4w")?.status).toBe("failed");
    expect(harness.qualityPlugin.calls).toEqual([]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->failed"
    ]);
  });

  it("reuses the prepared workspace across repair iterations and cleans up only after completion", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4r", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "first failed" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "recovered" })
      ],
      qualityResults: [
        {
          passed: false,
          score: 50,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad" }],
          report: { diff: { filesChanged: 1, insertions: 3, deletions: 1 } }
        },
        {
          passed: true,
          score: 100,
          riskLevel: "low",
          checks: [{ name: "build", passed: true, detail: "ok" }],
          report: { diff: { filesChanged: 1, insertions: 5, deletions: 0 } }
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.environmentPlugin.calls).toEqual({
      prepareWorkspace: 1,
      cleanupWorkspace: 1
    });
    expect(harness.executionPlugin.calls).toEqual(["execute", "continue:codex:s1"]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->evaluating",
      "evaluating->repairing",
      "repairing->evaluating",
      "evaluating->done"
    ]);
  });

  it("completes goal loop on the first successful evaluation without creating a repair goal", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4a", status: "queued" })],
      executions: [createExecutionResult({ sessionId: "codex:s1", summary: "done" })]
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-4a")?.status).toBe("done");
    expect(harness.executionPlugin.calls).toEqual(["execute"]);
    expect(harness.qualityPlugin.calls).toEqual(["evaluate"]);
    expect(harness.repairGoals.get("task-4a")).toBeUndefined();
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->evaluating",
      "evaluating->done"
    ]);
  });

  it("marks repair goals achieved when a repair iteration succeeds", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4b", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "first failed" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "fixed" })
      ],
      qualityResults: [
        {
          passed: false,
          score: 55,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad" }],
          report: { diff: { filesChanged: 1, insertions: 2, deletions: 1 } }
        },
        {
          passed: true,
          score: 100,
          riskLevel: "low",
          checks: [{ name: "build", passed: true, detail: "ok" }],
          report: { diff: { filesChanged: 1, insertions: 3, deletions: 0 } }
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual(["execute", "continue:codex:s1"]);
    expect(harness.tasks.get("task-4b")?.status).toBe("done");
    expect(harness.repairGoals.get("task-4b")).toEqual(expect.objectContaining({
      status: "achieved",
      currentIteration: 1,
      maxIterations: 3
    }));
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->evaluating",
      "evaluating->repairing",
      "repairing->evaluating",
      "evaluating->done"
    ]);
  });

  it("marks repair goals budget_limited when max repair iterations are exhausted", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-4c", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 1" }),
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 2" }),
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 3" })
      ],
      qualityResults: [
        {
          passed: false,
          score: 40,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad 1" }],
          report: { diff: { filesChanged: 1, insertions: 1, deletions: 0 } }
        },
        {
          passed: false,
          score: 35,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad 2" }],
          report: { diff: { filesChanged: 1, insertions: 1, deletions: 1 } }
        },
        {
          passed: false,
          score: 30,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad 3" }],
          report: { diff: { filesChanged: 1, insertions: 2, deletions: 1 } }
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual([
      "execute",
      "continue:codex:s1",
      "continue:codex:s1"
    ]);
    expect(harness.tasks.get("task-4c")?.status).toBe("failed");
    expect(harness.repairGoals.get("task-4c")).toEqual(expect.objectContaining({
      status: "budget_limited",
      currentIteration: 3,
      maxIterations: 3
    }));
    expect(harness.transitions.at(-1)).toEqual(expect.objectContaining({
      from: "evaluating",
      to: "failed"
    }));
    expect(harness.logs.some((item) => item.eventType === "goal.budget_exhausted")).toBe(true);
  });

  it("stops after two consecutive no-diff repair rounds", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-5", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 1" }),
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 2" }),
        createExecutionResult({ exitCode: 1, sessionId: "codex:s1", errorCategory: "command_failed", summary: "fail 3" })
      ],
      qualityResults: [
        {
          passed: false,
          score: 40,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad" }],
          report: { diff: { filesChanged: 0, insertions: 0, deletions: 0 } }
        },
        {
          passed: false,
          score: 35,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad again" }],
          report: { diff: { filesChanged: 0, insertions: 0, deletions: 0 } }
        },
        {
          passed: false,
          score: 30,
          riskLevel: "medium",
          checks: [{ name: "build", passed: false, detail: "bad again" }],
          report: { diff: { filesChanged: 0, insertions: 0, deletions: 0 } }
        }
      ]
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-5")?.status).toBe("failed");
    expect(harness.transitions.at(-1)?.to).toBe("failed");
    expect(harness.repairGoals.get("task-5")?.status).toBe("budget_limited");
    expect(harness.logs.some((item) => item.eventType === "goal.stop_reason_continued")).toBe(true);
  });

  it("stops immediately on high-risk quality result", async () => {
    const risky = {
      passed: false,
      score: 20,
      riskLevel: "high" as const,
      checks: [{ name: "diff-risk", passed: false, detail: "too risky" }],
      report: { diff: { filesChanged: 30, insertions: 500, deletions: 20 } }
    };
    const harness = createHarness({
      tasks: [createTask({ id: "task-6", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "done but risky" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "still risky" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "still risky" })
      ],
      qualityResults: [risky, risky, risky]
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual(["execute", "continue:codex:s1", "continue:codex:s1"]);
    expect(harness.tasks.get("task-6")?.status).toBe("failed");
    expect(harness.logs.filter((item) => item.eventType === "goal.stop_reason_continued").length).toBeGreaterThanOrEqual(2);
    expect(harness.logs.some((item) => item.eventType === "goal.budget_exhausted")).toBe(true);
  });

  it("keeps continuing repair on stop signals when needs_human loop is disabled", async () => {
    const risky = {
      passed: false,
      score: 20,
      riskLevel: "high" as const,
      checks: [{ name: "diff-risk", passed: false, detail: "too risky" }],
      report: { diff: { filesChanged: 30, insertions: 500, deletions: 20 } }
    };
    const harness = createHarness({
      tasks: [createTask({ id: "task-6b", status: "queued" })],
      executions: [
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "done but risky" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "still risky" }),
        createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "still risky" })
      ],
      qualityResults: [risky, risky, risky],
      enableNeedsHumanLoop: false
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-6b")?.status).toBe("failed");
    expect(harness.reportedNeedsHuman).toEqual([]);
    expect(harness.logs.some((item) => item.eventType === "goal.stop_reason_continued")).toBe(true);
  });

  it("escalates stop signals to needs_human and reports through integration when enabled", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-human-1", status: "queued" })],
      executions: [createExecutionResult({ exitCode: 0, sessionId: "codex:s1", summary: "too risky" })],
      qualityResults: [{
        passed: false,
        score: 20,
        riskLevel: "high",
        checks: [{ name: "diff-risk", passed: false, detail: "too risky" }],
        report: { diff: { filesChanged: 30, insertions: 500, deletions: 20 } }
      }],
      enableNeedsHumanLoop: true
    });
    const task = harness.tasks.get("task-human-1");
    if (!task) {
      throw new Error("task-human-1 missing");
    }
    task.source = "meegle";
    task.externalId = "MEEGLE-HUMAN-1";
    harness.tasks.set(task.id, cloneExistingTask(task));

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-human-1")?.status).toBe("needs_human");
    expect(harness.reportedNeedsHuman).toEqual([
      expect.objectContaining({
        taskId: "task-human-1",
        externalId: "MEEGLE-HUMAN-1",
        payload: expect.objectContaining({
          stopReason: "high_risk"
        })
      })
    ]);
    expect(harness.repairGoals.get("task-human-1")?.status).toBe("needs_human");
    expect(harness.logs.some((item) => item.eventType === "goal.needs_human_requested")).toBe(true);
  });

  it("marks stale busy agents offline and re-queues their running tasks", async () => {
    const task = createTask({ id: "task-7", status: "running" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      agent: createAgent({
        status: "busy",
        taskId: task.id,
        lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
      }),
      agentOfflineTimeoutMs: 60_000
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-7")?.status).toBe("queued");
    expect(harness.agent.status).toBe("offline");
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual(["running->queued"]);
  });

  it("refreshes busy agent heartbeat during long-running execution", async () => {
    let resolveExecution: ((result: ExecutionResult) => void) | undefined;
    const harness = createHarness({
      tasks: [createTask({ id: "task-heartbeat", status: "queued" })],
      executions: [
        new Promise<ExecutionResult>((resolve) => {
          resolveExecution = resolve;
        })
      ],
      executionHeartbeatIntervalMs: 1_000
    });

    const firstRun = harness.services.runSchedulerTick();
    await new Promise((resolve) => setImmediate(resolve));
    harness.tickHeartbeat();
    harness.tickHeartbeat();
    const busyAgent = harness.agents.get("agent-1");

    expect(busyAgent?.status).toBe("busy");
    expect(busyAgent?.lastHeartbeatAt.toISOString()).toBe("2026-05-11T00:00:00.000Z");

    const advanced = new Date("2026-05-11T00:04:00.000Z");
    harness.setNow(advanced);
    harness.tickHeartbeat();
    await new Promise((resolve) => setImmediate(resolve));

    expect(busyAgent?.lastHeartbeatAt.toISOString()).toBe("2026-05-11T00:04:00.000Z");

    const recoveryTick = harness.services.runSchedulerTick();
    resolveExecution?.(createExecutionResult({ sessionId: "codex:long-run" }));
    await Promise.all([firstRun, recoveryTick]);

    expect(harness.tasks.get("task-heartbeat")?.status).toBe("done");
    expect(harness.transitions.some((item) => item.from === "running" && item.to === "queued")).toBe(false);
  });

  it("applies governance eval hooks before deciding task completion", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-7a", status: "queued" })],
      executions: [
        createExecutionResult({ sessionId: "codex:s1" }),
        createExecutionResult({ sessionId: "codex:s1" }),
        createExecutionResult({ sessionId: "codex:s1" })
      ],
      governancePlugin: {
        id: "gov",
        kind: "observability-governance",
        priority: 100,
        capabilities: ["default"],
        health: async () => ({ healthy: true, message: "ok" }),
        afterEval: async (result) => {
          result.passed = false;
          result.riskLevel = "high";
          result.report = {
            ...result.report,
            governance: [{
              pluginId: "gov",
              phase: "after_eval",
              outcome: "blocked",
              message: "Governance escalated diff risk",
              findings: ["diff exceeded policy"],
              metadata: {
                filesChanged: 99
              }
            }]
          };
        }
      }
    });

    await harness.services.runSchedulerTick();

    expect(harness.executionPlugin.calls).toEqual(["execute", "continue:codex:s1", "continue:codex:s1"]);
    expect(harness.tasks.get("task-7a")?.status).toBe("failed");
    expect(harness.evalResults[0]).toEqual(expect.objectContaining({
      passed: false,
      riskLevel: "high"
    }));
    expect(harness.logs.some((log) => log.eventType === "governance.eval")).toBe(true);
    expect(harness.logs.some((log) => log.eventType === "goal.budget_exhausted")).toBe(true);
  });

  it("refreshes agent heartbeat and revives offline agents to idle", async () => {
    const harness = createHarness({
      tasks: [],
      executions: [],
      agent: createAgent({ status: "offline", lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z") })
    });

    const agent = await harness.services.heartbeatAgent("agent-1");

    expect(agent.status).toBe("idle");
    expect(harness.agent.status).toBe("idle");
  });

  it("supports disable, enable, and recover agent controls", async () => {
    const disabledHarness = createHarness({
      tasks: [],
      executions: [],
      agent: createAgent()
    });
    await disabledHarness.services.disableAgent("agent-1");
    expect(disabledHarness.agent.status).toBe("disabled");
    await disabledHarness.services.enableAgent("agent-1");
    expect(disabledHarness.agent.status).toBe("idle");

    const recoveryHarness = createHarness({
      tasks: [],
      executions: [],
      agent: createAgent({ status: "error" })
    });
    await recoveryHarness.services.recoverAgent("agent-1");
    expect(recoveryHarness.agent.status).toBe("idle");
  });

  it("retries failed tasks back to queued and clears execution timestamps", async () => {
    const failedTask = createTask({ id: "task-7b", status: "failed" });
    failedTask.startedAt = new Date("2026-05-11T00:10:00.000Z");
    failedTask.completedAt = new Date("2026-05-11T00:20:00.000Z");
    const harness = createHarness({
      tasks: [failedTask],
      executions: []
    });

    const retried = await harness.services.retryTask("task-7b", "api");

    expect(retried.status).toBe("queued");
    expect(retried.retryCount).toBe(1);
    expect(retried.startedAt).toBeNull();
    expect(retried.completedAt).toBeNull();
    expect(harness.tasks.get("task-7b")).toEqual(expect.objectContaining({
      status: "queued",
      retryCount: 1,
      startedAt: null,
      completedAt: null
    }));
  });

  it("skips overlapping scheduler ticks while one is already in flight", async () => {
    let releaseExecution: (() => void) | undefined;
    const harness = createHarness({
      tasks: [createTask({ id: "task-8", status: "queued" })],
      executions: [
        new Promise<ExecutionResult>((resolve) => {
          releaseExecution = () => resolve(createExecutionResult({ sessionId: "codex:s1" }));
        })
      ]
    });

    const first = harness.services.runSchedulerTick();
    const second = harness.services.runSchedulerTick();
    if (releaseExecution) {
      releaseExecution();
    }
    await Promise.all([first, second]);

    expect(harness.executionPlugin.calls).toEqual(["execute"]);
  });

  it("re-queues retryable environment failures until retry budget is exhausted", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-9", status: "queued" })],
      executions: [],
      environmentError: createEnvironmentError({ stage: "fetch", retryable: true }),
      environmentRetryLimit: 2
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-9")?.status).toBe("queued");
    expect(harness.tasks.get("task-9")?.retryCount).toBe(1);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->queued"
    ]);
  });

  it("blocks non-retryable environment failures", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-10", status: "queued" })],
      executions: [],
      environmentError: createEnvironmentError({ stage: "checkout", retryable: false, detail: "branch missing" })
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10")?.status).toBe("blocked");
    expect(harness.tasks.get("task-10")?.retryCount).toBe(1);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->blocked"
    ]);
  });

  it("re-queues retryable execution timeouts until execution retry budget is exhausted", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-10a", status: "queued" })],
      executions: [
        createExecutionResult({
          exitCode: 124,
          timedOut: true,
          errorCategory: "timeout",
          timeoutCategory: "execution_timeout",
          summary: "execution timed out"
        })
      ],
      executionRetryLimit: 2
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10a")?.status).toBe("queued");
    expect(harness.tasks.get("task-10a")?.retryCount).toBe(1);
    expect(harness.qualityPlugin.calls).toEqual([]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->queued"
    ]);
    expect(harness.events.map((item) => item.eventType)).toContain("execution.retry_scheduled");
  });

  it("blocks retryable execution failures after execution retry budget is exhausted", async () => {
    const timedOutTask = createTask({ id: "task-10b", status: "queued" });
    timedOutTask.retryCount = 2;
    const harness = createHarness({
      tasks: [timedOutTask],
      executions: [
        createExecutionResult({
          exitCode: 124,
          timedOut: true,
          errorCategory: "timeout",
          timeoutCategory: "execution_timeout",
          summary: "execution timed out again"
        })
      ],
      executionRetryLimit: 2
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10b")?.status).toBe("blocked");
    expect(harness.tasks.get("task-10b")?.retryCount).toBe(3);
    expect(harness.qualityPlugin.calls).toEqual([]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->blocked"
    ]);
    expect(harness.events.map((item) => item.eventType)).toContain("execution.blocked");
  });

  it("completes tasks without evaluating when no quality plugin is enabled and execution succeeds", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-10c", status: "queued" })],
      executions: [createExecutionResult({ summary: "done without quality" })],
      qualityEnabled: false
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10c")?.status).toBe("done");
    expect(harness.qualityPlugin.calls).toEqual([]);
    expect(harness.evalResults).toEqual([]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->done"
    ]);
    expect(harness.logs.some((item) => item.eventType === "execution.quality_skipped")).toBe(true);
  });

  it("repairs without evaluating when no quality plugin is enabled", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-10d", status: "queued" })],
      executions: [
        createExecutionResult({
          exitCode: 1,
          errorCategory: "command_failed",
          summary: "build failed",
          sessionId: "codex:s1"
        }),
        createExecutionResult({
          exitCode: 0,
          errorCategory: "none",
          summary: "recovered",
          sessionId: "codex:s1"
        })
      ],
      qualityEnabled: false
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10d")?.status).toBe("done");
    expect(harness.evalResults).toEqual([]);
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->repairing",
      "repairing->done"
    ]);
    expect(harness.repairGoals.get("task-10d")).toEqual(expect.objectContaining({
      status: "achieved",
      doneWhen: ["Successful execution"]
    }));
  });

  it("continues after repeated failures and can still complete without quality evaluation", async () => {
    const harness = createHarness({
      tasks: [createTask({ id: "task-10e", status: "queued" })],
      executions: [
        createExecutionResult({
          exitCode: 1,
          errorCategory: "command_failed",
          summary: "same failure",
          sessionId: "codex:s1"
        }),
        createExecutionResult({
          exitCode: 1,
          errorCategory: "command_failed",
          summary: "same failure",
          sessionId: "codex:s1"
        }),
        createExecutionResult({
          exitCode: 0,
          errorCategory: "none",
          summary: "recovered without quality",
          sessionId: "codex:s1"
        })
      ],
      qualityEnabled: false
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-10e")?.status).toBe("done");
    expect(harness.transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->repairing",
      "repairing->done"
    ]);
    expect(harness.logs.some((item) => item.eventType === "goal.stop_reason_continued")).toBe(true);
  });

  it("pulls tasks from integrations and queues valid new tasks", async () => {
    const pulledTask = createTask({ id: "remote-1", status: "created" });
    pulledTask.source = "meegle";
    pulledTask.externalId = "MEEGLE-1";
    const harness = createHarness({
      tasks: [],
      executions: [],
      pulledTasks: [pulledTask]
    });

    await harness.services.syncTaskIntegrations();

    const created = [...harness.tasks.values()][0];
    expect(created?.source).toBe("meegle");
    expect(created?.externalId).toBe("MEEGLE-1");
    expect(created?.status).toBe("queued");
  });

  it("upserts existing pulled tasks by source and externalId", async () => {
    const existing = createTask({ id: "task-11", status: "created" });
    existing.source = "meegle";
    existing.externalId = "MEEGLE-2";
    existing.title = "old";
    const pulledTask = createTask({ id: "remote-2", status: "created" });
    pulledTask.source = "meegle";
    pulledTask.externalId = "MEEGLE-2";
    pulledTask.title = "new";
    const harness = createHarness({
      tasks: [existing],
      executions: [],
      pulledTasks: [pulledTask]
    });

    await harness.services.syncTaskIntegrations();

    expect(harness.tasks.size).toBe(1);
    expect(harness.tasks.get("task-11")?.title).toBe("new");
  });

  it("reports completion back through the originating integration", async () => {
    const pulledTask = createTask({ id: "remote-3", status: "queued" });
    pulledTask.source = "meegle";
    pulledTask.externalId = "MEEGLE-3";
    const harness = createHarness({
      tasks: [pulledTask],
      executions: [createExecutionResult({ sessionId: "codex:s1" })]
    });

    await harness.services.runSchedulerTick();

    expect(harness.reportedResults).toEqual([
      expect.objectContaining({
        taskId: pulledTask.id,
        externalId: "MEEGLE-3",
        summary: "done"
      })
    ]);
  });

  it("supports manual block, needs_human, and recover flows with transition audit", async () => {
    const blockedTask = createTask({ id: "task-12", status: "queued" });
    const blockedHarness = createHarness({
      tasks: [blockedTask],
      executions: []
    });
    const blocked = await blockedHarness.services.blockTask("task-12", "Waiting on product decision", "api");
    expect(blocked.status).toBe("blocked");
    expect(blockedHarness.transitions.at(-1)).toEqual(expect.objectContaining({
      from: "queued",
      to: "blocked",
      reason: "Waiting on product decision",
      operator: "api"
    }));
    const recovered = await blockedHarness.services.recoverTask("task-12", "api", "Decision resolved");
    expect(recovered.status).toBe("queued");
    expect(blockedHarness.transitions.at(-1)).toEqual(expect.objectContaining({
      from: "blocked",
      to: "queued",
      reason: "Decision resolved",
      operator: "api"
    }));

    const humanTask = createTask({ id: "task-13", status: "repairing" });
    const humanHarness = createHarness({
      tasks: [humanTask],
      executions: []
    });
    const needsHuman = await humanHarness.services.markNeedsHuman("task-13", "Manual approval required", "api");
    expect(needsHuman.status).toBe("needs_human");
    expect(needsHuman.completedAt).toBeInstanceOf(Date);
    expect(humanHarness.transitions.at(-1)).toEqual(expect.objectContaining({
      from: "repairing",
      to: "needs_human",
      reason: "Manual approval required",
      operator: "api"
    }));
  });

  it("returns task transition history and observability envelope", async () => {
    const task = createTask({ id: "task-14", status: "queued" });
    const harness = createHarness({
      tasks: [task],
      executions: [createExecutionResult({ sessionId: "codex:s1" })]
    });

    await harness.services.runSchedulerTick();

    const transitions = await harness.services.listTaskTransitions("task-14");
    const observability = await harness.services.getTaskObservability("task-14");

    expect(transitions.map((item) => `${item.from}->${item.to}`)).toEqual([
      "queued->running",
      "running->evaluating",
      "evaluating->done"
    ]);
    expect(observability).toEqual(expect.objectContaining({
      schemaVersion: "2026-05-11",
      taskId: "task-14"
    }));
    expect(observability.transitions).toHaveLength(3);
    expect(observability.executionLogs.length).toBeGreaterThan(0);
  });

  it("returns trace view aggregated across tasks on the same trace", async () => {
    const traceId = "trace-shared";
    const queuedTask = createTask({ id: "task-15", status: "queued", traceId });
    const humanTask = createTask({ id: "task-16", status: "needs_human", traceId });
    const harness = createHarness({
      tasks: [queuedTask, humanTask],
      executions: [createExecutionResult({ sessionId: "codex:s2" })]
    });

    await harness.services.runSchedulerTick();
    await harness.services.recoverTask("task-16", "api", "Resume investigation");
    const traceView = await harness.services.getTraceView(traceId);

    expect(traceView).toEqual(expect.objectContaining({
      schemaVersion: "2026-05-11",
      traceId
    }));
    expect(traceView.tasks.map((item) => item.id)).toEqual(["task-15", "task-16"]);
    expect(traceView.transitions.map((item) => `${item.taskId}:${item.from}->${item.to}`)).toEqual([
      "task-15:queued->running",
      "task-15:running->evaluating",
      "task-15:evaluating->done",
      "task-16:needs_human->queued"
    ]);
    expect(traceView.executions).toHaveLength(1);
    expect(traceView.executionLogs.length).toBeGreaterThan(0);
    expect(traceView.evalResults).toHaveLength(1);
    expect(traceView.repairGoals).toEqual([]);
  });

  it("supports manual sync and scheduler dispatch debug entrypoints", async () => {
    const pulledTask = createTask({ id: "remote-4", status: "created" });
    pulledTask.source = "meegle";
    pulledTask.externalId = "MEEGLE-4";
    const harness = createHarness({
      tasks: [],
      executions: [createExecutionResult({ sessionId: "codex:s1" })],
      pulledTasks: [pulledTask]
    });

    const sync = await harness.services.runTaskSyncNow();
    expect(sync).toEqual({ integrations: 1, pulledTasks: 1 });
    const taskId = [...harness.tasks.values()][0]?.id;
    expect(taskId).toBeTruthy();

    const dispatch = await harness.services.runSchedulerDispatchNow();
    expect(dispatch.queuedBefore).toBe(1);
    expect(harness.executionPlugin.calls).toEqual(["execute"]);
  });

  it("recovers needs_human tasks from integration comment replies when enabled", async () => {
    const traceId = "trace-human-reply";
    const requestedAt = "2026-05-11T00:00:00.000Z";
    const task = createTask({ id: "task-human-2", status: "needs_human", traceId });
    task.source = "meegle";
    task.externalId = "MEEGLE-HUMAN-2";
    task.metadata = {
      humanLoop: {
        requestId: "request-1",
        requestedAt,
        seenReplyIds: []
      }
    };
    const harness = createHarness({
      tasks: [task],
      executions: [],
      humanReplies: [{
        taskId: "task-human-2",
        externalId: "MEEGLE-HUMAN-2",
        replyId: "reply-1",
        body: "Please retry with the updated API key",
        author: "alice",
        createdAt: "2026-05-11T00:05:00.000Z"
      }],
      enableNeedsHumanLoop: true
    });
    harness.repairGoals.set("task-human-2", {
      id: "goal-human-2",
      taskId: "task-human-2",
      objective: "repair",
      constraints: [],
      doneWhen: ["pass build"],
      status: "needs_human",
      currentIteration: 1,
      maxIterations: 3,
      lastFailureHash: "hash-1",
      createdAt: new Date(requestedAt),
      updatedAt: new Date(requestedAt)
    });

    await harness.services.runTaskSyncNow();

    expect(harness.tasks.get("task-human-2")?.status).toBe("queued");
    expect(harness.tasks.get("task-human-2")?.instruction).toContain("Please retry with the updated API key");
    expect(harness.repairGoals.get("task-human-2")?.status).toBe("repairing");
    expect(harness.repairGoals.get("task-human-2")?.constraints.at(-1)).toContain("Human guidance:");
    expect(harness.transitions.at(-1)).toEqual(expect.objectContaining({
      taskId: "task-human-2",
      from: "needs_human",
      to: "queued"
    }));
  });

  it("lists and upserts plugin configs", async () => {
    const harness = createHarness({
      tasks: [],
      executions: []
    });

    const created = await harness.services.upsertPluginConfig({
      pluginId: "meegle",
      kind: "task-integration",
      enabled: true,
      priority: 10,
      config: { mode: "poll" }
    });
    const list = await harness.services.listPluginConfigs();

    expect(created).toEqual(expect.objectContaining({
      pluginId: "meegle",
      kind: "task-integration",
      enabled: true,
      priority: 10
    }));
    expect(list).toEqual([
      expect.objectContaining({
        pluginId: "meegle",
        config: { mode: "poll" }
      })
    ]);
  });

  it("publishes stable scheduler, plugin, and agent event payloads", async () => {
    const pulledTask = createTask({ id: "remote-5", status: "created" });
    pulledTask.source = "meegle";
    pulledTask.externalId = "MEEGLE-5";
    const harness = createHarness({
      tasks: [],
      executions: [createExecutionResult({ sessionId: "codex:s1" })],
      pulledTasks: [pulledTask]
    });

    await harness.services.runSchedulerTick();
    await harness.services.heartbeatAgent("agent-1");
    await harness.services.upsertPluginConfig({
      pluginId: "meegle",
      kind: "task-integration",
      enabled: true,
      priority: 5,
      config: {}
    });

    const eventTypes = harness.events.map((event) => event.eventType);
    expect(eventTypes).toEqual(expect.arrayContaining([
      "scheduler.tick_started",
      "scheduler.sync_started",
      "plugin.integration_pulled",
      "scheduler.sync_completed",
      "scheduler.tick_completed",
      "agent.heartbeat",
      "plugin.config_updated"
    ]));
    expect(harness.events[0]).toEqual(expect.objectContaining({
      schemaVersion: "2026-05-11"
    }));
    expect(harness.events.every((event) => typeof event.id === "string" && event.id.length > 0)).toBe(true);
  });

  it("attaches shared correlation metadata to execution logs and SSE events", async () => {
    const task = createTask({ id: "task-17", status: "queued" });
    const harness = createHarness({
      tasks: [task],
      executions: [createExecutionResult({ sessionId: "codex:s3" })]
    });

    await harness.services.runSchedulerTick();

    const transitionLog = harness.logs.find(
      (item) => item.eventType === "task.transition" && item.data.to === "evaluating"
    );
    const transitionEvent = harness.events.find((item) => item.eventType === "task.evaluating");
    const executionLog = harness.logs.find((item) => item.eventType === "execution.evaluating");
    const executionEvent = harness.events.find((item) => item.eventType === "execution.evaluating");

    expect(transitionLog?.data.correlation).toEqual(expect.objectContaining({
      traceId: "trace-task-17",
      taskId: "task-17",
      eventId: transitionEvent?.id
    }));
    expect(transitionEvent).toEqual(expect.objectContaining({
      traceId: "trace-task-17",
      taskId: "task-17"
    }));
    expect(transitionEvent?.data?.correlation).toEqual(expect.objectContaining({
      traceId: "trace-task-17",
      taskId: "task-17",
      eventId: transitionEvent?.id
    }));
    expect(executionLog?.data.correlation).toEqual(expect.objectContaining({
      traceId: "trace-task-17",
      taskId: "task-17",
      executionId: executionEvent?.executionId,
      eventId: executionEvent?.id
    }));
    expect(executionEvent?.data?.correlation).toEqual(expect.objectContaining({
      traceId: "trace-task-17",
      taskId: "task-17",
      executionId: executionEvent?.executionId,
      eventId: executionEvent?.id
    }));
  });

  it("claims at most one task per idle agent across overlapping scheduler ticks", async () => {
    const firstExecution = new Promise<ExecutionResult>((resolve) => {
      setTimeout(() => resolve(createExecutionResult({ sessionId: "codex:s4", summary: "first" })), 0);
    });
    const secondExecution = new Promise<ExecutionResult>((resolve) => {
      setTimeout(() => resolve(createExecutionResult({ sessionId: "codex:s5", summary: "second" })), 0);
    });
    const harness = createHarness({
      tasks: [
        createTask({ id: "task-18", status: "queued" }),
        createTask({ id: "task-19", status: "queued" })
      ],
      executions: [firstExecution, secondExecution],
      agents: [
        createAgent({ id: "agent-1" }),
        createAgent({ id: "agent-2" })
      ]
    });

    await Promise.all([harness.services.runSchedulerTick(), harness.services.runSchedulerTick()]);

    expect(harness.executionPlugin.calls).toEqual(["execute", "execute"]);
    expect(harness.transitions.filter((item) => item.to === "running").map((item) => item.taskId).sort()).toEqual([
      "task-18",
      "task-19"
    ]);
    expect(harness.transitions.filter((item) => item.to === "running")).toHaveLength(2);
  });

  it("keeps idle local placeholder agents online by refreshing heartbeat", async () => {
    const harness = createHarness({
      tasks: [],
      executions: [],
      agent: createAgent({
        id: "cursor-agent-1",
        labels: ["local"],
        status: "idle",
        lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
      }),
      agentOfflineTimeoutMs: 60_000
    });

    await harness.services.runSchedulerTick();

    expect(harness.agent.status).toBe("idle");
    expect(harness.agent.lastHeartbeatAt.toISOString()).toBe("2026-05-11T00:00:00.000Z");
  });

  it("revives offline local placeholder agents without tasks", async () => {
    const harness = createHarness({
      tasks: [],
      executions: [],
      agent: createAgent({
        id: "cursor-agent-1",
        labels: ["local"],
        status: "offline",
        lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
      }),
      agentOfflineTimeoutMs: 60_000
    });

    await harness.services.runSchedulerTick();

    expect(harness.agent.status).toBe("idle");
    expect(harness.agent.lastHeartbeatAt.toISOString()).toBe("2026-05-11T00:00:00.000Z");
  });

  it("still marks stale busy local placeholder agents offline and re-queues tasks", async () => {
    const task = createTask({ id: "task-local-busy", status: "running" });
    const harness = createHarness({
      tasks: [task],
      executions: [],
      agent: createAgent({
        id: "cursor-agent-1",
        labels: ["local"],
        status: "busy",
        taskId: task.id,
        lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
      }),
      agentOfflineTimeoutMs: 60_000
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-local-busy")?.status).toBe("queued");
    expect(harness.agent.status).toBe("offline");
  });

  it("marks all stale agents offline and only re-queues their running tasks", async () => {
    const runningTask = createTask({ id: "task-20", status: "running" });
    const queuedTask = createTask({ id: "task-21", status: "queued" });
    const harness = createHarness({
      tasks: [runningTask, queuedTask],
      executions: [],
      agents: [
        createAgent({
          id: "agent-1",
          status: "busy",
          taskId: runningTask.id,
          lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
        }),
        createAgent({
          id: "agent-2",
          status: "idle",
          lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
        }),
        createAgent({
          id: "agent-3",
          status: "busy",
          taskId: queuedTask.id,
          lastHeartbeatAt: new Date("2026-05-10T23:00:00.000Z")
        }),
        createAgent({
          id: "agent-4",
          status: "idle",
          executor: "cursor",
          lastHeartbeatAt: new Date("2026-05-11T00:00:00.000Z")
        })
      ],
      agentOfflineTimeoutMs: 60_000
    });

    await harness.services.runSchedulerTick();

    expect(harness.tasks.get("task-20")?.status).toBe("queued");
    expect(harness.tasks.get("task-21")?.status).toBe("queued");
    expect(harness.agents.get("agent-1")?.status).toBe("offline");
    expect(harness.agents.get("agent-2")?.status).toBe("offline");
    expect(harness.agents.get("agent-3")?.status).toBe("offline");
    expect(harness.agents.get("agent-4")?.status).toBe("idle");
    expect(harness.transitions.map((item) => `${item.taskId}:${item.from}->${item.to}`)).toEqual([
      "task-20:running->queued"
    ]);
  });
});

function createHarness(input: {
  tasks: TitingTask[];
  executions: Array<ExecutionResult | Error | Promise<ExecutionResult>>;
  qualityResults?: Array<Awaited<ReturnType<QualityPlugin["evaluate"]>>>;
  qualityEnabled?: boolean;
  agent?: AgentRecord;
  agents?: AgentRecord[];
  agentOfflineTimeoutMs?: number;
  environmentRetryLimit?: number;
  executionRetryLimit?: number;
  executionHeartbeatIntervalMs?: number;
  environmentError?: Error;
  pulledTasks?: TitingTask[];
  humanReplies?: HumanReply[];
  enableNeedsHumanLoop?: boolean;
  governancePlugin?: ObservabilityGovernancePlugin;
  workflowPhases?: WorkflowPhaseRecord[];
  workflowArtifacts?: WorkflowArtifact[];
  humanReviews?: HumanReview[];
  pullRequests?: PullRequestRecord[];
  prRevisions?: PRRevisionRecord[];
  pullRequestPlatform?: PullRequestPlatformPlugin;
  releaseReviews?: ReleaseReviewRecord[];
}) {
  let now = new Date("2026-05-11T00:00:00.000Z");
  const tasks = new Map(input.tasks.map((task) => [task.id, cloneExistingTask(task)]));
  const transitions: TaskTransition[] = [];
  const logs: ExecutionLogRecord[] = [];
  const executions = new Map<string, ExecutionRecord>();
  const evalResults: EvalResult[] = [];
  const repairGoals = new Map<string, RepairGoal>();
  const workflowPhases = new Map((input.workflowPhases ?? []).map((record) => [record.id, record]));
  const currentWorkflowPhaseIds = new Map((input.workflowPhases ?? []).map((record) => [record.taskId, record.id]));
  const workflowArtifacts = new Map((input.workflowArtifacts ?? []).map((record) => [record.id, record]));
  const humanReviews = new Map((input.humanReviews ?? []).map((record) => [record.taskId, record]));
  const pullRequests = new Map((input.pullRequests ?? []).map((record) => [record.id, record]));
  const prRevisions = new Map((input.prRevisions ?? []).map((record) => [record.id, record]));
  const releaseReviews = new Map((input.releaseReviews ?? []).map((record) => [record.taskId, record]));
  const pluginConfigs = new Map<string, import("@titing/plugin-api").PluginConfig>();
  const events: Array<{
    id: string;
    schemaVersion: string;
    traceId: string;
    taskId?: string;
    executionId?: string;
    pluginId?: string;
    agentId?: string;
    eventType: string;
    data?: Record<string, unknown>;
  }> = [];
  const initialAgents = input.agents ?? [input.agent ?? createAgent()];
  const agentRecords = new Map(initialAgents.map((agent) => [agent.id, { ...agent }]));
  const agent = agentRecords.values().next().value as AgentRecord;
  const reportedResults: Array<{ taskId: string; externalId: string | null; summary: string }> = [];
  const reportedNeedsHuman: Array<{ taskId: string; externalId: string | null; payload: NeedsHumanPayload }> = [];
  const intervalCallbacks: Array<() => void> = [];

  const executionPlugin = createExecutionPlugin(input.executions);
  const qualityPlugin = createQualityPlugin(input.qualityResults ?? []);
  const environmentPlugin = createEnvironmentPlugin(input.environmentError);

  const services = new TitingServices({
    tasks: new InMemoryTaskRepository(tasks),
    taskTransitions: {
      append: async (transition) => {
        transitions.push(transition);
      },
      listByTask: async (taskId) => transitions.filter((item) => item.taskId === taskId),
      listByTraceId: async (traceId) => transitions.filter((item) => item.traceId === traceId)
    },
    executions: new InMemoryExecutionRepository(executions),
    executionLogs: {
      append: async (log) => {
        logs.push(log);
      },
      listByTask: async (taskId) => logs.filter((item) => item.taskId === taskId)
    },
    agents: new InMemoryAgentRepository(agentRecords),
    repairGoals: {
      upsert: async (goal) => {
        repairGoals.set(goal.taskId, goal);
      },
      getByTaskId: async (taskId) => repairGoals.get(taskId) ?? null
    },
    evalResults: {
      create: async (result) => {
        evalResults.push(result);
      },
      listByTask: async (taskId) => evalResults.filter((item) => item.taskId === taskId)
    },
    workflowPhases: {
      upsert: async (record) => {
        workflowPhases.set(record.id, record);
        currentWorkflowPhaseIds.set(record.taskId, record.id);
      },
      findCurrentByTaskId: async (taskId) => {
        const currentId = currentWorkflowPhaseIds.get(taskId);
        return currentId ? workflowPhases.get(currentId) ?? null : null;
      },
      listByTaskId: async (taskId) => [...workflowPhases.values()]
        .filter((item) => item.taskId === taskId)
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    },
    workflowArtifacts: {
      upsert: async (record) => {
        workflowArtifacts.set(record.id, record);
      },
      findByTaskId: async (taskId) => [...workflowArtifacts.values()].filter((item) => item.taskId === taskId)
    },
    pullRequests: {
      upsert: async (record) => {
        pullRequests.set(record.id, record);
      },
      findByTaskId: async (taskId) => [...pullRequests.values()].find((item) => item.taskId === taskId) ?? null
    },
    prRevisions: {
      upsert: async (record) => {
        prRevisions.set(record.id, record);
      },
      findByPullRequestId: async (pullRequestId) => [...prRevisions.values()]
        .filter((item) => item.pullRequestId === pullRequestId)
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    },
    releaseReviews: {
      upsert: async (record) => {
        releaseReviews.set(record.taskId, record);
      },
      findLatestByTaskId: async (taskId) => releaseReviews.get(taskId) ?? null
    },
    humanReviews: {
      create: async (review) => {
        humanReviews.set(review.taskId, review);
      },
      save: async (review) => {
        humanReviews.set(review.taskId, review);
      },
      getLatestByTask: async (taskId) => humanReviews.get(taskId) ?? null,
      listByTask: async (taskId) => [...humanReviews.values()].filter((item) => item.taskId === taskId)
    },
    pluginConfigs: {
      list: async () => [...pluginConfigs.values()],
      getByPluginId: async (pluginId) => pluginConfigs.get(pluginId) ?? null,
      upsert: async (config) => {
        pluginConfigs.set(config.pluginId, config);
      }
    },
    events: {
      publish: async (event) => {
        events.push({
          id: event.id,
          schemaVersion: event.schemaVersion,
          traceId: event.traceId,
          taskId: event.taskId,
          executionId: event.executionId,
          pluginId: event.pluginId,
          agentId: event.agentId,
          eventType: event.eventType,
          data: event.data
        });
      }
    },
    runtime: new PluginRuntime([
      createTaskIntegrationPlugin(input.pulledTasks ?? [], input.humanReplies ?? [], reportedResults, reportedNeedsHuman),
      environmentPlugin,
      executionPlugin,
      ...(input.pullRequestPlatform ? [input.pullRequestPlatform] : []),
      ...(input.qualityEnabled === false ? [] : [qualityPlugin]),
      ...(input.governancePlugin ? [input.governancePlugin] : [])
    ] as RuntimePlugin[]),
    now: () => now,
    createId: createIdFactory(),
    agentOfflineTimeoutMs: input.agentOfflineTimeoutMs,
    environmentRetryLimit: input.environmentRetryLimit,
    executionRetryLimit: input.executionRetryLimit,
    enableNeedsHumanLoop: input.enableNeedsHumanLoop,
    executionHeartbeatIntervalMs: input.executionHeartbeatIntervalMs,
    setIntervalFn: (callback) => {
      intervalCallbacks.push(callback);
      return callback;
    },
    clearIntervalFn: () => undefined
  });

  return {
    services,
    agent,
    agents: agentRecords,
    tasks,
    transitions,
    logs,
    evalResults,
    repairGoals,
    humanReviews,
    releaseReviews,
    events,
    environmentPlugin,
    executionPlugin,
    qualityPlugin,
    reportedResults,
    reportedNeedsHuman,
    setNow: (value: Date) => {
      now = value;
    },
    tickHeartbeat: () => {
      for (const callback of intervalCallbacks) {
        callback();
      }
    }
  };
}

class InMemoryTaskRepository implements TaskRepository {
  constructor(private readonly tasks: Map<string, TitingTask>) {}

  async create(task: TitingTask): Promise<void> {
    this.tasks.set(task.id, cloneExistingTask(task));
  }

  async save(task: TitingTask): Promise<void> {
    this.tasks.set(task.id, cloneExistingTask(task));
  }

  async getById(id: string): Promise<TitingTask | null> {
    return cloneTask(this.tasks.get(id) ?? null);
  }

  async getByExternalId(source: string, externalId: string): Promise<TitingTask | null> {
    const found = [...this.tasks.values()].find((task) => task.source === source && task.externalId === externalId) ?? null;
    return cloneTask(found);
  }

  async listByTraceId(traceId: string): Promise<TitingTask[]> {
    return [...this.tasks.values()]
      .filter((task) => task.traceId === traceId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((task) => cloneTask(task) as TitingTask);
  }

  async list(query: { status?: TaskStatus; executor?: string } = {}): Promise<TitingTask[]> {
    return [...this.tasks.values()]
      .filter((task) => (query.status ? task.status === query.status : true))
      .filter((task) => (query.executor ? task.executor === query.executor : true))
      .map((task) => cloneTask(task) as TitingTask);
  }

  async claimQueued(id: string, startedAt: Date): Promise<TitingTask | null> {
    const task = this.tasks.get(id);
    if (!task || task.status !== "queued") {
      return null;
    }
    task.status = "running";
    task.startedAt = task.startedAt ?? startedAt;
    task.updatedAt = startedAt;
    this.tasks.set(task.id, cloneExistingTask(task));
    return cloneExistingTask(task);
  }
}

class InMemoryExecutionRepository implements ExecutionRepository {
  constructor(private readonly executions: Map<string, ExecutionRecord>) {}

  async create(execution: ExecutionRecord): Promise<void> {
    this.executions.set(execution.id, { ...execution });
  }

  async save(execution: ExecutionRecord): Promise<void> {
    this.executions.set(execution.id, { ...execution });
  }

  async listByTask(taskId: string): Promise<ExecutionRecord[]> {
    return [...this.executions.values()].filter((item) => item.taskId === taskId);
  }

  async getLatestByTask(taskId: string): Promise<ExecutionRecord | null> {
    return this.listByTask(taskId).then((items) => items.at(-1) ?? null);
  }
}

class InMemoryAgentRepository implements AgentRepository {
  constructor(private readonly agents: Map<string, AgentRecord>) {}

  async upsert(agent: AgentRecord): Promise<void> {
    const existing = this.agents.get(agent.id);
    if (existing) {
      Object.assign(existing, agent);
      return;
    }
    this.agents.set(agent.id, { ...agent });
  }

  async list(): Promise<AgentRecord[]> {
    return [...this.agents.values()].map((agent) => ({ ...agent }));
  }

  async getIdle(executor: string): Promise<AgentRecord | null> {
    const agent = [...this.agents.values()].find((candidate) => candidate.status === "idle" && candidate.executor === executor);
    return agent ? { ...agent } : null;
  }

  async getById(id: string): Promise<AgentRecord | null> {
    const agent = this.agents.get(id);
    return agent ? { ...agent } : null;
  }

  async claimIdle(executor: string, taskId: string, now: Date): Promise<AgentRecord | null> {
    const agent = [...this.agents.values()].find((candidate) => candidate.status === "idle" && candidate.executor === executor);
    if (!agent) {
      return null;
    }
    agent.status = "busy";
    agent.taskId = taskId;
    agent.updatedAt = now;
    agent.lastHeartbeatAt = now;
    return { ...agent };
  }
}

function createEnvironmentPlugin(error?: Error) {
  const calls = {
    prepareWorkspace: 0,
    cleanupWorkspace: 0
  };
  return {
    id: "env",
    kind: "environment" as const,
    priority: 100,
    capabilities: ["local"],
    calls,
    health: async () => ({ healthy: true, message: "ok" }),
    prepareWorkspace: async () => {
      calls.prepareWorkspace += 1;
      if (error) {
        throw error;
      }
      return {
        workspacePath: "/tmp/task",
        repoPath: "/tmp/task/repo",
        branch: "main",
        cachePath: "/tmp/cache",
        artifactsPath: "/tmp/task/artifacts",
        env: {}
      } satisfies PreparedWorkspace;
    },
    cleanupWorkspace: async () => {
      calls.cleanupWorkspace += 1;
    }
  };
}

function createTaskIntegrationPlugin(
  pulledTasks: TitingTask[],
  humanReplies: HumanReply[],
  reportedResults: Array<{ taskId: string; externalId: string | null; summary: string }>,
  reportedNeedsHuman: Array<{ taskId: string; externalId: string | null; payload: NeedsHumanPayload }>
) {
  return {
    id: "meegle",
    kind: "task-integration" as const,
    priority: 100,
    capabilities: ["meegle"],
    health: async () => ({ healthy: true, message: "ok" }),
    pullTasks: async () => pulledTasks.map((task) => cloneExistingTask(task)),
    reportResult: async (task: TitingTask, summary: string) => {
      reportedResults.push({ taskId: task.id, externalId: task.externalId, summary });
    },
    reportNeedsHuman: async (task: TitingTask, payload: NeedsHumanPayload) => {
      reportedNeedsHuman.push({ taskId: task.id, externalId: task.externalId, payload });
    },
    pullHumanReplies: async (tasks: TitingTask[]) => {
      const allowedTaskIds = new Set(tasks.map((task) => task.id));
      return humanReplies.filter((reply) => allowedTaskIds.has(reply.taskId));
    }
  };
}

function createExecutionPlugin(
  results: Array<ExecutionResult | Error | Promise<ExecutionResult>>
): ExecutionPlugin & { calls: string[] } {
  let index = 0;
  const plugin: ExecutionPlugin & { calls: string[] } = {
    id: "codex",
    kind: "execution",
    priority: 100,
    capabilities: ["codex"],
    calls: [],
    health: async () => ({ healthy: true, message: "ok" }),
    execute: async () => {
      plugin.calls.push("execute");
      const next = results[index];
      index += 1;
      if (next instanceof Promise) {
        return next;
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    continueSession: async (sessionId) => {
      plugin.calls.push(`continue:${sessionId}`);
      const next = results[index];
      index += 1;
      if (next instanceof Promise) {
        return next;
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    }
  };
  return plugin;
}

function createQualityPlugin(results: Array<Awaited<ReturnType<QualityPlugin["evaluate"]>>>): QualityPlugin & { calls: string[] } {
  let index = 0;
  const plugin: QualityPlugin & { calls: string[] } = {
    id: "quality",
    kind: "quality",
    priority: 100,
    capabilities: ["default"],
    calls: [],
    health: async () => ({ healthy: true, message: "ok" }),
    evaluate: async () => {
      plugin.calls.push("evaluate");
      const next =
        results[index] ??
        ({
          passed: true,
          score: 100,
          riskLevel: "low",
          checks: [{ name: "default", passed: true, detail: "ok" }],
          report: {}
        } satisfies Awaited<ReturnType<QualityPlugin["evaluate"]>>);
      index += 1;
      return next;
    }
  };
  return plugin;
}

function createTask(input: { id: string; status: TaskStatus; traceId?: string }): TitingTask {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id,
    source: "manual",
    externalId: null,
    title: input.id,
    instruction: "do work",
    repo: "repo",
    branch: "main",
    priority: "medium",
    status: input.status,
    executor: "codex",
    traceId: input.traceId ?? `trace-${input.id}`,
    constraints: [],
    acceptanceCriteria: [],
    metadata: {},
    retryCount: 0,
    repairCount: 0,
    startedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now
  };
}

function createExecutionResult(input: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    exitCode: input.exitCode ?? 0,
    stdout: input.stdout ?? "ok",
    stderr: input.stderr ?? "",
    summary: input.summary ?? "done",
    sessionId: input.sessionId ?? "codex:session-1",
    timedOut: input.timedOut ?? false,
    errorCategory: input.errorCategory ?? "none",
    timeoutCategory: input.timeoutCategory ?? "none",
    metadata: input.metadata ?? {}
  };
}

function createWorkflowPhase(input: Partial<WorkflowPhaseRecord> & { taskId: string; phase: WorkflowPhaseRecord["phase"] }): WorkflowPhaseRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id ?? `phase-${input.taskId}-${input.phase}`,
    taskId: input.taskId,
    phase: input.phase,
    status: input.status ?? "active",
    reason: input.reason ?? "seeded phase",
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  };
}

function createWorkflowArtifact(input: {
  id: string;
  task: TitingTask;
  type: WorkflowArtifact["type"];
  path: string;
  metadata?: Record<string, unknown>;
}): WorkflowArtifact {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id,
    taskId: input.task.id,
    repo: input.task.repo,
    branch: input.task.branch,
    type: input.type,
    path: input.path,
    schemaVersion: 1,
    metadata: input.metadata ?? {},
    createdAt: now,
    updatedAt: now
  };
}

function createGoalReport(taskId: string, id: string): GoalReport {
  return {
    id,
    taskId,
    goalId: taskId,
    completion: 100,
    passed: ["ac_unit"],
    failed: [],
    constraintViolations: [],
    deliverables: { code: "present", goal_report: "present" },
    gapAnalysis: null,
    createdAt: new Date("2026-05-11T00:00:00.000Z")
  };
}

function createPullRequest(input: Partial<PullRequestRecord> & { id: string; taskId: string }): PullRequestRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id,
    taskId: input.taskId,
    provider: input.provider ?? "github",
    url: input.url ?? `https://example.com/${input.id}`,
    sourceBranch: input.sourceBranch ?? "feature/task-1",
    targetBranch: input.targetBranch ?? "main",
    status: input.status ?? "waiting_review",
    goalCompletion: input.goalCompletion ?? 100,
    riskSummary: input.riskSummary ?? { high: 0, medium: 0, low: 0 },
    lastSyncedAt: input.lastSyncedAt ?? null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  };
}

function createPrRevision(input: Partial<PRRevisionRecord> & { id: string; taskId: string; pullRequestId: string }): PRRevisionRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id,
    taskId: input.taskId,
    pullRequestId: input.pullRequestId,
    source: input.source ?? "task_board_comment",
    status: input.status ?? "pending",
    feedback: input.feedback ?? ["Please address review feedback"],
    requiredChanges: input.requiredChanges ?? [{ type: "code", instruction: "Address review feedback" }],
    constraints: input.constraints ?? [
      "Do not modify original goal.yaml",
      "Do not expand task scope",
      "Do not open a new PR",
      "Only address reviewer feedback"
    ],
    artifactPath: input.artifactPath ?? `docs/titing/${input.taskId}/pr-revision.yaml`,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  };
}

function createEnvironmentError(input: { stage: string; retryable: boolean; detail?: string }): Error {
  const error = new Error(`${input.stage} failed`);
  Object.assign(error, {
    name: "EnvironmentPreparationError",
    stage: input.stage,
    detail: input.detail ?? `${input.stage} detail`,
    retryable: input.retryable
  });
  return error;
}

function createAgent(input: Partial<AgentRecord> = {}): AgentRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: input.id ?? "agent-1",
    status: input.status ?? "idle",
    taskId: input.taskId ?? null,
    executor: input.executor ?? "codex",
    labels: input.labels ?? [],
    lastHeartbeatAt: input.lastHeartbeatAt ?? now,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now
  };
}

function createIdFactory(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `id-${counter}`;
  };
}

function formatTestBranchTimestamp(value: Date): string {
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
    String(value.getHours()).padStart(2, "0"),
    String(value.getMinutes()).padStart(2, "0"),
    String(value.getSeconds()).padStart(2, "0")
  ].join("");
}

function cloneTask(task: TitingTask | null): TitingTask | null {
  if (!task) {
    return null;
  }
  return cloneExistingTask(task);
}

function cloneExistingTask(task: TitingTask): TitingTask {
  return {
    ...task,
    constraints: [...task.constraints],
    acceptanceCriteria: [...task.acceptanceCriteria],
    metadata: { ...task.metadata }
  };
}
