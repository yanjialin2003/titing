import { GoalDefinition, GoalCriterion, WorkflowArtifactType } from "@titing/plugin-api";

const VALID_VERIFICATIONS = new Set<GoalCriterion["verification"]>([
  "unit_test",
  "integration_test",
  "contract_check",
  "manual_review",
  "quality_check"
]);

const VALID_DELIVERABLES = new Set<WorkflowArtifactType>([
  "design",
  "goal",
  "goal_report",
  "risk_report",
  "pr_description",
  "revision",
  "revision_report",
  "release_note",
  "code"
]);

export function parseGoalYaml(source: string, artifactPath: string, now = new Date()): GoalDefinition {
  const parsed = parseGoalDocument(source);
  const goal = parsed.goal;
  if (!goal || typeof goal !== "object") {
    throw new Error("goal.yaml must contain a goal object");
  }

  const id = requireString(goal, "id");
  const title = requireString(goal, "title");
  const objective = requireString(goal, "objective");
  const acceptanceCriteria = parseAcceptanceCriteria(goal.acceptance_criteria);
  const constraints = parseStringArray(goal.constraints);
  const nonGoals = parseStringArray(goal.non_goals);
  const deliverables = parseDeliverables(goal.deliverables);
  const successDefinition = parseStringArray(goal.success_definition);

  return {
    id,
    taskId: id,
    title,
    objective,
    acceptanceCriteria,
    constraints,
    nonGoals,
    deliverables,
    successDefinition,
    artifactPath,
    createdAt: now,
    updatedAt: now
  };
}

type ParsedGoalDocument = {
  goal?: Record<string, unknown>;
};

function parseGoalDocument(source: string): ParsedGoalDocument {
  const goal: Record<string, unknown> = {};
  const lines = source.split(/\r?\n/);
  let index = 0;
  while (index < lines.length && !lines[index].trim()) {
    index += 1;
  }
  if (lines[index]?.trim() !== "goal:") {
    throw new Error("goal.yaml must start with goal:");
  }
  index += 1;

  while (index < lines.length) {
    const rawLine = lines[index];
    if (!rawLine.trim()) {
      index += 1;
      continue;
    }
    const keyMatch = rawLine.match(/^ {2}([a-zA-Z_]+):(?:\s*(.*))?$/);
    if (!keyMatch) {
      throw new Error(`Invalid goal.yaml line: ${rawLine.trim()}`);
    }
    const key = keyMatch[1];
    const value = keyMatch[2]?.trim() ?? "";
    if (value) {
      goal[key] = stripQuotes(value);
      index += 1;
      continue;
    }
    const block = readIndentedBlock(lines, index + 1);
    goal[key] = key === "acceptance_criteria"
      ? parseCriterionBlock(block.lines)
      : parseScalarListBlock(block.lines);
    index = block.nextIndex;
  }

  return { goal };
}

function readIndentedBlock(lines: string[], startIndex: number): { lines: string[]; nextIndex: number } {
  const block: string[] = [];
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (/^ {2}\S/.test(line)) {
      break;
    }
    block.push(line);
    index += 1;
  }
  return { lines: block, nextIndex: index };
}

function parseCriterionBlock(lines: string[]): Array<Record<string, string>> {
  const criteria: Array<Record<string, string>> = [];
  let current: Record<string, string> | null = null;
  for (const line of lines) {
    const itemMatch = line.match(/^ {4}- ([a-zA-Z_]+):\s*(.*)$/);
    if (itemMatch) {
      current = { [itemMatch[1]]: stripQuotes(itemMatch[2].trim()) };
      criteria.push(current);
      continue;
    }
    const propertyMatch = line.match(/^ {6}([a-zA-Z_]+):\s*(.*)$/);
    if (propertyMatch && current) {
      current[propertyMatch[1]] = stripQuotes(propertyMatch[2].trim());
      continue;
    }
    throw new Error(`Invalid acceptance_criteria line: ${line.trim()}`);
  }
  return criteria;
}

function parseScalarListBlock(lines: string[]): string[] {
  return lines.map((line) => {
    const match = line.match(/^ {4}-\s*(.*)$/);
    if (!match) {
      throw new Error(`Invalid list item: ${line.trim()}`);
    }
    return stripQuotes(match[1].trim());
  });
}

function parseAcceptanceCriteria(value: unknown): GoalCriterion[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("goal.acceptance_criteria must contain at least one criterion");
  }
  const ids = new Set<string>();
  return value.map((item) => {
    const raw = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const id = requireString(raw, "id");
    if (ids.has(id)) {
      throw new Error(`goal.acceptance_criteria contains duplicate id ${id}`);
    }
    ids.add(id);
    const verification = requireString(raw, "verification");
    if (!VALID_VERIFICATIONS.has(verification as GoalCriterion["verification"])) {
      throw new Error(`Invalid verification for acceptance criterion ${id}`);
    }
    return {
      id,
      description: requireString(raw, "description"),
      verification: verification as GoalCriterion["verification"]
    };
  });
}

function parseDeliverables(value: unknown): WorkflowArtifactType[] {
  const deliverables = parseStringArray(value);
  if (deliverables.length === 0) {
    throw new Error("goal.deliverables must contain at least one deliverable");
  }
  return deliverables.map((deliverable) => {
    if (!VALID_DELIVERABLES.has(deliverable as WorkflowArtifactType)) {
      throw new Error(`Invalid deliverable ${deliverable}`);
    }
    return deliverable as WorkflowArtifactType;
  });
}

function parseStringArray(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("Expected a list");
  }
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function requireString(container: Record<string, unknown>, key: string): string {
  const value = container[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`goal.${key} is required`);
  }
  return value.trim();
}

function stripQuotes(value: string): string {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
