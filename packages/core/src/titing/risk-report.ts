import {
  QualityCheck,
  RiskLevel,
  RiskReport,
  RiskSuggestion
} from "@titing/plugin-api";

export type BuildRiskReportInput = {
  id: string;
  taskId: string;
  now: Date;
  artifactPath?: string;
  diff?: {
    filesChanged: number;
    insertions: number;
    deletions: number;
  };
  qualityRiskLevel?: RiskLevel;
  qualityChecks?: QualityCheck[];
  governanceFindings?: string[];
  riskSuggestions?: RiskSuggestion[];
  testGaps?: string[];
};

export type BuildRiskReportResult = {
  report: RiskReport;
  markdown: string;
};

type RiskEntry = {
  level: RiskLevel;
  text: string;
};

const LEVELS: RiskLevel[] = ["high", "medium", "low"];

export function buildRiskReport(input: BuildRiskReportInput): BuildRiskReportResult {
  const entries = collectEntries(input);
  const grouped = {
    high: sortedTexts(entries, "high"),
    medium: sortedTexts(entries, "medium"),
    low: sortedTexts(entries, "low")
  };
  const report: RiskReport = {
    id: input.id,
    taskId: input.taskId,
    high: grouped.high,
    medium: grouped.medium,
    low: grouped.low,
    artifactPath: input.artifactPath ?? `docs/titing/${input.taskId}/risk_report.md`,
    createdAt: input.now
  };
  return {
    report,
    markdown: renderMarkdown(report)
  };
}

function collectEntries(input: BuildRiskReportInput): RiskEntry[] {
  const entries: RiskEntry[] = [];
  if (input.diff && hasDiff(input.diff) && input.qualityRiskLevel && input.qualityRiskLevel !== "low") {
    entries.push({
      level: input.qualityRiskLevel,
      text: `diff: ${input.diff.filesChanged} files changed, ${input.diff.insertions} insertions, ${input.diff.deletions} deletions`
    });
  }
  if (input.qualityRiskLevel && input.qualityRiskLevel !== "low") {
    entries.push({
      level: input.qualityRiskLevel,
      text: `quality: evaluation risk is ${input.qualityRiskLevel}`
    });
  }
  for (const check of input.qualityChecks ?? []) {
    if (!check.passed) {
      entries.push({
        level: input.qualityRiskLevel === "high" ? "high" : "medium",
        text: `quality: ${check.name} failed - ${check.detail}`
      });
    }
  }
  for (const finding of input.governanceFindings ?? []) {
    entries.push({ level: "high", text: `governance: ${finding}` });
  }
  for (const suggestion of input.riskSuggestions ?? []) {
    entries.push({
      level: suggestion.level,
      text: `${suggestion.source}: ${suggestion.description}${formatPaths(suggestion.affectedPaths)}`
    });
  }
  for (const gap of input.testGaps ?? []) {
    entries.push({ level: "medium", text: `test_gap: ${gap}` });
  }
  return entries;
}

function sortedTexts(entries: RiskEntry[], level: RiskLevel): string[] {
  return [...new Set(entries.filter((entry) => entry.level === level).map((entry) => entry.text))].sort();
}

function renderMarkdown(report: RiskReport): string {
  return [
    `# Risk Report: ${report.taskId}`,
    "",
    ...LEVELS.flatMap((level) => [
      `## ${capitalize(level)}`,
      ...(report[level].length > 0 ? report[level].map((item) => `- ${item}`) : ["- None"]),
      ""
    ])
  ].join("\n").trimEnd();
}

function hasDiff(diff: { filesChanged: number; insertions: number; deletions: number }): boolean {
  return diff.filesChanged > 0 || diff.insertions > 0 || diff.deletions > 0;
}

function formatPaths(paths: string[]): string {
  return paths.length > 0 ? ` (${paths.join(", ")})` : "";
}

function capitalize(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}
