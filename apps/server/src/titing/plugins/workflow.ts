import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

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

export type WorkflowDefinition = {
  path: string;
  rawContent: string;
  nodes: WorkflowNodeDefinition[];
};

const DEFAULT_WORKFLOW_HEADINGS = [
  "## Agents 默认执行流程",
  "## 推荐节点串联顺序"
];

export async function loadWorkflowDefinition(repoPath: string): Promise<WorkflowDefinition> {
  const candidates = workflowPromptCandidates(repoPath);
  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) {
      continue;
    }
    const rawContent = await readFile(candidate, "utf8");
    if (!rawContent.trim()) {
      continue;
    }
    const nodes = parseWorkflowDefinition(rawContent);
    return {
      path: candidate,
      rawContent,
      nodes
    };
  }
  throw new Error(`Unable to locate WORKFLOW_PROMPTS.md in ${repoPath}`);
}

export function renderWorkflowTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/{{(\w+)}}/g, (_match, key: string) => variables[key] ?? "");
}

function workflowPromptCandidates(repoPath: string): string[] {
  return [
    join(repoPath, "knowledge", "WORKFLOW_PROMPTS.md"),
    join(repoPath, "WORKFLOW_PROMPTS.md")
  ];
}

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

function resolveOrderedWorkflowNodeNames(content: string): string[] {
  for (const heading of DEFAULT_WORKFLOW_HEADINGS) {
    try {
      const section = extractMarkdownSection(content, heading, 2, "WORKFLOW_PROMPTS.md");
      const nodeNames = extractOrderedWorkflowNodeNames(section);
      if (nodeNames.length > 0) {
        return nodeNames;
      }
    } catch {
      continue;
    }
  }
  return [];
}

function extractMarkdownSection(content: string, heading: string, level: 2 | 3, fileName: string): string {
  const startIndex = content.indexOf(heading);
  if (startIndex === -1) {
    throw new Error(`Missing ${heading} section in ${fileName}`);
  }
  const afterStart = content.slice(startIndex);
  const boundaryPattern = level === 2 ? /\n##\s+/ : /\n###\s+/;
  const nextHeadingMatch = afterStart.slice(heading.length).match(boundaryPattern);
  const endIndex =
    nextHeadingMatch && typeof nextHeadingMatch.index === "number"
      ? heading.length + nextHeadingMatch.index + 1
      : afterStart.length;
  return afterStart.slice(0, endIndex).trim();
}

function extractOrderedWorkflowNodeNames(section: string): string[] {
  return section
    .split("\n")
    .map((line) => line.match(/^\s*(?:[-*]\s+|(?:\d+)\.\s+)`([^`]+)`\s*$/)?.[1]?.trim() ?? null)
    .filter((value): value is string => Boolean(value));
}

function extractNodePromptTemplate(content: string, nodeName: string): string {
  const section = extractNodeSection(content, nodeName);
  const codeBlockMatch = section.match(/```text\s*\n([\s\S]*?)\n```/);
  if (!codeBlockMatch?.[1]) {
    throw new Error(`Missing prompt template for ${nodeName} in WORKFLOW_PROMPTS.md`);
  }
  return codeBlockMatch[1].trim();
}

function extractNodeLoopConfig(content: string, nodeName: string): Pick<WorkflowNodeDefinition, "loopEnabled" | "maxLoops"> {
  const section = extractNodeSection(content, nodeName);
  const loopEnabledMatch = section.match(/[-*]\s+`?loopEnabled:\s*(true|false)`?/i)?.[1];
  const maxLoopsMatch = section.match(/[-*]\s+`?maxLoops:\s*(\d+)`?/i)?.[1];
  const loopEnabled = loopEnabledMatch?.toLowerCase() === "true";
  const parsedMaxLoops = Number(maxLoopsMatch ?? "1");
  return {
    loopEnabled,
    maxLoops: Number.isFinite(parsedMaxLoops) && parsedMaxLoops > 0 ? parsedMaxLoops : 1
  };
}

function extractNodeSdlcConfig(
  content: string,
  nodeName: string
): Pick<WorkflowNodeDefinition, "requiresApproval" | "nodeType" | "artifactPath" | "exitWhen"> {
  const section = extractNodeSection(content, nodeName);
  const requiresApprovalValue = extractNodeMetadataValue(section, "requiresApproval");
  const nodeTypeValue = extractNodeMetadataValue(section, "nodeType");
  const artifactPath = extractNodeMetadataValue(section, "artifactPath") ?? null;
  const exitWhenValue = extractNodeMetadataValue(section, "exitWhen");

  const requiresApproval = parseRequiresApprovalValue(requiresApprovalValue, nodeName);
  const nodeType = nodeTypeValue ?? "generic";
  const exitWhen = exitWhenValue ?? "node_completed";

  if (!isWorkflowNodeType(nodeType)) {
    throw new Error(`Invalid nodeType for ${nodeName} in WORKFLOW_PROMPTS.md`);
  }
  if (!isWorkflowExitCondition(exitWhen)) {
    throw new Error(`Invalid exitWhen for ${nodeName} in WORKFLOW_PROMPTS.md`);
  }

  return {
    requiresApproval,
    nodeType,
    artifactPath,
    exitWhen
  };
}

function extractNodeMetadataValue(section: string, key: string): string | undefined {
  const match = section.match(new RegExp(`[-*]\\s+\`?${key}:\\s*([^\`\\n]*)\`?`, "i"));
  return match ? match[1].trim() : undefined;
}

function parseRequiresApprovalValue(value: string | undefined, nodeName: string): boolean {
  if (value === undefined) {
    return false;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new Error(`Invalid requiresApproval for ${nodeName} in WORKFLOW_PROMPTS.md`);
}

function isWorkflowNodeType(value: string): value is WorkflowNodeDefinition["nodeType"] {
  return [
    "requirement_understanding",
    "technical_design",
    "goal_definition",
    "goal_execution",
    "goal_verification",
    "create_pull_request",
    "pr_revision",
    "release_review",
    "generic"
  ].includes(value);
}

function isWorkflowExitCondition(value: string): value is WorkflowNodeDefinition["exitWhen"] {
  return ["node_completed", "artifact_exists", "goal_satisfied", "manual_approved"].includes(value);
}

function extractNodeSection(content: string, nodeName: string): string {
  const heading = `### ${nodeName}`;
  return extractMarkdownSection(content, heading, 3, "WORKFLOW_PROMPTS.md");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
