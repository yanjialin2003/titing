# Goal-Driven SDLC Remaining Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the unfinished Titing 2.0 Goal-Driven Agent Native SDLC control plane described in `docs/architecture/titing-2-goal-driven-sdlc.md`.

**Architecture:** Keep `TaskStatus` as the execution-control lifecycle and make `WorkflowPhase` the SDLC lifecycle. Core owns phase transitions, artifact records, goal verification decisions, review loops, risk/report generation, and audit events; plugins provide replaceable execution, quality, platform, and notification capabilities without writing final SDLC state directly.

**Tech Stack:** TypeScript, Fastify, SQLite, Jest, React, Vite, Vitest, `@titing/core`, `@titing/plugin-api`.

---

## Current Baseline

As of 2026-05-30, these Titing 2.0 pieces already exist and should be reused:

- `WorkflowPhase`, `WorkflowArtifact`, `GoalDefinition`, `GoalReport`, `RiskReport`, `PullRequestRecord`, `PRRevisionRecord`, and `ReleaseReviewRecord` types in `packages/plugin-api/src/titing/models.ts`.
- SDLC tables for `workflow_phases`, `workflow_artifacts`, `pull_requests`, and `pr_revisions`.
- `SdlcService` with design approval, goal report phase progression, PR revision start, and release phase methods.
- Workflow prompt metadata parsing in `apps/server/src/titing/plugins/workflow.ts`.
- Thin HTTP routes for `/api/tasks/:id/sdlc`, `/design-approval`, `/pr-revisions`, and `/release-review`.
- A shallow frontend SDLC summary strip in `apps/web/src/App.tsx`.

The remaining work is not more type scaffolding. It is wiring the end-to-end SDLC runtime so every task can move from requirement to design/goal approval, goal execution, PR review, PR revision, release review, and final completion with durable artifacts and audit events.

## File Map

- Modify: `packages/plugin-api/src/titing/repositories.ts` for release review and goal definition/report persistence ports if they are persisted as typed records rather than only artifacts.
- Modify: `packages/core/src/titing/services.ts` to initialize SDLC phase and expose orchestration entry points.
- Modify: `packages/core/src/titing/sdlc-service.ts` to add artifact recording, human review requests, PR creation/update, release review persistence, and structured event emission.
- Modify: `packages/core/src/titing/goal-verifier.ts` or create `packages/core/src/titing/goal-definition.ts` for parsing/normalizing `goal.yaml`.
- Create: `packages/core/src/titing/risk-report.ts` for core-owned risk report aggregation.
- Modify: `packages/core/src/titing/service-execution.ts` and/or `apps/server/src/titing/plugins/execution.ts` to honor SDLC workflow gates and artifact exit conditions.
- Modify: `apps/server/src/titing/repositories.ts` and migrations for release review persistence and any missing goal/report records.
- Modify: `apps/server/src/titing/server.ts` for richer SDLC APIs and validation.
- Modify: `apps/server/src/titing/ops-view.ts` for SDLC and risk/review aggregates.
- Modify: `apps/web/src/App.tsx`, `apps/web/src/App.spec.tsx`, and `apps/web/src/styles.css` for the real SDLC board.
- Modify: `docs/architecture/titing-open-tasks.md` and SDLC architecture docs once behavior lands.

## Sprint 1: SDLC Lifecycle Initialization

**Goal:** Every task starts with an explicit current `WorkflowPhase`, and phase changes are visible through APIs, logs, and events.

**Demo/Validation:**
- Create a task through `POST /api/tasks`.
- `GET /api/tasks/:id/sdlc` returns `RequirementUnderstanding` as current phase.
- Execution logs/SSE include a workflow phase event for the initial phase.

### Task 1.1: Initialize WorkflowPhase On Task Creation

**Files:**
- Modify: `packages/core/src/titing/services.ts`
- Test: `packages/core/src/titing/services.spec.ts`
- Test: `apps/server/src/titing/server.spec.ts`

- [x] **Step 1: Write the failing service test**

Add a test that creates a manual task and asserts `workflowPhases.findCurrentByTaskId(task.id)` returns `RequirementUnderstanding`.

- [x] **Step 2: Run the focused test**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: FAIL because `createTask()` currently writes only the task and task transition.

- [x] **Step 3: Implement initial phase write**

In `TitingServices.createTask()`, after `tasks.create(task)` succeeds, upsert a `WorkflowPhaseRecord`:

```ts
await this.deps.workflowPhases.upsert({
  id: this.support.createId(),
  taskId: task.id,
  phase: "RequirementUnderstanding",
  status: "active",
  reason: "Task created",
  createdAt: now,
  updatedAt: now
});
```

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for the new lifecycle initialization test.

### Task 1.2: Emit Structured Phase Events

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/services.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write the failing event test**

Assert that phase initialization and `approveDesignGoal()` publish an event with:

```ts
{
  eventType: "workflow.phase_changed",
  taskId: "task-1",
  data: {
    schemaVersion: 1,
    workflowPhase: "GoalExecution"
  }
}
```

- [x] **Step 2: Implement event helper**

Add a private helper in `SdlcService` or `ServiceSupport` that publishes `workflow.phase_changed` whenever a workflow phase is created or changed.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS, with both initial and transition events recorded.

## Sprint 2: Durable Artifact Registry

**Goal:** Core records all SDLC artifacts (`design.md`, `goal.yaml`, `goal_report.json`, `risk_report.md`, `pr.md`, revision reports) with stable paths and conflict protection.

**Demo/Validation:**
- A task can record design and goal artifacts under `docs/titing/{taskId}/`.
- A second task cannot claim the same `repo + branch + path`.
- `GET /api/tasks/:id/sdlc` returns artifact records with type/path/schema metadata.

### Task 2.1: Add Artifact Recording API In Core

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing tests for artifact registration**

Test `recordArtifact(taskId, input)` for `design`, `goal`, and `goal_report` records.

- [x] **Step 2: Implement `recordArtifact()`**

Add an SdlcService method that:

- Loads the task.
- Builds the default path `docs/titing/${taskId}/${filename}` when no path is supplied.
- Writes through `workflowArtifacts.upsert()`.
- Emits `workflow.artifact_created` or `workflow.artifact_updated`.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for artifact registration and event emission.

### Task 2.2: Wire Workflow Node Artifact Exit Conditions

**Files:**
- Modify: `apps/server/src/titing/plugins/execution.ts`
- Modify: `apps/server/src/titing/plugins/workflow.ts`
- Test: `apps/server/src/titing/plugins.spec.ts`

- [x] **Step 1: Write failing execution metadata test**

Given a workflow node with `artifactPath: docs/titing/{{taskId}}/goal.yaml` and `exitWhen: artifact_exists`, assert node metadata includes rendered artifact paths and exit conditions in `ExecutionResult.metadata.nodeExecutions`.

- [x] **Step 2: Render artifact paths**

When building prompts, render `node.artifactPath` with the same variables as the prompt and store it in node execution metadata.

- [x] **Step 3: Enforce artifact existence**

After each node run, if `exitWhen === "artifact_exists"`, check the rendered artifact path inside the repo/workspace. If missing, mark the node result failed with a clear summary.

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- plugins.spec.ts`

Expected: PASS for rendered artifact metadata and missing artifact failure.

## Sprint 3: Goal Definition And Goal Verification Runtime

**Goal:** `goal.yaml` becomes the actual acceptance source for Goal Loop, not just a typed concept.

**Demo/Validation:**
- Core can parse `goal.yaml` into `GoalDefinition`.
- Quality evidence maps to acceptance criteria.
- Core writes `goal_report.json` artifact metadata and advances phase based on pass/fail.

### Task 3.1: Parse And Validate `goal.yaml`

**Files:**
- Create: `packages/core/src/titing/goal-definition.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing parser tests**

Cover valid schema, missing `acceptance_criteria`, duplicate criterion IDs, invalid `verification`, and missing deliverables.

- [x] **Step 2: Implement parser**

Implement `parseGoalYaml(source: string, artifactPath: string): GoalDefinition` using an existing YAML parser if already available; otherwise add the minimal dependency deliberately and update package metadata.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for valid/invalid goal YAML parsing.

### Task 3.2: Convert Quality Evidence Into GoalReport

**Files:**
- Modify: `packages/core/src/titing/goal-verifier.ts`
- Modify: `packages/core/src/titing/service-execution.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing verification tests**

Test that `EvaluationReport.evidence.goalCriteria` with passed/failed criterion IDs produces the correct `GoalReport.passed`, `GoalReport.failed`, completion, and `gapAnalysis`.

- [x] **Step 2: Implement evidence extraction**

Read criterion evidence from quality reports and map it to `buildGoalReport()` inputs. Manual-review criteria should become failed or needs-human items unless explicitly satisfied by artifact/manual evidence.

- [x] **Step 3: Persist and record report artifact**

When a goal report is generated, register a `goal_report` artifact with path `docs/titing/${taskId}/goal_report.json`, then call `sdlc.recordGoalReport()`.

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for report generation and phase progression.

## Sprint 4: Design/Goal Approval Gate

**Goal:** A task cannot enter implementation until `design.md` and `goal.yaml` exist and are approved by a human review.

**Demo/Validation:**
- Goal/design generation ends in `WaitingDesignApproval`.
- `POST /design-approval` with `approved` moves to `GoalExecution`.
- `changes_requested` moves to `DesignRevision`.
- Reject moves to `Rejected`.

### Task 4.1: Enter WaitingDesignApproval After Design And Goal Artifacts

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/service-execution.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing test**

Record `design` and `goal` artifacts for a task in `GoalDefinition`; assert the service transitions to `WaitingDesignApproval` and creates a human review request.

- [x] **Step 2: Implement gate detection**

Add `requestDesignGoalApproval(taskId)` that checks both artifact types are present and creates/reuses a `HumanReview` with `requestType: "design_goal_approval"`.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for the approval-gate transition and human review creation.

### Task 4.2: Prevent GoalExecution Without Approved Goal

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing guard test**

Attempt `approveDesignGoal()` when either `design` or `goal` artifact is missing; expect a validation error.

- [x] **Step 2: Implement guard**

Before transitioning to `GoalExecution`, require both artifacts and a current `WaitingDesignApproval` phase.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for approval guards.

## Sprint 5: Risk Report Engine

**Goal:** Core generates a durable `risk_report.md` from quality/governance/intelligence suggestions and diff metadata, and risk remains advisory unless Governance blocks.

**Demo/Validation:**
- Quality diff risk and governance findings appear in `risk_report.md`.
- Risk summary updates `PullRequestRecord.riskSummary`.
- High delivery risk does not block by itself unless governance outcome is blocking.

### Task 5.1: Build RiskReport Aggregator

**Files:**
- Create: `packages/core/src/titing/risk-report.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing aggregation test**

Given diff stats, quality risk, governance findings, and test gaps, assert high/medium/low sections are generated with deterministic ordering.

- [x] **Step 2: Implement aggregator**

Implement `buildRiskReport(input)` returning both `RiskReport` and markdown body.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for deterministic risk report output.

### Task 5.2: Register `risk_report` Artifact During Goal Verification And PR Update

**Files:**
- Modify: `packages/core/src/titing/service-execution.ts`
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing integration test**

After a successful goal verification, assert `workflowArtifacts.findByTaskId()` contains `risk_report`.

- [x] **Step 2: Implement registration**

Register `docs/titing/${taskId}/risk_report.md` and emit `risk.reported`.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for risk artifact registration.

## Sprint 6: Pull Request Creation And Review Loop

**Goal:** When the goal is satisfied, Titing creates or updates a PR, records it, waits for PR review, and supports bounded PR revision.

**Demo/Validation:**
- Goal report success moves to `CreatePullRequest`.
- Platform plugin creates/updates PR.
- `PullRequestRecord` is persisted.
- Current phase becomes `WaitingPRReview`.
- Reviewer feedback creates `PRRevision`, not a new task or new PR.

### Task 6.1: Select Pull Request Platform Plugin

**Files:**
- Modify: `packages/core/src/titing/plugin-runtime.ts`
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Test: `packages/core/src/titing/plugin-runtime.spec.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing selection test**

Add a platform plugin implementing `createPullRequest`, `updatePullRequest`, and `syncFeedback`; assert runtime can select it by capability.

- [x] **Step 2: Implement selection helper**

Add a helper such as `selectPullRequestPlatformPlugin()` or route through existing capability selection.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- plugin-runtime.spec.ts`

Expected: PASS for PR-capable platform plugin selection.

### Task 6.2: Create Or Update Pull Request From Goal Reports

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/service-execution.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing PR creation test**

Given a completed `GoalReport`, `risk_report` artifact, and no existing PR, assert the platform plugin is called with source/target branches and PR body containing goal completion and risk summary.

- [x] **Step 2: Implement PR body generation**

Generate `pr.md` content from latest goal report, risk report summary, artifact paths, and task diff metadata.

- [x] **Step 3: Persist PullRequestRecord**

Write `PullRequestRecord` with provider/url/sourceBranch/targetBranch/status/goalCompletion/riskSummary and register `pr_description` artifact.

- [x] **Step 4: Transition phase**

After successful create/update, transition `CreatePullRequest -> WaitingPRReview` or `UpdatePullRequest -> WaitingPRReview`.

- [x] **Step 5: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for PR creation/update and phase transition.

### Task 6.3: Complete PR Revision Verification

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/service-execution.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing revision test**

Start a PR revision, verify original goal and revision goal pass, assert `revision_report`, `goal_report`, `risk_report`, and `pr_description` artifacts are updated.

- [x] **Step 2: Implement revision report registration**

Persist `docs/titing/${taskId}/revisions/revision_report_${revisionId}.json` as `revision_report`.

- [x] **Step 3: Enforce PR revision constraints**

Add checks that block revision completion if the original `goal.yaml` artifact path changed, the task scope expands beyond reviewer feedback, or a different PR is created.

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for bounded PR Revision Loop.

## Sprint 7: Release Review Persistence

**Goal:** Release review decisions are durable records, not just phase changes.

**Demo/Validation:**
- `POST /release-review` writes a release review record.
- Approved moves to `Done`; deferred moves to `ReleaseDeferred`; rejected moves to `Rejected`.
- `GET /sdlc` includes latest release review.

### Task 7.1: Add ReleaseReview Repository

**Files:**
- Modify: `packages/plugin-api/src/titing/repositories.ts`
- Create: `apps/server/src/titing/migrations/008_release_reviews.sql`
- Modify: `apps/server/src/titing/repositories.ts`
- Modify: `apps/server/src/titing/server.ts`
- Test: `apps/server/src/titing/repositories.spec.ts`

- [x] **Step 1: Write failing repository round-trip test**

Create a `ReleaseReviewRecord`, upsert it, and find latest by task id.

- [x] **Step 2: Add migration**

Create `release_reviews` with `id`, `task_id`, `pull_request_id`, `decision`, `reason`, `created_at`, `updated_at`, and index by `task_id`.

- [x] **Step 3: Implement repository**

Add `ReleaseReviewRepository` to plugin API, server repository class, and service dependencies.

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- repositories.spec.ts`

Expected: PASS for release review persistence.

### Task 7.2: Persist Release Decisions From API

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `apps/server/src/titing/server.ts`
- Test: `apps/server/src/titing/server.spec.ts`

- [x] **Step 1: Write failing API test**

POST approved/deferred/rejected release review decisions and assert both phase and release review record are returned or visible through `/sdlc`.

- [x] **Step 2: Implement persistence**

In `approveRelease()`, `deferRelease()`, and `rejectRelease()`, require an existing pull request and write a `ReleaseReviewRecord`.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: PASS for release review API persistence.

## Sprint 8: Full SDLC Board

**Goal:** Replace the shallow SDLC summary strip with review cards that expose artifacts, risk, PR state, revision history, and human actions.

**Demo/Validation:**
- Task detail shows Design Review, Goal Execution, PR Review, and Release Review cards.
- Cards show artifact paths and current actionable state.
- Buttons call design approval, PR revision, and release review APIs.

### Task 8.1: Expand SDLC API Shape

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `apps/server/src/titing/server.ts`
- Test: `apps/server/src/titing/server.spec.ts`

- [x] **Step 1: Write failing API snapshot test**

Assert `/api/tasks/:id/sdlc` includes `currentPhase`, `artifactsByType`, `pullRequest`, `revisions`, `releaseReview`, `pendingHumanReview`, and `latestReports`.

- [x] **Step 2: Implement view model**

Keep the current raw arrays, but add derived fields for UI convenience without breaking existing clients.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- server.spec.ts`

Expected: PASS for richer SDLC view.

### Task 8.2: Implement Review Cards

**Files:**
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/styles.css`
- Test: `apps/web/src/App.spec.tsx`

- [x] **Step 1: Write failing UI tests**

Test cards render artifact links, goal completion, risk summary, PR URL, revision history, and release actions from mocked `/sdlc`.

- [x] **Step 2: Implement cards**

Add compact operational cards:

- Design Review: requirement, design artifact, goal artifact, pending human review, approve/change/reject actions.
- Goal Execution: current phase, goal report completion, failed criteria, constraints, latest gap analysis.
- PR Review: PR URL, status, risk summary, revisions, start revision action.
- Release Review: risk accepted state, release decision controls, latest release review.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/web`

Expected: PASS for SDLC board tests.

## Sprint 9: Audit Events And Ops Aggregates

**Goal:** All SDLC-critical behavior emits structured events and appears in ops/readiness views.

**Demo/Validation:**
- Events include `workflow.phase_changed`, `workflow.artifact_created`, `review.requested`, `review.approved`, `review.changes_requested`, `goal.verified`, `goal.gap_detected`, `risk.reported`, `pr.created`, `pr.updated`, `pr.feedback_synced`, `revision.created`, `revision.verified`, `release.review_requested`, and `release.approved`.
- Ops view groups tasks by workflow phase and highlights blocked SDLC states.

### Task 9.1: Add SDLC Event Emission Matrix

**Files:**
- Modify: `packages/core/src/titing/sdlc-service.ts`
- Modify: `packages/core/src/titing/service-support.ts`
- Test: `packages/core/src/titing/services.spec.ts`

- [x] **Step 1: Write failing event matrix tests**

For each SDLC service method, assert a stable event type, `taskId`, `traceId`, `workflowPhase`, `schemaVersion`, and artifact references where relevant.

- [x] **Step 2: Implement event emission**

Use one helper to avoid inconsistent payloads.

- [x] **Step 3: Verify**

Run: `npm run test -w apps/server -- services.spec.ts`

Expected: PASS for event matrix.

### Task 9.2: Add SDLC Ops Aggregates

**Files:**
- Modify: `apps/server/src/titing/ops-view.ts`
- Modify: `apps/web/src/App.tsx`
- Test: `apps/server/src/titing/server.spec.ts`
- Test: `apps/web/src/App.spec.tsx`

- [x] **Step 1: Write failing ops aggregate test**

Assert `/api/ops-view` exposes workflow phase counts, waiting review counts, and stale SDLC state warnings.

- [x] **Step 2: Implement backend aggregate**

Aggregate `workflowPhases.findCurrentByTaskId()` or add repository query support if needed for performance.

- [x] **Step 3: Render ops summary**

Add compact ops indicators for waiting design review, waiting PR review, waiting release approval, and rejected/deferred tasks.

- [x] **Step 4: Verify**

Run: `npm run test -w apps/server -- server.spec.ts`

Run: `npm run test -w apps/web`

Expected: PASS for ops aggregates and UI rendering.

## Sprint 10: Documentation And Acceptance

**Goal:** Bring architecture docs, API docs, schema docs, and open task docs back into alignment with the implemented behavior.

**Demo/Validation:**
- Docs describe actual implemented routes, events, tables, and lifecycle.
- Full test suite passes.
- A manual smoke run can create a task and inspect its SDLC view.

### Task 10.1: Update Documentation

**Files:**
- Modify: `docs/architecture/titing-2-goal-driven-sdlc.md`
- Modify: `docs/architecture/titing-technical-design.md`
- Modify: `docs/architecture/titing-api.md`
- Modify: `docs/architecture/titing-database-schema.md`
- Modify: `docs/architecture/titing-open-tasks.md`

- [x] **Step 1: Document implemented routes and records**

Update SDLC API sections for artifact registration, PR creation/update, release review persistence, and richer `/sdlc` view.

- [x] **Step 2: Document event matrix**

Add event payload requirements with `taskId`, `traceId`, `workflowPhase`, `schemaVersion`, and artifact refs.

- [x] **Step 3: Update open task status**

Mark completed items and move remaining non-goals to follow-up sections.

### Task 10.2: Full Verification

**Files:**
- Test-only task

- [x] **Step 1: Run server tests**

Run: `npm run test -w apps/server`

Expected: PASS.

- [x] **Step 2: Run web tests**

Run: `npm run test -w apps/web`

Expected: PASS.

- [x] **Step 3: Run build**

Run: `npm run build`

Expected: PASS.

- [x] **Step 4: Run SQLite smoke**

Run: `npm run smoke:sqlite -w apps/server`

Expected: PASS.

## Testing Strategy

- Unit tests cover state transitions, goal parsing, report aggregation, risk aggregation, and event payloads.
- Repository tests cover migrations and round trips for workflow artifacts, pull requests, PR revisions, and release reviews.
- API tests cover route validation and end-to-end SDLC view payloads.
- Frontend tests cover SDLC board rendering and user actions.
- Smoke tests verify migrations and local API boot on SQLite.

## Potential Risks And Gotchas

- `WorkflowPhase` can diverge from `TaskStatus` unless phase transitions also coordinate task scheduling state.
- Artifact files live in target workspaces, while artifact records live in Titing storage; code must be explicit about which system owns file content versus references.
- PR creation must be idempotent. Retrying `CreatePullRequest` should update the existing PR when one is already recorded.
- Manual-review criteria cannot be silently treated as passed. They need explicit manual evidence or a pending human review item.
- Release review currently has a type but no persistence. Add the repository before expanding UI expectations.
- Existing dirty files under `packages/core/src/titing/service-scheduler.ts`, `service-shared.ts`, and `services.spec.ts` should be inspected before implementation so user changes are preserved.

## Rollback Plan

- Each sprint should be committed independently.
- If an SDLC runtime change causes task execution regressions, roll back the sprint commit and leave the already-safe model/repository scaffolding intact.
- Migrations must be additive. Do not remove existing SDLC tables; add follow-up migrations for new records such as release reviews.
