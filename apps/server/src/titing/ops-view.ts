/**
 * 简单聚合 dashboard、任务、Agent、插件列表，供 `/api/ops-view` 或运维面板消费。
 */
type OpsViewServices = {
  dashboard(): Promise<Record<string, unknown>>;
  listTasks(query?: { status?: string; executor?: string }): Promise<Array<Record<string, unknown>>>;
  listAgents(): Promise<Array<Record<string, unknown>>>;
  listPlugins(): Promise<Array<Record<string, unknown>>>;
  sdlc?: {
    getTaskSdlcView(taskId: string): Promise<{
      currentPhase: { phase?: string; updatedAt?: Date | string } | null;
      pendingHumanReview?: { requestType?: string } | null;
    }>;
  };
};

/** 并行拉取快照，结构与 `schemaVersion` 对齐前端契约。 */
export async function buildOpsView(services: OpsViewServices) {
  const [dashboard, tasks, agents, plugins] = await Promise.all([
    services.dashboard(),
    services.listTasks(),
    services.listAgents(),
    services.listPlugins()
  ]);
  const sdlc = services.sdlc ? await buildSdlcOpsAggregate(services.sdlc, tasks) : {
    workflowPhaseCounts: {},
    waitingReviewCounts: {},
    staleSdlcWarnings: []
  };

  return {
    schemaVersion: "2026-05-13",
    dashboard,
    tasks,
    agents,
    plugins,
    sdlc
  };
}

async function buildSdlcOpsAggregate(
  sdlc: NonNullable<OpsViewServices["sdlc"]>,
  tasks: Array<Record<string, unknown>>
) {
  const views = await Promise.all(tasks.map(async (task) => ({
    task,
    view: await sdlc.getTaskSdlcView(String(task.id))
  })));
  const workflowPhaseCounts: Record<string, number> = {};
  const waitingReviewCounts: Record<string, number> = {};
  const staleSdlcWarnings: Array<{ taskId: string; phase: string; reason: string }> = [];
  const now = Date.now();

  for (const item of views) {
    const phase = item.view.currentPhase?.phase ?? "Unknown";
    workflowPhaseCounts[phase] = (workflowPhaseCounts[phase] ?? 0) + 1;
    if (phase.startsWith("Waiting")) {
      waitingReviewCounts[phase] = (waitingReviewCounts[phase] ?? 0) + 1;
    }
    if (phase === "Rejected" || phase === "ReleaseDeferred") {
      waitingReviewCounts[phase] = (waitingReviewCounts[phase] ?? 0) + 1;
    }
    const updatedAt = item.view.currentPhase?.updatedAt ? new Date(item.view.currentPhase.updatedAt).getTime() : now;
    if (phase.startsWith("Waiting") && now - updatedAt > 24 * 60 * 60 * 1000) {
      staleSdlcWarnings.push({
        taskId: String(item.task.id),
        phase,
        reason: "waiting workflow phase is older than 24h"
      });
    }
  }

  return { workflowPhaseCounts, waitingReviewCounts, staleSdlcWarnings };
}
