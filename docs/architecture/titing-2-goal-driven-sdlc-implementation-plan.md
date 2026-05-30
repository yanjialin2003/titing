# Titing 2.0 Goal-Driven SDLC 实施计划

> **面向 agentic workers：** 必须使用 `superpowers:subagent-driven-development`（推荐）或 `superpowers:executing-plans` 按任务逐项执行本计划。步骤使用 checkbox（`- [ ]`）语法追踪进度。

**Goal:** 将 Titing 从当前任务执行控制器演进为 Goal-Driven Agent Native SDLC 控制平面，支持 Design/Goal 审核、Goal Loop、PR Review、PR Revision Loop 和 Release Review。

**Architecture:** 保留现有 `TaskStatus` 作为执行控制状态，新增 `WorkflowPhase` 与 SDLC 领域对象承载研发流程语义。Core 拥有状态合法性、Goal 判定、审核闭环和事件写入；PR/MR、通知、风险增强和执行工具保持插件化。

**Tech Stack:** TypeScript、Fastify、SQLite、Jest、React、Vite、Vitest、`@titing/core`、`@titing/plugin-api`。

---

## 文件结构

计划修改或新增以下文件：

- Modify: `packages/plugin-api/src/titing/models.ts`，新增 SDLC 类型定义。
- Modify: `packages/plugin-api/src/titing/plugins.ts`，扩展 `quality`、`intelligence`、`platform`、`notification` 插件契约。
- Create: `packages/core/src/titing/sdlc-state-machine.ts`，定义 `WorkflowPhase` 合法流转。
- Create: `packages/core/src/titing/goal-verifier.ts`，根据 `goal.yaml`、quality evidence 和产物引用生成 `GoalReport`。
- Create: `packages/core/src/titing/sdlc-service.ts`，编排 Design/Goal approval、PR revision 和 release review。
- Modify: `packages/core/src/index.ts`，导出新增服务与状态机。
- Modify: `packages/core/src/titing/services.ts`，挂载 `sdlc` facade。
- Create: `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql`，新增 SDLC 表。
- Modify: `apps/server/src/titing/repositories.ts`，新增 SDLC repository 映射。
- Modify: `apps/server/src/titing/server.ts`，注册 SDLC API。
- Modify: `apps/server/src/titing/ops-view.ts`，新增 SDLC 看板聚合字段。
- Modify: `apps/server/src/titing/plugins/workflow.ts`，解析 `requiresApproval`、`artifactPath`、`nodeType`、`exitWhen`。
- Modify: `apps/server/src/titing/plugins/execution.ts`，注入 Goal/Revision 上下文。
- Modify: `apps/server/src/titing/plugins/quality.ts`，输出 Goal Verifier 可消费的 acceptance evidence。
- Modify: `apps/web/src/App.tsx`，新增 SDLC 看板卡片。
- Modify: `apps/web/src/App.spec.tsx`，覆盖 SDLC 看板渲染。
- Modify: `docs/templates/WORKFLOW_PROMPTS.example.md`，更新 Titing 2.0 推荐 workflow。
- Modify: `docs/architecture/titing-architecture-description.md`、`docs/architecture/titing-technical-design.md`、`docs/architecture/titing-api.md`、`docs/architecture/titing-database-schema.md`、`docs/architecture/titing-open-tasks.md`，同步架构、API、schema 和后续任务。

## Task 1: Domain Contracts

**Files:**
- Modify: `packages/plugin-api/src/titing/models.ts`
- Modify: `packages/plugin-api/src/titing/plugins.ts`
- Test: `apps/server/src/titing/repositories.spec.ts`

- [ ] **Step 1: Write failing contract tests**

在 `apps/server/src/titing/repositories.spec.ts` 新增类型导入与对象 shape 测试。该测试必须从 `@titing/plugin-api` 导入新增类型，确保当前代码先失败：

```ts
import { WorkflowArtifact, WorkflowPhaseRecord } from "@titing/plugin-api";

it("builds goal-driven SDLC records", () => {
  const phase: WorkflowPhaseRecord = {
    id: "phase_001",
    taskId: "task_001",
    phase: "WaitingDesignApproval",
    status: "waiting",
    reason: "design and goal generated",
    createdAt: new Date("2026-05-30T00:00:00.000Z"),
    updatedAt: new Date("2026-05-30T00:00:00.000Z")
  };
  const artifact: WorkflowArtifact = {
    id: "artifact_goal_001",
    taskId: "task_001",
    repo: "frontend/order-web",
    branch: "feature/task_001",
    type: "goal",
    path: "docs/titing/task_001/goal.yaml",
    schemaVersion: 1,
    metadata: { goalId: "task_001" },
    createdAt: new Date("2026-05-30T00:00:00.000Z"),
    updatedAt: new Date("2026-05-30T00:00:00.000Z")
  };

  expect(phase.phase).toBe("WaitingDesignApproval");
  expect(artifact.path).toBe("docs/titing/task_001/goal.yaml");
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: FAIL because SDLC records are not typed or persisted yet.

- [ ] **Step 3: Add SDLC model types**

在 `packages/plugin-api/src/titing/models.ts` 新增：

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
export type WorkflowArtifactType = "design" | "goal" | "goal_report" | "risk_report" | "pr_description" | "revision" | "revision_report" | "release_note";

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
  successDefinition: string[];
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
```

- [ ] **Step 4: Add plugin capability contracts**

在 `packages/plugin-api/src/titing/plugins.ts` 中把能力映射到现有 `PluginKind`：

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

export interface PullRequestPlatformPlugin extends RuntimePlugin {
  kind: "platform";
  createPullRequest(input: PullRequestCreateInput): Promise<{ url: string; provider: "github" | "gitlab" | "custom" }>;
  updatePullRequest(input: { pullRequestUrl: string; body: string }): Promise<void>;
  syncFeedback(pullRequestUrl: string): Promise<PullRequestFeedback[]>;
}
```

同时扩展现有插件输出语义，不新增平行 kind：

- `QualityCheckPlugin.evaluate()` 的 `EvaluationReport.evidence.goalCriteria` 返回 `GoalVerificationEvidence[]`。
- `IntelligencePlugin.classifyRisk()` 和 `summarizeFailure()` 的结果进入 `RiskSuggestion[]`，由 core 汇总成 `RiskReport`。
- `NotificationPlugin.notifyHumanReview()` 负责发送 `design_goal_approval`、`pr_review_feedback`、`release_approval` 三类人工审核请求。
- `PlatformPlugin` 可以通过扩展接口实现 `PullRequestPlatformPlugin`，仍由 `PluginRuntime` 的 capability/priority 选择。

- [ ] **Step 5: Verify contracts**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: PASS for type-level additions once tests are adapted to current repository setup.

- [ ] **Step 6: Commit**

```bash
git add packages/plugin-api/src/titing/models.ts packages/plugin-api/src/titing/plugins.ts apps/server/src/titing/repositories.spec.ts
git commit -m "$(cat <<'EOF'
feat: add goal-driven SDLC domain contracts

EOF
)"
```

## Task 2: Persistence And Repositories

**Files:**
- Create: `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql`
- Modify: `apps/server/src/titing/repositories.ts`
- Modify: `apps/server/src/titing/server.ts`
- Test: `apps/server/src/titing/repositories.spec.ts`

- [ ] **Step 1: Write failing repository tests**

在 `apps/server/src/titing/repositories.spec.ts` 添加 `workflowPhases.findCurrentByTaskId()`、`workflowArtifacts.findByTaskId()`、`pullRequests.findByTaskId()`、`prRevisions.findByPullRequestId()` 的 round-trip 测试。

- [ ] **Step 2: Run tests to verify failure**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: FAIL with missing repository methods or missing tables.

- [ ] **Step 3: Add migration**

创建 `apps/server/src/titing/migrations/006_goal_driven_sdlc.sql`：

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

在 `apps/server/src/titing/repositories.ts` 新增 `PgWorkflowPhaseRepository`、`PgWorkflowArtifactRepository`、`PgPullRequestRepository`、`PgPrRevisionRepository`，沿用现有 `Pg*` 命名和 JSON envelope 读写风格。`PgWorkflowArtifactRepository.upsert()` 必须在写入前校验同一 `repo + branch + path` 未被其它 `taskId` 占用；如果冲突，抛出 `TitingError`，避免两个任务写同一产物路径。

- [ ] **Step 5: Wire repositories**

在 `apps/server/src/titing/server.ts` 的 repository bundle 中挂载 `workflowPhases`、`workflowArtifacts`、`pullRequests`、`prRevisions`。

- [ ] **Step 6: Verify persistence**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: PASS for SDLC round-trip tests.

Run: `npm run smoke:sqlite -w apps/server`

Expected: PASS and migration `006_goal_driven_sdlc.sql` applies to an empty SQLite database.

- [ ] **Step 7: Commit**

```bash
git add apps/server/src/titing/migrations/006_goal_driven_sdlc.sql apps/server/src/titing/repositories.ts apps/server/src/titing/repositories.spec.ts apps/server/src/titing/server.ts
git commit -m "$(cat <<'EOF'
feat: persist goal-driven SDLC records

EOF
)"
```

## Task 3: Workflow Parser And Approval Gates

**Files:**
- Modify: `apps/server/src/titing/plugins/workflow.ts`
- Modify: `apps/server/src/titing/plugins.spec.ts`
- Modify: `docs/templates/WORKFLOW_PROMPTS.example.md`

- [ ] **Step 1: Write parser test**

在 `apps/server/src/titing/plugins.spec.ts` 新增。当前 `parseWorkflowDefinition()` 不是公开函数，因此先把测试写在同文件已有公开入口附近，或在 Step 3 中显式导出该函数；测试在导出与字段实现前必须失败：

```ts
it("parses approval and artifact settings from WORKFLOW_PROMPTS nodes", () => {
  const nodes = parseWorkflowDefinition(`
## Agents 默认执行流程
1. \`GoalDefinition\`

## 节点 Prompt 模板
### GoalDefinition
\`\`\`text
生成 goal.yaml。
\`\`\`

- \`requiresApproval: true\`
- \`loopEnabled: false\`
- \`maxLoops: 1\`
- \`nodeType: goal_definition\`
- \`artifactPath: docs/titing/{{taskId}}/goal.yaml\`
- \`exitWhen: artifact_exists\`
`);

  expect(nodes[0]).toMatchObject({
    name: "GoalDefinition",
    requiresApproval: true,
    nodeType: "goal_definition",
    artifactPath: "docs/titing/{{taskId}}/goal.yaml",
    exitWhen: "artifact_exists"
  });
});
```

- [ ] **Step 2: Run parser test to verify failure**

Run: `npm run test -w apps/server -- plugins.spec.ts`

Expected: FAIL because SDLC node metadata is not parsed.

- [ ] **Step 3: Extend node definition**

在 `workflow.ts` 中扩展 `WorkflowNodeDefinition`：

```ts
export type WorkflowNodeDefinition = {
  name: string;
  promptTemplate: string;
  loopEnabled: boolean;
  maxLoops: number;
  requiresApproval: boolean;
  nodeType: "requirement_understanding" | "technical_design" | "goal_definition" | "goal_execution" | "goal_verification" | "create_pull_request" | "pr_revision" | "release_review" | "generic";
  artifactPath: string | null;
  exitWhen: "node_completed" | "artifact_exists" | "goal_satisfied" | "manual_approved";
};
```

同时把 `parseWorkflowDefinition()` 从文件内函数改为具名导出：

```ts
export function parseWorkflowDefinition(content: string): WorkflowNodeDefinition[] {
  const orderedNodeNames = resolveOrderedWorkflowNodeNames(content);
  if (orderedNodeNames.length === 0) {
    throw new Error("No workflow nodes found in WORKFLOW_PROMPTS.md default workflow section");
  }
  return orderedNodeNames.map((nodeName) => ({
    name: nodeName,
    promptTemplate: extractNodePromptTemplate(content, nodeName),
    ...extractNodeLoopConfig(content, nodeName),
    ...extractNodeSdlcConfig(content, nodeName)
  }));
}
```

- [ ] **Step 4: Update workflow template**

在 `docs/templates/WORKFLOW_PROMPTS.example.md` 中使用 `docs/titing/{{taskId}}/` 作为默认产物命名空间，避免多任务覆盖。

- [ ] **Step 5: Verify parser**

Run: `npm run test -w apps/server -- plugins.spec.ts`

Expected: PASS for workflow metadata parsing.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/titing/plugins/workflow.ts apps/server/src/titing/plugins.spec.ts docs/templates/WORKFLOW_PROMPTS.example.md
git commit -m "$(cat <<'EOF'
feat: parse goal-driven workflow node metadata

EOF
)"
```

## Task 4: SDLC Services And Goal Verification

**Files:**
- Create: `packages/core/src/titing/sdlc-state-machine.ts`
- Create: `packages/core/src/titing/goal-verifier.ts`
- Create: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/src/titing/services.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [ ] **Step 1: Write failing transition and verifier tests**

在 `packages/core/src/titing/services.spec.ts` 新增：

```ts
it("allows PR revision without changing the original goal", () => {
  assertValidWorkflowPhaseTransition("WaitingPRReview", "PRRevision");
  assertValidWorkflowPhaseTransition("PRRevision", "GoalVerificationAfterRevision");
  assertValidWorkflowPhaseTransition("GoalVerificationAfterRevision", "UpdatePullRequest");
  assertValidWorkflowPhaseTransition("UpdatePullRequest", "WaitingPRReview");
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: FAIL because `assertValidWorkflowPhaseTransition()` is not implemented.

- [ ] **Step 3: Implement SDLC state machine**

创建 `packages/core/src/titing/sdlc-state-machine.ts`：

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

创建 `packages/core/src/titing/goal-verifier.ts`，输入 `GoalDefinition`、`WorkflowArtifact[]`、通过的 criterion id 和 constraint violations，输出 `GoalReport`。完成度公式为 `(passedCriteria + presentDeliverables + unviolatedConstraints) / totalChecks`。

- [ ] **Step 5: Implement SDLC service facade**

创建 `packages/core/src/titing/sdlc-service.ts`，提供 `approveDesignGoal()`、`requestDesignRevision()`、`rejectTask()`、`recordGoalReport()`、`startPrRevision()`、`rejectPullRequest()`、`approveRelease()`、`deferRelease()`、`rejectRelease()`，并在每个方法中调用 `assertValidWorkflowPhaseTransition()`。

- [ ] **Step 6: Verify services**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for SDLC transition and Goal Verifier tests.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/titing/sdlc-state-machine.ts packages/core/src/titing/goal-verifier.ts packages/core/src/titing/sdlc-service.ts packages/core/src/index.ts packages/core/src/titing/services.ts packages/core/src/titing/services.spec.ts
git commit -m "$(cat <<'EOF'
feat: add SDLC state machine and goal verifier

EOF
)"
```

## Task 5: PR Revision APIs And Human Review

**Files:**
- Modify: `apps/server/src/titing/server.ts`
- Modify: `apps/server/src/titing/ops-view.ts`
- Modify: `packages/core/src/titing/human-intervention-service.ts`
- Test: `apps/server/src/titing/server.spec.ts`

- [ ] **Step 1: Write failing API test**

在 `apps/server/src/titing/server.spec.ts` 新增：

```ts
it("records PR review feedback as a bounded PR revision", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/tasks/task_001/pr-revisions",
    payload: {
      pullRequestId: "pr_001",
      feedback: ["补充空订单场景"],
      requiredChanges: [{ type: "test", instruction: "补充空订单场景" }]
    }
  });

  expect(response.statusCode).toBe(201);
  expect(response.json()).toMatchObject({
    taskId: "task_001",
    status: "pending",
    constraints: ["不修改原始 goal.yaml", "不扩大任务范围", "不新开 PR", "只处理 reviewer feedback"]
  });
});
```

- [ ] **Step 2: Run API test to verify failure**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: FAIL because PR revision route does not exist.

- [ ] **Step 3: Add SDLC API routes**

在 `apps/server/src/titing/server.ts` 增加：

```ts
app.get("/api/tasks/:id/sdlc", async (request, reply) => {
  const { id } = request.params as { id: string };
  return reply.send(await services.sdlc.getTaskSdlcView(id));
});

app.post("/api/tasks/:id/design-approval", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = request.body as { decision: "approved" | "changes_requested" | "rejected"; reason: string };
  const result = body.decision === "approved"
    ? await services.sdlc.approveDesignGoal(id, body.reason)
    : body.decision === "changes_requested"
      ? await services.sdlc.requestDesignRevision(id, body.reason)
      : await services.sdlc.rejectTask(id, body.reason);
  return reply.send(result);
});

app.post("/api/tasks/:id/pr-revisions", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = request.body as {
    pullRequestId: string;
    feedback: string[];
    requiredChanges: Array<{ type: "code" | "test" | "documentation" | "constraint"; instruction: string }>;
  };
  const revision = await services.sdlc.startPrRevision(id, body);
  return reply.code(201).send(revision);
});
```

再新增发布审核 API：

```ts
app.post("/api/tasks/:id/release-review", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = request.body as { decision: "approved" | "deferred" | "rejected"; reason: string };
  const result = body.decision === "approved"
    ? await services.sdlc.approveRelease(id, body.reason)
    : body.decision === "deferred"
      ? await services.sdlc.deferRelease(id, body.reason)
      : await services.sdlc.rejectRelease(id, body.reason);
  return reply.send(result);
});
```

- [ ] **Step 4: Reuse HumanReview**

在 `packages/core/src/titing/human-intervention-service.ts` 中约束 `requestType` 使用 `design_goal_approval`、`pr_review_feedback`、`release_approval`，不要新增平行人工审核模型。

- [ ] **Step 5: Verify APIs**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: PASS for SDLC route tests.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/titing/server.ts apps/server/src/titing/ops-view.ts packages/core/src/titing/human-intervention-service.ts apps/server/src/titing/server.spec.ts
git commit -m "$(cat <<'EOF'
feat: expose SDLC review and revision APIs

EOF
)"
```

## Task 6: Console Board And Documentation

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

在 `apps/web/src/App.spec.tsx` 新增：

```tsx
it("renders SDLC review cards for a task", async () => {
  render(<App />);

  expect(await screen.findByText("Design Review")).toBeInTheDocument();
  expect(await screen.findByText("Goal Execution")).toBeInTheDocument();
  expect(await screen.findByText("PR Review")).toBeInTheDocument();
  expect(await screen.findByText("Release Review")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run frontend test to verify failure**

Run: `npm run test -w apps/web`

Expected: FAIL because SDLC cards do not exist.

- [ ] **Step 3: Add board sections**

在 `apps/web/src/App.tsx` 任务详情区域新增：

```tsx
const sdlcSections = [
  { title: "Design Review", description: "审核 design.md、goal.yaml、风险提示与待确认项。" },
  { title: "Goal Execution", description: "展示 Goal 完成度、gap analysis、repair iteration 和自动化检查结果。" },
  { title: "PR Review", description: "展示 PR 地址、Risk Report、Diff 摘要、Reviewer feedback 和 Revision 历史。" },
  { title: "Release Review", description: "确认发布说明、回滚方案、风险接受情况和最终审核项。" }
];
```

- [ ] **Step 4: Update architecture docs**

同步以下文档：

- `docs/architecture/titing-architecture-description.md`：新增 Titing 2.0 SDLC 模块。
- `docs/architecture/titing-technical-design.md`：说明双层生命周期和 SDLC runtime。
- `docs/architecture/titing-api.md`：新增 SDLC API。
- `docs/architecture/titing-database-schema.md`：新增 SDLC 表。
- `docs/architecture/titing-open-tasks.md`：更新后续增强项。

- [ ] **Step 5: Verify frontend and build**

Run: `npm run test -w apps/web`

Expected: PASS for SDLC board tests.

Run: `npm run build`

Expected: PASS for server TypeScript build and web production build.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/App.tsx apps/web/src/App.spec.tsx docs/templates/WORKFLOW_PROMPTS.example.md docs/architecture/titing-architecture-description.md docs/architecture/titing-technical-design.md docs/architecture/titing-api.md docs/architecture/titing-database-schema.md docs/architecture/titing-open-tasks.md
git commit -m "$(cat <<'EOF'
feat: add SDLC board and documentation

EOF
)"
```

## Final Verification

- [ ] Run: `npm run test -w apps/server`

Expected: PASS for server Jest tests.

- [ ] Run: `npm run test -w apps/web`

Expected: PASS for web Vitest tests.

- [ ] Run: `npm run smoke:sqlite -w apps/server`

Expected: PASS for SQLite migration and API smoke test.

- [ ] Run: `npm run build`

Expected: PASS for server and web builds.

- [ ] Review changed docs against `docs/architecture/titing-2-goal-driven-sdlc.md` and confirm every Titing 2.0 requirement is implemented or explicitly listed as a non-goal.

## Rollback Plan

如果实现引入不可接受风险，按以下顺序回滚：

1. 回滚 console board 和 SDLC API routes，保留 domain types 不对外暴露。
2. 回滚 `workflow.ts` 的新增 parser 字段，恢复旧 `WORKFLOW_PROMPTS.md` 兼容行为。
3. 回滚 SDLC service 和 state machine。
4. 保留 migration 文件但新增补偿 migration 禁用读路径，避免已运行环境出现 migration 序号回退问题。
5. 回滚文档中宣称已落地的部分，只保留目标设计说明。
