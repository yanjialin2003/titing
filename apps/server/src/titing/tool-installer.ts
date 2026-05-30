import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  ExecutionPlugin,
  ObservabilityEvent,
  PluginToolRequirement,
  PreparedWorkspace,
  RuntimePlugin,
  TitingTask
} from "@titing/plugin-api";
import { EventStreamView } from "./event-stream";
import { runCommand } from "./plugins/shared";
import { ServerConfig } from "./config";

export type PluginToolStatus = {
  pluginId: string;
  pluginKind: string;
  toolId: string;
  displayName: string;
  required: boolean;
  status: "ready" | "missing" | "failed";
  message: string;
  expectedBinaries: string[];
};

export type PluginToolInstallResult = PluginToolStatus & {
  installExitCode: number;
  installSummary: string;
};

export class ToolInstallerService {
  constructor(
    private readonly plugins: RuntimePlugin[],
    private readonly config: ServerConfig,
    private readonly events: EventStreamView,
    private readonly toolRoot = resolve(".titing/tools")
  ) {}

  async listTools(): Promise<PluginToolStatus[]> {
    const statuses: PluginToolStatus[] = [];
    for (const plugin of this.plugins) {
      for (const requirement of await this.readPluginTools(plugin)) {
        statuses.push(await this.checkTool(plugin, requirement, "detect"));
      }
    }
    return statuses;
  }

  async install(pluginId: string, toolId: string): Promise<PluginToolInstallResult> {
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) {
      throw new Error(`Plugin ${pluginId} not found`);
    }
    const requirement = (await this.readPluginTools(plugin)).find((item) => item.id === toolId);
    if (!requirement) {
      throw new Error(`Tool ${toolId} for plugin ${pluginId} not found`);
    }

    const toolPath = this.toolPath(plugin.id, requirement.id);
    await mkdir(join(toolPath, "artifacts"), { recursive: true });
    await writeFile(join(toolPath, "WORKFLOW_PROMPTS.md"), this.renderWorkflow(plugin, requirement, toolPath));

    await this.publish("plugin.tool_install_started", plugin, requirement, `Installing ${requirement.displayName}`);
    const execution = await this.selectExecutionPlugin().execute(
      this.createInstallTask(plugin, requirement),
      this.createWorkspace(plugin, requirement, toolPath),
      null
    );
    const status = await this.checkTool(plugin, requirement, "verify");
    const completed = status.status === "ready" && execution.exitCode === 0;
    const installStatus: PluginToolStatus = completed
      ? status
      : {
          ...status,
          status: "failed",
          message: [
            status.message,
            execution.summary && execution.summary !== status.message ? execution.summary : ""
          ].filter(Boolean).join(" ")
        };
    await this.publish(
      completed ? "plugin.tool_install_completed" : "plugin.tool_install_failed",
      plugin,
      requirement,
      completed ? `${requirement.displayName} installed` : `${requirement.displayName} install failed`,
      { installExitCode: execution.exitCode, installSummary: execution.summary, status: installStatus.status }
    );

    return {
      ...installStatus,
      installExitCode: execution.exitCode,
      installSummary: execution.summary
    };
  }

  private async readPluginTools(plugin: RuntimePlugin): Promise<PluginToolRequirement[]> {
    return plugin.tools ? await plugin.tools() : [];
  }

  private async checkTool(plugin: RuntimePlugin, requirement: PluginToolRequirement, phase: "detect" | "verify"): Promise<PluginToolStatus> {
    const command = phase === "detect" ? requirement.detectCommand.command : requirement.verifyCommand.command;
    if (command.length === 0) {
      return {
        pluginId: plugin.id,
        pluginKind: plugin.kind,
        toolId: requirement.id,
        displayName: requirement.displayName,
        required: requirement.required,
        status: "missing",
        message: `${requirement.displayName} ${phase} command is empty`,
        expectedBinaries: requirement.expectedBinaries
      };
    }
    const result = await runCommand(
      command[0] ?? "",
      command.slice(1),
      this.toolPath(plugin.id, requirement.id),
      30_000,
      { PATH: this.toolPathEnv(plugin.id, requirement.id) }
    );
    return {
      pluginId: plugin.id,
      pluginKind: plugin.kind,
      toolId: requirement.id,
      displayName: requirement.displayName,
      required: requirement.required,
      status: result.exitCode === 0 ? "ready" : "missing",
      message: result.exitCode === 0 ? result.summary : `Failed to verify ${requirement.displayName}: ${result.summary}`,
      expectedBinaries: requirement.expectedBinaries
    };
  }

  private selectExecutionPlugin(): ExecutionPlugin {
    const executor = this.config.plugins.execution.defaultExecutor;
    const plugin = this.plugins.find((candidate): candidate is ExecutionPlugin =>
      candidate.kind === "execution" && candidate.capabilities.includes(executor) && typeof (candidate as ExecutionPlugin).execute === "function"
    );
    if (!plugin) {
      throw new Error(`Execution plugin for ${executor} not found`);
    }
    return plugin;
  }

  private createWorkspace(plugin: RuntimePlugin, requirement: PluginToolRequirement, toolPath: string): PreparedWorkspace {
    return {
      workspacePath: toolPath,
      repoPath: toolPath,
      branch: "tool-install",
      cachePath: toolPath,
      artifactsPath: join(toolPath, "artifacts"),
      env: { PATH: this.toolPathEnv(plugin.id, requirement.id) }
    };
  }

  private createInstallTask(plugin: RuntimePlugin, requirement: PluginToolRequirement): TitingTask {
    const now = new Date();
    return {
      id: `tool-install-${plugin.id}-${requirement.id}`,
      source: "plugin-tool",
      externalId: null,
      title: `Install ${requirement.displayName}`,
      instruction: requirement.agentInstallInstructions,
      repo: this.toolPath(plugin.id, requirement.id),
      branch: "tool-install",
      priority: "medium",
      status: "queued",
      executor: this.config.plugins.execution.defaultExecutor,
      traceId: `plugin-tool-${plugin.id}-${requirement.id}`,
      constraints: [
        "Install only inside the provided tool workspace.",
        "Do not install system-level or user-level packages.",
        "Do not modify files outside the provided workspace."
      ],
      acceptanceCriteria: [`${requirement.verifyCommand.command.join(" ")} exits with code 0`],
      metadata: { pluginId: plugin.id, toolId: requirement.id },
      retryCount: 0,
      repairCount: 0,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now
    };
  }

  private renderWorkflow(plugin: RuntimePlugin, requirement: PluginToolRequirement, toolPath: string): string {
    return [
      "## 推荐节点串联顺序",
      "",
      "1. `ToolInstall`",
      "",
      "## 节点 Prompt 模板",
      "",
      "### ToolInstall",
      "",
      "```text",
      `Install ${requirement.displayName} for plugin ${plugin.id}.`,
      "",
      `Workspace: ${toolPath}`,
      "",
      "Instructions:",
      requirement.agentInstallInstructions,
      "",
      "Expected binaries:",
      requirement.expectedBinaries.map((item) => `- ${item}`).join("\n"),
      "",
      "Verification command:",
      requirement.verifyCommand.command.join(" "),
      "",
      "Task constraints:",
      "{{taskConstraints}}",
      "",
      "Acceptance criteria:",
      "{{acceptanceCriteria}}",
      "```",
      "",
      "- `nodeType: generic`",
      "- `loopEnabled: false`",
      "- `maxLoops: 1`",
      "- `requiresApproval: false`",
      "- `exitWhen: node_completed`",
      ""
    ].join("\n");
  }

  private toolPath(pluginId: string, toolId: string): string {
    return join(this.toolRoot, pluginId, toolId);
  }

  private toolPathEnv(pluginId: string, toolId: string): string {
    const binPath = join(this.toolPath(pluginId, toolId), "bin");
    return [binPath, process.env.PATH ?? ""].filter(Boolean).join(":");
  }

  private async publish(
    eventType: string,
    plugin: RuntimePlugin,
    requirement: PluginToolRequirement,
    message: string,
    data: Record<string, unknown> = {}
  ): Promise<void> {
    const eventId = randomUUID();
    const traceId = `plugin-tool:${plugin.id}:${requirement.id}`;
    const event: ObservabilityEvent = {
      id: eventId,
      schemaVersion: "2026-05-11",
      traceId,
      pluginId: plugin.id,
      eventType,
      message,
      data: {
        pluginId: plugin.id,
        toolId: requirement.id,
        ...data,
        correlation: {
          correlationId: randomUUID(),
          traceId,
          pluginId: plugin.id,
          eventId
        }
      },
      createdAt: new Date()
    };
    await this.events.publish(event);
  }
}
