import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

class MockEventSource {
  static instances: MockEventSource[] = [];

  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(_url: string) {
    MockEventSource.instances.push(this);
  }

  close() {}
}

describe("App", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const openMock = vi.fn<typeof window.open>();

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("EventSource", MockEventSource as unknown as typeof EventSource);
    vi.stubGlobal("open", openMock);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/dashboard")) {
        return jsonResponse({
          tasks: { total: 2, byStatus: { queued: 1, failed: 1 } },
          agents: { total: 0, byStatus: {} },
          plugins: { total: 1, healthy: 0 }
        });
      }
      if (url.endsWith("/ops/events")) {
        return jsonResponse({
          focusEventTypes: [
            "execution.blocked",
            "execution.retry_scheduled",
            "scheduler.tick_skipped",
            "agent.offline",
            "plugin.integration_skipped"
          ],
          watchedEventCount: 4,
          eventTypeCounts: {
            "execution.retry_scheduled": 2,
            "execution.blocked": 1,
            "agent.offline": 1
          },
          eventTypeRanking: [
            { eventType: "execution.retry_scheduled", count: 2 },
            { eventType: "agent.offline", count: 1 },
            { eventType: "execution.blocked", count: 1 }
          ],
          recentWatchedEvents: [
            {
              id: "ops-event-1",
              eventType: "execution.blocked",
              traceId: "trace-2",
              taskId: "task-2",
              createdAt: "2026-05-11T00:07:00.000Z",
              data: {}
            }
          ],
          recentAbnormalTasks: [
            {
              taskId: "task-2",
              title: "Repair tests",
              status: "failed",
              traceId: "trace-2",
              eventType: "execution.blocked",
              message: "Execution failure blocked task",
              createdAt: "2026-05-11T00:07:00.000Z",
              retryCount: 2,
              repairCount: 1
            }
          ]
        });
      }
      if (url.endsWith("/ops-view")) {
        return jsonResponse({
          sdlc: {
            workflowPhaseCounts: {
              WaitingDesignApproval: 1,
              WaitingPRReview: 2,
              WaitingReleaseApproval: 3,
              Rejected: 1,
              ReleaseDeferred: 1
            },
            waitingReviewCounts: {
              WaitingDesignApproval: 1,
              WaitingPRReview: 2,
              WaitingReleaseApproval: 3,
              Rejected: 1,
              ReleaseDeferred: 1
            },
            staleSdlcWarnings: [{ taskId: "task-2", phase: "WaitingPRReview", reason: "old" }]
          }
        });
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([
          {
            id: "task-1",
            title: "Fix build",
            repo: "repo-a",
            branch: "main",
            executor: "codex",
            status: "queued",
            priority: "high",
            traceId: "trace-1",
            repairCount: 0,
            retryCount: 0,
            createdAt: "2026-05-11T00:00:00.000Z"
          },
          {
            id: "task-2",
            title: "Repair tests",
            repo: "repo-b",
            branch: "dev",
            executor: "codex",
            status: "failed",
            priority: "medium",
            traceId: "trace-2",
            repairCount: 1,
            retryCount: 2,
            createdAt: "2026-05-11T00:00:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/agents")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugins")) {
        return jsonResponse([
          {
            id: "meegle",
            kind: "task-integration",
            priority: 10,
            capabilities: ["meegle"],
            health: {
              healthy: false,
              message: "credentials missing"
            }
          }
        ]);
      }
      if (url.endsWith("/plugin-configs")) {
        if (input instanceof Request && input.method === "POST") {
          return jsonResponse({
            pluginId: "meegle",
            kind: "task-integration",
            enabled: false,
            priority: 30,
            config: { mode: "poll" }
          });
        }
        return jsonResponse([
          {
            pluginId: "meegle",
            kind: "task-integration",
            enabled: true,
            priority: 30,
            config: { mode: "poll" }
          }
        ]);
      }
      if (url.endsWith("/plugin-tools")) {
        return jsonResponse([
          {
            pluginId: "meegle",
            pluginKind: "task-integration",
            toolId: "meegle-cli",
            displayName: "Meegle CLI",
            required: true,
            status: "missing",
            message: "Failed to verify Meegle CLI: Failed to launch meegle",
            expectedBinaries: ["meegle"]
          }
        ]);
      }
      if (url.endsWith("/plugins/meegle/tools/meegle-cli/install")) {
        return jsonResponse({
          pluginId: "meegle",
          pluginKind: "task-integration",
          toolId: "meegle-cli",
          displayName: "Meegle CLI",
          required: true,
          status: "ready",
          message: "meegle version 1.0.0",
          expectedBinaries: ["meegle"],
          installExitCode: 0,
          installSummary: "installed"
        });
      }
      if (url.endsWith("/readiness")) {
        return jsonResponse({
          ok: false,
          status: "degraded",
          checks: {
            plugins: {
              ok: false,
              message: "One or more required plugin kinds are unhealthy",
              requiredKinds: {
                environment: true,
                execution: true,
                quality: true,
                "observability-governance": true,
                "task-integration": false
              }
            }
          }
        });
      }
      if (url.endsWith("/integrations/meegle/auth/start")) {
        return jsonResponse({
          status: "pending",
          authenticated: false,
          authorizationUrl: "https://project.feishu.cn/auth/device",
          deviceCode: "device-123",
          clientId: "client-123",
          intervalSeconds: 1,
          expiresInSeconds: 600,
          message: "Open the authorization URL to authorize Meegle"
        });
      }
      if (url.endsWith("/integrations/meegle/auth/poll")) {
        return jsonResponse({
          status: "authenticated",
          authenticated: true,
          message: "Meegle authorization completed"
        });
      }
      if (url.endsWith("/tasks/task-1/executions") || url.endsWith("/tasks/task-2/executions")) {
        return jsonResponse([
          {
            id: "exec-1",
            status: "failed",
            summary: "timed out",
            executor: "codex",
            startedAt: "2026-05-11T00:00:00.000Z",
            endedAt: "2026-05-11T00:05:00.000Z",
            agentId: "agent-1"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-1/transitions")) {
        return jsonResponse([
          {
            taskId: "task-1",
            traceId: "trace-1",
            from: "queued",
            to: "running",
            reason: "claimed",
            operator: "scheduler",
            timestamp: "2026-05-11T00:00:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-2/transitions")) {
        return jsonResponse([
          {
            taskId: "task-2",
            traceId: "trace-2",
            from: "running",
            to: "blocked",
            reason: "timeout budget exhausted",
            operator: "scheduler",
            timestamp: "2026-05-11T00:05:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-1/logs")) {
        return jsonResponse([
          {
            id: "log-1",
            taskId: "task-1",
            executionId: "exec-1",
            eventType: "execution.retry_scheduled",
            message: "Execution failure scheduled for retry",
            data: { attempt: 1, retryLimit: 2, errorCategory: "timeout", timeoutCategory: "execution_timeout" },
            createdAt: "2026-05-11T00:05:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-2/logs")) {
        return jsonResponse([
          {
            id: "log-2",
            taskId: "task-2",
            executionId: "exec-1",
            eventType: "execution.blocked",
            message: "Execution failure blocked task",
            data: { attempt: 3, retryLimit: 2, errorCategory: "timeout", timeoutCategory: "execution_timeout" },
            createdAt: "2026-05-11T00:05:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-1/eval-results")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/tasks/task-2/eval-results")) {
        return jsonResponse([
          {
            id: "eval-1",
            taskId: "task-2",
            executionId: "exec-1",
            passed: false,
            score: 35,
            riskLevel: "medium",
            report: {},
            createdAt: "2026-05-11T00:05:00.000Z"
          }
        ]);
      }
      if (url.endsWith("/tasks/task-1/repair-goal") || url.endsWith("/tasks/task-2/repair-goal")) {
        return jsonResponse(null);
      }
      if (url.endsWith("/tasks/task-1/observability") || url.endsWith("/tasks/task-2/observability")) {
        const taskId = url.includes("task-1") ? "task-1" : "task-2";
        return jsonResponse({
          schemaVersion: "2026-05-11",
          taskId,
          transitions: [],
          executionLogs: taskId === "task-1"
            ? [{
                id: "log-1",
                taskId,
                executionId: "exec-1",
                eventType: "execution.retry_scheduled",
                message: "Execution failure scheduled for retry",
                data: { attempt: 1, retryLimit: 2, errorCategory: "timeout", timeoutCategory: "execution_timeout" },
                createdAt: "2026-05-11T00:05:00.000Z"
              }]
            : [{
                id: "log-2",
                taskId,
                executionId: "exec-1",
                eventType: "execution.blocked",
                message: "Execution failure blocked task",
                data: { attempt: 3, retryLimit: 2, errorCategory: "timeout", timeoutCategory: "execution_timeout" },
                createdAt: "2026-05-11T00:05:00.000Z"
            }]
        });
      }
      if (url.endsWith("/tasks/task-1/sdlc")) {
        return jsonResponse({
          currentPhase: { phase: "WaitingDesignApproval", status: "waiting" },
          artifacts: [
            { type: "design", path: "docs/titing/task-1/design.md" },
            { type: "goal", path: "docs/titing/task-1/goal.yaml" },
            { type: "goal_report", path: "docs/titing/task-1/goal_report.json", metadata: { completion: 80, failed: ["ac_api"] } },
            { type: "risk_report", path: "docs/titing/task-1/risk_report.md", metadata: { summary: { high: 1, medium: 2, low: 0 } } }
          ],
          artifactsByType: {
            design: [{ type: "design", path: "docs/titing/task-1/design.md" }],
            goal: [{ type: "goal", path: "docs/titing/task-1/goal.yaml" }],
            goal_report: [{ type: "goal_report", path: "docs/titing/task-1/goal_report.json", metadata: { completion: 80, failed: ["ac_api"] } }],
            risk_report: [{ type: "risk_report", path: "docs/titing/task-1/risk_report.md", metadata: { summary: { high: 1, medium: 2, low: 0 } } }]
          },
          pullRequest: { id: "pr-1", status: "changes_requested", url: "https://example.com/pr/1" },
          revisions: [{ id: "rev-1", pullRequestId: "pr-1" }],
          releaseReview: { decision: "deferred", reason: "waiting for release window" },
          pendingHumanReview: { requestType: "design_goal_approval", reason: "review needed", status: "pending" },
          latestReports: {
            goalReport: { type: "goal_report", path: "docs/titing/task-1/goal_report.json", metadata: { completion: 80, failed: ["ac_api"] } },
            riskReport: { type: "risk_report", path: "docs/titing/task-1/risk_report.md", metadata: { summary: { high: 1, medium: 2, low: 0 } } }
          }
        });
      }
      if (url.endsWith("/tasks/task-2/sdlc")) {
        return jsonResponse({
          currentPhase: { phase: "WaitingDesignApproval", status: "waiting" },
          artifacts: [],
          pullRequest: null,
          revisions: []
        });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    });
  });

  afterEach(() => {
    cleanup();
    MockEventSource.instances = [];
    vi.unstubAllGlobals();
    openMock.mockReset();
    fetchMock.mockReset();
  });

  it("filters task list by search query and status pills", async () => {
    render(<App />);

    await screen.findByText("Fix build");
    expect(screen.getAllByText("Repair tests").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Search tasks"), { target: { value: "repo-b" } });

    await waitFor(() => {
      expect(screen.queryByText("Fix build")).toBeNull();
    });
    expect(screen.getAllByText("Repair tests").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Search tasks"), { target: { value: "" } });
    const filterBar = screen.getByRole("tablist", { name: "Task status filters" });
    const failedFilter = Array.from(filterBar.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("failed")
    );
    if (!failedFilter) {
      throw new Error("failed filter not found");
    }
    fireEvent.click(failedFilter);

    await waitFor(() => {
      expect(screen.queryByText("Fix build")).toBeNull();
    });
    expect(screen.getAllByText("Repair tests").length).toBeGreaterThan(0);
  });

  it("defaults to the Tasks tab with ops content hidden", async () => {
    render(<App />);

    await screen.findByText("Fix build");

    expect(screen.getByRole("tab", { name: "Tasks" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Ops" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("repo-a#main · codex")).not.toBeNull();
    expect(screen.queryByText("Global Event / Ops")).toBeNull();
    expect(screen.queryByText("Plugin Detail")).toBeNull();
  });

  it("renders SDLC review cards for a task", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Fix build/i }));

    expect(await screen.findByText("Design Review")).not.toBeNull();
    expect(screen.getByText("Goal Execution")).not.toBeNull();
    expect(screen.getByText("PR Review")).not.toBeNull();
    expect(screen.getByText("Release Review")).not.toBeNull();
    expect(screen.getByText("docs/titing/task-1/design.md")).not.toBeNull();
    expect(screen.getByText("80%")).not.toBeNull();
    expect(screen.getByText("https://example.com/pr/1")).not.toBeNull();
    expect(screen.getByText("Risk high 1 · medium 2 · low 0")).not.toBeNull();
    expect(screen.getByText("Revisions 1")).not.toBeNull();
    expect(screen.getByText("deferred")).not.toBeNull();
  });

  it("keeps task details visible when the SDLC view fails to load", async () => {
    const defaultFetch = fetchMock.getMockImplementation();
    if (!defaultFetch) {
      throw new Error("default fetch mock not configured");
    }
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/tasks/task-1/sdlc")) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "sdlc unavailable" })
        } as Response;
      }
      return defaultFetch(input, init);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Fix build/i }));

    expect(await screen.findByText("timed out")).not.toBeNull();
    expect(screen.getByText("Design Review")).not.toBeNull();
    expect(screen.getAllByText("Not started").length).toBeGreaterThan(0);
    expect(screen.getByText("No PR")).not.toBeNull();
    expect(screen.getByText("Not ready")).not.toBeNull();
    expect(screen.queryByText("Request failed: 503")).toBeNull();
  });

  it("clears task detail loading when the SDLC view request stays pending", async () => {
    const defaultFetch = fetchMock.getMockImplementation();
    if (!defaultFetch) {
      throw new Error("default fetch mock not configured");
    }
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/tasks/task-1/sdlc")) {
        return new Promise<Response>(() => {});
      }
      return defaultFetch(input, init);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Fix build/i }));

    expect(await screen.findByText("timed out")).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Loading task detail…")).toBeNull();
    });
  });

  it("shows plugin health, config, and readiness details", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("credentials missing");
    expect(screen.getAllByText("meegle").length).toBeGreaterThan(0);
    expect(screen.getByText(/enabled true · priority 30/i)).not.toBeNull();
    expect(screen.getByRole("button", { name: /disable plugin/i })).not.toBeNull();
    expect(screen.getByText(/One or more required plugin kinds are unhealthy/i)).not.toBeNull();
    expect(screen.getByText(/"mode": "poll"/i)).not.toBeNull();
    expect(screen.getByText("Plugin Tools")).not.toBeNull();
    expect(screen.getByText("Meegle CLI")).not.toBeNull();
    expect(screen.getByRole("button", { name: /install with agent/i })).not.toBeNull();
  });

  it("installs missing plugin tools from the ops panel", async () => {
    const defaultFetch = fetchMock.getMockImplementation();
    if (!defaultFetch) {
      throw new Error("default fetch mock not configured");
    }
    let installed = false;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/plugin-tools")) {
        return jsonResponse([
          {
            pluginId: "meegle",
            pluginKind: "task-integration",
            toolId: "meegle-cli",
            displayName: "Meegle CLI",
            required: true,
            status: installed ? "ready" : "missing",
            message: installed ? "meegle version 1.0.0" : "Failed to verify Meegle CLI: Failed to launch meegle",
            expectedBinaries: ["meegle"]
          }
        ]);
      }
      if (url.endsWith("/plugins/meegle/tools/meegle-cli/install")) {
        installed = true;
        return jsonResponse({
          pluginId: "meegle",
          pluginKind: "task-integration",
          toolId: "meegle-cli",
          displayName: "Meegle CLI",
          required: true,
          status: "ready",
          message: "meegle version 1.0.0",
          expectedBinaries: ["meegle"],
          installExitCode: 0,
          installSummary: "installed"
        });
      }
      return defaultFetch(input, init);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));
    fireEvent.click(await screen.findByRole("button", { name: /install with agent/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/plugins/meegle/tools/meegle-cli/install"),
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(await screen.findByText("meegle version 1.0.0")).not.toBeNull();
  });

  it("posts plugin config updates when disabling a safe plugin", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("credentials missing");
    fireEvent.click(screen.getByRole("button", { name: /disable plugin/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/plugin-configs"),
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pluginId: "meegle",
            kind: "task-integration",
            enabled: false,
            priority: 30,
            config: { mode: "poll" }
          })
        })
      );
    });
  });

  it("allows toggling quality plugins in the console", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/dashboard")) {
        return jsonResponse({
          tasks: { total: 0, byStatus: {} },
          agents: { total: 0, byStatus: {} },
          plugins: { total: 1, healthy: 1 }
        });
      }
      if (url.endsWith("/ops/events")) {
        return jsonResponse({
          focusEventTypes: [],
          watchedEventCount: 0,
          eventTypeCounts: {},
          eventTypeRanking: [],
          recentWatchedEvents: [],
          recentAbnormalTasks: []
        });
      }
      if (url.endsWith("/ops-view")) {
        return jsonResponse({
          sdlc: {
            workflowPhaseCounts: {},
            waitingReviewCounts: {},
            staleSdlcWarnings: []
          }
        });
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/agents")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugins")) {
        return jsonResponse([
          {
            id: "default-quality",
            kind: "quality",
            priority: 100,
            capabilities: ["default"],
            health: {
              healthy: true,
              message: "Script-based quality gate enabled"
            }
          }
        ]);
      }
      if (url.endsWith("/plugin-configs")) {
        if (init?.method === "POST") {
          return jsonResponse({
            pluginId: "default-quality",
            kind: "quality",
            enabled: false,
            priority: 100,
            config: {}
          });
        }
        return jsonResponse([]);
      }
      if (url.endsWith("/plugin-tools")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/readiness")) {
        return jsonResponse({
          ok: true,
          status: "ready",
          checks: {
            plugins: {
              ok: true,
              message: "All required plugin kinds are healthy",
              requiredKinds: {}
            }
          }
        });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("Script-based quality gate enabled");
    expect(screen.getByRole("button", { name: /disable plugin/i })).not.toBeNull();
  });

  it("blocks toggling for required plugins in the console", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/dashboard")) {
        return jsonResponse({
          tasks: { total: 0, byStatus: {} },
          agents: { total: 0, byStatus: {} },
          plugins: { total: 1, healthy: 1 }
        });
      }
      if (url.endsWith("/ops/events")) {
        return jsonResponse({
          focusEventTypes: [],
          watchedEventCount: 0,
          eventTypeCounts: {},
          eventTypeRanking: [],
          recentWatchedEvents: [],
          recentAbnormalTasks: []
        });
      }
      if (url.endsWith("/ops-view")) {
        return jsonResponse({
          sdlc: {
            workflowPhaseCounts: {},
            waitingReviewCounts: {},
            staleSdlcWarnings: []
          }
        });
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/agents")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugins")) {
        return jsonResponse([
          {
            id: "default-environment",
            kind: "environment",
            priority: 100,
            capabilities: ["local"],
            health: {
              healthy: true,
              message: "Workspace environment ready"
            }
          }
        ]);
      }
      if (url.endsWith("/plugin-configs")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugin-tools")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/readiness")) {
        return jsonResponse({
          ok: true,
          status: "ready",
          checks: {
            plugins: {
              ok: true,
              message: "All required plugin kinds are healthy",
              requiredKinds: {
                environment: true
              }
            }
          }
        });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("Workspace environment ready");
    expect(screen.queryByRole("button", { name: /disable plugin/i })).toBeNull();
    expect(screen.getByText(/Required plugin; toggling disabled in console\./i)).not.toBeNull();
  });

  it("opens the Meegle authorization URL and polls until authorized", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("credentials missing");
    fireEvent.click(screen.getByRole("button", { name: /authorize meegle/i }));

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledWith(
        "https://project.feishu.cn/auth/device",
        "_blank",
        "noopener,noreferrer"
      );
    });
    await screen.findByText(/Meegle authorization completed/i);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/integrations/meegle/auth/poll"),
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("device-123")
      })
    );
  });

  it("shows the global ops panel with ranked event types and abnormal tasks", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));

    await screen.findByText("Global Event / Ops");
    expect(screen.getAllByText("execution / retry_scheduled").length).toBeGreaterThan(0);
    expect(screen.getByText("Waiting Design")).not.toBeNull();
    expect(screen.getByText("Waiting PR")).not.toBeNull();
    expect(screen.getByText("Waiting Release")).not.toBeNull();
    expect(screen.getByText("Blocked SDLC")).not.toBeNull();
    expect(screen.getByText("stale 1")).not.toBeNull();
    expect(screen.getByText("Recent Abnormal Tasks")).not.toBeNull();
    expect(screen.getByText(/Execution failure blocked task/i)).not.toBeNull();
    expect(screen.getByText("Global Watched Feed")).not.toBeNull();
  });

  it("switches from Ops to Tasks when an abnormal task is selected", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("tab", { name: "Ops" }));
    fireEvent.click(await screen.findByRole("button", { name: /Repair tests/i }));

    expect(screen.getByRole("tab", { name: "Tasks" }).getAttribute("aria-selected")).toBe("true");
    await screen.findByText("Automatic retry stopped and the task was blocked.");
    expect(screen.getByText("repo-b#dev")).not.toBeNull();
  });

  it("surfaces retry and block execution summaries in task detail", async () => {
    render(<App />);

    await screen.findByText("Fix build");
    await screen.findByText("Controller scheduled another automatic retry.");
    expect(screen.getAllByText(/attempt 1\/2/i).length).toBeGreaterThan(0);

    const failedFilter = Array.from(
      screen.getByRole("tablist", { name: "Task status filters" }).querySelectorAll("button")
    ).find((button) => button.textContent?.includes("failed"));
    if (!failedFilter) {
      throw new Error("failed filter not found");
    }
    fireEvent.click(failedFilter);

    await screen.findByText("Automatic retry stopped and the task was blocked.");
    expect(screen.getAllByText(/attempt 3\/2/i).length).toBeGreaterThan(0);
  });

  it("filters live events by category lens", async () => {
    render(<App />);

    await screen.findByText("Fix build");
    const source = MockEventSource.instances[0];
    source?.onmessage?.({
      data: JSON.stringify({
        id: "event-1",
        eventType: "scheduler.tick_started",
        traceId: "trace-1",
        taskId: "task-1",
        createdAt: "2026-05-11T00:06:00.000Z",
        data: {}
      })
    } as MessageEvent<string>);
    source?.onmessage?.({
      data: JSON.stringify({
        id: "event-2",
        eventType: "agent.offline",
        traceId: "trace-1",
        taskId: "task-1",
        createdAt: "2026-05-11T00:07:00.000Z",
        data: {}
      })
    } as MessageEvent<string>);

    await screen.findByText("scheduler / tick_started");
    const filterBar = screen.getByRole("tablist", { name: "Event category filters" });
    const schedulerFilter = Array.from(filterBar.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("scheduler")
    );
    if (!schedulerFilter) {
      throw new Error("scheduler filter not found");
    }
    fireEvent.click(schedulerFilter);

    const liveSection = screen.getByText("Live Event Stream").closest("section");
    if (!liveSection) {
      throw new Error("live event section not found");
    }
    await within(liveSection).findByText("scheduler / tick_started");
    expect(within(liveSection).queryByText("agent / offline")).toBeNull();
    expect(within(liveSection).queryByText("execution / retry_scheduled")).toBeNull();
  });

  it("shows reconnect banner and reconnects the live event stream", async () => {
    render(<App />);

    await screen.findByText("Fix build");
    expect(MockEventSource.instances.length).toBe(1);

    MockEventSource.instances[0]?.onerror?.();

    await screen.findByText("Live updates disconnected. Reconnecting in the background.");
    fireEvent.click(screen.getByRole("button", { name: "Reconnect now" }));

    await waitFor(() => {
      expect(MockEventSource.instances.length).toBe(2);
    });
    await waitFor(() => {
      expect(screen.queryByText("Live updates disconnected. Reconnecting in the background.")).toBeNull();
    });
  });

  it("shows empty states when no runtime data has been synced", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/dashboard")) {
        return jsonResponse({
          tasks: { total: 0, byStatus: {} },
          agents: { total: 0, byStatus: {} },
          plugins: { total: 0, healthy: 0 }
        });
      }
      if (url.endsWith("/ops/events")) {
        return jsonResponse({
          focusEventTypes: [],
          watchedEventCount: 0,
          eventTypeCounts: {},
          eventTypeRanking: [],
          recentWatchedEvents: [],
          recentAbnormalTasks: []
        });
      }
      if (url.endsWith("/ops-view")) {
        return jsonResponse({
          sdlc: {
            workflowPhaseCounts: {},
            waitingReviewCounts: {},
            staleSdlcWarnings: []
          }
        });
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/agents")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugins")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugin-configs")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/plugin-tools")) {
        return jsonResponse([]);
      }
      if (url.endsWith("/readiness")) {
        return jsonResponse({
          ok: true,
          status: "ready",
          checks: {
            plugins: {
              ok: true,
              message: "All required plugin kinds are healthy",
              requiredKinds: {}
            }
          }
        });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    });

    render(<App />);

    await screen.findByText("No tasks have been synced yet.");
    expect(screen.getByText("No task selected.")).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Ops" }));
    expect(screen.getByText("No agents registered.")).not.toBeNull();
    expect(screen.getByText("No plugins registered.")).not.toBeNull();
  });
});

function jsonResponse(data: unknown): Promise<Response> {
  return Promise.resolve({
    ok: true,
    json: async () => data
  } as Response);
}
