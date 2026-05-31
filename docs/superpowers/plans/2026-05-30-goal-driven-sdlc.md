# Goal-Driven SDLC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Titing 2.0 as a Goal-Driven Agent Native SDLC control plane with Design/Goal approval, Goal verification, PR review, PR revision, and Release review.

**Architecture:** Keep `TaskStatus` as the execution-control state and add `WorkflowPhase` plus SDLC artifacts as the product-development state. `@titing/core` owns workflow transitions, goal reports, review decisions, and audit events; server repositories persist the state; plugins provide evidence, platform PR sync, notifications, and execution capability.

**Tech Stack:** TypeScript, Fastify, SQLite-compatible SQL through the existing `DatabaseClient`, Jest, React, Vite, Vitest, `@titing/core`, `@titing/plugin-api`.

---

## File Structure

- Modify: `packages/plugin-api/src/titing/models.ts` for SDLC domain types.
- Modify: `packages/plugin-api/src/titing/repositories.ts` for SDLC repository interfaces.
- Modify: `packages/plugin-api/src/titing/plugins.ts` for PR platform, quality evidence, notification request, and risk contracts.
- Create: `packages/core/src/titing/sdlc-state-machine.ts` for legal `WorkflowPhase` transitions.
- Create: `packages/core/src/titing/goal-verifier.ts` for deterministic `GoalReport` creation.
- Create: `packages/core/src/titing/sdlc-service.ts` for Design/Goal approval, PR revision, and release-review commands.
- Modify: `packages/core/src/titing/service-shared.ts` to inject SDLC repositories.
- Modify: `packages/core/src/titing/services.ts` to expose `services.sdlc`.
- Modify: `packages/core/src/index.ts` to export the SDLC service, verifier, and state machine.
- Create: `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql` for SDLC persistence.
- Modify: `apps/server/src/titing/repositories.ts` for SQLite repository implementations.
- Modify: `apps/server/src/titing/server.ts` for route wiring and repository construction.
- Modify: `apps/server/src/titing/ops-view.ts` for board summary fields.
- Modify: `apps/server/src/titing/plugins/workflow.ts` for approval/artifact metadata parsing.
- Modify: `apps/server/src/titing/plugins/execution.ts` to render SDLC variables into workflow prompts.
- Modify: `apps/server/src/titing/plugins/quality.ts` to expose goal criteria evidence in evaluation reports.
- Modify: `apps/web/src/App.tsx` for SDLC cards in the task detail view.
- Modify: `apps/web/src/App.spec.tsx` for SDLC board rendering coverage.
- Modify: `docs/templates/WORKFLOW_PROMPTS.example.md` with Titing 2.0 workflow metadata.
- Modify: `docs/architecture/titing-architecture-description.md`, `docs/architecture/titing-technical-design.md`, `docs/architecture/titing-api.md`, `docs/architecture/titing-database-schema.md`, and `docs/architecture/titing-open-tasks.md` to match the implemented surface.

### Task 1: Domain Contracts

**Files:**
- Modify: `packages/plugin-api/src/titing/models.ts`
- Modify: `packages/plugin-api/src/titing/repositories.ts`
- Modify: `packages/plugin-api/src/titing/plugins.ts`
- Test: `apps/server/src/titing/repositories.spec.ts`

- [ ] **Step 1: Write the failing type-contract test**

Add these imports to `apps/server/src/titing/repositories.spec.ts`:

```ts
import {
  PullRequestRecord,
  PRRevisionRecord,
  WorkflowArtifact,
  WorkflowPhaseRecord
} from "@titing/plugin-api";
```

Add this test inside `describe("PG repository JSON schema envelopes", () => { ... })`:

```ts
it("builds goal-driven SDLC records from plugin-api contracts", () => {
  const now = new Date("2026-05-30T00:00:00.000Z");
  const phase: WorkflowPhaseRecord = {
    id: "phase-1",
    taskId: "task-1",
    phase: "WaitingDesignApproval",
    status: "waiting",
    reason: "design and goal generated",
    createdAt: now,
    updatedAt: now
  };
  const artifact: WorkflowArtifact = {
    id: "artifact-goal-1",
    taskId: "task-1",
    repo: "repo-a",
    branch: "feature/task-1",
    type: "goal",
    path: "docs/titing/task-1/goal.yaml",
    schemaVersion: 1,
    metadata: { goalId: "task-1" },
    createdAt: now,
    updatedAt: now
  };
  const pullRequest: PullRequestRecord = {
    id: "pr-1",
    taskId: "task-1",
    provider: "github",
    url: "https://example.com/repo/pull/1",
    sourceBranch: "feature/task-1",
    targetBranch: "main",
    status: "waiting_review",
    goalCompletion: 100,
    riskSummary: { high: 0, medium: 1, low: 2 },
    lastSyncedAt: null,
    createdAt: now,
    updatedAt: now
  };
  const revision: PRRevisionRecord = {
    id: "rev-1",
    taskId: "task-1",
    pullRequestId: "pr-1",
    source: "review_decision",
    status: "pending",
    feedback: ["Add empty-order coverage"],
    requiredChanges: [{ type: "test", instruction: "Add empty-order coverage" }],
    constraints: ["Do not modify original goal.yaml", "Do not open a new PR"],
    artifactPath: "docs/titing/task-1/revisions/rev-1.md",
    createdAt: now,
    updatedAt: now
  };

  expect(phase.phase).toBe("WaitingDesignApproval");
  expect(artifact.type).toBe("goal");
  expect(pullRequest.goalCompletion).toBe(100);
  expect(revision.requiredChanges[0]?.type).toBe("test");
});
```

- [ ] **Step 2: Run the type-contract test and confirm failure**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: FAIL with missing exported SDLC type names from `@titing/plugin-api`.

- [ ] **Step 3: Add SDLC model types**

Append to `packages/plugin-api/src/titing/models.ts`:

```ts
export type WorkflowPhase =
  | "RequirementUnderstanding"
  | "TechnicalDesign"
  | "GoalDefinition"
  | "WaitingDesignApproval"
  | "DesignRevision"
  | "GoalExecution"
  | "GoalVerification"
  | "CreatePullRequest"
  | "WaitingPRReview"
  | "PRRevision"
  | "GoalVerificationAfterRevision"
  | "UpdatePullRequest"
  | "WaitingReleaseApproval"
  | "ReleaseDeferred"
  | "Rejected"
  | "Done";

export type WorkflowPhaseStatus = "active" | "waiting" | "completed" | "deferred" | "rejected";
export type WorkflowArtifactType = "design" | "goal" | "goal_report" | "risk_report" | "pr_description" | "revision" | "revision_report" | "release_note" | "code";

export type WorkflowPhaseRecord = {
  id: string;
  taskId: string;
  phase: WorkflowPhase;
  status: WorkflowPhaseStatus;
  reason: string;
  createdAt: Date;
  updatedAt: Date;
};

export type WorkflowArtifact = {
  id: string;
  taskId: string;
  repo: string;
  branch: string;
  type: WorkflowArtifactType;
  path: string;
  schemaVersion: number;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};

export type GoalCriterion = {
  id: string;
  description: string;
  verification: "unit_test" | "integration_test" | "contract_check" | "manual_review" | "quality_check";
};

export type GoalDefinition = {
  id: string;
  taskId: string;
  title: string;
  objective: string;
  acceptanceCriteria: GoalCriterion[];
  constraints: string[];
  nonGoals: string[];
  deliverables: WorkflowArtifactType[];
  artifactPath: string;
  createdAt: Date;
  updatedAt: Date;
};

export type GoalReport = {
  id: string;
  taskId: string;
  goalId: string;
  completion: number;
  passed: string[];
  failed: string[];
  constraintViolations: string[];
  deliverables: Record<string, "present" | "missing">;
  gapAnalysis: { reason: string; nextActions: string[] } | null;
  createdAt: Date;
};

export type RiskReport = {
  id: string;
  taskId: string;
  high: string[];
  medium: string[];
  low: string[];
  artifactPath: string;
  createdAt: Date;
};

export type PullRequestRecord = {
  id: string;
  taskId: string;
  provider: "github" | "gitlab" | "custom";
  url: string;
  sourceBranch: string;
  targetBranch: string;
  status: "draft" | "waiting_review" | "changes_requested" | "approved" | "rejected" | "merged" | "closed";
  goalCompletion: number;
  riskSummary: { high: number; medium: number; low: number };
  lastSyncedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PRRevisionRecord = {
  id: string;
  taskId: string;
  pullRequestId: string;
  source: "reviewer_comment" | "review_decision" | "task_board_comment";
  status: "pending" | "running" | "completed" | "failed";
  feedback: string[];
  requiredChanges: Array<{ type: "code" | "test" | "documentation" | "constraint"; instruction: string }>;
  constraints: string[];
  artifactPath: string;
  createdAt: Date;
  updatedAt: Date;
};

export type ReleaseReviewRecord = {
  id: string;
  taskId: string;
  pullRequestId: string;
  decision: "pending" | "approved" | "deferred" | "rejected";
  reason: string;
  createdAt: Date;
  updatedAt: Date;
};
```

- [ ] **Step 4: Add repository interfaces**

In `packages/plugin-api/src/titing/repositories.ts`, add the new model imports and append:

```ts
export interface WorkflowPhaseRepository {
  upsert(record: WorkflowPhaseRecord): Promise<void>;
  findCurrentByTaskId(taskId: string): Promise<WorkflowPhaseRecord | null>;
  listByTaskId(taskId: string): Promise<WorkflowPhaseRecord[]>;
}

export interface WorkflowArtifactRepository {
  upsert(record: WorkflowArtifact): Promise<void>;
  findByTaskId(taskId: string): Promise<WorkflowArtifact[]>;
}

export interface PullRequestRepository {
  upsert(record: PullRequestRecord): Promise<void>;
  findByTaskId(taskId: string): Promise<PullRequestRecord | null>;
}

export interface PRRevisionRepository {
  upsert(record: PRRevisionRecord): Promise<void>;
  findByPullRequestId(pullRequestId: string): Promise<PRRevisionRecord[]>;
}
```

- [ ] **Step 5: Add plugin contracts**

In `packages/plugin-api/src/titing/plugins.ts`, import `WorkflowPhase`, then append:

```ts
export type GoalVerificationEvidence = {
  criterionId: string;
  status: "passed" | "failed" | "needs_human";
  source: "quality" | "manual_review" | "artifact";
  detail: string;
};

export type RiskSuggestion = {
  level: RiskLevel;
  source: "quality" | "intelligence" | "governance";
  description: string;
  affectedPaths: string[];
};

export type PullRequestCreateInput = {
  taskId: string;
  title: string;
  body: string;
  sourceBranch: string;
  targetBranch: string;
};

export type PullRequestFeedback = {
  id: string;
  source: "reviewer_comment" | "review_decision" | "task_board_comment";
  body: string;
  required: boolean;
  createdAt: Date;
};

export type HumanReviewRequestType = "design_goal_approval" | "pr_review_feedback" | "release_approval";

export type WorkflowNotificationPayload = {
  taskId: string;
  workflowPhase: WorkflowPhase;
  requestType: HumanReviewRequestType;
  artifactPaths: string[];
  reason: string;
};

export interface PullRequestPlatformPlugin extends RuntimePlugin {
  kind: "platform";
  createPullRequest(input: PullRequestCreateInput): Promise<{ url: string; provider: "github" | "gitlab" | "custom" }>;
  updatePullRequest(input: { pullRequestUrl: string; body: string }): Promise<void>;
  syncFeedback(pullRequestUrl: string): Promise<PullRequestFeedback[]>;
}
```

- [ ] **Step 6: Verify contracts**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: PASS for the type-contract test.

- [ ] **Step 7: Commit**

```bash
git add packages/plugin-api/src/titing/models.ts packages/plugin-api/src/titing/repositories.ts packages/plugin-api/src/titing/plugins.ts apps/server/src/titing/repositories.spec.ts
git commit -m "feat: add goal-driven SDLC contracts"
```

### Task 2: Persistence And Repositories

**Files:**
- Create: `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql`
- Modify: `apps/server/src/titing/repositories.ts`
- Modify: `apps/server/src/titing/server.ts`
- Test: `apps/server/src/titing/repositories.spec.ts`

- [ ] **Step 1: Write failing repository tests**

Add `PgWorkflowArtifactRepository`, `PgWorkflowPhaseRepository`, `PgPullRequestRepository`, and `PgPrRevisionRepository` imports from `./repositories`. Add a fake in-memory `createPool` handler that records SQL and returns rows for each repository method, matching the existing repository tests.

```ts
it("writes and reads SDLC repository records with JSON envelopes", async () => {
  const now = new Date("2026-05-30T00:00:00.000Z");
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = createPool(async (sql, values) => {
    queries.push({ sql, values });
    if (sql.includes("from workflow_phases")) {
      return { rows: [{ id: "phase-1", task_id: "task-1", phase: "WaitingDesignApproval", status: "waiting", reason: "review", created_at: now.toISOString(), updated_at: now.toISOString() }] };
    }
    if (sql.includes("from workflow_artifacts")) {
      return { rows: [{ id: "artifact-1", task_id: "task-1", repo: "repo-a", branch: "feature/task-1", type: "goal", path: "docs/titing/task-1/goal.yaml", schema_version: 1, metadata_json: { schemaVersion: "2026-05-11", data: { goalId: "task-1" } }, created_at: now.toISOString(), updated_at: now.toISOString() }] };
    }
    if (sql.includes("from pull_requests")) {
      return { rows: [{ id: "pr-1", task_id: "task-1", provider: "github", url: "https://example.com/pr/1", source_branch: "feature/task-1", target_branch: "main", status: "waiting_review", goal_completion: 100, risk_summary_json: { schemaVersion: "2026-05-11", data: { high: 0, medium: 1, low: 0 } }, last_synced_at: null, created_at: now.toISOString(), updated_at: now.toISOString() }] };
    }
    if (sql.includes("from pr_revisions")) {
      return { rows: [{ id: "rev-1", task_id: "task-1", pull_request_id: "pr-1", source: "review_decision", status: "pending", feedback_json: { schemaVersion: "2026-05-11", data: ["Add tests"] }, required_changes_json: { schemaVersion: "2026-05-11", data: [{ type: "test", instruction: "Add tests" }] }, constraints_json: { schemaVersion: "2026-05-11", data: ["Do not modify original goal.yaml"] }, artifact_path: "docs/titing/task-1/revisions/rev-1.md", created_at: now.toISOString(), updated_at: now.toISOString() }] };
    }
    return { rows: [] };
  });

  await new PgWorkflowPhaseRepository(pool).upsert({ id: "phase-1", taskId: "task-1", phase: "WaitingDesignApproval", status: "waiting", reason: "review", createdAt: now, updatedAt: now });
  await new PgWorkflowArtifactRepository(pool).upsert({ id: "artifact-1", taskId: "task-1", repo: "repo-a", branch: "feature/task-1", type: "goal", path: "docs/titing/task-1/goal.yaml", schemaVersion: 1, metadata: { goalId: "task-1" }, createdAt: now, updatedAt: now });
  await new PgPullRequestRepository(pool).upsert({ id: "pr-1", taskId: "task-1", provider: "github", url: "https://example.com/pr/1", sourceBranch: "feature/task-1", targetBranch: "main", status: "waiting_review", goalCompletion: 100, riskSummary: { high: 0, medium: 1, low: 0 }, lastSyncedAt: null, createdAt: now, updatedAt: now });
  await new PgPrRevisionRepository(pool).upsert({ id: "rev-1", taskId: "task-1", pullRequestId: "pr-1", source: "review_decision", status: "pending", feedback: ["Add tests"], requiredChanges: [{ type: "test", instruction: "Add tests" }], constraints: ["Do not modify original goal.yaml"], artifactPath: "docs/titing/task-1/revisions/rev-1.md", createdAt: now, updatedAt: now });

  expect(await new PgWorkflowPhaseRepository(pool).findCurrentByTaskId("task-1")).toEqual(expect.objectContaining({ phase: "WaitingDesignApproval" }));
  expect(await new PgWorkflowArtifactRepository(pool).findByTaskId("task-1")).toEqual([expect.objectContaining({ metadata: { goalId: "task-1" } })]);
  expect(await new PgPullRequestRepository(pool).findByTaskId("task-1")).toEqual(expect.objectContaining({ riskSummary: { high: 0, medium: 1, low: 0 } }));
  expect(await new PgPrRevisionRepository(pool).findByPullRequestId("pr-1")).toEqual([expect.objectContaining({ feedback: ["Add tests"] })]);
  expect(queries.some((query) => JSON.stringify(query.values).includes("schemaVersion"))).toBe(true);
});
```

- [ ] **Step 2: Run repository tests and confirm failure**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: FAIL because the repository classes and tables do not exist.

- [ ] **Step 3: Add migration**

Create `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql`:

```sql
CREATE TABLE IF NOT EXISTS workflow_phases (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_phases_task_id ON workflow_phases(task_id);

CREATE TABLE IF NOT EXISTS workflow_artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_artifacts_task_type_path ON workflow_artifacts(task_id, type, path);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_artifacts_repo_branch_path ON workflow_artifacts(repo, branch, path);

CREATE TABLE IF NOT EXISTS pull_requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  url TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  status TEXT NOT NULL,
  goal_completion INTEGER NOT NULL,
  risk_summary_json TEXT NOT NULL,
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pull_requests_url ON pull_requests(url);

CREATE TABLE IF NOT EXISTS pr_revisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  pull_request_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  feedback_json TEXT NOT NULL,
  required_changes_json TEXT NOT NULL,
  constraints_json TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

- [ ] **Step 4: Implement repository classes**

In `apps/server/src/titing/repositories.ts`, add classes named `PgWorkflowPhaseRepository`, `PgWorkflowArtifactRepository`, `PgPullRequestRepository`, and `PgPrRevisionRepository`. Follow the existing `PgRepairGoalRepository` and `PgPluginConfigRepository` pattern: SQL insert with `on conflict`, JSON fields through `encodeJsonObject()` or `encodeJsonArray()`, and row mappers at the bottom of the file. `PgWorkflowArtifactRepository.upsert()` must first query `workflow_artifacts where repo = $1 and branch = $2 and path = $3 and task_id <> $4 limit 1`; if a row exists, throw `new TitingError("Workflow artifact path is already owned by another task")`.

- [ ] **Step 5: Wire repositories into server construction**

In `apps/server/src/titing/server.ts`, import the new `Pg*` classes. In `buildServer()`, instantiate them after `pluginConfigs`, then pass them to `new TitingServices({ ... })` as `workflowPhases`, `workflowArtifacts`, `pullRequests`, and `prRevisions`.

- [ ] **Step 6: Verify persistence**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: PASS for SDLC round-trip and JSON-envelope assertions.

Run: `npm run smoke:sqlite -w apps/server`

Expected: PASS and migration `006_goal_driven_sdlc.sql` applies on an empty SQLite database.

- [ ] **Step 7: Commit**

```bash
git add apps/server/src/titing/migrations/006_goal_driven_sdlc.sql apps/server/src/titing/repositories.ts apps/server/src/titing/repositories.spec.ts apps/server/src/titing/server.ts
git commit -m "feat: persist goal-driven SDLC records"
```

### Task 3: Workflow Parser And Approval Gates

**Files:**
- Modify: `apps/server/src/titing/plugins/workflow.ts`
- Modify: `apps/server/src/titing/plugins.spec.ts`
- Modify: `docs/templates/WORKFLOW_PROMPTS.example.md`

- [ ] **Step 1: Write the failing parser test**

In `apps/server/src/titing/plugins.spec.ts`, import `parseWorkflowDefinition` from `./plugins/workflow` and add:

```ts
it("parses approval and artifact metadata from workflow nodes", () => {
  const nodes = parseWorkflowDefinition(`
## Agents 默认执行流程
1. \`GoalDefinition\`

## 节点 Prompt 模板
### GoalDefinition
\`\`\`text
Generate goal.yaml.
\`\`\`

- \`requiresApproval: true\`
- \`loopEnabled: false\`
- \`maxLoops: 1\`
- \`nodeType: goal_definition\`
- \`artifactPath: docs/titing/{{taskId}}/goal.yaml\`
- \`exitWhen: artifact_exists\`
`);

  expect(nodes).toEqual([
    expect.objectContaining({
      name: "GoalDefinition",
      requiresApproval: true,
      nodeType: "goal_definition",
      artifactPath: "docs/titing/{{taskId}}/goal.yaml",
      exitWhen: "artifact_exists"
    })
  ]);
});
```

- [ ] **Step 2: Run parser test and confirm failure**

Run: `npm run test -w apps/server -- plugins.spec.ts`

Expected: FAIL because `parseWorkflowDefinition` is not exported and SDLC metadata is not parsed.

- [ ] **Step 3: Export and extend workflow node definitions**

In `apps/server/src/titing/plugins/workflow.ts`, replace `WorkflowNodeDefinition` with:

```ts
export type WorkflowNodeDefinition = {
  name: string;
  promptTemplate: string;
  loopEnabled: boolean;
  maxLoops: number;
  requiresApproval: boolean;
  nodeType:
    | "requirement_understanding"
    | "technical_design"
    | "goal_definition"
    | "goal_execution"
    | "goal_verification"
    | "create_pull_request"
    | "pr_revision"
    | "release_review"
    | "generic";
  artifactPath: string | null;
  exitWhen: "node_completed" | "artifact_exists" | "goal_satisfied" | "manual_approved";
};
```

Change `function parseWorkflowDefinition` to `export function parseWorkflowDefinition`, and include `...extractNodeSdlcConfig(content, nodeName)` in the returned object.

Add this helper next to `extractNodeLoopConfig()`:

```ts
function extractNodeSdlcConfig(content: string, nodeName: string): Pick<WorkflowNodeDefinition, "requiresApproval" | "nodeType" | "artifactPath" | "exitWhen"> {
  const section = extractNodeSection(content, nodeName);
  const requiresApproval = section.match(/[-*]\s+`?requiresApproval:\s*(true|false)`?/i)?.[1]?.toLowerCase() === "true";
  const nodeType = section.match(/[-*]\s+`?nodeType:\s*([a-z_]+)`?/i)?.[1] ?? "generic";
  const artifactPath = section.match(/[-*]\s+`?artifactPath:\s*([^`\n]+)`?/i)?.[1]?.trim() ?? null;
  const exitWhen = section.match(/[-*]\s+`?exitWhen:\s*([a-z_]+)`?/i)?.[1] ?? "node_completed";

  return {
    requiresApproval,
    nodeType: isWorkflowNodeType(nodeType) ? nodeType : "generic",
    artifactPath,
    exitWhen: isWorkflowExitCondition(exitWhen) ? exitWhen : "node_completed"
  };
}

function isWorkflowNodeType(value: string): value is WorkflowNodeDefinition["nodeType"] {
  return ["requirement_understanding", "technical_design", "goal_definition", "goal_execution", "goal_verification", "create_pull_request", "pr_revision", "release_review", "generic"].includes(value);
}

function isWorkflowExitCondition(value: string): value is WorkflowNodeDefinition["exitWhen"] {
  return ["node_completed", "artifact_exists", "goal_satisfied", "manual_approved"].includes(value);
}
```

- [ ] **Step 4: Update workflow template**

In `docs/templates/WORKFLOW_PROMPTS.example.md`, ensure each Titing 2.0 node uses `docs/titing/{{taskId}}/` artifact paths. Include these nodes in order: `RequirementUnderstanding`, `TechnicalDesign`, `GoalDefinition`, `GoalExecution`, `GoalVerification`, `CreatePullRequest`, `PRRevision`, `ReleaseReview`.

- [ ] **Step 5: Verify parser**

Run: `npm run test -w apps/server -- plugins.spec.ts`

Expected: PASS for workflow metadata parsing.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/titing/plugins/workflow.ts apps/server/src/titing/plugins.spec.ts docs/templates/WORKFLOW_PROMPTS.example.md
git commit -m "feat: parse goal-driven workflow metadata"
```

### Task 4: Core SDLC Services And Goal Verification

**Files:**
- Create: `packages/core/src/titing/sdlc-state-machine.ts`
- Create: `packages/core/src/titing/goal-verifier.ts`
- Create: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/service-shared.ts`
- Modify: `packages/core/src/titing/services.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [ ] **Step 1: Write failing transition and verifier tests**

In `packages/core/src/titing/services.spec.ts`, import `assertValidWorkflowPhaseTransition` and `buildGoalReport`, then add:

```ts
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
});
```

- [ ] **Step 2: Run service tests and confirm failure**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: FAIL because the SDLC state machine and verifier do not exist.

- [ ] **Step 3: Implement state machine**

Create `packages/core/src/titing/sdlc-state-machine.ts`:

```ts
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
```

- [ ] **Step 4: Implement Goal Verifier**

Create `packages/core/src/titing/goal-verifier.ts`:

```ts
import { GoalDefinition, GoalReport, WorkflowArtifact } from "@titing/plugin-api";

export type BuildGoalReportInput = {
  id: string;
  now: Date;
  goal: GoalDefinition;
  artifacts: WorkflowArtifact[];
  passedCriteria: string[];
  constraintViolations: string[];
};

export function buildGoalReport(input: BuildGoalReportInput): GoalReport {
  const passedSet = new Set(input.passedCriteria);
  const artifactTypes = new Set(input.artifacts.map((artifact) => artifact.type));
  const passed = input.goal.acceptanceCriteria.filter((criterion) => passedSet.has(criterion.id)).map((criterion) => criterion.id);
  const failed = input.goal.acceptanceCriteria.filter((criterion) => !passedSet.has(criterion.id)).map((criterion) => criterion.id);
  const deliverables = Object.fromEntries(
    input.goal.deliverables.map((type) => [type, artifactTypes.has(type) ? "present" : "missing"])
  ) as GoalReport["deliverables"];
  const missingDeliverables = Object.entries(deliverables).filter(([, status]) => status === "missing").map(([type]) => type);
  const totalChecks = input.goal.acceptanceCriteria.length + input.goal.constraints.length + input.goal.deliverables.length;
  const passedChecks = passed.length + (input.goal.constraints.length - input.constraintViolations.length) + (input.goal.deliverables.length - missingDeliverables.length);
  const completion = totalChecks === 0 ? 100 : Math.round((passedChecks / totalChecks) * 100);
  const nextActions = [
    ...failed.map((id) => `Satisfy acceptance criterion ${id}`),
    ...input.constraintViolations.map((violation) => `Resolve constraint violation: ${violation}`),
    ...missingDeliverables.map((type) => `Generate deliverable ${type}`)
  ];

  return {
    id: input.id,
    taskId: input.goal.taskId,
    goalId: input.goal.id,
    completion,
    passed,
    failed,
    constraintViolations: input.constraintViolations,
    deliverables,
    gapAnalysis: nextActions.length === 0 ? null : { reason: "Goal is not fully satisfied", nextActions },
    createdAt: input.now
  };
}
```

- [ ] **Step 5: Implement SDLC service facade**

Create `packages/core/src/titing/sdlc-service.ts` with a constructor that accepts `TitingServices`, reads current phase from `deps.workflowPhases.findCurrentByTaskId(taskId)`, calls `assertValidWorkflowPhaseTransition()`, upserts the next phase, and exposes `approveDesignGoal()`, `requestDesignRevision()`, `rejectTask()`, `startPrRevision()`, `approveRelease()`, `deferRelease()`, `rejectRelease()`, and `getTaskSdlcView()`. `startPrRevision()` must always add constraints: `Do not modify original goal.yaml`, `Do not expand task scope`, `Do not open a new PR`, and `Only address reviewer feedback`.

- [ ] **Step 6: Wire service dependencies and exports**

Add `workflowPhases`, `workflowArtifacts`, `pullRequests`, and `prRevisions` to `ServiceDependencies` in `packages/core/src/titing/service-shared.ts`. In `packages/core/src/titing/services.ts`, import `SdlcService`, add `readonly sdlc: SdlcService;`, and instantiate it in the constructor. Export new files from `packages/core/src/index.ts`.

- [ ] **Step 7: Verify core services**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for SDLC transition and Goal Verifier tests.

- [ ] **Step 8: Commit**

```bash
git add packages/core/src/titing/sdlc-state-machine.ts packages/core/src/titing/goal-verifier.ts packages/core/src/titing/sdlc-service.ts packages/core/src/titing/service-shared.ts packages/core/src/titing/services.ts packages/core/src/index.ts packages/core/src/titing/services.spec.ts
git commit -m "feat: add SDLC state machine and goal verifier"
```

### Task 5: SDLC APIs And Human Review

**Files:**
- Modify: `apps/server/src/titing/server.ts`
- Modify: `apps/server/src/titing/ops-view.ts`
- Modify: `packages/core/src/titing/human-intervention-service.ts`
- Test: `apps/server/src/titing/server.spec.ts`

- [ ] **Step 1: Write failing API test**

In `apps/server/src/titing/server.spec.ts`, add a mocked `sdlc` service to the route-service fixture and add:

```ts
it("records PR review feedback as a bounded PR revision", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/tasks/task-1/pr-revisions",
    payload: {
      pullRequestId: "pr-1",
      feedback: ["Add empty-order coverage"],
      requiredChanges: [{ type: "test", instruction: "Add empty-order coverage" }]
    }
  });

  expect(response.statusCode).toBe(201);
  expect(response.json()).toMatchObject({
    taskId: "task-1",
    pullRequestId: "pr-1",
    status: "pending",
    constraints: [
      "Do not modify original goal.yaml",
      "Do not expand task scope",
      "Do not open a new PR",
      "Only address reviewer feedback"
    ]
  });
});
```

- [ ] **Step 2: Run API test and confirm failure**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: FAIL because SDLC routes are not registered.

- [ ] **Step 3: Extend route service type**

In `apps/server/src/titing/server.ts`, add `"sdlc"` to the `RouteServices` `Pick<TitingServices, ...>` union.

- [ ] **Step 4: Add SDLC routes**

In `wireRoutes()`, add:

```ts
fastify.get("/api/tasks/:id/sdlc", async (request: FastifyRequest) => {
  const params = request.params as { id: string };
  return state.services.sdlc.getTaskSdlcView(params.id);
});

fastify.post("/api/tasks/:id/design-approval", async (request: FastifyRequest) => {
  const params = request.params as { id: string };
  const body = request.body as { decision: "approved" | "changes_requested" | "rejected"; reason: string };
  if (body.decision === "approved") return state.services.sdlc.approveDesignGoal(params.id, body.reason);
  if (body.decision === "changes_requested") return state.services.sdlc.requestDesignRevision(params.id, body.reason);
  return state.services.sdlc.rejectTask(params.id, body.reason);
});

fastify.post("/api/tasks/:id/pr-revisions", async (request: FastifyRequest, reply: FastifyReply) => {
  const params = request.params as { id: string };
  const body = request.body as {
    pullRequestId: string;
    feedback: string[];
    requiredChanges: Array<{ type: "code" | "test" | "documentation" | "constraint"; instruction: string }>;
  };
  const revision = await state.services.sdlc.startPrRevision(params.id, body);
  return reply.code(201).send(revision);
});

fastify.post("/api/tasks/:id/release-review", async (request: FastifyRequest) => {
  const params = request.params as { id: string };
  const body = request.body as { decision: "approved" | "deferred" | "rejected"; reason: string };
  if (body.decision === "approved") return state.services.sdlc.approveRelease(params.id, body.reason);
  if (body.decision === "deferred") return state.services.sdlc.deferRelease(params.id, body.reason);
  return state.services.sdlc.rejectRelease(params.id, body.reason);
});
```

- [ ] **Step 5: Reuse HumanReview**

In `packages/core/src/titing/human-intervention-service.ts`, type review requests with `HumanReviewRequestType` and use existing `HumanReview` rows for `design_goal_approval`, `pr_review_feedback`, and `release_approval`. Do not add a separate human-review table.

- [ ] **Step 6: Verify APIs**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: PASS for SDLC route tests.

- [ ] **Step 7: Commit**

```bash
git add apps/server/src/titing/server.ts apps/server/src/titing/ops-view.ts packages/core/src/titing/human-intervention-service.ts apps/server/src/titing/server.spec.ts
git commit -m "feat: expose SDLC review and revision APIs"
```

### Task 6: Console Board And Documentation

**Files:**
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/App.spec.tsx`
- Modify: `docs/templates/WORKFLOW_PROMPTS.example.md`
- Modify: `docs/architecture/titing-architecture-description.md`
- Modify: `docs/architecture/titing-technical-design.md`
- Modify: `docs/architecture/titing-api.md`
- Modify: `docs/architecture/titing-database-schema.md`
- Modify: `docs/architecture/titing-open-tasks.md`

- [ ] **Step 1: Write frontend test**

In `apps/web/src/App.spec.tsx`, extend the fetch mock so `url.endsWith("/tasks/task-1/sdlc")` returns:

```ts
return jsonResponse({
  currentPhase: { phase: "WaitingDesignApproval", status: "waiting" },
  artifacts: [],
  pullRequest: null,
  revisions: []
});
```

Add:

```tsx
it("renders SDLC review cards for a task", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Fix build"));

  expect(await screen.findByText("Design Review")).toBeInTheDocument();
  expect(screen.getByText("Goal Execution")).toBeInTheDocument();
  expect(screen.getByText("PR Review")).toBeInTheDocument();
  expect(screen.getByText("Release Review")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run frontend test and confirm failure**

Run: `npm run test -w apps/web`

Expected: FAIL because SDLC cards do not exist.

- [ ] **Step 3: Add frontend SDLC data types and fetch**

In `apps/web/src/App.tsx`, add `SdlcView` type with `currentPhase`, `artifacts`, `pullRequest`, and `revisions`. Add `const [sdlcViews, setSdlcViews] = useState<Record<string, SdlcView>>({});`. When task details are loaded for a selected task, also fetch `${API_BASE}/tasks/${taskId}/sdlc` and store it in `sdlcViews[taskId]`.

- [ ] **Step 4: Add board sections**

In the selected task detail view in `apps/web/src/App.tsx`, render:

```tsx
const sdlcSections = [
  { title: "Design Review", metric: sdlcView?.currentPhase?.phase === "WaitingDesignApproval" ? "Waiting" : "Ready" },
  { title: "Goal Execution", metric: sdlcView?.currentPhase?.phase ?? "Not started" },
  { title: "PR Review", metric: sdlcView?.pullRequest?.status ?? "No PR" },
  { title: "Release Review", metric: sdlcView?.currentPhase?.phase === "WaitingReleaseApproval" ? "Waiting" : "Not ready" }
];
```

Render each item as a compact repeated card consistent with the existing dashboard styling. Keep button text and headings short enough for mobile widths.

- [ ] **Step 5: Update architecture docs**

Make these concrete doc edits:

- `docs/architecture/titing-architecture-description.md`: add an SDLC control-plane subsection that lists `WorkflowPhase`, `WorkflowArtifact`, `GoalReport`, `PullRequestRecord`, and `PRRevisionRecord`.
- `docs/architecture/titing-technical-design.md`: add the legal transition table from `sdlc-state-machine.ts`.
- `docs/architecture/titing-api.md`: document `GET /api/tasks/:id/sdlc`, `POST /api/tasks/:id/design-approval`, `POST /api/tasks/:id/pr-revisions`, and `POST /api/tasks/:id/release-review`.
- `docs/architecture/titing-database-schema.md`: document `workflow_phases`, `workflow_artifacts`, `pull_requests`, and `pr_revisions`.
- `docs/architecture/titing-open-tasks.md`: move organization-level permissions, multi-tenant isolation, multi-PR release orchestration, cross-repo transactions, auto-merge, and replacing human PR review to future work.

- [ ] **Step 6: Verify frontend and build**

Run: `npm run test -w apps/web`

Expected: PASS for the SDLC board test.

Run: `npm run build`

Expected: PASS for server TypeScript build and web production build.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/App.tsx apps/web/src/App.spec.tsx docs/templates/WORKFLOW_PROMPTS.example.md docs/architecture/titing-architecture-description.md docs/architecture/titing-technical-design.md docs/architecture/titing-api.md docs/architecture/titing-database-schema.md docs/architecture/titing-open-tasks.md
git commit -m "feat: add SDLC board and documentation"
```

## Final Verification

- [ ] Run: `npm run test -w apps/server`

Expected: PASS for all server Jest tests.

- [ ] Run: `npm run test -w apps/web`

Expected: PASS for all web Vitest tests.

- [ ] Run: `npm run smoke:sqlite -w apps/server`

Expected: PASS for SQLite migration and API smoke test.

- [ ] Run: `npm run build`

Expected: PASS for server and web builds.

- [ ] Compare the implementation with `docs/architecture/titing-2-goal-driven-sdlc.md`

Expected: every success standard in section 12 is implemented, and every section 13 non-goal remains outside the implementation.

## Rollback Plan

1. Revert the console SDLC board and SDLC HTTP routes while leaving core types in place.
2. Revert workflow parser metadata support and restore legacy `WORKFLOW_PROMPTS.md` behavior.
3. Revert `SdlcService`, `buildGoalReport()`, and workflow phase validation exports.
4. Keep migration numbering stable; if migration 006 has run in any shared environment, add a compensating migration that removes read paths instead of deleting migration 006.
5. Update architecture docs so they describe the remaining implemented surface only.
