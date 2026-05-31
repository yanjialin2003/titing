# Titing 2.0 Goal-Driven Agent Native SDLC

更新日期：2026-05-30

## 1. 文档目标

本文档定义 Titing 2.0 的目标研发流程设计。它不是当前实现的复述，而是把 Titing 从“AI 工程执行控制器”升级为“Goal-Driven Agent Native SDLC 控制平面”的目标方案。

Titing 2.0 的核心目标是：

> 以 `goal.yaml` 为唯一验收标准，以 Agent 为执行主体，以任务看板为协作入口，以 PR Review 为最终修复闭环。

本文档用于指导后续领域模型、状态机、插件边界、看板视图和实现计划的演进。

## 2. 核心定位

Titing 2.0 不追求让 Agent 一次性写对代码，而是让 Agent 围绕明确 Goal 持续交付，并在人工审核阶段形成可控的修复闭环。

完整主流程如下：

```mermaid
flowchart TD
  Requirement[需求] --> GenerateDesignAndGoal["AI 生成 design.md 和 goal.yaml"]
  GenerateDesignAndGoal --> DesignReview["人工审核 Design 和 Goal"]
  DesignReview -->|"changes requested"| GenerateDesignAndGoal
  DesignReview -->|"approved"| GoalExecution["Agent 持续执行 Goal"]
  GoalExecution --> GoalVerification["Goal Verifier 判断是否完成"]
  GoalVerification -->|"not satisfied"| GoalExecution
  GoalVerification -->|"satisfied"| CreatePullRequest["创建或更新 PR"]
  CreatePullRequest --> PRReview["人工审核 PR"]
  PRReview -->|"changes requested"| PRRevision["PR Revision Loop"]
  PRRevision --> VerifyRevision["验证原始 Goal 和 Revision Goal"]
  VerifyRevision --> CreatePullRequest
  PRReview -->|"approved"| ReleaseReview["发布审核"]
  ReleaseReview -->|"approved"| Done[完成]
```

## 3. 设计原则

### 3.1 Goal 是唯一验收标准

每个任务必须生成 `goal.yaml`。它回答“什么叫完成”，并作为 Agent 执行、Goal Verification、PR 描述和 Review 解释的统一依据。

如果 `goal.yaml` 没有通过人工审核，任务不能进入实现阶段。

### 3.2 Design 回答怎么做

每个任务必须生成 `design.md`。它回答“怎么实现”，至少包含需求理解、技术方案、影响范围、风险说明和回滚方案。

`design.md` 不是验收标准，不能替代 `goal.yaml`；它用于约束实现路径和帮助 reviewer 理解变更。

### 3.3 PR 回答最终做成了什么

每个任务最终生成 `pr.md`。它回答最终改了什么、Goal 完成情况如何、风险有哪些、需要人工重点看什么。

PR 描述应由 `goal_report.json`、`risk_report.md` 和实际 diff 共同生成，而不是只复述原始需求。

### 3.4 风险提示不等于流程阻断

Titing 2.0 区分两类机制：

- `Governance`：安全底线，例如敏感信息泄露、禁止命令、不可接受的权限绕过。它可以阻断执行。
- `Risk Engine`：交付风险提示，例如公共模块变更、diff 较大、回滚复杂。它记录、汇总、展示，并写入 PR，但默认不阻断自动流程。

最终是否接受风险，由 PR Reviewer 和发布负责人判断。

### 3.5 PR 后修复只走 PR Revision Loop

PR 提交后，如果 reviewer 要求修改，系统不回到需求阶段、不重新生成原始 Goal、不新开 PR、不重新走技术方案审核。

修复流程必须基于 reviewer feedback 生成局部 `revision_goal`，修改当前 PR，验证原始 `goal.yaml` 仍满足，并重新等待 PR Review。

## 4. 生命周期设计

Titing 2.0 采用双层生命周期，避免把研发流程阶段全部塞进当前 `TaskStatus`。

### 4.1 执行控制状态

`TaskStatus` 继续表示执行控制状态，服务于调度、资源占用、异常恢复和终态收敛。

当前状态集合可以继续保留：

- `created`
- `validated`
- `pending`
- `queued`
- `running`
- `evaluating`
- `repairing`
- `done`
- `failed`
- `needs_human`
- `blocked`
- `cancelled`

### 4.2 SDLC 阶段状态

新增 `WorkflowPhase` 表示研发流程阶段。推荐阶段如下：

- `RequirementUnderstanding`
- `TechnicalDesign`
- `GoalDefinition`
- `WaitingDesignApproval`
- `DesignRevision`
- `GoalExecution`
- `GoalVerification`
- `CreatePullRequest`
- `WaitingPRReview`
- `PRRevision`
- `GoalVerificationAfterRevision`
- `UpdatePullRequest`
- `WaitingReleaseApproval`
- `ReleaseDeferred`
- `Rejected`
- `Done`

`TaskStatus` 回答“系统现在能不能调度和执行”，`WorkflowPhase` 回答“任务处于研发流程的哪一步”。

### 4.3 状态关系

```mermaid
flowchart LR
  subgraph taskStatus [TaskStatus]
    Queued[queued]
    Running[running]
    Evaluating[evaluating]
    Repairing[repairing]
    NeedsHuman[needs_human]
    DoneStatus[done]
  end

  subgraph workflowPhase [WorkflowPhase]
    WaitingDesignApproval[WaitingDesignApproval]
    GoalExecution[GoalExecution]
    WaitingPRReview[WaitingPRReview]
    PRRevision[PRRevision]
    WaitingReleaseApproval[WaitingReleaseApproval]
    DonePhase[Done]
  end

  WaitingDesignApproval --> NeedsHuman
  GoalExecution --> Running
  GoalExecution --> Repairing
  WaitingPRReview --> NeedsHuman
  PRRevision --> Running
  WaitingReleaseApproval --> NeedsHuman
  DonePhase --> DoneStatus
```

## 5. 领域对象模型

Titing 2.0 的核心对象是 `Task`、`Design`、`Goal`、`GoalReport`、`RiskReport`、`PullRequest`、`PRRevision` 和 `ReleaseReview`。

### 5.1 Task

`Task` 仍是主聚合根，负责关联外部需求、目标仓库、执行器、执行状态和当前 SDLC 阶段。

建议新增或派生字段：

- `workflowPhase`
- `currentDesignId`
- `currentGoalId`
- `currentPullRequestId`
- `currentRevisionId`
- `releaseReviewId`

`Task` 不直接承载大块文档内容。文档内容以 `WorkflowArtifact` 或仓库内文件保存。

### 5.2 Design

`Design` 对应仓库内 `docs/titing/{taskId}/design.md` 或任务分支下的等价路径。

建议结构：

```yaml
design:
  task_id: task_001
  summary: 修复订单查询异常
  requirement_understanding:
    - 用户反馈订单查询偶发失败
  technical_approach:
    - 保持公共 API 不变
    - 在订单查询失败时补充兜底处理
  impact_scope:
    - src/order/query.ts
    - tests/order/query.test.ts
  risks:
    - level: medium
      description: 修改订单查询公共路径
  rollback_plan:
    - 回滚当前 PR
    - 恢复旧查询实现
```

### 5.3 Goal

`Goal` 对应 `goal.yaml`，是唯一验收标准。

推荐 schema：

```yaml
goal:
  schema_version: 1
  id: task_001
  title: 修复订单查询异常
  objective: 用户可以稳定查询订单
  acceptance_criteria:
    - id: ac_001
      description: 订单查询接口可以正常返回
      verification: unit_test
    - id: ac_002
      description: 返回字段保持向后兼容
      verification: contract_check
  constraints:
    - 不修改数据库结构
    - 不修改公共 API
    - 不引入新的第三方依赖
  non_goals:
    - 不重构订单模块
    - 不优化订单查询性能
  deliverables:
    - code
    - goal_report
    - risk_report
    - pr_description
  success_definition:
    - 所有 acceptance_criteria 满足
    - 所有 constraints 未违反
    - 所有 deliverables 已生成
```

`acceptance_criteria` 必须可验证。无法自动验证的标准应标注为 `manual_review`，并进入人工审核重点项。

### 5.4 GoalReport

`GoalReport` 对应 `goal_report.json`，由 `Goal Verifier` 生成。

推荐结构：

```json
{
  "schemaVersion": 1,
  "taskId": "task_001",
  "goalId": "task_001",
  "completion": 75,
  "passed": ["ac_001"],
  "failed": ["ac_002"],
  "constraintViolations": [],
  "deliverables": {
    "code": "present",
    "goal_report": "present",
    "risk_report": "present",
    "pr_description": "missing"
  },
  "gapAnalysis": {
    "reason": "新实现中缺少 legacyStatus 字段",
    "nextActions": ["恢复 legacyStatus 字段兼容", "更新 PR 说明"]
  }
}
```

### 5.5 RiskReport

`RiskReport` 对应 `risk_report.md`。它用于展示风险，不默认阻断流程。

风险等级建议为：

- `high`
- `medium`
- `low`

风险来源包括 diff 规模、敏感路径、公共 API 变更、权限逻辑、数据库结构、依赖变更、测试覆盖缺口和回滚复杂度。

### 5.6 PullRequest

`PullRequest` 是 PR/MR 平台记录，不应把 GitHub 或 GitLab 细节写入 core。

推荐字段：

- `id`
- `taskId`
- `provider`
- `url`
- `sourceBranch`
- `targetBranch`
- `status`
- `goalCompletion`
- `riskSummary`
- `lastSyncedAt`

`PullRequest` 通过 `code-review` 或 `platform` 插件创建、更新和同步评论。

### 5.7 PRRevision

`PRRevision` 表示一次基于 reviewer feedback 的局部修复。

推荐结构：

```yaml
pr_revision:
  id: pr_rev_001
  task_id: task_001
  source: pr_review_comment
  status: completed
  feedback:
    - 补充空订单场景
    - PR 描述增加回滚方案
  required_changes:
    - type: test
      instruction: 补充空订单场景
    - type: documentation
      instruction: PR 描述补充回滚方案
  constraints:
    - 不修改原始 goal.yaml
    - 不扩大任务范围
    - 不新开 PR
```

### 5.8 ReleaseReview

`ReleaseReview` 是发布前人工确认记录，来源于任务看板或外部发布系统。

它展示发布说明、回滚方案、风险报告、PR 状态和未关闭的人工重点审核项。

发布审核结果包括 `approved`、`deferred` 和 `rejected`。`deferred` 表示发布延期但 PR 保持有效，后续可重新进入 `WaitingReleaseApproval`；`rejected` 表示当前任务交付被拒绝，应进入 `Rejected` 阶段并等待人工决定是否重新开任务。

## 6. 产物规范

每个任务建议维护以下产物。默认路径必须带 `taskId` 或等价命名空间，避免同一目标仓库并发执行多个任务时互相覆盖：

```text
docs/titing/{taskId}/
├── design.md
├── goal.yaml
├── goal_report.json
├── risk_report.md
├── pr.md
└── revisions/
    ├── pr_revision_001.md
    └── revision_report_001.json
```

如果目标仓库已经使用按分支隔离的文档目录，可以映射到 `docs/{{gitBranch}}/` 或 `docs/{{gitBranch}}/{{taskId}}/`。Titing core 只要求产物类型和引用路径稳定，并且同一仓库内不同任务不能写入同一个 artifact path。

## 7. 核心工作流

### 7.1 生成 Design 和 Goal

输入是任务需求、仓库上下文、约束、已有文档和历史执行经验。

输出是：

- `design.md`
- `goal.yaml`

该阶段结束后进入 `WaitingDesignApproval`。人工审核对象是 Design 和 Goal，而不是代码 diff。

审核人可以：

- 通过
- 要求修改 Design
- 要求修改 Goal
- 拒绝任务

### 7.2 Goal Loop

Goal Loop 由 `GoalExecution` 和 `GoalVerification` 组成。

`GoalExecution` 负责调用 Agent 完成实现，`GoalVerification` 负责判断：

- `acceptance_criteria` 是否满足
- `constraints` 是否违反
- `non_goals` 是否被突破
- `deliverables` 是否生成

如果不满足，系统生成 gap analysis，并把缺口注入下一轮执行上下文。

### 7.3 创建 PR

当 `goal_report.json` 显示目标满足后，系统进入 `CreatePullRequest`。

该阶段生成：

- `pr.md`
- 最新 `risk_report.md`
- 最新 `goal_report.json`

然后通过 PR/MR 插件创建 PR 或更新已有 PR。

### 7.4 PR Review

PR Review 是人工审核阶段。看板展示：

- PR 地址
- Goal 完成度
- Risk Report
- Diff 摘要
- Design 摘要
- Revision 历史
- 人工重点审核项

审核结果为：

- 通过
- 要求修改
- 拒绝

### 7.5 PR Revision Loop

PR Revision Loop 必须遵守：

1. 只处理 reviewer feedback。
2. 不修改原始 `goal.yaml`。
3. 不扩大任务范围。
4. 不新开 PR，只更新当前 PR。
5. 修复后必须重新验证原始 Goal 和当前 `revision_goal`。
6. 修复后必须重新生成 `revision_report`、`goal_report`、`risk_report` 和 `pr.md`。

局部 `revision_goal` 示例：

```yaml
revision_goal:
  schema_version: 1
  id: pr_rev_001
  objective: 基于 reviewer feedback 修复当前 PR
  acceptance_criteria:
    - 已补充空订单场景处理
    - PR 描述已补充回滚方案
    - 公共方法签名保持不变
  constraints:
    - 不修改原始 goal.yaml
    - 不扩大任务范围
    - 不新开 PR
    - 只处理 reviewer feedback
  target_pr:
    url: https://git.example.com/project/pr/123
```

### 7.6 Release Review

PR 通过后进入发布审核。发布审核不重新判断实现细节，而是确认：

- PR 已通过
- 风险已被 reviewer 接受
- 回滚方案明确
- 发布说明完整
- 没有未处理的阻断项

## 8. 看板设计

Titing 2.0 控制台应从任务详情页升级为 SDLC 看板。

### 8.1 Design Review Card

展示：

- 原始需求
- `design.md`
- `goal.yaml`
- 风险提示
- 待确认项

操作：

- 通过 Design 和 Goal
- 要求修改 Design
- 要求修改 Goal
- 拒绝任务

### 8.2 Goal Execution Card

展示：

- 当前 `WorkflowPhase`
- Agent 执行状态
- `goal_report.json`
- gap analysis
- repair iteration
- 自动化检查结果

操作：

- 暂停
- 继续
- 转人工
- 取消

### 8.3 PR Review Card

展示：

- PR 地址
- Goal 完成度
- Risk Report
- Diff 摘要
- Reviewer feedback
- Revision 历史

操作：

- 同步 PR 评论
- 根据反馈进入 PR Revision
- 标记通过
- 标记拒绝

### 8.4 Release Review Card

展示：

- 发布说明
- 回滚方案
- 风险报告
- PR 状态
- 最终人工审核项

操作：

- 通过发布
- 延期发布
- 拒绝发布

## 9. 插件边界

Titing core 拥有领域状态、状态合法性、Goal 判定结果写入和审核闭环。插件只提供可替换能力。

Titing 2.0 不要求立即新增全新的 `PluginKind`。推荐先把 SDLC 能力映射到当前已有插件类型，待协议稳定后再拆分独立 kind：

- `workflow` 能力由当前 `execution` 插件内的 `WORKFLOW_PROMPTS.md` 解析模块承载，短期仍在 `apps/server/src/titing/plugins/workflow.ts` 和 `apps/server/src/titing/plugins/execution.ts` 中演进。
- `goal-verifier` 能力由 core 的 `GoalVerifier` 服务拥有最终判定权，`quality` 插件只提供 checks、evidence、riskLevel 和 acceptance evidence。
- `risk-engine` 能力短期复用 `quality` 与 `intelligence` 插件输出风险建议，由 core 生成最终 `RiskReport` 记录。
- `code-review` 能力映射到 `platform` 插件，负责创建 PR/MR、更新 PR 描述和同步 reviewer feedback。
- `notification` 能力继续映射到 `notification` 插件，负责通知人工审核请求、PR review 请求和发布审核请求。

核心约束保持不变：插件可以提供证据、建议、同步外部状态，但不能绕过 core 写入最终 `WorkflowPhase`、`GoalReport` 或任务终态。

能力输入输出约定：

- `quality` / `quality-check` 输出 `EvaluationReport.checks`、`acceptanceStatus`、`failureClass`、`evidence`，供 `GoalVerifier` 计算 `GoalReport`。
- `intelligence` 输出 `classifyRisk()`、`summarizeFailure()`、`suggestRepair()` 的建议结果，供 core 生成 `RiskReport` 和下一轮 repair context。
- `platform` 输出 PR/MR URL、review feedback、外部审核状态，不直接修改 `WorkflowPhase`。
- `notification` 接收 `HumanReview` 或 `NotificationMessage`，负责把 `design_goal_approval`、`pr_review_feedback`、`release_approval` 通知给外部系统或用户。

## 10. 与当前实现的对齐方式

当前实现已有的对象应优先复用：

- `RepairGoal` 继续服务单次执行失败后的自动修复；`GoalDefinition` 和 `GoalReport` 是新的 SDLC 对象，不替代 `RepairGoal`，而是在 `GoalVerification` 阶段把 `RepairGoal` 的 gap analysis 与 `goal.yaml` 的验收标准关联起来。
- `HumanReview` 可承接 Design/Goal approval、PR review feedback 和 Release review，不应新增平行人工审核表。后续实现应在 `packages/core/src/titing/human-intervention-service.ts` 和 server repository wiring 中把 `HumanReview` 接入主链路。
- `AgentLease` 可继续服务调度和执行槽位，不参与 SDLC 语义判断。
- `WORKFLOW_PROMPTS.md` 是目标业务仓库或 `knowledge/` 目录中的执行协议文件，不要求 Titing 仓库根目录本身存在该文件。当前 Titing 代码通过 `apps/server/src/titing/plugins/workflow.ts` 支持解析目标仓库中的 `WORKFLOW_PROMPTS.md`，后续需要增加 `requiresApproval`、产物路径、节点类型和退出条件。

推荐新增的核心模型：

- `WorkflowPhaseRecord`
- `WorkflowArtifact`
- `GoalDefinition`
- `GoalReport`
- `RiskReport`
- `PullRequestRecord`
- `PRRevisionRecord`
- `ReleaseReviewRecord`

## 11. 事件与审计

所有关键行为必须产出结构化事件：

事件 envelope 必须包含顶层 `taskId`、`traceId`、`schemaVersion`、`eventType`、`createdAt`。事件 `data` 必须包含 `schemaVersion`、当前 `workflowPhase`（如阶段尚未创建可为空）、以及 `correlation.eventId`、`correlation.traceId`、`correlation.taskId`。涉及产物、PR、revision、release review 的事件必须包含对应 id 或 path，便于从事件追溯到数据库记录和仓库文件。

| Event | Required data |
| --- | --- |
| `workflow.phase_changed` | `workflowPhase`, `previousWorkflowPhase`, `phaseStatus`, `reason` |
| `workflow.artifact_created` | `workflowPhase`, `workflowArtifactType`, `artifactId`, `artifactPath` |
| `workflow.artifact_updated` | `workflowPhase`, `workflowArtifactType`, `artifactId`, `artifactPath` |
| `review.requested` | `workflowPhase`, `requestType`, `artifactPaths`, `reason` |
| `review.approved` | `workflowPhase`, `reason` |
| `review.changes_requested` | `workflowPhase`, `reason` |
| `goal.verified` | `workflowPhase`, `goalId`, `goalReportId`, `completion`, `satisfied` |
| `goal.gap_detected` | `workflowPhase`, `goalId`, `goalReportId`, `completion`, `failed`, `constraintViolations`, `gapAnalysis` |
| `risk.reported` | `workflowPhase`, `riskReportId`, `artifactPath`, `summary` |
| `pr.created` | `workflowPhase`, `pullRequestId`, `pullRequestUrl`, `provider`, `goalCompletion`, `riskSummary` |
| `pr.updated` | `workflowPhase`, `pullRequestId`, `pullRequestUrl`, `provider`, `goalCompletion`, `riskSummary` |
| `pr.feedback_synced` | `workflowPhase`, `pullRequestId`, `pullRequestUrl`, `feedbackCount` |
| `revision.created` | `workflowPhase`, `revisionId`, `pullRequestId`, `artifactPath` |
| `revision.verified` | `workflowPhase`, `revisionId`, `pullRequestId`, `pullRequestUrl` |
| `release.review_requested` | `workflowPhase`, `pullRequestId`, `pullRequestUrl`, `reason` |
| `release.approved` | `workflowPhase`, `releaseReviewId`, `pullRequestId`, `decision`, `reason` |
| `release.deferred` | `workflowPhase`, `releaseReviewId`, `pullRequestId`, `decision`, `reason` |
| `release.rejected` | `workflowPhase`, `releaseReviewId`, `pullRequestId`, `decision`, `reason` |

## 12. 成功标准

Titing 2.0 目标设计完成后，系统应具备以下能力：

- 每个任务都有可审核的 `design.md` 和 `goal.yaml`。
- Agent 执行只围绕 `goal.yaml` 收敛。
- Goal Verifier 可以输出结构化 `goal_report.json`。
- Risk Engine 可以输出可展示、可写入 PR 的 `risk_report.md`。
- PR 创建后，reviewer feedback 会进入 PR Revision Loop。
- PR Revision 不修改原始 Goal、不扩大范围、不新开 PR。
- 发布审核基于 PR 状态、风险报告和回滚方案完成最终确认。

## 13. 非目标

第一阶段不解决以下问题：

- 组织级权限平台。
- 多租户隔离。
- 多 PR 串联发布编排。
- 跨仓库事务一致性。
- 自动合并到生产分支。
- 替代人工 PR Review。

这些能力可以在 Titing 2.0 稳定后作为后续平台能力演进。
