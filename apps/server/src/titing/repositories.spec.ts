import {
  PgAgentRepository,
  PgExecutionLogRepository,
  PgPluginConfigRepository,
  PgPrRevisionRepository,
  PgPullRequestRepository,
  PgReleaseReviewRepository,
  PgRepairGoalRepository,
  PgTaskRepository,
  PgWorkflowArtifactRepository,
  PgWorkflowPhaseRepository
} from "./repositories";
import {
  AgentRecord,
  ExecutionLogRecord,
  PluginConfig,
  PullRequestRecord,
  PRRevisionRecord,
  ReleaseReviewRecord,
  RepairGoal,
  TitingTask,
  WorkflowArtifact,
  WorkflowPhaseRecord
} from "@titing/plugin-api";

describe("PG repository JSON schema envelopes", () => {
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
    const releaseReview: ReleaseReviewRecord = {
      id: "release-review-1",
      taskId: "task-1",
      pullRequestId: "pr-1",
      decision: "approved",
      reason: "ready to release",
      createdAt: now,
      updatedAt: now
    };

    expect(phase.phase).toBe("WaitingDesignApproval");
    expect(artifact.type).toBe("goal");
    expect(pullRequest.goalCompletion).toBe(100);
    expect(revision.requiredChanges[0]?.type).toBe("test");
    expect(releaseReview.decision).toBe("approved");
  });

  it("writes versioned envelopes for task JSON fields", async () => {
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    const pool = createPool(async (sql, values) => {
      queries.push({ sql, values });
      return { rows: [] };
    });
    const repository = new PgTaskRepository(pool);

    await repository.save(createTask());

    const values = queries[0]?.values ?? [];
    expect(values[13]).toEqual(JSON.stringify({ schemaVersion: "2026-05-11", data: ["safe"] }));
    expect(values[14]).toEqual(JSON.stringify({ schemaVersion: "2026-05-11", data: ["passes"] }));
    expect(values[15]).toEqual(JSON.stringify({ schemaVersion: "2026-05-11", data: { env: "dev" } }));
  });

  it("reads legacy and envelope task JSON formats", async () => {
    const legacyPool = createPool(async () => ({
      rows: [{
        id: "task-1",
        source: "manual",
        external_id: null,
        title: "Fix build",
        instruction: "do work",
        repo: "repo",
        branch: "main",
        priority: "medium",
        status: "queued",
        executor: "codex",
        trace_id: "trace-1",
        constraints_json: ["legacy"],
        acceptance_criteria_json: ["ok"],
        metadata_json: { mode: "legacy" },
        retry_count: 0,
        repair_count: 0,
        started_at: null,
        completed_at: null,
        created_at: "2026-05-11T00:00:00.000Z",
        updated_at: "2026-05-11T00:00:00.000Z"
      }]
    }));
    const envelopePool = createPool(async () => ({
      rows: [{
        id: "task-2",
        source: "manual",
        external_id: null,
        title: "Fix build",
        instruction: "do work",
        repo: "repo",
        branch: "main",
        priority: "medium",
        status: "queued",
        executor: "codex",
        trace_id: "trace-2",
        constraints_json: { schemaVersion: "2026-05-11", data: ["wrapped"] },
        acceptance_criteria_json: { schemaVersion: "2026-05-11", data: ["good"] },
        metadata_json: { schemaVersion: "2026-05-11", data: { mode: "wrapped" } },
        retry_count: 0,
        repair_count: 0,
        started_at: null,
        completed_at: null,
        created_at: "2026-05-11T00:00:00.000Z",
        updated_at: "2026-05-11T00:00:00.000Z"
      }]
    }));

    const legacy = await new PgTaskRepository(legacyPool).getById("task-1");
    const wrapped = await new PgTaskRepository(envelopePool).getById("task-2");

    expect(legacy).toEqual(expect.objectContaining({
      constraints: ["legacy"],
      acceptanceCriteria: ["ok"],
      metadata: { mode: "legacy" }
    }));
    expect(wrapped).toEqual(expect.objectContaining({
      constraints: ["wrapped"],
      acceptanceCriteria: ["good"],
      metadata: { mode: "wrapped" }
    }));
  });

  it("writes and reads envelopes for execution logs, agents, repair goals, and plugin configs", async () => {
    const logQueries: Array<{ values: unknown[] }> = [];
    const logPool = createPool(async (_sql, values) => {
      logQueries.push({ values });
      return { rows: [] };
    });
    await new PgExecutionLogRepository(logPool).append(createExecutionLog());
    expect(logQueries[0]?.values[5]).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: { correlation: { traceId: "trace-1" } } })
    );

    const agentPool = createPool(async () => ({
      rows: [{
        id: "agent-1",
        status: "idle",
        task_id: null,
        executor: "codex",
        labels_json: { schemaVersion: "2026-05-11", data: ["local"] },
        last_heartbeat_at: "2026-05-11T00:00:00.000Z",
        created_at: "2026-05-11T00:00:00.000Z",
        updated_at: "2026-05-11T00:00:00.000Z"
      }]
    }));
    const repairPool = createPool(async () => ({
      rows: [{
        id: "goal-1",
        task_id: "task-1",
        objective: "repair",
        constraints_json: { schemaVersion: "2026-05-11", data: ["no force push"] },
        done_when_json: { schemaVersion: "2026-05-11", data: ["tests pass"] },
        status: "repairing",
        iteration: 1,
        max_iterations: 3,
        last_failure_hash: null,
        created_at: "2026-05-11T00:00:00.000Z",
        updated_at: "2026-05-11T00:00:00.000Z"
      }]
    }));
    const pluginPool = createPool(async () => ({
      rows: [{
        id: "plugin-1",
        plugin_id: "meegle",
        kind: "task-integration",
        enabled: true,
        priority: 10,
        config_json: { schemaVersion: "2026-05-11", data: { mode: "poll" } },
        updated_at: "2026-05-11T00:00:00.000Z"
      }]
    }));

    expect(await new PgAgentRepository(agentPool).list()).toEqual([
      expect.objectContaining({ labels: ["local"] })
    ]);
    expect(await new PgRepairGoalRepository(repairPool).getByTaskId("task-1")).toEqual(
      expect.objectContaining({ constraints: ["no force push"], doneWhen: ["tests pass"] })
    );
    expect(await new PgPluginConfigRepository(pluginPool).getByPluginId("meegle")).toEqual(
      expect.objectContaining({ config: { mode: "poll" } })
    );
  });

  it("writes and reads SDLC repository records with JSON envelopes", async () => {
    const tables = createSdlcTables();
    const pool = createPool(async (sql, values) => handleSdlcQuery(tables, sql, values));
    const now = new Date("2026-05-30T00:00:00.000Z");

    const phase: WorkflowPhaseRecord = {
      id: "phase-1",
      taskId: "task-1",
      phase: "WaitingDesignApproval",
      status: "waiting",
      reason: "review",
      createdAt: now,
      updatedAt: now
    };
    const artifact: WorkflowArtifact = {
      id: "artifact-1",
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
      url: "https://example.com/pr/1",
      sourceBranch: "feature/task-1",
      targetBranch: "main",
      status: "waiting_review",
      goalCompletion: 100,
      riskSummary: { high: 0, medium: 1, low: 0 },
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
      feedback: ["Add tests"],
      requiredChanges: [{ type: "test", instruction: "Add tests" }],
      constraints: ["Do not modify original goal.yaml"],
      artifactPath: "docs/titing/task-1/revisions/rev-1.md",
      createdAt: now,
      updatedAt: now
    };

    const phases = new PgWorkflowPhaseRepository(pool);
    const artifacts = new PgWorkflowArtifactRepository(pool);
    const pullRequests = new PgPullRequestRepository(pool);
    const revisions = new PgPrRevisionRepository(pool);
    const releaseReviews = new PgReleaseReviewRepository(pool);

    await phases.upsert(phase);
    await artifacts.upsert(artifact);
    await pullRequests.upsert(pullRequest);
    await revisions.upsert(revision);
    await releaseReviews.upsert({
      id: "release-review-1",
      taskId: "task-1",
      pullRequestId: "pr-1",
      decision: "approved",
      reason: "ready",
      createdAt: now,
      updatedAt: now
    });

    expect(tables.workflow_artifacts[0]?.metadata_json).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: { goalId: "task-1" } })
    );
    expect(tables.pull_requests[0]?.risk_summary_json).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: { high: 0, medium: 1, low: 0 } })
    );
    expect(tables.pr_revisions[0]?.feedback_json).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: ["Add tests"] })
    );
    expect(tables.pr_revisions[0]?.required_changes_json).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: [{ type: "test", instruction: "Add tests" }] })
    );
    expect(tables.pr_revisions[0]?.constraints_json).toEqual(
      JSON.stringify({ schemaVersion: "2026-05-11", data: ["Do not modify original goal.yaml"] })
    );

    await expect(phases.findCurrentByTaskId("task-1")).resolves.toEqual(phase);
    await expect(artifacts.findByTaskId("task-1")).resolves.toEqual([artifact]);
    await expect(pullRequests.findByTaskId("task-1")).resolves.toEqual(pullRequest);
    await expect(revisions.findByPullRequestId("pr-1")).resolves.toEqual([revision]);
    await expect(releaseReviews.findLatestByTaskId("task-1")).resolves.toEqual({
      id: "release-review-1",
      taskId: "task-1",
      pullRequestId: "pr-1",
      decision: "approved",
      reason: "ready",
      createdAt: now,
      updatedAt: now
    });
  });

  it("lists workflow phases by task ordered by created_at ascending", async () => {
    const tables = createSdlcTables();
    const pool = createPool(async (sql, values) => handleSdlcQuery(tables, sql, values));
    const repository = new PgWorkflowPhaseRepository(pool);
    const earlier = new Date("2026-05-30T00:00:00.000Z");
    const later = new Date("2026-05-30T01:00:00.000Z");
    const first: WorkflowPhaseRecord = {
      id: "phase-1",
      taskId: "task-1",
      phase: "TechnicalDesign",
      status: "completed",
      reason: "design complete",
      createdAt: earlier,
      updatedAt: earlier
    };
    const second: WorkflowPhaseRecord = {
      id: "phase-2",
      taskId: "task-1",
      phase: "GoalVerification",
      status: "active",
      reason: "checking goal",
      createdAt: later,
      updatedAt: later
    };

    await repository.upsert(second);
    await repository.upsert(first);

    await expect(repository.listByTaskId("task-1")).resolves.toEqual([first, second]);
  });

  it("uses the current marker to find the latest workflow phase when timestamps tie", async () => {
    const tables = createSdlcTables();
    const pool = createPool(async (sql, values) => handleSdlcQuery(tables, sql, values));
    const repository = new PgWorkflowPhaseRepository(pool);
    const now = new Date("2026-05-30T00:00:00.000Z");
    const first: WorkflowPhaseRecord = {
      id: "phase-1",
      taskId: "task-1",
      phase: "WaitingDesignApproval",
      status: "waiting",
      reason: "waiting for design approval",
      createdAt: now,
      updatedAt: now
    };
    const second: WorkflowPhaseRecord = {
      id: "phase-2",
      taskId: "task-1",
      phase: "GoalExecution",
      status: "active",
      reason: "approved",
      createdAt: now,
      updatedAt: now
    };

    await repository.upsert(first);
    await repository.upsert(second);

    await expect(repository.findCurrentByTaskId("task-1")).resolves.toEqual(second);
  });

  it("rejects workflow artifact paths already owned by another task", async () => {
    const tables = createSdlcTables();
    const pool = createPool(async (sql, values) => handleSdlcQuery(tables, sql, values));
    const repository = new PgWorkflowArtifactRepository(pool);
    const now = new Date("2026-05-30T00:00:00.000Z");
    const artifact: WorkflowArtifact = {
      id: "artifact-1",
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

    await repository.upsert(artifact);

    await expect(repository.upsert({
      ...artifact,
      id: "artifact-2",
      taskId: "task-2",
      metadata: { goalId: "task-2" }
    })).rejects.toThrow("Workflow artifact path is already owned by another task");
  });
});

function createPool(
  handler: (sql: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
) {
  return {
    query: async (sql: string, values: unknown[] = []) => handler(sql, values)
  } as any;
}

function createTask(): TitingTask {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: "task-1",
    source: "manual",
    externalId: null,
    title: "Fix build",
    instruction: "do work",
    repo: "repo",
    branch: "main",
    priority: "medium",
    status: "queued",
    executor: "codex",
    traceId: "trace-1",
    constraints: ["safe"],
    acceptanceCriteria: ["passes"],
    metadata: { env: "dev" },
    retryCount: 0,
    repairCount: 0,
    startedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now
  };
}

function createExecutionLog(): ExecutionLogRecord {
  return {
    id: "log-1",
    taskId: "task-1",
    executionId: "exec-1",
    eventType: "task.transition",
    message: "queued",
    data: { correlation: { traceId: "trace-1" } },
    createdAt: new Date("2026-05-11T00:00:00.000Z")
  };
}

type SdlcTables = {
  workflow_phases: Array<Record<string, unknown>>;
  workflow_artifacts: Array<Record<string, unknown>>;
  pull_requests: Array<Record<string, unknown>>;
  pr_revisions: Array<Record<string, unknown>>;
  release_reviews: Array<Record<string, unknown>>;
};

function createSdlcTables(): SdlcTables {
  return {
    workflow_phases: [],
    workflow_artifacts: [],
    pull_requests: [],
    pr_revisions: [],
    release_reviews: []
  };
}

async function handleSdlcQuery(
  tables: SdlcTables,
  sql: string,
  values: unknown[]
): Promise<{ rows: Array<Record<string, unknown>> }> {
  const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();
  if (normalized.includes("from workflow_artifacts where repo = $1 and branch = $2 and path = $3")) {
    return {
      rows: tables.workflow_artifacts.filter((row) =>
        row.repo === values[0] && row.branch === values[1] && row.path === values[2] && row.task_id !== values[3]
      )
    };
  }
  if (normalized.startsWith("insert into workflow_phases")) {
    upsertRow(tables.workflow_phases, {
      id: values[0],
      task_id: values[1],
      phase: values[2],
      status: values[3],
      reason: values[4],
      created_at: values[5],
      updated_at: values[6],
      is_current: 1
    });
    return { rows: [] };
  }
  if (normalized.startsWith("update workflow_phases set is_current = 0 where task_id = $1")) {
    for (const row of tables.workflow_phases) {
      if (row.task_id === values[0]) {
        row.is_current = 0;
      }
    }
    return { rows: [] };
  }
  if (normalized.startsWith("insert into workflow_artifacts")) {
    upsertRow(tables.workflow_artifacts, {
      id: values[0],
      task_id: values[1],
      repo: values[2],
      branch: values[3],
      type: values[4],
      path: values[5],
      schema_version: values[6],
      metadata_json: values[7],
      created_at: values[8],
      updated_at: values[9]
    });
    return { rows: [] };
  }
  if (normalized.startsWith("insert into pull_requests")) {
    upsertRow(tables.pull_requests, {
      id: values[0],
      task_id: values[1],
      provider: values[2],
      url: values[3],
      source_branch: values[4],
      target_branch: values[5],
      status: values[6],
      goal_completion: values[7],
      risk_summary_json: values[8],
      last_synced_at: values[9],
      created_at: values[10],
      updated_at: values[11]
    });
    return { rows: [] };
  }
  if (normalized.startsWith("insert into pr_revisions")) {
    upsertRow(tables.pr_revisions, {
      id: values[0],
      task_id: values[1],
      pull_request_id: values[2],
      source: values[3],
      status: values[4],
      feedback_json: values[5],
      required_changes_json: values[6],
      constraints_json: values[7],
      artifact_path: values[8],
      created_at: values[9],
      updated_at: values[10]
    });
    return { rows: [] };
  }
  if (normalized.startsWith("insert into release_reviews")) {
    upsertRow(tables.release_reviews, {
      id: values[0],
      task_id: values[1],
      pull_request_id: values[2],
      decision: values[3],
      reason: values[4],
      created_at: values[5],
      updated_at: values[6]
    });
    return { rows: [] };
  }
  if (normalized.startsWith("select * from workflow_phases where task_id = $1 order by is_current desc")) {
    return { rows: sortWorkflowPhasesByCurrent(tables.workflow_phases.filter((row) => row.task_id === values[0])).slice(0, 1) };
  }
  if (normalized.startsWith("select * from workflow_phases where task_id = $1 order by created_at asc")) {
    return { rows: sortByDateAsc(tables.workflow_phases.filter((row) => row.task_id === values[0]), "created_at") };
  }
  if (normalized.startsWith("select * from workflow_artifacts where task_id = $1 order by created_at asc")) {
    return { rows: sortByDateAsc(tables.workflow_artifacts.filter((row) => row.task_id === values[0]), "created_at") };
  }
  if (normalized.startsWith("select * from pull_requests where task_id = $1 order by updated_at desc")) {
    return { rows: sortByDateDesc(tables.pull_requests.filter((row) => row.task_id === values[0]), "updated_at").slice(0, 1) };
  }
  if (normalized.startsWith("select * from pr_revisions where pull_request_id = $1 order by created_at asc")) {
    return { rows: sortByDateAsc(tables.pr_revisions.filter((row) => row.pull_request_id === values[0]), "created_at") };
  }
  if (normalized.startsWith("select * from release_reviews where task_id = $1 order by updated_at desc")) {
    return { rows: sortByDateDesc(tables.release_reviews.filter((row) => row.task_id === values[0]), "updated_at").slice(0, 1) };
  }
  throw new Error(`Unhandled SDLC repository query: ${sql}`);
}

function upsertRow(rows: Array<Record<string, unknown>>, row: Record<string, unknown>): void {
  const index = rows.findIndex((existing) => existing.id === row.id);
  if (index >= 0) {
    rows[index] = row;
    return;
  }
  rows.push(row);
}

function sortByDateAsc(rows: Array<Record<string, unknown>>, key: string): Array<Record<string, unknown>> {
  return [...rows].sort((left, right) => Number(left[key]) - Number(right[key]));
}

function sortByDateDesc(rows: Array<Record<string, unknown>>, key: string): Array<Record<string, unknown>> {
  return [...rows].sort((left, right) => Number(right[key]) - Number(left[key]));
}

function sortWorkflowPhasesByCurrent(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return [...rows].sort((left, right) => {
    const currentComparison = Number(right.is_current ?? 0) - Number(left.is_current ?? 0);
    if (currentComparison !== 0) {
      return currentComparison;
    }
    const updatedComparison = Number(right.updated_at) - Number(left.updated_at);
    if (updatedComparison !== 0) {
      return updatedComparison;
    }
    return String(right.id).localeCompare(String(left.id));
  });
}
