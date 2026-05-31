import { InMemoryEventStream } from "./event-stream";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { IncomingHttpHeaders, request as httpRequest } from "node:http";
import { promisify } from "node:util";
import { FastifyInstance } from "fastify";

jest.mock("./database", () => ({
  createDatabase: () => ({
    pool: {
      query: async () => ({ rows: [], rowCount: 0 }),
      end: async () => undefined
    },
    databasePath: ":memory:"
  })
}));

import { buildServerWithState, seedAgents } from "./server";
import { CONFIG_DEFAULTS, ServerConfig } from "./config";
import { createBuiltinPlugins } from "./plugins";
import { CodexExecutionPlugin } from "./plugins/execution";
import { NotFoundError, TitingServices } from "@titing/core";
import {
  AgentRecord,
  CreateTaskInput,
  EvalResult,
  ExecutionLogRecord,
  ExecutionRecord,
  ExecutionPlugin,
  ExecutionResult,
  ObservabilityEvent,
  PreparedWorkspace,
  PluginConfig,
  PluginHealth,
  PRRevisionRecord,
  PullRequestRecord,
  RepairGoal,
  RuntimePlugin,
  TaskTransition,
  TitingTask,
  WorkflowPhase,
  WorkflowArtifact,
  WorkflowPhaseRecord
} from "@titing/plugin-api";

const execFileAsync = promisify(execFile);

describe("titing server handlers", () => {
  it("revives seeded offline agents on startup so queued tasks remain dispatchable", async () => {
    const existingOffline = {
      ...createAgent(),
      id: "codex-agent-1",
      status: "offline" as const,
      executor: "codex",
      taskId: null,
      lastHeartbeatAt: new Date("2026-05-10T00:00:00.000Z"),
      updatedAt: new Date("2026-05-10T00:00:00.000Z")
    };
    const upserts: AgentRecord[] = [];
    const services = {
      listAgents: async () => [existingOffline],
      upsertAgent: async (agent: AgentRecord) => {
        upserts.push(agent);
      }
    } as Pick<TitingServices, "listAgents" | "upsertAgent"> as TitingServices;

    await seedAgents(services, 1);

    expect(upserts).toEqual([
      expect.objectContaining({
        id: "codex-agent-1",
        status: "idle",
        executor: "codex",
        taskId: null
      }),
      expect.objectContaining({
        id: "cursor-agent-1",
        status: "idle",
        executor: "cursor",
        taskId: null
      })
    ]);
  });

  it("returns structured health and readiness payloads", async () => {
    const server = await buildServerWithState(createState(), { startScheduler: false });
    try {
      const health = await server.inject({ method: "GET", url: "/api/health" });
      const readiness = await server.inject({ method: "GET", url: "/api/readiness" });

      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual(expect.objectContaining({
        ok: true,
        status: "alive",
        schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION,
        service: "titing"
      }));
      expect(readiness.statusCode).toBe(200);
      expect(readiness.json()).toEqual(expect.objectContaining({
        ok: true,
        status: "ready",
        schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION
      }));
    } finally {
      await server.close();
    }
  });

  it("keeps readiness green when no quality plugin is registered", async () => {
    const state = createState({
      listPlugins: async () => createPlugins().filter((plugin) => plugin.kind !== "quality")
    });
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const readiness = await server.inject({ method: "GET", url: "/api/readiness" });

      expect(readiness.statusCode).toBe(200);
      expect(readiness.json()).toEqual(expect.objectContaining({
        ok: true,
        status: "ready",
        checks: expect.objectContaining({
          plugins: expect.objectContaining({
            ok: true,
            requiredKinds: {
              environment: true,
              execution: true,
              "observability-governance": true
            }
          })
        })
      }));
    } finally {
      await server.close();
    }
  });

  it("validates task creation payloads before calling the service", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/tasks",
        payload: { title: "missing fields" }
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "title, instruction, and repo are required" });
      expect(state.calls.createTask).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("uses configured default executor for manual task creation when request omits executor", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/tasks",
        payload: {
          title: "Fix build",
          instruction: "Run build and fix errors",
          repo: "https://example.com/repo.git"
        }
      });

      expect(response.statusCode).toBe(201);
      expect(state.calls.createTask).toHaveLength(1);
      expect(state.calls.createTask[0]).toEqual(expect.objectContaining({
        executor: "codex"
      }));
    } finally {
      await server.close();
    }
  });

  it("serves trace aggregates from the trace endpoint", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/api/traces/trace-shared"
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION,
        traceId: "trace-shared",
        tasks: [expect.objectContaining({ id: "task-1" })],
        transitions: [expect.objectContaining({ taskId: "task-1", to: "queued" })]
      }));
      expect(state.calls.getTraceView).toEqual(["trace-shared"]);
    } finally {
      await server.close();
    }
  });

  it("serves the enriched SDLC view model", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/api/tasks/task-1/sdlc"
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        currentPhase: expect.objectContaining({ phase: "WaitingPRReview" }),
        artifactsByType: expect.objectContaining({
          goal_report: [expect.objectContaining({ type: "goal_report" })],
          risk_report: [expect.objectContaining({ type: "risk_report" })]
        }),
        pullRequest: expect.objectContaining({ id: "pr-1" }),
        revisions: [expect.objectContaining({ pullRequestId: "pr-1" })],
        releaseReview: expect.objectContaining({ decision: "approved" }),
        pendingHumanReview: expect.objectContaining({ requestType: "release_approval" }),
        latestReports: expect.objectContaining({
          goalReport: expect.objectContaining({ type: "goal_report" }),
          riskReport: expect.objectContaining({ type: "risk_report" })
        })
      }));
    } finally {
      await server.close();
    }
  });

  it("exposes SDLC ops aggregates", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({ method: "GET", url: "/api/ops-view" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        sdlc: expect.objectContaining({
          workflowPhaseCounts: { WaitingPRReview: 1 },
          waitingReviewCounts: { WaitingPRReview: 1 },
          staleSdlcWarnings: [expect.objectContaining({ taskId: "task-1", phase: "WaitingPRReview" })]
        })
      }));
    } finally {
      await server.close();
    }
  });

  it("records PR review feedback as a bounded PR revision", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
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
      expect(state.calls.sdlc.startPrRevision).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("returns 400 for an invalid design-approval decision", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/tasks/task-1/design-approval",
        payload: { decision: "maybe", reason: "not a valid review decision" }
      });

      expect(response.statusCode).toBe(400);
      expect(state.calls.sdlc.rejectTask).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("returns 400 for an invalid release-review decision", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/tasks/task-1/release-review",
        payload: { decision: "later", reason: "not a valid release decision" }
      });

      expect(response.statusCode).toBe(400);
      expect(state.calls.sdlc.rejectRelease).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("returns 400 for an invalid pr-revisions body", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/tasks/task-1/pr-revisions",
        payload: {
          pullRequestId: "",
          feedback: ["ok", 1],
          requiredChanges: [{ type: "unknown", instruction: "" }]
        }
      });

      expect(response.statusCode).toBe(400);
      expect(state.calls.sdlc.startPrRevision).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("exposes manual sync and dispatch debug handlers", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const sync = await server.inject({ method: "POST", url: "/api/debug/sync" });
      const dispatch = await server.inject({ method: "POST", url: "/api/debug/scheduler" });

      expect(sync.statusCode).toBe(200);
      expect(sync.json()).toEqual({ integrations: 1, pulledTasks: 2 });
      expect(dispatch.statusCode).toBe(200);
      expect(dispatch.json()).toEqual({ queuedBefore: 3 });
      expect(state.calls.runTaskSyncNow).toBe(1);
      expect(state.calls.runSchedulerDispatchNow).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("includes CORS headers on the SSE event stream", async () => {
    const state = createState();
    await state.events.publish(createOpsEvent({
      id: "event-cors",
      traceId: "trace-cors",
      eventType: "scheduler.tick_started",
      message: "Scheduler tick started",
      createdAt: new Date("2026-05-11T00:00:00.000Z")
    }));
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const headers = await readSseHeaders(server, "http://localhost:5173");

      expect(headers["access-control-allow-origin"]).toBe("http://localhost:5173");
      expect(headers["content-type"]).toContain("text/event-stream");
    } finally {
      await server.close();
    }
  });

  it("reports plugin tool dependency status", async () => {
    const state = createState();
    state.plugins = [createToolPlugin() as RuntimePlugin];
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({ method: "GET", url: "/api/plugin-tools" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([
        expect.objectContaining({
          pluginId: "toolful",
          toolId: "fake-tool",
          displayName: "Fake Tool",
          required: true,
          status: "missing",
          message: expect.stringContaining("Failed")
        })
      ]);
    } finally {
      await server.close();
    }
  });

  it("installs a plugin tool with the configured execution agent and verifies it", async () => {
    const toolRoot = await mkdtemp(join(tmpdir(), "titing-tools-"));
    const execution = createToolInstallExecutionPlugin();
    const state = createState();
    state.plugins = [createToolPlugin() as RuntimePlugin, execution];
    const server = await buildServerWithState(state, { startScheduler: false, toolRoot });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/plugins/toolful/tools/fake-tool/install"
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        pluginId: "toolful",
        toolId: "fake-tool",
        status: "ready",
        installExitCode: 0
      }));
      expect(execution.workspaces[0]).toEqual(expect.objectContaining({
        workspacePath: join(toolRoot, "toolful", "fake-tool"),
        repoPath: join(toolRoot, "toolful", "fake-tool")
      }));
      expect(state.events.snapshot().map((event) => event.eventType)).toEqual(expect.arrayContaining([
        "plugin.tool_install_started",
        "plugin.tool_install_completed"
      ]));
    } finally {
      await server.close();
      await rm(toolRoot, { recursive: true, force: true });
    }
  });

  it("writes workflow prompts that real execution plugins can parse for tool installs", async () => {
    const toolRoot = await mkdtemp(join(tmpdir(), "titing-tools-"));
    const fakeCodexBin = join(toolRoot, "fake-codex");
    await writeFakeToolInstallerCodex(fakeCodexBin);
    const state = createState();
    state.plugins = [createToolPlugin() as RuntimePlugin, new CodexExecutionPlugin(fakeCodexBin, 60_000)];
    const server = await buildServerWithState(state, { startScheduler: false, toolRoot });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/plugins/toolful/tools/fake-tool/install"
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        pluginId: "toolful",
        toolId: "fake-tool",
        status: "ready",
        installExitCode: 0
      }));
    } finally {
      await server.close();
      await rm(toolRoot, { recursive: true, force: true });
    }
  });

  it("returns a failed plugin tool install result when verification still fails", async () => {
    const toolRoot = await mkdtemp(join(tmpdir(), "titing-tools-"));
    const execution = createToolInstallExecutionPlugin({ installBinary: false });
    const state = createState();
    state.plugins = [createToolPlugin() as RuntimePlugin, execution];
    const server = await buildServerWithState(state, { startScheduler: false, toolRoot });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/plugins/toolful/tools/fake-tool/install"
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(expect.objectContaining({
        pluginId: "toolful",
        toolId: "fake-tool",
        status: "failed",
        installExitCode: 0,
        message: expect.stringContaining("Failed to verify Fake Tool")
      }));
      expect(state.events.snapshot().map((event) => event.eventType)).toContain("plugin.tool_install_failed");
    } finally {
      await server.close();
      await rm(toolRoot, { recursive: true, force: true });
    }
  });

  it("aggregates global ops events into ranked counts and abnormal tasks", async () => {
    const state = createState({
      listTasks: async () => [
        createTask(),
        {
          ...createTask(),
          id: "task-2",
          title: "Repair tests",
          status: "blocked",
          traceId: "trace-2",
          retryCount: 2,
          repairCount: 1
        }
      ]
    });
    await seedOpsEvents(state.events);
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({ method: "GET", url: "/api/ops/events" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        focusEventTypes: expect.arrayContaining([
          "execution.blocked",
          "execution.retry_scheduled",
          "scheduler.tick_skipped",
          "agent.offline",
          "plugin.integration_skipped"
        ]),
        watchedEventCount: 5,
        eventTypeCounts: {
          "execution.blocked": 1,
          "execution.retry_scheduled": 2,
          "scheduler.tick_skipped": 1,
          "agent.offline": 1
        },
        eventTypeRanking: [
          { eventType: "execution.retry_scheduled", count: 2 },
          { eventType: "agent.offline", count: 1 },
          { eventType: "execution.blocked", count: 1 },
          { eventType: "scheduler.tick_skipped", count: 1 }
        ],
        recentAbnormalTasks: [
          expect.objectContaining({
            taskId: "task-1",
            title: "Fix build",
            eventType: "execution.retry_scheduled"
          }),
          expect.objectContaining({
            taskId: "task-2",
            title: "Repair tests",
            eventType: "execution.blocked"
          })
        ]
      });
    } finally {
      await server.close();
    }
  });

  it("maps service not found and invalid transition errors to HTTP status codes", async () => {
    const state = createState({
      getTask: async () => {
        throw new NotFoundError("Task missing");
      },
      retryTask: async () => {
        const error = new Error("bad transition");
        error.name = "InvalidTransitionError";
        throw error;
      }
    });
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const missing = await server.inject({ method: "GET", url: "/api/tasks/missing" });
      const invalid = await server.inject({ method: "POST", url: "/api/tasks/task-1/retry" });

      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: "Task missing" });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: "bad transition" });
    } finally {
      await server.close();
    }
  });

  it("accepts Meegle webhook tasks when webhook mode and secret are valid", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/api/integrations/meegle/webhook",
        headers: {
          "x-titing-webhook-secret": "secret-1"
        },
        payload: {
          task: {
            id: "MEEGLE-2",
            title: "Webhook task",
            instruction: "Fix from webhook",
            repo: "https://example.com/repo.git",
            branch: "main",
            executor: "codex"
          }
        }
      });

      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({
        accepted: 1,
        externalIds: ["MEEGLE-2"]
      });
      expect(state.calls.ingestTaskFromIntegration).toEqual([
        expect.objectContaining({
          externalId: "MEEGLE-2",
          source: "meegle"
        })
      ]);
    } finally {
      await server.close();
    }
  });

  it("rejects Meegle webhook requests with invalid secret and exposes Meegle health", async () => {
    const state = createState();
    const server = await buildServerWithState(state, { startScheduler: false });
    try {
      const denied = await server.inject({
        method: "POST",
        url: "/api/integrations/meegle/webhook",
        headers: {
          "x-titing-webhook-secret": "wrong"
        },
        payload: {
          task: { id: "MEEGLE-3", title: "bad", instruction: "bad", repo: "repo" }
        }
      });
      const health = await server.inject({
        method: "GET",
        url: "/api/integrations/meegle/health"
      });

      expect(denied.statusCode).toBe(401);
      expect(denied.json()).toEqual({ error: "Invalid Meegle webhook secret" });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toEqual({
        ok: true,
        pluginId: "meegle",
        healthy: true,
        message: "Meegle webhook integration ready"
      });
    } finally {
      await server.close();
    }
  });

  it("exposes Meegle browser authorization routes from the plugin registry", async () => {
    const sandbox = await mkdtemp(join(tmpdir(), "titing-server-meegle-auth-"));
    const previousAuthState = process.env.MEEGLE_TEST_AUTH_STATE;
    const previousLog = process.env.MEEGLE_TEST_LOG;
    try {
      const bin = join(sandbox, "fake-meegle");
      const logPath = join(sandbox, "cli-log.jsonl");
      await writeServerFakeMeegleCli(bin);
      process.env.MEEGLE_TEST_AUTH_STATE = "unauthenticated";
      process.env.MEEGLE_TEST_LOG = logPath;

      const state = createState();
      state.config = {
        ...state.config,
        plugins: {
          ...state.config.plugins,
          meegle: {
            ...state.config.plugins.meegle,
            mode: "polling",
            cliBin: bin,
            authHost: CONFIG_DEFAULTS.plugins.meegle.authHost,
            tasksFile: null,
            resultsFile: null,
            webhookSecret: null
          }
        }
      };
      state.plugins = createBuiltinPlugins(state.config);
      const server = await buildServerWithState(state, { startScheduler: false });
      try {
        const status = await server.inject({ method: "GET", url: "/api/integrations/meegle/auth/status" });
        const start = await server.inject({ method: "POST", url: "/api/integrations/meegle/auth/start" });
        const started = start.json();
        const pending = await server.inject({
          method: "POST",
          url: "/api/integrations/meegle/auth/poll",
          payload: {
            deviceCode: started.deviceCode,
            clientId: started.clientId,
            intervalSeconds: started.intervalSeconds,
            expiresInSeconds: started.expiresInSeconds
          }
        });
        process.env.MEEGLE_TEST_AUTH_STATE = "authenticated";
        const authenticated = await server.inject({
          method: "POST",
          url: "/api/integrations/meegle/auth/poll",
          payload: {
            deviceCode: started.deviceCode,
            clientId: started.clientId,
            intervalSeconds: started.intervalSeconds,
            expiresInSeconds: started.expiresInSeconds
          }
        });

        expect(status.statusCode).toBe(200);
        expect(status.json()).toEqual(expect.objectContaining({
          status: "unauthenticated",
          authenticated: false
        }));
        expect(start.statusCode).toBe(200);
        expect(started).toEqual(expect.objectContaining({
          status: "pending",
          authorizationUrl: "https://project.feishu.cn/auth/device"
        }));
        expect(pending.statusCode).toBe(200);
        expect(pending.json()).toEqual(expect.objectContaining({
          status: "pending",
          authenticated: false
        }));
        expect(authenticated.statusCode).toBe(200);
        expect(authenticated.json()).toEqual(expect.objectContaining({
          status: "authenticated",
          authenticated: true
        }));
        const logLines = (await readFile(logPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as string[]);
        expect(logLines).toContainEqual(expect.arrayContaining([
          "auth",
          "login",
          "--device-code",
          "--phase",
          "init",
          "--host",
          "project.feishu.cn"
        ]));
        expect(logLines).toContainEqual(expect.arrayContaining([
          "auth",
          "login",
          "--device-code",
          "--phase",
          "poll",
          "--once",
          "--host",
          "project.feishu.cn"
        ]));
      } finally {
        await server.close();
      }
    } finally {
      process.env.MEEGLE_TEST_AUTH_STATE = previousAuthState;
      process.env.MEEGLE_TEST_LOG = previousLog;
      await rm(sandbox, { recursive: true, force: true });
    }
  });
});

function createState(overrides: Partial<RouteServiceMocks> = {}) {
  const calls = {
    createTask: [] as CreateTaskInput[],
    getTraceView: [] as string[],
    runTaskSyncNow: 0,
    runSchedulerDispatchNow: 0,
    ingestTaskFromIntegration: [] as TitingTask[],
    sdlc: {
      rejectTask: 0,
      rejectRelease: 0,
      startPrRevision: [] as Array<{ taskId: string; pullRequestId: string }>
    }
  };
  const task = createTask();
  const traceView = {
    schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION,
    traceId: "trace-shared",
    tasks: [task],
    transitions: [createTransition(task)],
    executions: [createExecution(task.id)],
    executionLogs: [createExecutionLog(task.id)],
    evalResults: [createEvalResult(task.id)],
    repairGoals: [createRepairGoal(task.id)]
  };
  const services: RouteServiceMocks = {
    createTask: async (input) => {
      calls.createTask.push(input);
      return task;
    },
    listTasks: async () => [task],
    getTask: async () => task,
    validateTask: async () => ({ ...task, status: "validated" }),
    queueTask: async () => ({ ...task, status: "queued" }),
    retryTask: async () => ({ ...task, status: "queued" }),
    blockTask: async () => ({ ...task, status: "blocked" }),
    markNeedsHuman: async () => ({ ...task, status: "needs_human" }),
    recoverTask: async () => ({ ...task, status: "queued" }),
    cancelTask: async () => ({ ...task, status: "cancelled" }),
    listExecutions: async () => [createExecution(task.id)],
    listTaskTransitions: async () => [createTransition(task)],
    listExecutionLogs: async () => [createExecutionLog(task.id)],
    getTaskObservability: async () => ({
      schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION,
      taskId: task.id,
      transitions: [createTransition(task)],
      executionLogs: [createExecutionLog(task.id)]
    }),
    getTraceView: async (traceId) => {
      calls.getTraceView.push(traceId);
      return { ...traceView, traceId };
    },
    listEvalResults: async () => [createEvalResult(task.id)],
    getRepairGoal: async () => createRepairGoal(task.id),
    listAgents: async () => [createAgent()],
    heartbeatAgent: async () => createAgent(),
    disableAgent: async () => ({ ...createAgent(), status: "disabled" }),
    enableAgent: async () => createAgent(),
    recoverAgent: async () => createAgent(),
    listPlugins: async () => createPlugins(),
    listPluginConfigs: async () => [createPluginConfig()],
    upsertPluginConfig: async (input) => ({
      ...createPluginConfig(),
      pluginId: input.pluginId,
      kind: input.kind,
      enabled: input.enabled,
      priority: input.priority,
      config: input.config
    }),
    dashboard: async () => ({
      tasks: { total: 1, byStatus: { queued: 1 } },
      agents: { total: 1, byStatus: { idle: 1 } },
      plugins: { total: 4, healthy: 4 }
    }),
    runTaskSyncNow: async () => {
      calls.runTaskSyncNow += 1;
      return { integrations: 1, pulledTasks: 2 };
    },
    runSchedulerDispatchNow: async () => {
      calls.runSchedulerDispatchNow += 1;
      return { queuedBefore: 3 };
    },
    runSchedulerTick: async () => undefined,
    upsertAgent: async () => undefined,
    ingestTaskFromIntegration: async (task) => {
      calls.ingestTaskFromIntegration.push(task);
      return task;
    },
    sdlc: {
      approveDesignGoal: async () => createWorkflowPhase("GoalExecution"),
      requestDesignRevision: async () => createWorkflowPhase("DesignRevision"),
      rejectTask: async () => {
        calls.sdlc.rejectTask += 1;
        return createWorkflowPhase("Rejected");
      },
      recordGoalReport: async () => createWorkflowPhase("CreatePullRequest"),
      startPrRevision: async (
        taskId: string,
        input: {
          pullRequestId: string;
          feedback?: string[];
          requiredChanges?: PRRevisionRecord["requiredChanges"];
          constraints?: string[];
        }
      ) => {
        calls.sdlc.startPrRevision.push({ taskId, pullRequestId: input.pullRequestId });
        return createPrRevision(taskId, input.pullRequestId, {
          feedback: input.feedback,
          requiredChanges: input.requiredChanges,
          constraints: input.constraints
        });
      },
      rejectPullRequest: async () => createWorkflowPhase("Rejected"),
      approveRelease: async () => createWorkflowPhase("Done"),
      deferRelease: async () => createWorkflowPhase("ReleaseDeferred"),
      rejectRelease: async () => {
        calls.sdlc.rejectRelease += 1;
        return createWorkflowPhase("Rejected");
      },
      getTaskSdlcView: async () => ({
        currentPhase: createWorkflowPhase("WaitingPRReview"),
        artifacts: [createSdlcArtifact("goal_report"), createSdlcArtifact("risk_report")],
        artifactsByType: {
          goal_report: [createSdlcArtifact("goal_report")],
          risk_report: [createSdlcArtifact("risk_report")]
        },
        pullRequest: createPullRequest(),
        revisions: [createPrRevision("task-1", "pr-1")],
        releaseReview: {
          id: "release-review-1",
          taskId: "task-1",
          pullRequestId: "pr-1",
          decision: "approved",
          reason: "ready",
          createdAt: new Date("2026-05-11T00:00:00.000Z"),
          updatedAt: new Date("2026-05-11T00:00:00.000Z")
        },
        pendingHumanReview: {
          id: "human-review-1",
          taskId: "task-1",
          executionId: null,
          requestType: "release_approval",
          reason: "release ready",
          externalThreadRef: null,
          responseSummary: null,
          status: "pending",
          createdAt: new Date("2026-05-11T00:00:00.000Z"),
          updatedAt: new Date("2026-05-11T00:00:00.000Z")
        },
        latestReports: {
          goalReport: createSdlcArtifact("goal_report"),
          riskReport: createSdlcArtifact("risk_report")
        }
      })
    } as unknown as RouteServiceMocks["sdlc"],
    ...overrides
  };

  return {
    services,
    calls,
    events: new InMemoryEventStream(),
    config: createConfig(),
    plugins: createBuiltinPlugins(createConfig()),
    pool: {
      query: async () => ({ rows: [], rowCount: 0 }),
      end: async () => undefined
    }
  };
}

type RouteServiceMocks = Pick<
  TitingServices,
  | "createTask"
  | "listTasks"
  | "getTask"
  | "validateTask"
  | "queueTask"
  | "retryTask"
  | "blockTask"
  | "markNeedsHuman"
  | "recoverTask"
  | "cancelTask"
  | "listExecutions"
  | "listTaskTransitions"
  | "listExecutionLogs"
  | "getTaskObservability"
  | "getTraceView"
  | "listEvalResults"
  | "getRepairGoal"
  | "listAgents"
  | "heartbeatAgent"
  | "disableAgent"
  | "enableAgent"
  | "recoverAgent"
  | "listPlugins"
  | "listPluginConfigs"
  | "upsertPluginConfig"
  | "dashboard"
  | "runTaskSyncNow"
  | "runSchedulerDispatchNow"
  | "runSchedulerTick"
  | "upsertAgent"
  | "ingestTaskFromIntegration"
  | "sdlc"
>;

function createConfig(): ServerConfig {
  return {
    ...CONFIG_DEFAULTS,
    workspace: {
      ...CONFIG_DEFAULTS.workspace,
      root: "/tmp/titing-workspaces",
      repoCacheRoot: "/tmp/titing-repos"
    },
    plugins: {
      ...CONFIG_DEFAULTS.plugins,
      execution: {
        ...CONFIG_DEFAULTS.plugins.execution,
        defaultExecutor: "codex"
      },
      meegle: {
        mode: "webhook",
        tasksFile: null,
        resultsFile: null,
        webhookSecret: "secret-1"
      }
    }
  };
}

function createTask(): TitingTask {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: "task-1",
    source: "manual",
    externalId: null,
    title: "Fix build",
    instruction: "Run build and fix errors",
    repo: "repo",
    branch: "main",
    priority: "medium",
    status: "queued",
    executor: "codex",
    traceId: "trace-shared",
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

function createTransition(task: TitingTask): TaskTransition {
  return {
    taskId: task.id,
    traceId: task.traceId,
    from: "created",
    to: "queued",
    reason: "queued",
    operator: "api",
    timestamp: new Date("2026-05-11T00:01:00.000Z")
  };
}

function createExecution(taskId: string): ExecutionRecord {
  return {
    id: "execution-1",
    taskId,
    agentId: "agent-1",
    workspace: "/tmp/task-1",
    status: "completed",
    summary: "done",
    executor: "codex",
    startedAt: new Date("2026-05-11T00:02:00.000Z"),
    endedAt: new Date("2026-05-11T00:03:00.000Z")
  };
}

function createExecutionLog(taskId: string): ExecutionLogRecord {
  return {
    id: "log-1",
    taskId,
    executionId: "execution-1",
    eventType: "task.transition",
    message: "queued",
    data: { to: "queued" },
    createdAt: new Date("2026-05-11T00:01:00.000Z")
  };
}

function createEvalResult(taskId: string): EvalResult {
  return {
    id: "eval-1",
    taskId,
    executionId: "execution-1",
    passed: true,
    score: 100,
    riskLevel: "low",
    report: {},
    createdAt: new Date("2026-05-11T00:03:30.000Z")
  };
}

function createRepairGoal(taskId: string): RepairGoal {
  return {
    id: "goal-1",
    taskId,
    objective: "repair build",
    constraints: [],
    doneWhen: ["tests pass"],
    status: "achieved",
    currentIteration: 1,
    maxIterations: 3,
    lastFailureHash: null,
    createdAt: new Date("2026-05-11T00:03:00.000Z"),
    updatedAt: new Date("2026-05-11T00:04:00.000Z")
  };
}

function createWorkflowPhase(phase: WorkflowPhase): WorkflowPhaseRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: `phase-${phase}`,
    taskId: "task-1",
    phase,
    status: phase === "Done" ? "completed" : phase === "Rejected" ? "rejected" : "active",
    reason: "api",
    createdAt: now,
    updatedAt: now
  };
}

function createPrRevision(
  taskId: string,
  pullRequestId: string,
  input: Pick<Partial<PRRevisionRecord>, "feedback" | "requiredChanges" | "constraints"> = {}
): PRRevisionRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: "revision-1",
    taskId,
    pullRequestId,
    source: "task_board_comment",
    status: "pending",
    feedback: input.feedback ?? [],
    requiredChanges: input.requiredChanges ?? [],
    constraints: input.constraints ?? [
      "Do not modify original goal.yaml",
      "Do not expand task scope",
      "Do not open a new PR",
      "Only address reviewer feedback"
    ],
    artifactPath: `docs/titing/${taskId}/pr-revision.yaml`,
    createdAt: now,
    updatedAt: now
  };
}

function createSdlcArtifact(type: WorkflowArtifact["type"]): WorkflowArtifact {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: `artifact-${type}`,
    taskId: "task-1",
    repo: "repo",
    branch: "main",
    type,
    path: `docs/titing/task-1/${type}.json`,
    schemaVersion: 1,
    metadata: type === "risk_report"
      ? { summary: { high: 0, medium: 1, low: 0 } }
      : { completion: 100 },
    createdAt: now,
    updatedAt: now
  };
}

function createPullRequest(): PullRequestRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: "pr-1",
    taskId: "task-1",
    provider: "github",
    url: "https://example.com/pr/1",
    sourceBranch: "feature/task-1",
    targetBranch: "main",
    status: "waiting_review",
    goalCompletion: 100,
    riskSummary: { high: 0, medium: 1, low: 0 },
    lastSyncedAt: now,
    createdAt: now,
    updatedAt: now
  };
}

function createAgent(): AgentRecord {
  const now = new Date("2026-05-11T00:00:00.000Z");
  return {
    id: "agent-1",
    status: "idle",
    taskId: null,
    executor: "codex",
    labels: ["local"],
    lastHeartbeatAt: now,
    createdAt: now,
    updatedAt: now
  };
}

function createPluginConfig(): PluginConfig {
  return {
    id: "plugin-config-1",
    pluginId: "meegle",
    kind: "task-integration",
    enabled: true,
    priority: 10,
    config: { mode: "poll" },
    updatedAt: new Date("2026-05-11T00:00:00.000Z")
  };
}

function createPlugins() {
  return [
    {
      id: "env",
      kind: "environment" as const,
      priority: 100,
      capabilities: ["local"],
      health: { healthy: true, message: "ok" }
    },
    {
      id: "codex",
      kind: "execution" as const,
      priority: 100,
      capabilities: ["codex"],
      health: { healthy: true, message: "ok" }
    },
    {
      id: "quality",
      kind: "quality" as const,
      priority: 100,
      capabilities: ["checks"],
      health: { healthy: true, message: "ok" }
    },
    {
      id: "governance",
      kind: "observability-governance" as const,
      priority: 100,
      capabilities: ["events"],
      health: { healthy: true, message: "ok" }
    }
  ];
}

function createToolPlugin() {
  return {
    id: "toolful",
    kind: "task-integration" as const,
    priority: 100,
    capabilities: ["toolful"],
    health: async (): Promise<PluginHealth> => ({ healthy: true, message: "ok" }),
    pullTasks: async () => [],
    reportResult: async () => undefined,
    tools: () => [
      {
        id: "fake-tool",
        displayName: "Fake Tool",
        required: true,
        detectCommand: { command: ["fake-tool", "--version"] },
        verifyCommand: { command: ["fake-tool", "--version"] },
        agentInstallInstructions: "Install fake-tool into ./bin/fake-tool and make it executable.",
        expectedBinaries: ["fake-tool"]
      }
    ]
  };
}

function createToolInstallExecutionPlugin(options: { installBinary?: boolean } = {}): ExecutionPlugin & { workspaces: PreparedWorkspace[] } {
  const workspaces: PreparedWorkspace[] = [];
  return {
    id: "codex",
    kind: "execution",
    priority: 200,
    capabilities: ["codex"],
    workspaces,
    health: async () => ({ healthy: true, message: "fake execution ready" }),
    execute: async (_task, workspace): Promise<ExecutionResult> => {
      workspaces.push(workspace);
      if (options.installBinary !== false) {
        const binPath = join(workspace.repoPath, "bin", "fake-tool");
        await mkdir(join(workspace.repoPath, "bin"), { recursive: true });
        await writeFile(binPath, "#!/bin/sh\necho fake-tool 1.0\n");
        await chmod(binPath, 0o755);
      }
      return {
        exitCode: 0,
        stdout: "installed",
        stderr: "",
        summary: "fake-tool installed",
        sessionId: null,
        timedOut: false,
        errorCategory: "none",
        timeoutCategory: "none",
        metadata: {}
      };
    }
  };
}

async function seedOpsEvents(stream: InMemoryEventStream): Promise<void> {
  const base = new Date("2026-05-11T00:00:00.000Z");
  const events: ObservabilityEvent[] = [
    createOpsEvent({
      id: "event-1",
      taskId: "task-1",
      traceId: "trace-shared",
      eventType: "execution.retry_scheduled",
      message: "Execution failure scheduled for retry",
      createdAt: new Date(base.getTime() + 1_000)
    }),
    createOpsEvent({
      id: "event-2",
      taskId: "task-2",
      traceId: "trace-2",
      eventType: "execution.blocked",
      message: "Execution failure blocked task",
      createdAt: new Date(base.getTime() + 2_000)
    }),
    createOpsEvent({
      id: "event-3",
      traceId: "scheduler",
      eventType: "scheduler.tick_skipped",
      message: "Scheduler tick skipped",
      createdAt: new Date(base.getTime() + 3_000)
    }),
    createOpsEvent({
      id: "event-4",
      taskId: "task-1",
      traceId: "trace-shared",
      eventType: "execution.retry_scheduled",
      message: "Execution failure scheduled for retry",
      createdAt: new Date(base.getTime() + 4_000)
    }),
    createOpsEvent({
      id: "event-5",
      traceId: "agent:agent-1",
      eventType: "agent.offline",
      message: "Agent marked offline after heartbeat timeout",
      createdAt: new Date(base.getTime() + 5_000)
    })
  ];

  for (const event of events) {
    await stream.publish(event);
  }
}

function createOpsEvent(
  input: Partial<ObservabilityEvent> & Pick<ObservabilityEvent, "id" | "traceId" | "eventType" | "message" | "createdAt">
): ObservabilityEvent {
  return {
    schemaVersion: TitingServices.OBSERVABILITY_SCHEMA_VERSION,
    data: {},
    ...input
  };
}

async function readSseHeaders(server: FastifyInstance, origin: string): Promise<IncomingHttpHeaders> {
  await server.listen({ port: 0, host: "127.0.0.1" });
  const address = server.server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to resolve test server address");
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      request.destroy();
      reject(new Error("Timed out waiting for SSE headers"));
    }, 1_000);
    const request = httpRequest({
      host: "127.0.0.1",
      port: address.port,
      path: "/api/events",
      method: "GET",
      headers: { Origin: origin }
    }, (response) => {
      const headers = response.headers;
      clearTimeout(timeout);
      response.destroy();
      request.destroy();
      resolve(headers);
    });
    request.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    request.end();
  });
}

async function writeFakeToolInstallerCodex(path: string): Promise<void> {
  await writeFile(
    path,
    `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const cwdIndex = args.indexOf("-C");
const repoPath = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd();
fs.mkdirSync(path.join(repoPath, "bin"), { recursive: true });
const binPath = path.join(repoPath, "bin", "fake-tool");
fs.writeFileSync(binPath, "#!/bin/sh\\necho fake-tool 1.0\\n", { mode: 0o755 });
fs.chmodSync(binPath, 0o755);
const outputIndex = args.indexOf("-o");
if (outputIndex >= 0) fs.writeFileSync(args[outputIndex + 1], "fake-tool installed");
console.log(JSON.stringify({ session_id: "11111111-1111-4111-8111-111111111111" }));
`
  );
  await chmod(path, 0o755);
}

async function writeServerFakeMeegleCli(path: string): Promise<void> {
  await writeFile(
    path,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const logPath = process.env.MEEGLE_TEST_LOG;
if (logPath) {
  fs.appendFileSync(logPath, JSON.stringify(args) + "\\n");
}
const print = (value) => process.stdout.write(JSON.stringify(value));
if (args[0] === "auth" && args[1] === "status") {
  if (process.env.MEEGLE_TEST_AUTH_STATE === "unauthenticated") {
    process.stderr.write("Meegle authorization required");
    process.exit(1);
  }
  print({ authenticated: true, host: "project.feishu.cn" });
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login" && args.includes("--phase") && args.includes("init")) {
  print({
    authorization_url: "https://project.feishu.cn/auth/device",
    device_code: "device-123",
    client_id: "client-123",
    interval: 2,
    expires_in: 600
  });
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login" && args.includes("--phase") && args.includes("poll")) {
  if (process.env.MEEGLE_TEST_AUTH_STATE === "authenticated") {
    print({ authenticated: true, host: "project.feishu.cn" });
    process.exit(0);
  }
  print({ status: "pending", authenticated: false });
  process.exit(0);
}
process.exit(1);
`
  );
  await execFileAsync("chmod", ["+x", path]);
}
