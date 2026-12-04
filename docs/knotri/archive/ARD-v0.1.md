# KNOTRI Agent Mesh — 架构与需求文档（ARD）

| 项目     | 内容                                                        |
| -------- | ----------------------------------------------------------- |
| 文档版本 | v0.1（V0.1 技术验证版定稿）                                 |
| 状态     | 已定稿，作为 V0.1 开发依据                                  |
| 上游文档 | `todo/knotribot.md`（PRD + Rakazo Adapter 协议规范）        |
| 代码基线 | Rakazo monorepo（Apache-2.0），新增 `@rakazo/knotri` 内核包 |
| 适用范围 | V0.1 技术验证；为 V0.5 独立产品版预留扩展点                 |

---

## 1. 目标与判定标准

### 1.1 本阶段要证明的事

V0.1 不追求功能齐全，只证明一件事：

> **一次真实的电脑自动化任务，在「义契约摘要 + 象子图」约束下派发给外部执行器，回来后能被内核确定性地判定为「合恰 / 可修复 / 失恰」，并且判定过程可复现、可审计。**

围绕这句结论，V0.1 必须交付四件可运行的东西：

1. 三元协议的数据契约（义契约、象图、物证据包）与运行时校验；
2. 一门 Worker 抽象接口，Rakazo 作为其中一个 provider 接入，内核不出现 Rakazo 字样；
3. 合恰运行时：预检 → 派发 → 证据归一 → 三重校验 → 结论 + 失恰报告 + 协商请求；
4. 覆盖上述行为的自动化测试，任何 provider 都必须通过同一套一致性用例。

### 1.2 完成定义（DoD）

| 编号 | 验收项                                           | 判定方式                                    |
| ---- | ------------------------------------------------ | ------------------------------------------- |
| A1   | 契约摘要结构中不含完整主义核敏感字段             | 序列化快照测试，断言字段白名单              |
| A2   | 能力不匹配时，不产生任何执行副作用               | 预检单测：worker 未被调用                   |
| A3   | 禁止项与请求动作冲突时返回 `forbidden_conflict`  | 单测 + 协商报文快照                         |
| A4   | 物/象/义 三重校验的判定矩阵逐格覆盖              | 表驱动单测，8 种组合全覆盖                  |
| A5   | 证据缺失、状态未完成、摘要不符均不得判合恰       | 失败用例，断言 `fail-closed`                |
| A6   | Rakazo 载荷翻译为纯函数，可离线断言              | 翻译器输入输出快照                          |
| A7   | 任意 `WorkerProvider` 通过同一套一致性套件       | `workerConformance()` 复用于 fake 与 rakazo |
| A8   | 端到端：一次派发 → 证据 → 合恰结论，全链路可重放 | 编排单测，固定伪时钟                        |

---

## 2. 范围

### 2.1 范围内（V0.1）

- 义核：个人主义核（全局规则）+ 任务级契约，合并生成「有效契约」；版本号与不可变快照。
- 象图：DAG 校验、子图抽取、计划偏离比对（结构化，不依赖模型）。
- 物层：`WorkerProvider` 接口 + 能力描述 + 注册表 + 派发/取消/事件轮询。
- 预检：能力匹配、禁止项冲突、审批策略可行性。
- 合恰运行时：三重校验、三态结论、失恰报告、协商请求。
- Rakazo provider：下行载荷翻译、上行证据归一、审批桥接、取消与超时。
- 分层记忆**接口**（物/象/义写入端口），V0.1 只提供内存实现。

### 2.2 范围外（明确不做）

- 不做 Web 前端、象图画布拖拽编辑器、审批中心 UI（V0.5）。
- 不做 Prisma 持久化与多租户（V0.1 全部内存端口，接口先行）。
- 不 fork Rakazo，不修改其内部任务模型；只通过其 HTTP API 与回调对接。
- 不实现 LLM 义校验的具体 prompt 工程，只定义 `IntentJudge` 端口与规则兜底实现。
- 不做多 Worker 接力、双向状态投影（V1.0）。

### 2.3 反目标（违反即视为设计错误）

- 在 `@rakazo/knotri` 里 import 任何 Rakazo 包，或出现 `rakazo` 字面量（provider 目录除外）。
- 把禁止项校验只交给沙箱内 Agent「自觉遵守」。
- 让证据包里的 `status: completed` 直接等价于「任务做对了」。
- 让义校验默认放行（不确定必须判为失恰，fail-closed）。

---

## 3. 架构总览

```
┌──────────────────────────── 用户层（V0.5）────────────────────────────┐
│  义核工作台        象图画布        合恰控制台 / 审批中心                 │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ 只经由 Kernel 门面调用
┌───────────────────────────────▼───────────────────────────────────────┐
│  @rakazo/knotri（KNOTRI Kernel，本阶段交付）                            │
│                                                                        │
│  covenant/   义：主义核 + 任务契约 + 有效契约合并 + 摘要                │
│  semblance/  象：图结构、拓扑校验、子图、偏离比对                       │
│  worker/     物：WorkerProvider 端口 + 能力模型 + 注册表                │
│  dispatch/   派发组装 + 预检 + 协商                                     │
│  evidence/   证据包结构 + 完整性校验                                   │
│  harmony/    三重校验 + 判定矩阵 + 结论 + 失恰报告                      │
│  memory/     分层记忆端口（物/象/义）+ 内存实现                         │
│  kernel.ts   编排：submit → plan → dispatch → ingest → verdict          │
└──────────────┬──────────────────────────────────────┬─────────────────┘
               │ WorkerProvider（唯一出站口）           │ IntentJudge（可插拔）
┌──────────────▼──────────────┐          ┌────────────▼─────────────────┐
│ packages/adapters/src/      │          │ 规则判定（默认）              │
│   providers/worker/rakazo/  │          │ 或外部模型判定（V0.5）        │
└──────────────┬──────────────┘          └──────────────────────────────┘
               │ HTTP / Webhook
┌──────────────▼────────────────────────────────────────────────────────┐
│  Rakazo 集群（沙箱、浏览器、终端、审批、日志）— 物层执行底座            │
└───────────────────────────────────────────────────────────────────────┘
```

### 3.1 依赖规则（由代码结构强制）

| 规则      | 说明                                                                          |
| --------- | ----------------------------------------------------------------------------- |
| R1 单向   | `adapters` → `knotri`；`knotri` 永不 import `adapters` / `core` / `db`。      |
| R2 零厂商 | 内核源码中不出现任何 provider 名称；能力以描述符声明。                        |
| R3 端口化 | 外部副作用只能经 `WorkerProvider`、`IntentJudge`、`MemorySink` 三个端口发生。 |
| R4 可重放 | 所有时间、随机、ID 生成从 `KernelClock` 注入，测试可固定。                    |

`@rakazo/knotri` 仅依赖 `zod`（schema 校验）。这是刻意的：内核要能被单独复制、单独发布、单独测试。

---

## 4. 领域模型

### 4.1 三源与代码实体

| 源  | 概念                 | 代码实体                                  | 生命周期                       |
| --- | -------------------- | ----------------------------------------- | ------------------------------ |
| 义  | 个人主义核           | `PersonalCovenant`                        | 长期，版本化，人工确认后才升版 |
| 义  | 任务级契约           | `TaskCovenant`                            | 单任务                         |
| 义  | 有效契约（合并结果） | `EffectiveCovenant`                       | 派发时冻结快照                 |
| 义  | 契约摘要（出内核）   | `CovenantSnippet`                         | 随派发消息，任务结束即清理     |
| 象  | 象图 / 象子图        | `SemblanceGraph` / `SemblanceSubgraph`    | 计划阶段生成，可修复           |
| 物  | Worker 句柄          | `WorkerDescriptor`                        | 注册时上报                     |
| 物  | 派发消息             | `CovenantTaskDispatch`                    | 单次派发                       |
| 物  | 观测证据包           | `EvidenceBundle`                          | 执行结束回传，不可变           |
| 合  | 合恰结论             | `HarmonyVerdict`                          | 每次校验一条，可追加修复记录   |
| 合  | 失恰报告 / 协商      | `DissonanceReport` / `NegotiationRequest` | 失恰时生成                     |

### 4.2 任务状态机

```
drafted ──plan──▶ planned ──preflight ok──▶ dispatched ──▶ executing
   │                  │                          │            │
   │                  └──preflight fail──▶ blocked           │
   │                                          │            ├─▶ awaiting_human ──▶ executing
   └──discard                                 │            │
                                              ▼            ▼
                                          cancelled     verifying
                                                            │
                        ┌───────────────────────────────────┼──────────────────┐
                        ▼                                   ▼                  ▼
                   harmonized                          repaired            dissonant
                        │                                   │                  │
                        ▼                                   └─▶ dispatched     ▼
                   settled                                              needs_human / aborted
```

状态迁移全部是纯函数（`transition(state, event)`），非法迁移抛 `IllegalTransitionError`，不允许静默忽略。

### 4.3 判定矩阵（核心，必须逐格覆盖）

设 `物 = W`、`象 = S`、`义 = Y`，取值 `ok / drift / fail`：

| 物   | 象    | 义    | 结论         | 处理                                      |
| ---- | ----- | ----- | ------------ | ----------------------------------------- |
| ok   | ok    | ok    | `harmonized` | 沉淀记忆，任务结束                        |
| ok   | ok    | drift | `dissonant`  | 失恰报告，人工校准（义不可自动修）        |
| ok   | ok    | fail  | `dissonant`  | 强制暂停，风险标记 `covenant_violation`   |
| ok   | drift | ok    | `repaired`   | 自动修补象图，续跑剩余步骤                |
| ok   | drift | drift | `dissonant`  | 双重偏离，不自动修                        |
| ok   | fail  | *     | `dissonant`  | 流程越界（越权动作 / 顺序破坏），强制暂停 |
| fail | *     | *     | `dissonant`  | 证据不可信，`malformed_evidence`，可重派  |
| 缺失 | *     | *     | `dissonant`  | fail-closed                               |

判定原则：**只要有一维 `fail` 或证据缺失，结论必为 `dissonant`；`repaired` 只在「物 ok、义 ok、象仅轻微漂移」时出现。**

---

## 5. 关键契约

所有契约在 `packages/knotri/src/*/schema.ts` 用 zod 定义，类型由 `z.infer` 派生，禁止手写重复类型。

### 5.1 有效契约与摘要

```ts
type EffectiveCovenant = {
  covenantId: string;
  version: number; // 主义核版本，摘要必须携带
  objective: string;
  successCriteria: SuccessCriterion[]; // 可判定：text_present / count_at_least / artifact_kind / manual
  forbidden: ForbiddenRule[]; // 带 id，命中即 fail
  approvalPolicy: { autoApprove: boolean; riskTriggers: string[]; riskClass: RiskClass };
  valuePriority: string[]; // 冲突时的取舍顺序，供义校验解释
  redactedFromSnippet: string[]; // 明确不出内核的字段名（审计用）
};
```

规则：

- **S1** 摘要只含 `covenant_id / version / objective / success_criteria / forbidden / approval_policy / priority`，且 `forbidden` 只下发**行为标签**（如 `submit_payment`），不下发规则原文与内部备注。
- **S2** 合并顺序：个人主义核 → 任务契约。任务契约只能**收紧**，不能放宽个人红线（`forbidden` 取并集，`autoApprove` 取与）。
- **S3** 有效契约冻结后不可变，任何修改生成新 `version`。
- **S4** 摘要带 `digest`（对规范化 JSON 的稳定哈希），证据回来时校验摘要一致，防止中途换契约。

### 5.2 象图

```ts
type SemblanceStep = {
  id: string;
  intent: string; // 这一步要达成什么（不是怎么点）
  action: StepAction; // navigate | extract | click | type | run | upload | download | capture | custom
  target?: string; // url / selector / path，可空
  requires: string[]; // 依赖的前置 step id（DAG 边）
  risk: RiskClass;
  optional: boolean; // 允许被跳过而不算 drift
};
type SemblanceGraph = { rootGoal: string; steps: SemblanceStep[]; rollbackPoint: string };
```

规则：

- **S5** 图必须是 DAG，拓扑无环、无悬空依赖，`rollbackPoint` 必须存在。
- **S6** 子图按 `requires` 闭包抽取，抽出的子图必须自身闭合。
- **S7** `forbidden` 命中任何步骤的 `action/target` 时，计划阶段即拒绝（`planning_rejected`），不进入派发。

### 5.3 证据包

```ts
type EvidenceBundle = {
  traceId: string;
  dispatchId: string;
  sourceHandle: string;
  status: "completed" | "failed" | "awaiting_human" | "cancelled" | "violation_detected";
  startedAt: string;
  finishedAt: string;
  artifact: {
    text?: string;
    screenshots: { ref: string; mime: string; digest?: string }[];
    files: { ref: string; mime: string; digest?: string }[];
    actionLog: ActionRecord[];
  };
  riskFlags: string[];
  covenantDigest: string; // 回显摘要，内核比对
  raw?: unknown; // provider 原始响应，仅审计，不参与判定
};
type ActionRecord = { at: string; kind: string; stepId?: string; target?: string; detail?: string };
```

规则：

- **S8** `status !== "completed"` 时一律不得判合恰。
- **S9** `covenantDigest` 与派发时不一致 → 物校验 fail（`evidence_from_other_covenant`）。
- **S10** `raw` 永不参与判定，只写审计；证据包入库后不可变（内容寻址 `digest`）。

### 5.4 协商与审批

```ts
type NegotiationRequest = {
  traceId: string;
  kind: "negotiate";
  reason:
    | "capability_mismatch"
    | "forbidden_conflict"
    | "risk_escalation"
    | "no_healthy_worker"
    | "malformed_evidence";
  detail: string;
  suggest: ("switch_worker" | "drop_step" | "raise_approval" | "revise_covenant" | "retry")[];
};
type ApprovalDecision = {
  traceId: string;
  decision: "allow" | "deny" | "revise_covenant";
  comment?: string;
  patchCovenant?: unknown;
};
```

### 5.5 合恰结论

```ts
type HarmonyVerdict = {
  traceId: string;
  verdict: "harmonized" | "repaired" | "dissonant";
  object: CheckResult; // 物
  semblance: CheckResult;
  covenant: CheckResult;
  repairs: PlanRepair[]; // repaired 时的补丁
  dissonance?: DissonanceReport;
  decidedAt: string;
};
type CheckResult = { ok: boolean; severity: "none" | "drift" | "fail"; reasons: string[] };
```

---

## 6. 运行时流程

```
submit(intent, taskCovenant)
  ├─ merge(个人主义核, 任务契约) → 有效契约（冻结）+ digest
  ├─ plan(有效契约) → 象图（DAG 校验；禁止项冲突 → planning_rejected）
  └─ 状态 planned

dispatch(taskId, capabilityNeeds)
  ├─ 选 worker（能力覆盖 + 健康 + 风险等级允许）
  ├─ preflight：能力 / 禁止项 / 审批策略
  │    └─ 不通过 → NegotiationRequest，状态 blocked，零副作用
  └─ provider.dispatch(CovenantTaskDispatch) → TaskRef，状态 dispatched

ingest(EvidenceBundle)
  ├─ 物校验：结构、状态、摘要、产物完整性
  ├─ 象校验：已执行步骤 ⊆ 计划、顺序、越权动作、可选步骤豁免
  ├─ 义校验：成功标准（结构化判定）+ 禁止项（动作日志扫描）+ 审批合规
  └─ judge(矩阵) → HarmonyVerdict
       ├─ harmonized → memory.settle(三层)
       ├─ repaired   → 打补丁，回 dispatch 续跑
       └─ dissonant  → DissonanceReport + 阻塞/告警
```

### 6.1 成本控制

| 手段     | 实现                                                                                      |
| -------- | ----------------------------------------------------------------------------------------- |
| 摘要下行 | 只发 `CovenantSnippet`，完整契约不出内核（S1）                                            |
| 分级校验 | 物、象校验 100% 结构化（零模型调用）；义校验先规则，规则不确定才调 `IntentJudge`          |
| 缓存     | 同一 `artifact.digest` + 同一 `covenant.digest` 的义判定结果可缓存（V0.1 提供键生成函数） |
| 短路     | 物校验 fail 直接返回，不进入象/义判定                                                     |

### 6.2 超时与取消

- 派发时写入 `ttlMs`；内核侧 `deadline` 由 `KernelClock` 计算，provider 侧同步 TTL。
- 取消：`provider.cancel(taskRef)` → 状态 `cancelled`，仍要求 provider 回传取消证据。
- 超时后 provider 必须先销毁沙箱，再回传 `failed`（`timeout` 风险标记）。

---

## 7. Rakazo 适配器规范（V0.1 落地）

位置：`packages/adapters/src/providers/worker/rakazo/`。内核不知道 Rakazo 存在。

### 7.1 字段映射

| KNOTRI                               | Rakazo 侧                             | 说明                         |
| ------------------------------------ | ------------------------------------- | ---------------------------- |
| `covenant_snippet.objective`         | bot 系统提示的「目标」段              | 只作为执行边界               |
| `covenant_snippet.success_criteria`  | 提示的「完成标准」段                  | 让执行器知道何为完成         |
| `covenant_snippet.forbidden[].label` | 提示的「禁止」段 + 安全过滤（若支持） | 不支持时后置到内核判定       |
| `semblance_subgraph.steps[].intent`  | 任务计划条目                          | 有自带规划能力时只给高层目标 |
| `semblance_subgraph.rollbackPoint`   | 回滚提示                              | 不承诺 Rakazo 一定执行       |
| `target_handle`                      | 沙箱 / Bot 选择                       | 默认一次性沙箱               |
| `output_spec.expect_evidence`        | 回传要求                              | 少一样即物校验 fail          |
| `callback.on_complete`               | webhook                               | 完成 / 失败 / 取消           |
| `callback.on_approval`               | 审批 webhook                          | 转发到内核审批端口           |

### 7.2 能力映射

`rakazo_worker_pool` 声明：`web_browse / desktop_automation / terminal_run / file_read_write / human_approval`，`risk_class: medium`。
能力缺失或风险等级不足 → 预检 `capability_mismatch`，**不进入沙箱**。

### 7.3 上行归一

| Rakazo 字段     | EvidenceBundle         | 备注                                                 |
| --------------- | ---------------------- | ---------------------------------------------------- |
| `status`        | `status`               | 未知状态映射 `failed`，不放行                        |
| `logs[]`        | `artifact.actionLog`   | 缺 `step_id` 的动作保留，象校验按 `kind/target` 归因 |
| `screenshots[]` | `artifact.screenshots` | 带 `digest` 者校验一致性                             |
| `files[]`       | `artifact.files`       | 同上                                                 |
| `output_text`   | `artifact.text`        | —                                                    |
| `guard_flags[]` | `riskFlags`            | 只告警，最终判定在内核                               |
| 原始 JSON       | `raw`                  | 仅审计                                               |

### 7.4 审批桥

```
Rakazo 审批事件 → provider.onApproval → 内核审批端口
  ├─ 权限审批（网页/设备操作）  → allow / deny
  └─ 义失恰审批（可能违背契约）→ allow / deny / revise_covenant（生成契约补丁）
→ provider.resolveApproval(decision) → Rakazo 继续或终止
```

`revise_covenant` 必须生成本地新版本契约，禁止热点修改正在执行的快照（S3）。

---

## 8. 安全与信任边界

1. **不信任执行器的自我合规声明**：`violation_detected` 只作为风险信号，最终由内核义校验裁决。
2. **证据不可信输入**：截图、网页文本、文件一律视为不可信内容，`riskFlags` 至少标记 `untrusted_content`；不得据此自动放宽契约。
3. **契约原文不离内核**：`CovenantSnippet` 白名单序列化，测试断言无内部备注、无原文规则。
4. **沙箱逃逸不在内核职责内**：容器隔离由 provider 保证，内核只做义层风险判定，不宣称替代隔离。
5. **敏感规则审计**：`redactedFromSnippet` 记录被剥离字段，便于合规审计。
6. **不可篡改审计链**：每次状态迁移写入 `{taskId, at, from, to, eventDigest, prevDigest}`，链式哈希。

---

## 9. 数据与持久化（V0.1 → V0.5）

V0.1 全部走端口 + 内存实现，但接口按最终表结构设计，V0.5 直接替换实现：

| 表                  | 关键列                                                             | 说明               |
| ------------------- | ------------------------------------------------------------------ | ------------------ |
| `covenant_versions` | id, scope(user/task/org), version, body(jsonb), digest, created_at | 主义核与契约模板   |
| `tasks`             | id, trace_id, covenant_digest, state, created_at                   | 任务主表           |
| `semblance_graphs`  | task_id, revision, body(jsonb), digest                             | 象图可修复，多版本 |
| `dispatches`        | id, task_id, worker_id, subgraph(jsonb), ttl_ms, state             | 派发记录           |
| `evidence_bundles`  | id, dispatch_id, digest, body(jsonb), received_at                  | 不可变，内容寻址   |
| `verdicts`          | id, task_id, verdict, object/semblance/covenant(jsonb), decided_at | 校验结论           |
| `approvals`         | id, task_id, kind(permission/ covenant), decision, comment         | 双层审批           |
| `audit_chain`       | task_id, seq, prev_digest, digest, payload                         | 链式审计           |

`body` 一律通过 `readJsonColumn` 读取（项目既有约定），禁止直接 cast。

---

## 10. 可观测性

| 指标                                                          | 用途                                 |
| ------------------------------------------------------------- | ------------------------------------ |
| `preflight_rejected_total{reason}`                            | 预检拦截率，验证「零副作用」是否生效 |
| `verdict_total{verdict}`                                      | 合恰率，产品核心指标                 |
| `dissonance_total{dimension}`                                 | 物/象/义 哪一维最常失恰              |
| `repair_total`                                                | 自动修复成功率                       |
| `worker_dispatch_latency_ms` / `worker_failure_total{worker}` | Worker 稳定性评分                    |
| `judge_calls_total`                                           | 义校验模型调用成本                   |

日志字段：`traceId / taskId / dispatchId / workerId / verdict / reasonCodes`。禁止打印契约原文与证据正文。

---

## 11. 测试策略

| 层级         | 内容                                                            | 工具                        |
| ------------ | --------------------------------------------------------------- | --------------------------- |
| 1 单元       | 契约合并与收紧、摘要白名单、DAG 校验、能力匹配、判定矩阵        | vitest，表驱动              |
| 2 契约一致性 | `workerConformance(provider)`：注册、派发、取消、证据归一、审批 | vitest，fake 与 rakazo 共用 |
| 3 属性测试   | 合并满足「只收紧不放宽」；DAG 子图闭包；矩阵单调性              | fast-check                  |
| 4 编排       | 端到端：plan → preflight → dispatch → evidence → verdict        | 伪时钟 + 内存端口           |
| 5 回放       | 固定证据包 → 固定结论（防判定回归）                             | fixture 快照                |

测试红线：

- 任何判定分支都必须有「反向用例」（不该合恰的必须不合恰）。
- 禁止 mock 掉被测量的逻辑本身（例如不许 stub 判定矩阵再测矩阵）。
- 时间、ID、随机数从端口注入，测试不依赖真实时钟。

---

## 12. 里程碑与验收

| 阶段 | 内容                                 | 状态      |
| ---- | ------------------------------------ | --------- |
| M1   | 契约与象图 schema + 合并/校验 + 单测 | ✅ 已交付 |
| M2   | Worker 端口 + 注册表 + 预检 + 协商   | ✅ 已交付 |
| M3   | 证据归一 + 三重校验 + 判定矩阵       | ✅ 已交付 |
| M4   | 编排内核 + 内存记忆 + 端到端测试     | ✅ 已交付 |
| M5   | Rakazo provider 翻译器 + 一致性套件  | ✅ 已交付 |
| M6   | Prisma 持久化、API 路由、审批中心    | 下一阶段  |
| M7   | 象图画布、契约模板库、多义协商       | 下一阶段  |

M1–M5 的代码全部位于 `@rakazo/knotri` 与 Rakazo provider 目录，互不越界。

---

## 15. 实现索引（V0.1）

### 15.1 模块与文件

| 模块     | 文件                                                    | 职责                                                    |
| -------- | ------------------------------------------------------- | ------------------------------------------------------- |
| 基元     | `packages/knotri/src/primitives.ts`                     | 风险等级、规范化 JSON、摘要                             |
| 义       | `covenant/schema.ts`                                    | 主义核 / 任务契约 / 有效契约 / 摘要白名单 / 合并收紧    |
| 象       | `semblance/schema.ts`、`graph.ts`、`repair.ts`          | DAG 校验、子图闭包、能力推导、禁止项预检、计划补丁      |
| 物       | `worker/descriptor.ts`、`provider.ts`                   | 能力描述符、Provider 端口、确定性注册表                 |
| 派发     | `dispatch/message.ts`、`preflight.ts`、`negotiation.ts` | 派发消息与线上格式、预检、协商、审批决定                |
| 证据     | `evidence/schema.ts`                                    | 证据包、产物引用、期望证据                              |
| 合       | `harmony/result.ts`、`checks.ts`、`verdict.ts`          | 三重校验、判定矩阵、失恰报告                            |
| 生命周期 | `task/state.ts`                                         | 全量状态迁移表（非法迁移抛错）                          |
| 记忆     | `memory/sink.ts`                                        | 三层记忆端口 + 内存实现                                 |
| 编排     | `kernel.ts`                                             | submit / dispatch / ingest / cancel / approval / 审计链 |
| 一致性   | `worker/conformance.ts`                                 | 任何 provider 必须通过的用例集                          |
| Rakazo   | `packages/adapters/src/providers/worker/rakazo/`        | 载荷翻译、状态映射、证据归一、HTTP Provider             |
| 边界检查 | `scripts/checks/knotri-boundaries.test.mjs`             | 内核不得依赖仓库、不得出现厂商名、依赖只允许 zod        |

### 15.2 使用示例

```ts
const kernel = createKernel({ workers, judge, memory, ttlMs: 30 * 60_000 });
const task = kernel.submit({ personal, task: taskContract, graph });

const dispatched = await kernel.dispatch(task.taskId);
if (dispatched.kind === "blocked") {
  // 零副作用：没有沙箱启动，只需要处理协商
  report(dispatched.negotiation);
} else {
  // 执行器事件（进度 / 等待审批 / 失败 / 取消）由内核消费，完成由 ingest 触发校验
  const events = await kernel.poll(task.taskId);
  const verdict = await kernel.ingest(evidence);
  // harmonized | repaired | dissonant
}
```

### 15.3 运行测试

```bash
pnpm exec vitest run packages/knotri/src
pnpm exec vitest run packages/adapters/src/providers/worker
pnpm --filter @rakazo/knotri check
node --test scripts/checks/knotri-boundaries.test.mjs
```

测试覆盖：契约收紧与摘要白名单（9）、象图与补丁（19）、注册表与一致性（11）、预检与协商（7）、三重校验（22）、判定矩阵 27 格（8）、内核生命周期与事件（14）、包入口（1）、Rakazo 翻译与 Provider（26）。

---

## 13. 风险与缓解

| 风险                            | 影响           | 缓解                                                                 |
| ------------------------------- | -------------- | -------------------------------------------------------------------- |
| 义校验成本高                    | 毛利被吃掉     | 摘要下行、结构化优先、判定缓存、按风险等级选择是否调模型             |
| 象校验过严导致误判              | 大量假失恰     | `optional` 步骤豁免、漂移分级（benign vs violating）、修复优先于告警 |
| provider 接口被 Rakazo 细节污染 | 无法替换执行层 | 能力描述符 + 一致性套件；内核零厂商字面量                            |
| 证据不完整                      | 结论不可信     | fail-closed + `expect_evidence` 强校验                               |
| Apache-2.0 义务遗漏             | 合规风险       | 保留 NOTICE、README 声明；不宣称沙箱原创；fork 部分同样开源          |

---

## 14. 与上游文档的差异说明

| 上游                             | 本 ARD 的处理                                      | 原因                             |
| -------------------------------- | -------------------------------------------------- | -------------------------------- |
| 协议示例用下划线字段             | 代码内用 camelCase，线上载荷按 `snake_case` 序列化 | 与 TS 生态一致，序列化层单点转换 |
| 「轻微失恰自动修正象图静默迭代」 | 定义 `PlanRepair` 白名单补丁，禁止任意改写         | 静默自改计划会掩盖义偏离         |
| 「支持 10+ 沙箱并行」            | V0.1 只做单任务闭环，并行由 V0.5 调度器承接        | 先保证判定正确性                 |
| 「义核可自动微调」               | 一律需人工确认后升版                               | 与 S3 一致，避免自我放宽红线     |
