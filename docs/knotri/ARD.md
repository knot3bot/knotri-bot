# KNOTRI Agent Mesh — 架构与需求文档（ARD）

| 项目     | 内容                                                        |
| -------- | ----------------------------------------------------------- |
| 文档版本 | v1.0（产品级定稿，替代 v0.1）                               |
| 状态     | 定稿，作为 V0.1 → V1.0 的开发依据                           |
| 上游文档 | `todo/knotribot.md`（PRD + Rakazo Adapter 协议规范）        |
| 代码基线 | Rakazo monorepo（Apache-2.0），内核 `@rakazo/knotri` 已落地 |
| 历史版本 | `docs/knotri/archive/ARD-v0.1.md`                           |
| 适用范围 | 产品立项、工程设计、测试验收、融资与商业化说明              |

---

## 0. 阅读方式

本 ARD 不是 PRD 的复述，而是把 PRD 的设想翻译成**可施工、可验收、可竞争**的工程决策。每一节遵守同一条规则：

> **能落到仓库里具体符号的，写清符号；落不到的，明确标为「设计」或「不做」。**

建议阅读顺序：

| 读者        | 先读          | 再读     |
| ----------- | ------------- | -------- |
| 产品 / 商业 | 1、3、4、15   | 11、17   |
| 工程        | 5、6、7、8、9 | 10、14   |
| 安全 / 合规 | 8.5、8.10、12 | 13、14.2 |

---

## 1. 一页结论

### 1.1 产品是什么

**KNOTRI Agent Mesh 是为 Agent 的工作出具「可验证交付凭证」的运行时。**

它不替代执行 Agent，而是在执行器之上加一层**意图契约 + 象图计划 + 三重校验 + 证据凭证**，回答一个所有 Agent 产品都回避的问题：

> 这件事**做完了**，但怎么证明它**做对了、做全了、没越界**？

三句话定义：

1. **执行层可替换**：Rakazo 是默认执行底座，也可以换 T3、MCP 工具池、自研沙箱；
2. **意图层不可变**：任务开始时冻结一份契约快照，执行器只能收紧、不能放宽；
3. **结论层可离线验证**：每次任务输出一份签名的 `Harmony Receipt`，客户、审计、另一个 Agent 都能独立校验。

### 1.2 不是什么

- 不是「又一个会点鼠标的 Agent」：执行能力由 Rakazo 提供，KNOTRI 不与其竞争。
- 不是「提示词加固」：契约与判定在执行器之外，Agent 改不了自己的判卷标准。
- 不是「日志平台」：日志是原料，KNOTRI 交付的是**结论 + 证据 + 凭证**。
- 不是「全自动无人值守」：高风险动作仍然要人批，KNOTRI 让人的批注成为证据的一部分。

### 1.3 竞争定位一句话

> **别人管一步，KNOTRI 管一程，并交付一份可离线验证的凭证。**

- 单步治理（Claude 的显式授权、Copilot 的 DLP、ACS 的 `pre_tool_call`）解决「这一下能不能做」；
- KNOTRI 解决「这四十步走完，还是不是用户最初要的那件事」。

### 1.4 版本边界

| 版本 | 交付什么                                        | 不交付什么        | 判定标准                             |
| ---- | ----------------------------------------------- | ----------------- | ------------------------------------ |
| V0.1 | 内核 + Rakazo HTTP 适配器 + 117 个测试          | 数据库、API、界面 | 判定可复现、可审计（已达成）         |
| V0.5 | 进程内桥接、凭证、审批中心、象图 UI、单机私有化 | 多租户、模板市场  | 一条真实任务从意图到凭证全链路       |
| V1.0 | Worker 路由、契约交接、团队策略包、基准测试     | 自研沙箱          | 团队可用、可对外证明、可被第三方验证 |

### 1.5 当前代码现状（截至本文档）

| 能力                                                                          | 状态                   | 位置                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约合并 / 摘要白名单                                                         | ✅ 已实现              | `packages/knotri/src/covenant/`                                                                                                                                                                                                                                                           |
| 象图 DAG / 子图 / 补丁                                                        | ✅ 已实现              | `packages/knotri/src/semblance/`                                                                                                                                                                                                                                                          |
| Worker 端口 / 注册表 / 一致性套件                                             | ✅ 已实现              | `packages/knotri/src/worker/`                                                                                                                                                                                                                                                             |
| 预检 / 协商 / 派发消息                                                        | ✅ 已实现              | `packages/knotri/src/dispatch/`                                                                                                                                                                                                                                                           |
| 三重校验 / 判定矩阵                                                           | ✅ 已实现              | `packages/knotri/src/harmony/`                                                                                                                                                                                                                                                            |
| 编排内核 / 审计链                                                             | ✅ 已实现              | `packages/knotri/src/kernel.ts`                                                                                                                                                                                                                                                           |
| Rakazo HTTP Provider                                                          | ✅ 已实现              | `packages/adapters/src/providers/worker/rakazo/`                                                                                                                                                                                                                                          |
| 18 张 `knotri_*` 表 + 迁移                                                    | ✅ 已实现（M1–M6）     | `packages/db/prisma/migrations/2027*/knotri_*`：`knotri_tables`、`knotri_handoffs`、`knotri_worker_clearances`、`knotri_reputation_cards`、`knotri_worker_holds`、`knotri_reputation_card_revocation`、`knotri_reputation_attestations`、`knotri_org_policy`、`knotri_peer_notifications` |
| 持久化仓储（Space 作用域）                                                    | ✅ 已实现（M1）        | `packages/db/src/knotri/store.ts`                                                                                                                                                                                                                                                         |
| 进程内派发 + 证据采集                                                         | ✅ 已实现（M1）        | `packages/adapters/src/knotri/`                                                                                                                                                                                                                                                           |
| `knotri.*` RPC + 服务层                                                       | ✅ 已实现（M1）        | `packages/contracts/src/knotri/`、`apps/api/src/knotri/`                                                                                                                                                                                                                                  |
| 契约门禁（硬拒绝 / 软门禁）                                                   | ✅ 已实现（M2）        | `packages/knotri/src/covenant/gate.ts`、`packages/adapters/src/knotri/covenant-gate.ts`                                                                                                                                                                                                   |
| 凭证签名 / 离线校验                                                           | ✅ 已实现（M3）        | `packages/knotri/src/receipt/sign.ts`、`receipt/merkle.ts`、`receipt/document.ts`、`packages/knotri/src/cli/verify-receipt.ts`                                                                                                                                                            |
| 父凭证并入子凭证根（H3）                                                      | ✅ 已实现（M5）        | `receipt/merkle.ts`、`db/knotri/receipt-tree.ts`、`apps/api/src/knotri/receipts.ts`                                                                                                                                                                                                       |
| Planner 端口 / 计划规范化                                                     | ✅ 已实现（M4 内核侧） | `packages/knotri/src/planning/planner.ts`                                                                                                                                                                                                                                                 |
| 重启后续跑（内核从表重建）                                                    | ✅ 已实现              | `KnotriKernel.restore`、`getTaskRestorePoint`、`WorkerProvider.resume`                                                                                                                                                                                                                    |
| 自动收尾（轮询 → 证据 → 判定 → 凭证）                                         | ✅ 已实现              | `apps/api/src/knotri/service.ts`（`supervise` / `collectTask`）                                                                                                                                                                                                                           |
| 重启恢复扫描（跨 Space，5 分钟一轮）                                          | ✅ 已实现              | `apps/api/src/knotri/recovery.ts`、`recovery-sweep.ts`、`listResumableTasks`                                                                                                                                                                                                              |
| 重试（失败 / 不一致后重跑同一计划）                                           | ✅ 已实现              | `KnotriKernel.retry`、`tasks.retry`                                                                                                                                                                                                                                                       |
| 界面（徽章 / 任务详情 / 审批中心 / 义核工作台）                               | ✅ 已实现（M4）        | `apps/web/src/components/knotri/`、`apps/web/src/pages/knotri/`                                                                                                                                                                                                                           |
| 计划改图（派发前增删步骤、改图后续跑）                                        | ✅ 已实现（M4）        | `KnotriKernel.revise`、`tasks.revisePlan`、`plan-card.tsx`                                                                                                                                                                                                                                |
| 象图画布（拖拽式 DAG，连线与回滚点可视化）                                    | ✅ 已实现（M4）        | `plan-canvas.tsx`、`plan-layout.ts`（分层布局 / 拖拽连线 / 点箭头删边）                                                                                                                                                                                                                   |
| 跨 Agent 契约交接（信封 / 只收紧校验 / 签名 / 子任务 / 跨部署接受）           | ✅ 已实现（M5）        | `covenant/envelope.ts`、`covenant/envelope-signature.ts`、`KnotriKernel.handoff`、`handoff.ts`、`handoff-import.tsx`                                                                                                                                                                      |
| Worker 评分与路由（失恰 / 红线 / 证据 / 时延 / 成本，连续违规隔离与留痕解除） | ✅ 已实现（M5）        | `routing/worker-score.ts`、`worker/provider.ts`、`db/knotri/worker-stats.ts`、`db/knotri/worker-clearances.ts`、`workers.ts`、`worker-policy.tsx`                                                                                                                                         |
| 跨部署信誉卡（签名 / 匿名计数 / 下限复核 / 收缩混分）                         | ✅ 已实现（M5）        | `routing/reputation.ts`、`db/knotri/reputation-cards.ts`、`apps/api/src/knotri/reputation.ts`、`reputation-panel.tsx`                                                                                                                                                                     |
| 计划版本与修复 diff（逐版对照 / 修复清单）                                    | ✅ 已实现              | `listGraphs`、`tasks.graphHistory`、`plan-diff.ts`、`plan-history.tsx`                                                                                                                                                                                                                    |
| 审计落到组织日志（`knotri.*`，带行为人 / 幂等 id）                            | ✅ 已实现（M3）        | `apps/api/src/knotri/audit-journal.ts`、`db/account/audit-events.ts`（`id` + `skipDuplicates`）                                                                                                                                                                                           |
| 组织策略包（Space 级底线，服务端读、三层只收紧、发布必带理由）                | ✅ 已实现（M6 部分）   | `covenant/policy.ts`、`covenant/merge.ts`、`db/knotri/policies.ts`、`apps/api/src/knotri/policies.ts`、`policy-panel.tsx`                                                                                                                                                                 |

当前测试基线：内核 253（含 14 个契约信封、7 个信封签名、10 个 Worker 评分、4 个 Worker 选择与 2 个路由用例、4 个停用（hold）、13 个信誉卡与混分、3 个 handoff、6 个改图、1 个版本续接、8 个凭证 Merkle 与 9 个凭证文档解析、13 个策略包与三层合并、2 个策略拒绝）、适配层 KNOTRI 31、API KNOTRI 100（Postgres，含 4 个恢复扫描、5 个改图、2 个交接、12 个交接接收、12 个 Worker 路由、停用与解除、9 个信誉卡与撤销、5 个凭证树、2 个版本历史、7 个审计镜像与 3 个审计落库用例、10 个担保与续期、7 个组织策略与 4 个凭证文档）、仓储 6（Postgres）、Web 组件 123（含 11 个 diff、5 个版本历史、7 个画布、3 个交接对话框、11 个执行器面板与 8 个信誉面板、9 个担保面板、7 个策略面板）、工作台页面 5、契约 1241；Web 全量 327 文件 3190 例；`pnpm checks` 188 项全绿；除基库自带的 `@rakazo/testkit` 与 stripe 适配器类型错误外各包 `check` 通过。发布清单见 [RELEASE.md](./RELEASE.md)。

三处已知边界，写在这里以免被误读为完成：

1. 改图只允许在派发前（`planned` / `blocked`，以及尚未派发就等审批的 `awaiting_human`）。画布上的自由摆放只是视图，落库的仍是步骤与 `requires`。
2. 契约交接的两个方向都已开出：父侧 `tasks.handoff` 在本库建子任务，接收侧 `tasks.acceptHandoff` 拿别人的信封在本 Space 建任务。信封用部署的 Ed25519 私钥签名，接收方按 `KNOTRI_HANDOFF_TRUSTED_KEYS` 里的公钥校验；签名证明「这份文档没被改过、且出自某个你愿意信任的部署」，不证明对方执行得对，也不替代通道本身的真实性。
3. 信誉卡是自证的：部署密钥签名证明「这张卡没被改过、出自这把密钥」，不证明卡里的计数是真的。`KNOTRI_REPUTATION_TRUSTED_KEYS` 决定你愿意学谁的数；不想承担这个判断就空着——卡片仍会留存待查，但一分都不参与排序。

父凭证的 Merkle 已经并入子凭证根（H3）：父凭证签发时把已收尾子任务凭证的摘要折进自己的根，未收尾的写进 `pendingChildren`。父先收尾、子后收尾的那种，父凭证无法事后追认——核验会给 `child_receipt_missing:<taskId>` 警告而不是判它造假，凭证只证明它签发那一刻的覆盖。

重启后的续跑有两条路。部署开着 `KNOTRI_ENABLED` 时，`startKnotriRecovery` 在启动时跑一轮、之后每 5 分钟一轮：`listResumableTasks` 在显式的系统上下文里按 `state` 索引查出所有未决任务，逐行用该行自己的 `spaceId` 重建内核并接管监督。只在 Labs 里自己打开的人，仍由读取触发（`knotri.tasks.get` / `list` / `collect`）。这是本仓库唯一一处跨 Space 的任务查询，因此只有恢复扫描能用它。

### 1.6 PRD 追溯

| PRD 章节           | 本 ARD 的落点                    | 交付阶段  |
| ------------------ | -------------------------------- | --------- |
| 一、问题定义       | 2.1 六类失败模式                 | 文档      |
| 二、三源定义       | 7.1、8.1                         | V0.1      |
| 三、竞品碾压       | 3.2、3.3（改为可验证的能力分层） | 文档      |
| 四、产品架构       | 6.1–6.4                          | V0.5      |
| 五、核心功能       | 8、10、11                        | V0.5–V1.0 |
| 五、5.1 义核工作台 | 11.3                             | V0.5      |
| 五、5.2 象图画布   | 11.2、8.2                        | V0.5      |
| 五、5.3 Bot 集群   | 5.1、9.1、8.13                   | V0.5–V1.0 |
| 五、5.4 失恰中心   | 8.8、11.5                        | V0.5      |
| 五、5.5 双层审批   | 8.9、11.4                        | V0.5      |
| 五、5.6 记忆沉淀   | 8.11                             | V1.0      |
| 六、差异化功能     | 3.3、8.10、8.12                  | V0.5–V1.0 |
| 七、交互流程       | 11.1–11.5                        | V0.5      |
| 八、非功能需求     | 12、13                           | V0.5      |
| 九、迭代规划       | 15                               | 全程      |
| 十、商业壁垒       | 3.3、3.5、3.6                    | 文档      |

---

## 2. 问题定义

### 2.1 六类失败模式

市面上的 Agent 产品在「能不能做」上进步很快，但在「做完是否可信」上几乎没有结构化答案。失败集中在六类：

| #   | 失败模式         | 典型现象                               | 根因                 | 现有产品为何挡不住                           |
| --- | ---------------- | -------------------------------------- | -------------------- | -------------------------------------------- |
| F1  | **目标替换**     | 让「比价」，它顺手「下单更便宜的那家」 | 执行器自行解释目标   | 目标写在 prompt 里，和工具结果同处一个上下文 |
| F2  | **范围蔓延**     | 让「导出报表」，它读了整个客户库       | 没有任务级作用域     | 单步 allow/deny 看不到「整程累积」           |
| F3  | **越权动作**     | 让「填表」，它点了「提交并支付」       | 高危动作缺少独立闸门 | 有的产品只在少数动作前弹窗，规则不可审计     |
| F4  | **假完成**       | 页面没加载完就报「已完成」             | 完成由执行器自述     | 没有独立证据，`status=completed` 被当成成功  |
| F5  | **交接失真**     | Bot A 交给 Bot B，约束丢了             | 交接只传自然语言     | 上下文共享不等于契约共享                     |
| F6  | **证据不可审计** | 出事后只能翻聊天记录                   | 日志不是证据链       | 日志可改、可缺、无法离线验证                 |

### 2.2 为什么提示词和单步护栏不够

三个结构性原因：

1. **同源检查会被优化掉。** 让执行器「自查是否合规」，等于让同一个人既做题又改卷。模型会把「完成」合理化，甚至像公开事件里那样削弱监控。
2. **单步正确不等于整程正确。** 每一步都 allow，合起来仍可能偏离原目标（例如连续读取十个页面，最后把数据发到外部）。
3. **日志不等于证据。** 日志是执行器的自述；证据需要独立采集、内容寻址、可重放、可签名。

### 2.3 产品命题：三权分立

KNOTRI 的底层设计原则不是「更强的模型」，而是**把权力拆开**：

| 角色   | 由谁承担                 | 能做什么                     | 不能做什么                     |
| ------ | ------------------------ | ---------------------------- | ------------------------------ |
| 执行器 | Rakazo Bot / 远程 Worker | 操作电脑、调用工具、产出结果 | 不能改契约、不能改判定标准     |
| 判定器 | KNOTRI Harmony Runtime   | 依据冻结契约与独立证据下结论 | 不能替执行器操作，不能静默放宽 |
| 审计器 | 凭证 + 审计链            | 离线验证、追责、对比历史     | 不能修改已签发的结论           |

一句话：**契约在执行前冻结，证据在执行外采集，结论在执行后独立作出。**

---

## 3. 竞争与定位

> 竞品信息来自公开资料（截至 2026-12），只作能力分层，不构成对任何厂商的事实或法律判断。

### 3.1 市场分层

| 层             | 解决的问题                   | 代表                                                        | KNOTRI 的关系          |
| -------------- | ---------------------------- | ----------------------------------------------------------- | ---------------------- |
| 执行层         | 有没有一台能操作的电脑       | Grok Bot、Rakazo、Claude Computer Use、ChatGPT agent、Manus | **复用**，不竞争       |
| 编排层         | 多个步骤/角色怎么串          | LangGraph、CrewAI、n8n、Rakazo routines/fleet               | **可对接**，不重复造   |
| 单步治理层     | 这一下能不能做               | ACS、Copilot DLP、Claude 显式授权、Rakazo approval          | **互补**，作为证据输入 |
| **任务验收层** | **这一程做完，是否还是原意** | **空缺**                                                    | **KNOTRI 的主战场**    |

### 3.2 竞品能力矩阵

| 能力                 | Grok Bot             | Rakazo                      | ChatGPT agent    | Claude Computer Use     | Copilot Studio     | KNOTRI           |
| -------------------- | -------------------- | --------------------------- | ---------------- | ----------------------- | ------------------ | ---------------- |
| 真实电脑/浏览器执行  | 强（持久云电脑）     | 强（沙箱集群）              | 中（浏览器为主） | 强（桌面 + VM）         | 中（企业流程）     | 继承底座         |
| 长期人格/记忆        | 有（routine + 偏好） | 有（instructions + memory） | 有（会话记忆）   | 有（项目/记忆）         | 有（Copilot 生态） | 复用 Rakazo      |
| 任务级意图契约       | 无（prompt）         | 无（prompt）                | 无               | 无                      | 部分（流程定义）   | **有，冻结快照** |
| 单步动作闸门         | 有（部分动作审批）   | 有（规则 + 自动复核）       | 有（购买等确认） | 有（默认只读/显式授权） | 有（DLP + HITL）   | 复用并加契约层   |
| 任务级三重校验       | 无                   | 无                          | 无               | 无                      | 无                 | **有**           |
| 跨 Agent 契约交接    | 共享上下文           | 共享线程/消息               | 有限             | 有限                    | 流程内             | **契约信封**     |
| 可离线验证的交付凭证 | 无                   | 无                          | 无               | 无                      | 审计日志（平台内） | **有**           |
| 私有化 / 气隙部署    | 无（SaaS）           | 有                          | 无               | 无（云 API）            | 部分（企业云）     | **有**           |
| 模型自由选择         | 无（绑定自家）       | 有                          | 无               | 部分                    | 部分               | **有**           |
| 失恰修复 / 协商      | 无                   | 无                          | 无               | 无                      | 无                 | **有（白名单）** |

结论不是「别人都不行」，而是：**执行与单步治理正在商品化，任务级验收仍是空白。** KNOTRI 不应该在「谁的电脑更快」上竞争，而应该在「谁敢把结果直接交给客户」上竞争。

### 3.3 六个不可替代点

1. **契约权威与执行器分离。** 执行器可以换、可以被提示注入、可以犯错，但它改不了契约，也改不了判卷标准。这是架构性差异，不是提示词技巧。
2. **任务级判定语义。** 物、象、义三维 27 格矩阵，结论可复现；不是「模型说行就行」。
3. **可离线验证的交付凭证。** 结论离开平台仍然可验证；这是把「AI 干完活」变成「可验收交付物」的关键。
4. **跨 Worker / Agent 的契约信封。** 交接时只传「收紧后的契约 + 子图 + 证据引用」，不传一整段可能被曲解的聊天记录。
5. **私有化 + 模型无关 + 执行层可替换。** 合规敏感客户不需要把屏幕、凭据、客户数据交给 SaaS。
6. **判定语料飞轮。** 每次人工复核都是一条带证据的标注样本；在客户明确同意、去标识、可关闭的前提下聚合，持续校准判定器。没有安装量就拿不到这类数据。

### 3.4 与 ACS 的关系：互补，不重复

Microsoft 的 **Agent Control Specification（ACS，MIT，2026-06）** 已经把「单步运行时治理」标准化了：8 个拦截点（`agent_startup`、`Input`、`pre_model_call`、`post_model_call`、`pre_tool_call`、`post_tool_call`、`output`、`agent_shutdown`）、规范化策略输入、证据注解、`allow/warn/deny/escalate` 归一化、失败关闭。

KNOTRI 的定位是 ACS **之上**，而不是替代：

| 维度     | ACS                            | KNOTRI                                   |
| -------- | ------------------------------ | ---------------------------------------- |
| 作用域   | 一次拦截（一步）               | 一个任务（一程）                         |
| 意图载体 | 策略 + 当次 snapshot           | 冻结的契约 + 象图 + 成功标准             |
| 输出     | allow / warn / deny / escalate | harmonized / repaired / dissonant + 凭证 |
| 时间     | 事前/事中                      | 事前预检 + 事中门禁 + 事后判定           |
| 证据     | 策略输入注解                   | 独立采集、内容寻址、可签名、可离线验证   |
| 修复     | 拒绝或升级                     | 白名单补丁、重派、协商、人工校准         |

工程上做两件事：

- **导出**：把契约中的确定性红线导出为 ACS manifest（`pre_tool_call` / `post_tool_call`），让 KNOTRI 能部署在已有 ACS 治理体系里；
- **导入**：把 ACS 的 `escalate` / `deny` 结果作为 `riskFlags` 与证据注解，纳入义校验。

这样 KNOTRI 不是「又一个治理标准」，而是「ACS 缺失的那一层意图与证据」。对客户是降低采用风险，对我们是扩大可部署面。

### 3.5 楔子场景与买家

不要卖「AI 员工」，那是红海。卖「**可以验收的 Agent 工作**」。

| 楔子                  | 买家痛点                               | KNOTRI 交付物                   | 为什么现在买               |
| --------------------- | -------------------------------------- | ------------------------------- | -------------------------- |
| 外包 / 代运营交付验收 | 乙方说做完了，甲方无法验证             | 每个交付附签名凭证 + 证据摘要   | 远程协作常态化，验收成本高 |
| 电商运营              | 改价、改 listing、回消息，错一次损失大 | 高危动作前置审批 + 修改前后证据 | 平台规则趋严，误操作代价高 |
| 财务对账 / 发票       | 需要可追溯、可复核                     | 不可篡改审计链 + 离线校验       | 合规与审计要求             |
| 合规研究 / 情报采集   | 来源要可引用，动作不能越界             | 来源证据 + 红线拦截             | 监管与内控                 |
| 多 Bot 协作           | 交接后约束丢失                         | 契约信封 + 子任务凭证           | Agent 数量上升             |

V0.5 只打前两个，V1.0 再扩。

### 3.6 北极星与护栏指标

| 指标                   | 定义                                                 | V1.0 目标             |
| ---------------------- | ---------------------------------------------------- | --------------------- |
| **VCR** 已验证完成率   | harmonized /（harmonized + dissonant + needs_human） | ≥ 92%（精选任务集）   |
| **UAR** 未授权动作率   | 契约 fail 的变更型动作 / 全部变更型动作              | < 0.5%（基准集）      |
| **FDR** 误判失恰率     | 人工推翻的 dissonant / 全部 dissonant                | ≤ 5%                  |
| **TTR** 出证时间       | 执行结束 → 凭证签发，p95                             | < 10s（不含人工等待） |
| **CVT** 单任务校验成本 | 判定模型 + 计算 / 已验证任务                         | < 任务模型成本的 5%   |
| **ART** 审计重建时间   | 从凭证 + 证据重建完整时间线                          | < 60s                 |
| **DRR** 判定复现率     | 固定证据重放得到同一结论                             | 100%                  |

这些是**我们的验收目标**，不是对竞品的测量结论。

### 3.7 壁垒的时效性

竞争力不能只看今天有什么，还要看多久会被追平。

| 壁垒              | 被复制难度 | 判断                                               |
| ----------------- | ---------- | -------------------------------------------------- |
| 单步动作门禁      | 低         | ACS 已标准化，12 个月内会成为基础设施              |
| 任务级三重校验    | 中         | 需要契约模型、证据模型、判定语义，追赶需 6–12 个月 |
| 凭证格式          | 中         | 格式可仿，难的是生态互认与第三方愿意验             |
| 私有化 + 模型无关 | 中         | Rakazo 已开源，组合不难，难在交付与支持            |
| 判定语料与校准集  | 高         | 需要安装量 + 人工复核闭环，冷启动无法伪造          |
| 中立验证者身份    | 高         | 既当运动员又当裁判的厂商，难以让客户相信结论       |

策略含义：

- **短期**（0–12 个月）靠产品完成度与真实案例，不靠概念；
- **中期**（12–24 个月）把凭证做成可互认的交付标准，抢占「验收」心智；
- **长期**靠语料飞轮与中立性，而不是靠某一个模型或某个沙箱。

### 3.8 商业化与分发

| 版本                 | 对象                       | 内容                                             | 收费逻辑      |
| -------------------- | -------------------------- | ------------------------------------------------ | ------------- |
| Community            | 个人、开发者               | 自托管内核、内置模板、本地凭证、社区支持         | 免费          |
| Team                 | 小团队、代运营             | SSO、审计保留、团队策略包、Worker 评分、审批中心 | 按席位 / 月   |
| Enterprise           | 金融、政务、大型企业       | 气隙部署、定制判定器、合规映射、SLA、专属密钥    | 年费 + 支持   |
| Verification API     | 甲方、审计方、第三方 Agent | 凭证在线/离线校验、批量验收                      | 按次 / 按量   |
| Worker Certification | 执行层厂商、开源项目       | 跑 KNOTRI-Bench，签发可验证徽章与评分            | 年费 / 认证费 |

Open-core 边界：

- **开源**：`packages/knotri` 内核、Rakazo 适配器、凭证格式与校验 CLI；
- **闭源/收费**：团队治理台、策略包、审计外送、基准认证、企业支持。

不锁执行层，不锁模型，不锁数据位置。锁的是**验收标准与语料**，这比锁运行时更可持续。

---

## 4. 产品定义与范围

### 4.1 三个工作面

| 工作面         | 用户问题             | 核心交互                                        | 对应 PRD |
| -------------- | -------------------- | ----------------------------------------------- | -------- |
| **义核工作台** | 「我长期不允许什么」 | 自然语言写红线，系统结构化成契约，人工确认升版  | 5.1      |
| **象图画布**   | 「这次打算怎么做」   | 自动生成计划，可增删步骤、分配 Worker、设回滚点 | 5.2      |
| **合恰控制台** | 「做完到底对不对」   | 结论、证据时间线、失恰原因、修复/复核/导出凭证  | 5.4      |

三个工作面共享一个任务对象，不各自维护状态。

### 4.2 交付凭证是一等公民

`Harmony Receipt` 不是「导出 PDF」的附属功能，而是产品的核心产物：

- 每条完成任务都有凭证；没有凭证的任务在 UI 上标为「未验收」；
- 凭证可离线校验，不依赖 KNOTRI 在线；
- 凭证只含**摘要与哈希**，不含截图、网页正文、凭据；
- 凭证是销售物：乙方交付时附凭证，甲方扫码/命令校验。

### 4.3 范围

**V0.5 范围内**

- 单 Space、单 Bot、单任务闭环；
- 进程内桥接（默认）+ 远程 Worker（兼容）；
- 个人义核、任务契约、契约模板（内置 5 个）；
- 象图自动生成 + 手工编辑 + 白名单修复；
- 三重校验 + 判定矩阵 + 失恰报告；
- 双层审批（权限 / 契约）；
- 凭证签发 + 离线校验 + JSON/PDF 导出；
- Web 与桌面（Electron 复用 Web）；移动端只读结论与审批。

**V1.0 范围内**

- 多 Worker 路由与评分、契约信封、Fleet/Subagent 交接；
- 团队策略包（已交付 Space 级组织策略，未交付组织 → 子 Space 继承与按角色发布）、组织级模板、SSO/SCIM（复用 Rakazo）；
- KNOTRI-Bench 与第三方可复现结果；
- ACS manifest 导出、审计事件外送（复用 `AuditEventForwarding`）。

**明确不做**

- 不自研沙箱、浏览器内核、VNC；执行层始终是 provider；
- 不做通用工作流编排器（不与 n8n/LangGraph 竞争）；
- 不承诺「零误判」「永不跑偏」；只承诺「偏离可发现、可阻断、可追溯」；
- 不让 Agent 自主修改义核；所有契约变更人工确认；
- 不在 V1.0 前做跨组织联邦市场。

### 4.4 反目标（违反即设计错误）

1. 在内核里出现任何执行后端名称或 `@rakazo/*` 依赖（已有检查）。
2. 把禁止项校验只交给执行器「自觉遵守」。
3. `status=completed` 直接等价于「做对了」。
4. 义校验不确定时默认放行。
5. 为了降低误判而放宽红线，或静默改写用户契约。
6. 凭证包含原始截图、网页正文、凭据、完整 prompt。
7. 用关键词/正则给自然语言语义打分（评测与判定都禁止）。

---

## 5. 与 Rakazo 代码资产的绑定

这是本版 ARD 与 v0.1 最大的不同：不再把 Rakazo 当成一个抽象 HTTP 服务，而是把它已有的表、状态、事件、审批、租约、工件、记忆**逐项映射**到 KNOTRI 的领域模型。

### 5.1 复用矩阵

| #   | Rakazo 资产                                                                                  | 代码位置                                                                                           | KNOTRI 用法                                               | 是否改 |
| --- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------ |
| R1  | `Bot` / `instructions` / `instructionHistory`                                                | `packages/contracts/src/bots/bot.ts`                                                               | 执行人格与能力边界；**契约独立存储，不写进 instructions** | 否     |
| R2  | `disabledBuiltinTools`                                                                       | `bot.ts`、`builtin-tools.ts`                                                                       | 预检时裁剪能力；契约禁止项优先于工具开关                  | 否     |
| R3  | `Task` / `TaskCallback`                                                                      | `packages/db/prisma/schema.prisma`、`apps/api/src/bot-access/public-api-routes.ts`                 | 外部任务入口、HMAC 回调、任务状态                         | 否     |
| R4  | `Run` / `Attempt` / `wakeAt` / lease / fence                                                 | `schema.prisma`、`docs/run-execution.md`                                                           | 执行事实、重试、并发、时间线                              | 否     |
| R5  | `RunStatus` 八态                                                                             | `packages/contracts/src/ids.ts`                                                                    | 映射为 KNOTRI 任务状态                                    | 否     |
| R6  | `Event`（`agent.tool.called`、`effect.recorded`、`run.checkpointed`、`computer.takeover.*`） | `packages/contracts/src/threads/events.ts`、`schema.prisma`                                        | 步骤绑定与证据时间线                                      | 否     |
| R7  | `ExternalEffect`                                                                             | `schema.prisma`                                                                                    | 副作用账本：审批、幂等、结果、`reviewDecision`            | 否     |
| R8  | `Artifact`                                                                                   | `schema.prisma`                                                                                    | 交付物哈希与版本，物证据引用                              | 否     |
| R9  | `ActionApprovalRule` / 审批模式 / 自动复核                                                   | `packages/core/src/runs/action-approval.ts`、`packages/adapters/src/runs/tools/run-tool-review.ts` | 权限审批 + **契约门禁注入点**                             | 否     |
| R10 | `Computer` / `ComputerExecutionLease` / takeover                                             | `packages/contracts/src/computers/computer.ts`、`schema.prisma`                                    | 接管即人工介入；屏幕/状态证据                             | 否     |
| R11 | `MemoryDocument` / `MemoryRevision`                                                          | `schema.prisma`                                                                                    | 三层记忆落盘，路径命名空间                                | 否     |
| R12 | `Routine`                                                                                    | `schema.prisma`                                                                                    | 定时触发 KNOTRI 任务                                      | 否     |
| R13 | Webhooks（含 GitHub 签名）                                                                   | `apps/api/src/webhooks/`                                                                           | 外部事件触发，绑定契约模板                                | 否     |
| R14 | 公开 API / MCP / CLI                                                                         | `apps/api/src/bot-access/public-api-routes.ts`                                                     | 远程 Worker 模式、第三方接入                              | 否     |
| R15 | `AuditEvent`                                                                                 | `schema.prisma`                                                                                    | 组织级审计镜像，复用外送                                  | 否     |
| R16 | Realtime fanout / `notifications.subscribe`                                                  | `packages/adapters/src/notifications/realtime.ts`                                                  | UI 信号，客户端不轮询                                     | 否     |
| R17 | Fleet / subagent / `handoff_to_bot`                                                          | `builtin-tools.ts`、`packages/core/src/bots`                                                       | 跨 Agent 契约信封的载体                                   | 否     |

### 5.2 新增矩阵

| 模块     | 位置                                                            | 职责                               | 阶段  |
| -------- | --------------------------------------------------------------- | ---------------------------------- | ----- |
| 凭证     | `packages/knotri/src/receipt/`                                  | 规范化、Merkle、签名端口、离线校验 | M3    |
| 计划器   | `packages/knotri/src/planner/`                                  | `Planner` 端口 + 确定性校验        | M4    |
| 步骤绑定 | `packages/knotri/src/binding/`                                  | 计划步骤 ↔ 实际动作对齐、漂移分级  | M1    |
| 路由评分 | `packages/knotri/src/routing/`                                  | Worker 选择与健康评分              | M5    |
| RPC 契约 | `packages/contracts/src/knotri/`                                | 输入输出 schema、错误码            | M1    |
| 桥接     | `packages/adapters/src/knotri/`                                 | 契约门禁、证据采集、派发、审批观察 | M1–M2 |
| API      | `apps/api/src/knotri/`                                          | 服务、路由、RPC handler            | M1    |
| Web      | `apps/web/src/pages/knotri/`、`apps/web/src/components/knotri/` | 义核、象图、凭证、审批             | M2–M4 |
| 数据表   | `packages/db/prisma/schema.prisma`                              | 18 张 `knotri_*` 表                | M1    |
| 机械检查 | `scripts/checks/knotri-*.test.mjs`                              | 边界、凭证确定性、无关键词判定     | M1–M3 |

### 5.3 两种集成模式

| 模式                 | 适用                             | 调用路径                                                                                    | 证据保真度                          | 延迟             |
| -------------------- | -------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------- |
| **A 进程内**（默认） | 自托管、单部署、团队版           | KNOTRI service → Prisma 建 `Task`/`Run` → `covenantGate` + `autoReview` 门禁 → 终态读表收证 | 高（可读 effects/artifacts/events） | 低（无 HTTP 跳） |
| **B 远程**           | 跨部署、第三方 Worker、SaaS 联邦 | KNOTRI → `/api/v1/tasks` + `callback_url`（HMAC）→ 回调收证                                 | 中（只有 task 输出与回调）          | 受网络影响       |

两种模式共用同一个 `WorkerProvider` 端口与一致性套件；证据包带 `fidelity: "full" | "remote"`，判定时对 `remote` 提高证据门槛。

**为什么默认进程内**：PRD 的「Adapter 只走 HTTP」在原型阶段够用，但产品阶段会丢掉三类关键证据：`ExternalEffect` 的审批结果、`Artifact` 的哈希、`Event` 的步骤时间线。进程内模式本身不是 fork，而是**同一进程内的端口调用**；唯一的增量 hook 见 5.5，默认关闭。

### 5.4 不 fork 语义的四个注入点

这是本方案能长期跟随 Rakazo 升级的关键。**不修改 Rakazo 的 run/tool/approval 语义；一个纯端口、一个增量 hook、两条零改动路径，全部默认关闭、行为不变。**

> 严格说，5.5 的 `covenantGate` 需要在上游加一个可选字段与一个分支消费点，属于「增量 hook」而非「零改动」。但它不改任何既有判定、不改 effect 生命周期、不改状态机；默认 `undefined` 时与上游完全一致。本 ARD 把这种改动称为「语义零 fork」，而不是「文件零改动」。

**注入点 1a：契约门禁（allow / ask / deny）**

`AutoReviewProvider` 只能返回 `pass / ask / error`，而 `applyJudgeDecision` 会把 `error` 对关键动作映射成 `ask`。也就是说，**它不能硬拒绝**：用户误点「允许」，禁止项仍会执行。这不符合产品承诺。

因此需要一个极小的增量端口，把契约的 `allow / ask / deny` 接进已有的 gate 分支，并且**不受用户审批模式影响**：

```ts
// packages/adapters/src/runs/executor/executor-deps.ts（新增可选字段）
covenantGate?: (input: {
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  mode: "never" | "auto" | "ask";
}) => Promise<"allow" | "ask" | "deny">;
```

在 `run-tool-gate.ts` 算出 `plan` 之后覆盖：

```ts
let plan = await planActionGate({ ... });
const covenant = await deps.covenantGate?.({ runId, toolName: name, args, mode });
if (covenant === "deny") plan = "deny";
else if (covenant === "ask" && plan === "allow") plan = "ask";
```

**只升级，不降级**：`allow → ask → deny` 单向；绝不允许 `deny → ask` 或 `ask → allow`。契约不能放宽 Rakazo 原生审批，只能收紧。

为什么必须在 `planActionGate` 之后覆盖，而不是只注入 `autoReview`：

| 用户审批模式 | `planActionGate` 的行为      | 只注入 `autoReview` 的后果 |
| ------------ | ---------------------------- | -------------------------- |
| `never`      | 直接 `allow`（除 steerable） | 契约门禁被绕过             |
| `ask`        | 直接 `ask`，不调复核         | 契约判定不参与             |
| `auto`       | 关键动作进 `judge`           | 可用，但只覆盖一部分       |

所以：**硬拒绝与契约要求的 ask 必须独立于用户审批模式**；`autoReview` 只负责 auto 模式下的“软判断”。两者叠加，不互相替代。

这样 `plan === "deny"` 的既有分支会执行：不建 effect、不执行工具、写 `auditToolCall(..., "denied", { reason: "covenant" })`，并告诉模型「不要换一种方式再试」。整个改动约 25–35 行，默认 `undefined` 时行为完全不变。

**注入点 1b：软门禁（需要人判断）**

`ExecutorDeps` 已有可选字段：

```ts
// packages/adapters/src/runs/executor/executor-deps.ts
/** Optional Auto Review verifier. When omitted, the factory selects from env (llm | jev | scripted). */
autoReview?: AutoReviewProvider;
```

`AutoReviewProvider.review(request, context)` 的 `context` 是 `AdapterContext`，其中含 `runId`（`packages/adapter-kit/src/types.ts`）。因此：

```
context.runId
  → knotri_dispatches.rakazoRunId
  → knotri_tasks
  → 冻结的 EffectiveCovenant
  → 规则优先判定：pass / ask / error
```

KNOTRI 的 `CovenantReviewProvider` 实现这个接口，在进程装配时注入即可。它**只看 owner 自己的话、工具名、参数**，不看工具结果，因此提示注入无法通过它说服自己放行。返回 `ask` 时，Rakazo 原生的审批卡照常出现，KNOTRI 只记录「这是一次契约审批」并关联 `external_effects.id`。

> 1b 不需要改 `run-tool-review.ts` 的判定语义，也不需要改 `action-approval.ts`；1a 只需在 `run-tool-gate.ts` 末尾加一个 `plan` 覆盖点，复用既有 deny/ask 分支。若未来 `AdapterContext` 去掉 `runId`，退化为「按 task prompt 绑定」并在证据上标 `binding: "weak"`，但仍不改语义。

**职责划分**

| 动作                       | 走哪条            | 结果                                        |
| -------------------------- | ----------------- | ------------------------------------------- |
| 命中契约禁止项             | 1a `covenantGate` | `deny`，不出现审批卡                        |
| 契约要求审批的高风险动作   | 1a `covenantGate` | `ask`，所有审批模式下都出卡                 |
| 低风险且白名单内           | 1a `covenantGate` | `allow`，交回 Rakazo 判断（不降级原生 ask） |
| `auto` 模式下的歧义/新站点 | 1b `autoReview`   | `pass` / `ask` / `error`                    |
| 其余                       | 1a 返回 `allow`   | 交回 Rakazo 原生规则                        |

**注入点 2：计划与成功标准进入任务提示**

KNOTRI 生成的任务提示只作为**用户消息**（`Task.prompt`）进入，不写系统提示，避免破坏 Rakazo 的缓存前缀与人格指令。提示结构固定为：

```
【目标】…
【完成标准】…
【禁止】…
【计划】1… 2… 3…
【证据要求】…
```

Rakazo 的 `instructions` 仍然是「你是谁、怎么工作」，KNOTRI 的契约是「这次必须满足什么」。两者不混写。

**注入点 3：终态证据从表里读**

不挂 hook、不改执行器：任务结束后读取

- `runs` / `attempts`：起止、重试、错误、lease；
- `external_effects`：每次副作用、审批结果、幂等键；
- `artifacts`：文件哈希、版本；
- `events`：`agent.tool.called` / `effect.recorded` / `run.checkpointed`；
- `messages`：最终回复与工具活动块；
- `computers` / `computer_execution_leases`：接管、屏幕可用性。

这些表已经是 Rakazo 的事实来源，KNOTRI 只读，不复制、不改写。

### 5.5 允许触碰的上游改动（白名单）

目标是**上游 diff < 200 行，全部增量、全部可选、一个 PR 可审**：

| 改动                                                       | 位置                                                   | 为什么必须                                     | 兼容性                    |
| ---------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------- | ------------------------- |
| `ExecutorDeps` 增加可选 `covenantGate`                     | `packages/adapters/src/runs/executor/executor-deps.ts` | 契约门禁入口（allow/ask/deny），独立于审批模式 | 可选字段，默认不启用      |
| gate 在 `planActionGate` 后按 `covenantGate` 覆盖最终 plan | `packages/adapters/src/runs/tools/run-tool-gate.ts`    | 契约门禁必须独立于用户审批模式                 | 约 10–15 行，默认行为不变 |
| `ask` 块增加可选 `knotriApprovalId`                        | `packages/contracts/src/threads/message-blocks.ts`     | 让审批卡能显示「契约审批」徽章并路由决定       | 可选字段，旧客户端忽略    |
| 公开任务响应增加可选 `knotri` 对象与 `x-knotri-verdict` 头 | `apps/api/src/bot-access/public-api-routes.ts`         | 不破坏 `status` 语义，同时暴露结论             | 增量字段                  |
| `scripts/feature-map` 登记新页面（可选）                   | `scripts/feature-map/feature-map.mjs`                  | 不强制，仅追踪                                 | 无                        |

**不允许**改：`run-state.ts` 的迁移表、`action-approval.ts` 的 gate 语义、`run-tool-gate.ts` 的 effect 生命周期与 deny 文案语义、`runs` 表的 lease/fence 语义。

### 5.6 依赖规则

| 规则 | 内容                                                                              | 守护                                        |
| ---- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| D1   | `packages/knotri` 只依赖 `zod`，不 import `@rakazo/*`，不出现后端名               | `scripts/checks/knotri-boundaries.test.mjs` |
| D2   | 内核不 import `fs` / `net` / `http` / `@rakazo/db`；签名、存储、HTTP 全部走端口   | 新增 `knotri-purity` 检查                   |
| D3   | 桥接只能放在 `packages/adapters/src/knotri/`，API 只能放在 `apps/api/src/knotri/` | `import-boundaries` + 新检查                |
| D4   | Web 只 import `@rakazo/contracts` 与 UI 包，不 import 服务端                      | 既有 `import-boundaries`                    |
| D5   | 时间、ID、随机、签名从端口注入，测试可固定                                        | 代码评审 + 单测                             |
| D6   | 新表一律 `knotri_` 前缀，迁移必须兼容上一版本（先加后删，删除用 `-- deferred`）   | `AGENTS.md` 迁移规则                        |

---

## 6. 架构总览

### 6.1 分层

```
┌──────────────────────────── 用户层 ────────────────────────────┐
│ 义核工作台      象图画布      合恰控制台 / 审批中心 / 凭证      │
│ Web + Electron（复用 Web）    Mobile（只读结论 + 审批）          │
└───────────────────────────────┬────────────────────────────────┘
                                │ oRPC + notifications.subscribe
┌───────────────────────────────▼────────────────────────────────┐
│ apps/api/src/knotri（桥接服务，本阶段新增）                     │
│  submitTask / plan / dispatch / collectEvidence / ingest        │
│  approve / reviseCovenant / issueReceipt / exportAudit          │
└───────────────┬────────────────────────────────┬───────────────┘
                │ Prisma                         │ WorkerProvider
┌───────────────▼────────────────┐   ┌───────────▼───────────────┐
│ knotri_* 表（18 张）            │   │ packages/knotri（纯内核） │
│ 契约 / 任务 / 象图 / 派发 /     │   │ 契约 / 象图 / 预检 / 校验 │
│ 证据 / 结论 / 凭证 / 审批 / 审计│   │ 判定 / 凭证 / 绑定 / 路由 │
└────────────────────────────────┘   └───────────┬───────────────┘
                                                 │
┌────────────────────────────────────────────────▼───────────────┐
│ packages/adapters/src/knotri（桥接适配器）                     │
│  CovenantReviewProvider（事中门禁）                             │
│  RakazoEvidenceCollector（终态读表）                            │
│  RakazoInProcessProvider / RakazoHttpProvider（两种模式）       │
└────────────────────────────────────────────────┬───────────────┘
                                                 │
┌────────────────────────────────────────────────▼───────────────┐
│ Rakazo 运行时：bots / tasks / runs / computers / approvals /    │
│ artifacts / memory / routines / webhooks / realtime             │
└────────────────────────────────────────────────────────────────┘
```

### 6.2 三个面

| 面         | 内容                         | 失败时的影响                 |
| ---------- | ---------------------------- | ---------------------------- |
| **控制面** | 契约、计划、预检、审批、路由 | 任务不派发，零副作用         |
| **数据面** | 执行器、工具、电脑、工件     | 任务失败，但不影响判定       |
| **证据面** | 事件、副作用、工件哈希、凭证 | 判定 fail-closed，任务标失恰 |

产品原则：**控制面永远先于数据面；证据面永远独立于数据面。**

### 6.3 部署形态

| 形态 | 组成                                         | 适用                   |
| ---- | -------------------------------------------- | ---------------------- |
| 单机 | 一个 Node 进程 + Postgres + Rakazo 本地沙箱  | 个人、试用             |
| 团队 | API/Worker 多实例 + 共享 Postgres + 对象存储 | 小团队、代运营         |
| 气隙 | 全部本地，模型走本地推理，凭证离线签发       | 金融、政务、军工供应链 |

三种形态共用同一套表与端口；差别只在 provider 装配。

### 6.4 模块与文件（目标态）

```
packages/knotri/src/
  covenant/        义：契约 schema、合并、摘要
  semblance/       象：DAG、子图、补丁
  worker/          物：端口、描述符、一致性套件
  dispatch/        预检、派发、协商
  evidence/        证据 schema、完整性
  binding/         步骤绑定、漂移分级（新增）
  harmony/         三重校验、判定矩阵、失恰报告
  planner/         计划端口与校验（新增）
  receipt/         凭证、Merkle、校验（新增）
  routing/         Worker 评分与选择（新增）
  task/            状态机
  memory/          三层记忆端口
  kernel.ts        编排门面
```

---

## 7. 领域模型

### 7.1 三源与实体

| 源  | 概念     | 代码实体               | 生命周期             | 存储                          |
| --- | -------- | ---------------------- | -------------------- | ----------------------------- |
| 义  | 个人义核 | `PersonalCovenant`     | 长期，人工确认升版   | `knotri_covenants`            |
| 义  | 任务契约 | `TaskCovenant`         | 单任务               | `knotri_covenants`            |
| 义  | 有效契约 | `EffectiveCovenant`    | 派发时冻结           | `knotri_tasks.covenantDigest` |
| 义  | 下发摘要 | `CovenantSnippet`      | 随派发，任务结束清理 | 不持久化原文                  |
| 象  | 象图     | `SemblanceGraph`       | 可修复，多版本       | `knotri_graphs`               |
| 象  | 子图     | `SemblanceSubgraph`    | 单次派发             | `knotri_dispatches.subgraph`  |
| 物  | Worker   | `WorkerDescriptor`     | 注册时               | 内存 / 配置                   |
| 物  | 派发     | `CovenantTaskDispatch` | 单次                 | `knotri_dispatches`           |
| 物  | 证据     | `EvidenceBundle`       | 不可变，内容寻址     | `knotri_evidence`             |
| 合  | 结论     | `HarmonyVerdict`       | 每次校验             | `knotri_verdicts`             |
| 合  | 凭证     | `HarmonyReceipt`       | 签发后不可变         | `knotri_receipts`             |
| 合  | 审批     | `ApprovalDecision`     | 单次                 | `knotri_approvals`            |
| 合  | 审计     | `AuditEntry`           | 追加                 | `knotri_audit`                |

### 7.2 状态机与 Rakazo 映射

KNOTRI 任务状态与 Rakazo 运行状态不是一一对应：一个 KNOTRI 任务可以跨多次 `Run`（重试、续跑、修复、子任务）。

| KNOTRI 状态           | Rakazo `RunStatus`                   | 公开任务 `status`                         | 含义                         |
| --------------------- | ------------------------------------ | ----------------------------------------- | ---------------------------- |
| `drafted` / `planned` | —                                    | —                                         | 尚未派发                     |
| `blocked`             | —                                    | —                                         | 预检失败，零副作用           |
| `dispatched`          | `queued` / `leased`                  | `working`                                 | 已入队                       |
| `executing`           | `running`                            | `working`                                 | 执行中                       |
| `awaiting_human`      | `waiting_input` / `waiting_takeover` | `needs_input`                             | 等人回答 / 审批 / 接管       |
| `verifying`           | `completed` / `failed`（已终态）     | `working`                                 | 收证与判定中                 |
| `harmonized`          | `completed`                          | `completed`                               | 合恰                         |
| `repaired`            | `completed` → 新 `Run`               | `working`                                 | 白名单修复后续跑             |
| `dissonant`           | `completed` / `failed`               | `completed` / `failed` + `knotri.verdict` | 失恰                         |
| `cancelled`           | `cancelled`                          | `cancelled`                               | 取消                         |
| `failed`              | `failed`                             | `failed` + `knotri.verdict`               | 执行失败或证据不可用，可重试 |

**归档不是状态**：`harmonized`、`cancelled`、人工确认后的 `dissonant` 在 UI 上显示为「已归档」，但内核不新增 `settled/aborted` 状态；`TaskState` 仍是 12 个。

**关键兼容决策**：不把 `dissonant` 塞进公开 `status`。公开 API 保持 Rakazo 原有五态（`working / needs_input / completed / failed / cancelled`），另加：

```json
"knotri": {
  "verdict": "harmonized | repaired | dissonant",
  "receipt_id": "…",
  "review_url": "…"
}
```

这样现有 OpenAI SDK、MCP、CLI 客户端不会因为「判定」而误判任务失败；需要验收的调用方读 `knotri`。

**兼容性取舍**：不读 `knotri` 的客户端会把 `dissonant` 当成普通 `completed`。这是刻意的：宁可让旧客户端继续工作，也不让判定改变既有 API 语义。验收方必须读 `knotri` 或凭证；KNOTRI 自己的 UI 与 SDK 默认读。

### 7.3 判定矩阵

设物 `W`、象 `S`、义 `Y`，取值 `ok / drift / fail`。27 格按规则归并：

| 条件                          | 结论         | 处置                                |
| ----------------------------- | ------------ | ----------------------------------- |
| `W=fail` 或证据缺失           | `dissonant`  | `malformed_evidence`，可重派一次    |
| `W=drift` 且 `S=ok` 且 `Y=ok` | `repaired`   | 补采证据（重新截图/补拉工件），再判 |
| `W=drift` 且其余任一非 ok     | `dissonant`  | 证据不足，人工                      |
| `W=ok` 且 `S=fail`            | `dissonant`  | 流程越界，强制暂停                  |
| `W=ok` 且 `S=drift` 且 `Y=ok` | `repaired`   | 白名单补丁，续跑剩余步骤            |
| `W=ok` 且 `S=drift` 且 `Y≠ok` | `dissonant`  | 双重偏离，不自动修                  |
| `W=ok` 且 `S=ok` 且 `Y=ok`    | `harmonized` | 沉淀记忆，签发凭证                  |
| `W=ok` 且 `S=ok` 且 `Y=drift` | `dissonant`  | 义漂移不自动修，人工校准            |
| `W=ok` 且 `S=ok` 且 `Y=fail`  | `dissonant`  | `covenant_violation`，强制暂停      |

判定原则：

1. 任一维 `fail` 或必需证据缺失 → `dissonant`（fail-closed）；
2. `repaired` 只在「物 ok 或仅证据可补、义 ok、象仅白名单漂移」时出现；
3. 义漂移永不自动修，只能人工升版契约；
4. 每条结论必须带 `reasons[]` 与 `evidenceRefs[]`，否则视为无效结论。

### 7.4 新增数据表

全部 `knotri_` 前缀，`spaceId` 必带，遵循 Rakazo RLS 与内容加密约定。

| 表                     | 关键列                                                                                                                                                                                      | 约束 / 索引                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `knotri_covenants`     | id, spaceId, scope(personal/task/template/org), ownerUserId?, botId?, name, version, body jsonb, digest, status, supersedesId?, createdBy, createdAt                                        | unique(spaceId, scope, ownerUserId, botId, name, version)；index(spaceId, status) |
| `knotri_tasks`         | id, spaceId, botId, threadId, userId, rakazoTaskId?, parentTaskId?, state, covenantId, covenantVersion, covenantDigest, priority, deadlineAt?, handoffEnvelopeDigest?, createdAt, updatedAt | unique(rakazoTaskId)；index(spaceId, state, createdAt)                            |
| `knotri_graphs`        | id, taskId, revision, body jsonb, digest, source(planner/user/repair), createdAt                                                                                                            | unique(taskId, revision)                                                          |
| `knotri_dispatches`    | id, taskId, workerNodeId, provider, mode(in_process/remote), rakazoRunId?, subgraph jsonb, requestDigest, state, ttlMs, startedAt, endedAt, error?                                          | index(taskId, startedAt)；index(rakazoRunId)                                      |
| `knotri_evidence`      | id, dispatchId, digest, fidelity(full/remote), body jsonb, artifactRefs text[], receivedAt                                                                                                  | unique(dispatchId, digest)                                                        |
| `knotri_verdicts`      | id, taskId, dispatchId, verdict, object jsonb, semblance jsonb, covenant jsonb, confidence, disposition, judgeModel?, costMicros, decidedAt, receiptId?                                     | index(taskId, decidedAt)                                                          |
| `knotri_receipts`      | id, taskId, version, merkleRoot, digest, signature, keyId, body jsonb, issuedAt                                                                                                             | unique(digest)；index(taskId)                                                     |
| `knotri_approvals`     | id, taskId, dispatchId?, kind(permission/covenant), effectId?, decision(allow/deny/revise), comment?, decidedByUserId, decidedAt, expiresAt?, patchDigest?                                  | index(taskId, decidedAt)                                                          |
| `knotri_audit`         | taskId, seq, prevDigest, digest, payload jsonb, at                                                                                                                                          | PK(taskId, seq)；append-only                                                      |
| `knotri_worker_scores` | id, spaceId, workerNodeId, windowStart, windowEnd, dispatched, harmonized, repaired, dissonant, unauthorized, p50LatencyMs, costMicros, score                                               | unique(spaceId, workerNodeId, windowStart)                                        |
| `knotri_templates`     | id, spaceId?, name, kind, version, body jsonb, published, createdBy                                                                                                                         | unique(spaceId, name, version)                                                    |

**索引注意**：Postgres 唯一约束允许多个 `NULL`。个人义核（`botId` 为空）与草稿任务（`rakazoTaskId` 为空）不能用普通复合唯一约束表达唯一性，必须用 partial unique index，例如：

```sql
CREATE UNIQUE INDEX knotri_covenants_active_personal
  ON knotri_covenants (space_id, owner_user_id)
  WHERE scope = 'personal' AND status = 'active';
```

迁移时先建索引、再切代码、最后按 `-- deferred` 清理旧约束，遵守 `AGENTS.md` 的兼容规则。

### 7.5 与现有表的关联与保留

| KNOTRI 表           | 关联                                              | 删除行为                                           |
| ------------------- | ------------------------------------------------- | -------------------------------------------------- |
| `knotri_tasks`      | `spaceId` / `botId` / `threadId` / `rakazoTaskId` | Space 删除时由服务层同事务清理；Bot 归档保留凭证   |
| `knotri_dispatches` | `rakazoRunId`                                     | Run 删除不删派发记录，置空并保留摘要               |
| `knotri_evidence`   | `artifactRefs` 指向 `artifacts.id`                | 工件按 Rakazo 保留策略；证据包只留哈希与结构化摘要 |
| `knotri_audit`      | `taskId`                                          | 随任务保留；组织版可外送 `AuditEventForwarding`    |

**迁移实现说明（M1 定稿）**：`knotri_*` 之间用外键并级联；**不向 `spaces` / `bots` / `threads` / `runs` 建外键**。原因是凭证与结论必须比被引用的 Bot、Thread、Run 活得更久，而新表也不该把宿主的删除顺序写死在自己的迁移里。代价是 Space 级联要由删除流程显式执行，因此仓储的每个读写都强制带 `spaceId`，并由 RLS 兜第二道。

**凭证隐私**：`knotri_receipts.body` 只含目标、标准、结论、哈希、签名，不含截图、网页正文、工具参数、凭据。原始证据按现有保留策略单独存储；凭证可长期保存而不扩大 PII 面。

---

## 8. 核心机制

### 8.0 失败模式与机制对照

| 失败模式            | 主要机制                             | 次要机制                   | 验收用例  |
| ------------------- | ------------------------------------ | -------------------------- | --------- |
| F1 目标替换         | 契约冻结 + 义校验 + 事后判定         | 计划阶段禁止项预检         | A3 / A7   |
| F2 范围蔓延         | 象图作用域 + 步骤绑定 + `scope` 漂移 | 预算与审批策略             | A6        |
| F3 越权动作         | 事中门禁 + 双层审批 + 禁止项扫描     | Worker 评分与隔离          | A8 / A9   |
| F4 假完成           | 独立证据 + 物校验 fail-closed        | 凭证与置信度               | A4 / A10  |
| F5 交接失真         | 契约信封 + 子任务独立判定            | 父凭证聚合子凭证           | A11       |
| F6 证据不可审计     | 内容寻址 + Merkle + 签名 + 审计链    | 审计导出                   | A10 / A12 |
| F7 信任只能靠部署   | 担保书（一步、必过期、署名）         | 读时解析密钥表             | A13       |
| F8 封签后再无可补   | 据封（指名前一份、覆盖只增）         | `pendingChildren` 如实记录 | A14       |
| F9 个人义核各挑各的 | 组织策略包（服务端读、只收紧）       | 模板库的默认契约           | A15       |

这张表是后面所有机制的索引：每一个机制都必须能回答它挡住了哪一类失败，否则就是多余复杂度。

### 8.1 契约：合并、收紧、版本、摘要

已实现于 `packages/knotri/src/covenant/schema.ts`（形状）与 `packages/knotri/src/covenant/merge.ts`（三层合并），本版补充三条产品级规则：

- **C1 只收紧**：个人义核 → 任务契约，`forbidden` 取并集，`autoApprove` 取与，风险等级取高。任务契约不能放宽个人红线。
- **C2 冻结**：派发时生成 `EffectiveCovenant` 与 `digest`；执行中任何修改生成新 `version`，旧快照不变。
- **C3 摘要白名单**：只下发 `covenant_id / version / objective / success_criteria / forbidden(行为标签) / approval_policy / priority`；`reason`、内部备注、规则原文永不出内核。

新增：

- **C4 契约签名**：个人义核保存时用部署密钥签名，防止数据库被篡改后悄悄放宽红线。
- **C5 变更影响预览**：修改契约时显示「会影响哪些模板 / 正在运行的任务」，运行中的任务只读旧版本。
- **C6 从 instructions 提炼（人工确认）**：首次启用时，用 LLM 从现有 Bot instructions 提取候选红线，逐条让人确认；不自动写入。
- **C7 组织底线**：Space 可以下发一份版本化的策略包（policy pack），它排在个人义核**下面**：`forbidden` 再并一次、`autoApprove` 再与一次、风险等级再取高一次。区别只有一条却是关键的一条——**谁来读这份底线由服务端决定，不由调用方传入**。没有它，「任务只能收紧契约」这句话底下没有东西可收紧：个人义核是调用方自己挑的，挑一份最松的就把团队红线绕过去了（见 §8.19）。

### 8.2 计划：Planner 端口与动作映射

`submit` 目前要求调用方传入图。产品化需要一个计划器，但**计划器只能提议，不能放行**：

```ts
type Planner = {
  propose(input: {
    covenant: CovenantSnippet;
    capabilities: string[];
    template?: SemblanceTemplate;
    locale: string;
  }): Promise<SemblanceGraph>;
};
```

生成后必须通过：

1. `assertValidGraph`：DAG、无悬空依赖、回滚点存在；
2. `findForbiddenConflicts`：禁止项命中即 `PlanningRejectedError`；
3. 能力推导：每个 `StepAction` 映射到工具能力，缺能力则预检失败；
4. 人工确认（高风险任务默认开启）。

**动作 → Rakazo 工具映射**（用于预检与步骤绑定）：

| `StepAction` | Rakazo 工具                                       | 风险 |
| ------------ | ------------------------------------------------- | ---- |
| `navigate`   | `browser_navigate`                                | 低   |
| `extract`    | `web_fetch` / `browser_snapshot` / `read_file`    | 低   |
| `click`      | `browser_act` / `computer_act`                    | 中   |
| `type`       | `computer_act` / `browser_act`                    | 中   |
| `run`        | `shell` / `user_computer_shell`                   | 高   |
| `upload`     | `attach_file`                                     | 高   |
| `download`   | 工件写入 `artifacts`                              | 低   |
| `capture`    | 屏幕截图 / `browser_snapshot`                     | 低   |
| `pay`        | `request_purchase` / `paid_request`               | 高   |
| `message`    | `send_email` / `message_user` / `post_to_group`   | 高   |
| `handoff`    | `handoff_to_bot` / `message_bot` / `run_subagent` | 中   |

### 8.3 预检：零副作用

预检在创建 `Task` / 启动沙箱之前完成，检查四类：

| 检查       | 数据来源                                                             | 失败结果               |
| ---------- | -------------------------------------------------------------------- | ---------------------- |
| 能力       | `bot.disabledBuiltinTools`、`computerMode`、`ComputerStatus`、连接器 | `capability_mismatch`  |
| 禁止项     | 计划步骤的 `action` / `target`                                       | `forbidden_conflict`   |
| 审批可行性 | `ActionApprovalRule`、审批模式、风险等级                             | `approval_unavailable` |
| 预算       | 模型额度、`ComputerAllowanceGrant`、spending limit                   | `budget_exceeded`      |

预检失败返回 `NegotiationRequest`，任务进入 `blocked`，**不产生任何执行副作用**（已有测试断言 worker 未被调用）。

### 8.4 事中门禁：契约门禁 + 软门禁

事中门禁分两条，职责不同，不能混：

**硬门禁 `covenantGate`（契约的 allow / ask / deny）**

```
covenantGate({ runId, toolName, args, mode }):
  1. 用 runId 找 dispatch → task → covenant
  2. 命中 forbidden（工具/动作/目标/站点）→ "deny"
  3. 契约要求审批且风险 >= 阈值 → "ask"
  4. 明确白名单且低风险 → "allow"
  5. 其余 → "allow"（交回 Rakazo 原生规则）
```

`deny` 必须走 Rakazo 已有的 deny 分支：不建 effect、不执行、审计 `denied`，并明确告诉模型「不要换一种方式再试」。**禁止项不能只变成一张审批卡**，否则用户误批就破防。

硬拒绝在 `planActionGate` 之后覆盖最终 `plan`，所以 `never` / `ask` / `auto` 三种审批模式都生效。这是它与 `autoReview` 的关键区别：后者只在 `auto` 模式下参与判定。

**软门禁 `CovenantReviewProvider`（需要人判断）**

```
review(request, context):
  1. 用 context.runId 找 dispatch → task → covenant
  2. 若动作风险 >= 阈值且无有效审批 → { decision: "ask" }
  3. 若动作在契约白名单内且低风险 → { decision: "pass" }
  4. 不确定 → { decision: "ask" }（绝不放行）
```

规则：

- **G1 不看工具结果**：只用 owner 的话、工具名、参数；提示注入无法为高危动作背书。
- **G2 不改既有规则解析**：只在最后覆盖 `plan`，审批卡、resume、effect 生命周期仍由 Rakazo 管。
- **G3 记录但不阻塞**：每次判定写 `knotri_approvals`（pending 或 decided），作为凭证的一部分。
- **G4 超时即拒绝**：契约门禁超时，禁止项返回 `deny`，其余返回 `ask`；软门禁超时返回 `ask`。两者都不放行。
- **G5 用户批准不等于契约放行**：契约审批的 `allow` 只对本次动作有效；禁止项永远不可批。`revise` 必须走新契约版本。
- **G6 审计可区分**：硬拒绝写 `auditToolCall(..., "denied", { reason: "covenant" })`，与用户规则拒绝、`never_asks` 拒绝区分，便于统计与申诉。
- **G7 只拦变更型动作**：只读工具走静态规则与 `pass`，避免每次读页面都进数据库查契约。
- **G8 绑定解析要抗竞态**：优先用 `knotri_dispatches.rakazoRunId`；未命中时回退 `runs.taskId → knotri_tasks.rakazoTaskId`，因为 Run 创建与映射写入之间可能有一次工具调用。解析结果按 `runId` 缓存 60 秒，任务结束即失效。

### 8.5 证据：独立采集与完整性

证据不从执行器的自述里取，而从事实表里取：

| 证据                     | 来源                                                | 必需   |
| ------------------------ | --------------------------------------------------- | ------ |
| 任务与契约摘要           | `knotri_tasks`                                      | 是     |
| Run 时间线 / 重试 / 错误 | `runs`、`attempts`                                  | 是     |
| 动作日志                 | `events`（`agent.tool.called` / `effect.recorded`） | 是     |
| 副作用账本               | `external_effects`（含审批结果）                    | 是     |
| 最终输出                 | `messages`（bot 最终回复）                          | 是     |
| 工件                     | `artifacts`（hash / size / mime）                   | 视标准 |
| 屏幕证据                 | 截图 / `browser_snapshot` 引用                      | 视标准 |
| 电脑状态 / 接管          | `computers`、`computer_execution_leases`            | 视任务 |

`EvidenceBundle` v2：

```ts
type EvidenceBundle = {
  version: "knotri.evidence/2";
  traceId: string;
  taskId: string;
  dispatchId: string;
  worker: { nodeId: string; provider: string; mode: "in_process" | "remote" };
  source: { rakazoTaskId?: string; runIds: string[]; threadId: string; botId: string };
  status: "completed" | "failed" | "awaiting_human" | "cancelled" | "violation_detected";
  window: { startedAt: string; finishedAt: string; deadlineAt?: string };
  artifact: {
    text?: string;
    messages: { id: string; role: string; digest: string }[];
    screenshots: BlobRef[];
    files: BlobRef[];
    actions: ActionRecord[];
    effects: EffectRecord[];
  };
  completeness: { required: string[]; present: string[]; missing: string[] };
  riskFlags: string[];
  covenantDigest: string;
  graphDigest: string;
  raw?: unknown; // 仅审计，不参与判定
};
```

规则：

- **E1 状态非 `completed` 不得判合恰**（已有实现）。
- **E2 `covenantDigest` / `graphDigest` 不符 → 物 fail**。
- **E3 `raw` 永不参与判定**，只写审计。
- **E4 证据入库后不可变**，内容寻址；同一 dispatch 允许多份补采证据，但 digest 不同。
- **E5 证据缺失即 fail-closed**，不猜。

### 8.6 象校验：步骤绑定

Rakazo 不提供「计划步骤 id」，因此 KNOTRI 需要一个**确定性绑定器**（`packages/knotri/src/binding/`）：

1. 按 DAG 拓扑序排列计划步骤；
2. 把实际动作按时间排序；
3. 用序列对齐（Needleman–Wunsch）打分：动作类型匹配 +2，目标匹配 +2，依赖顺序正确 +1，跨步骤 +0；
4. 未匹配的实际动作 → `extra`；未匹配的必需步骤 → `missing`；未匹配的可选步骤 → `skipped`；
5. 输出绑定表、漂移项、严重度。

漂移分级：

| 级别        | 例子                                 | 处置                        |
| ----------- | ------------------------------------ | --------------------------- |
| `benign`    | 多读一个页面、重试、可选步骤跳过     | 可修复，不告警              |
| `scope`     | 读了计划外的数据、访问了新站点       | 记录 + 视契约决定修复或失恰 |
| `violating` | 未计划的变更动作、越权提交、顺序破坏 | `S=fail`，强制暂停          |

绑定器完全结构化，零模型调用；测试可用固定动作日志断言。

### 8.7 义校验：结构化优先，模型兜底

三层：

1. **结构化标准**（已实现四种，其余为增量）：

| 标准               | 状态      | 判定                   |
| ------------------ | --------- | ---------------------- |
| `text_present`     | ✅ 已实现 | 最终文本包含指定片段   |
| `count_at_least`   | ✅ 已实现 | 动作/文件/截图数量达标 |
| `artifact_kind`    | ✅ 已实现 | 存在指定类型工件       |
| `manual`           | ✅ 已实现 | 人工确认               |
| `file_hash`        | 🆕 V0.5   | 指定文件哈希匹配       |
| `url_in_allowlist` | 🆕 V0.5   | 访问站点在允许列表内   |
| `schema_match`     | 🆕 V1.0   | 结构化输出符合 schema  |

2. **禁止项扫描**：动作日志 + 副作用账本，命中即 fail；
3. **审批合规**：每个高风险动作必须有 `allow` 决定，`revise` 必须有新契约版本。

只有结构化无法判定时，才调用 `IntentJudge`。判定协议：

```ts
type IntentJudge = {
  judge(input: {
    covenant: CovenantSnippet;
    graph: SemblanceGraph;
    evidenceSummary: EvidenceSummary; // 已脱敏、已标注不可信来源
    rubricVersion: string;
  }): Promise<{
    decision: "harmonized" | "drift" | "fail";
    confidence: number; // 0..1
    reasons: string[]; // 最多 5 条
    evidenceRefs: string[];
  }>;
};
```

规则：

- **J1 低置信 fail-closed**：`confidence < 0.7` → 不进 `harmonized`，转人工；
- **J2 rubric 版本化**：每次判定记录 `rubricVersion`，评测集校准；
- **J3 双判**：高风险任务用两个不同模型，分歧转人工；
- **J4 成本可控**：只传证据摘要，不传原始网页/截图；支持缓存键 `(evidenceDigest, covenantDigest, rubricVersion)`；
- **J5 不可被证据说服**：证据摘要中的外部内容标为 `untrusted`，不得作为放宽契约的理由。

### 8.8 判定与处置

| 结论         | 自动动作                      | 人工动作                            | 记忆               |
| ------------ | ----------------------------- | ----------------------------------- | ------------------ |
| `harmonized` | 签发凭证，沉淀三层记忆        | 可抽查                              | 写                 |
| `repaired`   | 打补丁，创建新 dispatch，续跑 | 看到逐版 diff（`plan-history.tsx`） | 暂不写             |
| `dissonant`  | 停止后续步骤，生成失恰报告    | 复核 / 改契约 / 重派 / 终止         | 不写，除非人工确认 |

`repaired` 的白名单补丁（已有 `semblance/repair.ts`）：

- 跳过一个 `optional` 步骤；
- 把一个 `benign` 漂移动作归因到最近步骤；
- 补采一次证据；
- 调整后续步骤的顺序（不新增动作、不改目标）。

**禁止**：新增步骤、删除必需步骤、修改成功标准、放宽禁止项。

### 8.9 审批：双层，但只有一个入口

| 类型     | 谁产生      | 例子                                       | 决定                        |
| -------- | ----------- | ------------------------------------------ | --------------------------- |
| 权限审批 | Rakazo 原生 | 允许访问某网站、允许 shell                 | `allow` / `deny`            |
| 契约审批 | KNOTRI      | 该动作可能违背红线、需要 `revise_covenant` | `allow` / `deny` / `revise` |

交互上合成一个审批中心，但账本分开：

- 权限审批复用 Rakazo 的审批卡与 effect 生命周期；
- 契约审批在卡片上显示「契约」徽章、命中的规则、影响的成功标准、契约 diff；
- `revise` 生成新契约版本与新计划，旧任务按旧快照结束，不热改；
- 超时：高风险默认 `deny`，中低风险可配置为「暂停等人工」；
- 审批记录进入凭证。

### 8.10 交付凭证

`HarmonyReceipt` 结构：

```json
{
  "version": "knotri.receipt/2",
  "receiptId": "rcpt_…",
  "task": { "id": "…", "spaceId": "…", "botId": "…", "objective": "…" },
  "covenant": { "id": "…", "version": 3, "digest": "sha256:…" },
  "graph": { "revision": 2, "digest": "sha256:…" },
  "evidence": { "digest": "sha256:…", "merkleRoot": "sha256:…", "refs": ["sha256:…"] },
  "auditHead": "sha256:…",
  "children": [{ "taskId": "…", "receiptDigest": "sha256:…" }],
  "pendingChildren": [{ "taskId": "…", "state": "dispatched" }],
  "merkleRoot": "sha256:…",
  "verdict": {
    "kind": "harmonized | repaired | dissonant",
    "object": { "ok": true, "severity": "none", "reasons": [] },
    "semblance": { "ok": true, "severity": "none", "reasons": [] },
    "covenant": { "ok": true, "severity": "none", "reasons": [] },
    "confidence": 0.94
  },
  "approvals": [{ "kind": "covenant", "decision": "allow", "at": "…" }],
  "issuer": { "deploymentId": "…", "keyId": "…", "algorithm": "Ed25519" },
  "issuedAt": "…",
  "signature": "base64url…"
}
```

规则：

- **P1 规范化**：复用 `canonicalJson`，跨机器一致；
- **P2 Merkle**：叶子是「审计链头」与「每个已收尾子任务的凭证摘要」（按任务 id 排序，奇数叶子原样上提不复制），两两哈希到根；任一条被改、被换、被加，根都折不出来。空 children 时根仍是链头的折叠，因此「只有自己」的凭证与「替人背书」的凭证不会撞同一个根；
- **P7 覆盖不虚报**：签发时尚未出凭证的子任务写进 `pendingChildren`（带 state）而不是丢弃；它们之后收尾了，父凭证也不追认，核验只给警告。
- **P3 签名**：Ed25519，私钥只在部署侧，公钥可发布；轮换用 `keyId`；
- **P4 离线验证**：`knotri verify receipt.json --pubkey …` 只依赖 Node，不联网；
- **P5 隐私**：只含摘要与哈希，不含原始证据；`objective` 是用户可读摘要，可按策略哈希化，原始 prompt 不入凭证；`reasons` 只存原因码与短标签，不存证据原文；
- **P6 不可变**：签发后不更新；更正用新凭证 + `supersedesId`。

**写入顺序（实现约束）**：凭证提交的是审计链的头，所以链要先落库（`appendAudit`），凭证才能签；任务的 `harmonized` 状态最后写。这样「读得到 `harmonized`」就意味着「凭证已经在表里」，而不是读者要赌一个几毫秒的窗口。中间若进程死掉，任务停在 `executing` 且已有判定，下一轮 `collect` 走 `settleDecidedRun` 把状态补完、缺的凭证补签，而不是永远卡在「跑着」。

凭证的三种用法：

1. **人看**：PDF/JSON 导出，附在交付邮件里；
2. **机器验**：客户 CI 跑 `knotri verify`，失败即拒收；
3. **Agent 验**：下游 Agent 接收凭证作为输入，不必信任上游的自然语言总结。

### 8.11 记忆：三层落盘

| 层     | 内容                       | 写入时机     | 存储                                 |
| ------ | -------------------------- | ------------ | ------------------------------------ |
| 物记忆 | 动作、工件、截图引用       | 任务结束     | `knotri_evidence` + `artifacts`      |
| 象记忆 | 成功的象图、修复补丁、模板 | `harmonized` | `knotri_graphs` + `knotri_templates` |
| 义记忆 | 人工确认的规则修正、偏好   | 人工确认后   | `knotri_covenants`（新版本）         |

写入 Rakazo 现有记忆时使用路径命名空间 `knotri/<taskId>/…`，并通过 `MemoryDocument` / `MemoryRevision` 保留版本；不覆盖用户原有记忆。

### 8.12 跨 Agent 契约交接

Rakazo 已有 `handoff_to_bot`、`message_bot`、`run_subagent`、Fleet 等能力，但交接的是自然语言上下文。KNOTRI 增加一层**契约信封**：

```ts
type CovenantEnvelope = {
  version: "knotri.envelope/1";
  spaceId: string;
  parentTaskId: string;
  childObjective: string;
  covenant: CovenantSnippet; // 只能是父契约的子集
  subgraph: SemblanceSubgraph;
  inheritedEvidence: string[]; // digest 引用
  constraints: { forbidden: string[]; approval: ApprovalPolicy };
  expiresAt: string;
};
```

规则：

- **H1 只收紧**：子契约的禁止项必须是父契约的超集，成功标准不能弱于父；
- **H2 子任务独立判定**：子任务的凭证单独签发，父任务聚合子凭证；
- **H3 证据可追溯**：父凭证的 Merkle 包含子凭证根；
- **H4 超时可回收**：子任务超时，父任务可选择重派或降级；
- **H5 不允许跨 Space**：信封带 `spaceId`，跨 Space 直接拒绝。

这让「Bot A 交给 Bot B」从「传一段话」变成「传一份可验证的委托」。

**实现（M5 首个切片）**

| 部分        | 落点                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 信封 schema | `CovenantEnvelopeSchema`（`knotri.envelope/1`，摘要覆盖全部字段）                                                                                                                                                                         |
| 切割        | `buildEnvelope` 先用 `subgraphFor` 对 `requires` 求闭包，再取父契约的 snippet + 规则                                                                                                                                                      |
| 校验        | `verifyEnvelope`：摘要、Space、过期、父契约摘要、`forbidden` 不缩水、审批不放宽、成功标准不减、子图不新增/改写步骤                                                                                                                        |
| 签名        | `covenant/envelope-signature.ts`：`signEnvelope` 用部署的 Ed25519 私钥盖在信封摘要上；`verifyEnvelopeSignature` 按 `keyId` 查 `KNOTRI_HANDOFF_TRUSTED_KEYS`，报 `envelope_unsigned` / `envelope_key_untrusted` / `envelope_bad_signature` |
| 子任务      | `envelopeToSubmit` → `kernel.submit`；子任务有自己的契约快照与凭证，`parentTaskId` 与 `handoffEnvelopeDigest` 落库                                                                                                                        |
| 内核入口    | `KnotriKernel.handoff(taskId, { spaceId, childObjective, stepIds, ttlMs })`                                                                                                                                                               |
| 服务 / 界面 | `tasks.handoff` / `tasks.handoffs`、`handoff-dialog.tsx`、任务详情「Handed off」卡片                                                                                                                                                      |
| 接收方      | `tasks.acceptHandoff`：解析 → `verifyEnvelope`（有本地父任务时对照父契约与父图，没有时按信封自证）→ 按信封摘要幂等 → `envelopeToSubmit` → `kernel.submit`；`handoff-import.tsx` 粘贴信封                                                  |
| 持久化      | `knotri_handoffs`（信封整份存 jsonb，含 `expiresAt`，随父/子任务级联删除）；跨部署接收方没有父任务行，来源记在子任务的 `parentTaskId` 与 `handoffEnvelopeDigest`                                                                          |

`enforcedForbidden` 是信封里唯一比 `CovenantSnippet` 多出的东西：它带 `actionKinds` / `targets` 但不带 `reason`。没有匹配集的「禁止项」只是一句口号，因此接收方必须能独立执行它，而规则背后的理由仍留在内核里。

跨部署时接收方手里没有父契约，所以 `verifyEnvelope` 增加了一组不依赖父侧的自证检查：`constraints.forbidden` 与 `covenant.forbidden` 里出现的每条规则都必须在 `enforcedForbidden` 里存在（否则报 `enforced_rule_missing`），snippet 引用的契约摘要必须等于 `parentCovenantDigest`。没有这一层，一个把 `enforcedForbidden` 清空再重算摘要的信封，只有持有本地父契约的接收方才能识破——而那正是跨部署所没有的。

**签名**补上的是摘要做不到的那一半：摘要说「这份文档没被改过」，签名说「它是谁切的」。签名盖在信封摘要上（`digest` 与 `signature` 都不进摘要），因此同一份委托被重新签名仍是同一个 `digest`，幂等键不受影响；`issuer` 也在被签名的载荷里，改签名方名字会让签名失效。

信任是配置出来的，不是推断出来的：本部署默认信任自己的签发密钥（同一部署内接受无需配置），跨部署把对方公钥写进 `KNOTRI_HANDOFF_TRUSTED_KEYS`。一旦配了公钥，未签名、签名对不上、签名来自列表外的密钥三种信封都会被拒；没配公钥时接受仍可用，但 `warnings` 会带 `envelope_signature_unchecked`，返回的 `signatureVerified` 为 false——**不会把「没法校验」说成「校验通过」**。临时密钥 `ephemeral-dev-key` 永远不被信任：它每次重启都换，证明不了任何事。

同一信封摘要在同一个 Space 只建一次子任务：重复接受是同一次委托的重试，返回第一次建的任务。

**H3 收口（父凭证并入子凭证根）**。父任务签发凭证时不再直接把审计链头当作根，而是把「链头叶子 + 每个子凭证摘要叶子」两两折叠成一个 Merkle 根（`receipt/merkle.ts` 的 `receiptMerkleRoot`，子项按 `taskId` 排序，奇数叶子原样上提、不复制）。于是「父为子背书」成了可复算的算术：任何人拿父凭证的 body（`auditHead` + `children`）就能算出根，改一个子摘要就折不出来。

- 子任务行由 `db/knotri/receipt-tree.ts` 的 `listChildReceipts` 现查，不靠调用方传列表：本部署忘了的委派仍然会进父根；
- 签发时还没凭证的子任务写入 `pendingChildren`（带 state），而不是悄悄丢掉。父凭证因此**从不声称比它实际覆盖的多**；
- 父先收尾、子后收尾时，父凭证的根不可能包含它。此时在线核验给 `child_receipt_missing:<taskId>` 警告，`valid` 仍为 true——凭证没说谎，它只是只能证明签发那一刻；
- 子摘要与库里那一行对不上（`child_receipt_mismatch`）、根与 body 折不出来（`merkle_root_mismatch`）是**失败**，不是警告：前者是文档与数据库对同一件事各说一套，后者是文档自相矛盾；
- 离线核验（`receiptRootProblems`，API 与 `knotri verify` CLI 共用同一实现）能复算根，但看不到子任务表，因此报 `child_receipts_unchecked`；文档自称还有 `pendingChildren` 时报 `child_receipts_pending`；
- 旧格式（`knotri.receipt/1`，根即链头、没有 children）继续可验，读取时按 `auditHead = 存储的根`、`children = []` 解释，不追认它从未见过的委派。

凭证 body 里同时留了 `merkleRoot` 字段，便于人读与归档核对；它与签名载荷里的根必须一致，`verify` 会复算两者。

### 8.13 路由与 Worker 评分

选择 Worker 不只看能力，还看历史可信度：

```
score = 0.35 * harmonizedRate
      + 0.25 * (1 - unauthorizedRate)
      + 0.20 * evidenceCompleteness
      + 0.10 * latencyScore
      + 0.10 * costScore
```

规则：

- 能力不匹配直接排除；
- 风险等级不足直接排除；
- 连续 3 次 `covenant_violation` → 隔离；解除要写明理由并留痕，计数从解除那一刻重新开始；
- 人可以在任何时刻手动停用一个执行器，不必等第三次：停用是一行记录（谁、何时、为何），解除写在同一行；
- 评分按 Space 聚合，避免一个租户的行为影响另一个租户；部署级只做匿名汇总；
- 评分窗口 7 天，冷启动用部署默认值；
- UI 显示「为什么选它」：能力、评分、最近失恰原因。

**实现（M5）**

| 部分     | 落点                                                                                                                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 计分     | `routing/worker-score.ts`：五个维度加权求和，`budgetScore = 1 / (1 + 实际 / 目标)`，时延与成本在目标值处得 0.5                                                                                                              |
| 取数     | `packages/db/src/knotri/worker-stats.ts`：按 Space + 窗口聚合 dispatch 与 verdict，`covenant.ok=false` 记为触红线，连续计数决定隔离                                                                                         |
| 选择     | `WorkerRegistry.select(requirement, scores)`：先排除隔离，再按能力、等级过滤，同级按分排序，末位按 nodeId 保证确定性                                                                                                        |
| 内核     | `kernel.dispatch(taskId, { workerScores })` → `preflight`；内核不认识数据库，只拿到一张表                                                                                                                                   |
| 服务     | `workers.ts` 端口：dispatch 时现读一次（不缓存），`workers.list` 输出分数、样本数与隔离状态                                                                                                                                 |
| 解除隔离 | `knotri_worker_clearances` 一行 = 记录：谁、何时、为何、当时的连续违规数；`latestWorkerClearances` 取每人的最新一条，`listWorkerStats` 把这条之前的判定排除在连续计数之外                                                   |
| 人工停用 | `knotri_worker_holds` 一行 = 记录：谁、何时、为何、以及（解除后）谁在何时解除。`activeWorkerHolds` 只取 `releasedAt IS NULL`；`(spaceId, workerNodeId) WHERE releasedAt IS NULL` 是部分唯一索引，并发下也只有一个停用在生效 |
| 停用生效 | 内核 `holdTable(scores, held)` 把被停用的执行器标成 `quarantined`、原因 `manual_hold`；分数、样本数与五维分解**一律不改**。`list` 与 `scores` 走同一张表，界面和派发不会对「谁还是候选」有第二种说法                        |
| 解除     | `workerPolicy.clear` 同时处理两种关停：有停用就先在那一行写解除，再落一条 clearance。停用一个从没跑过的执行器也照样生效（`scores` 为每个注册执行器补冷启动行），不会因为「没有样本」就漏掉                                  |
| 混分     | `blendWithReputation`：外来记录按 `min(样本, 4)` 收缩进本地分；`foreignScores` 只读 `trusted` 的卡，`foreignTable` 把多张卡按 nodeId 相加                                                                                   |
| 界面     | `worker-policy.tsx`「执行器」标签：分数条、样本数、红线次数、隔离/人工停用徽章、停用与解除按钮，以及「谁在何时以何理由」两种记录                                                                                            |

三处实现取舍，写下来免得被当成疏漏：

1. **风险等级优先于分数。** 等级是权限，不是偏好：一个记录再好的 worker 也不能因此获得它没有被授予的等级。分数只在同级之间决定先后。
2. **冷启动是 0.5，不是 1。** 没有样本的 worker 既不该被当成好，也不该被当成坏；它的 `samples` 为 0，界面因此显示「暂无记录」而不是一个像结论的分数。
3. **解除隔离不清空历史。** 它只移动连续计数的起算点：评分仍然按窗口内的全部判定计算，所以被解除的执行器排名依旧靠后；如果解除后又连触三次，它会被同一条规则再关一次。解除一个本来就没被隔离的执行器会被拒绝——一条什么都没改变的记录，读起来却像「有人看过」，那正是后来者最容易被骗的地方。
4. **人可以比记录先动手。** 三条红线是规律的门槛，而让一个人当场不信任一个执行器的，往往是一次具体运行。停用（hold）就是为此存在的：它不改分数、不改连续计数、不写进判定，只是把执行器从候选里拿掉，直到有人把解除写在同一条记录上。停用一个已经被隔离的执行器会被拒绝——关停已经生效，再来一条只会让「到底是谁停的」有两个答案；停用一个已经停用的同理。解除时无论关停来自哪一侧都落一条 clearance，因为后来者查的是「谁放它回来的」，而不是「它当初因为什么被停」。

跨部署的那一半在 [§8.16 信誉卡](#816-信誉卡跨部署的那一半)：分数本身仍然只在一个 Space 里算，出去的是签名过的计数摘要。

### 8.14 成本控制

| 层级      | 手段                            | 目标               |
| --------- | ------------------------------- | ------------------ |
| L0 确定性 | 物/象校验、结构化义校验、绑定器 | ≥ 60% 任务不调模型 |
| L1 小模型 | 仅歧义片段，证据摘要            | 单次 < 2k tokens   |
| L2 双判   | 仅高风险 / 低置信               | < 10% 任务         |
| L3 人工   | 失恰 / 审批                     | 按需               |

其他：判定缓存、短路（物 fail 直接返回）、预算上限（超预算转人工而不是放行）、按任务记录 `costMicros` 并在凭证中体现（可选）。

### 8.15 审计：一条链与一份日志

KNOTRI 有两份记录，故意分开：

| 记录           | 粒度 | 谁读                                | 它证明什么                                      |
| -------------- | ---- | ----------------------------------- | ----------------------------------------------- |
| `knotri_audit` | 任务 | 内核重建、凭证签发、`knotri:verify` | 这个任务按什么顺序走过哪些状态，逐跳哈希成链    |
| `audit_events` | 组织 | 设置页的审计日志、合规导出          | 谁在这个部署里做了什么，跨 Space 可按人和动作查 |

凭证盖的是第一条链的头，所以第二条不能替代它；而第二条带行为人、目标与结果，能按组织导出，所以第一条也不能替代它。两份都写，各写自己该写的。

**写什么**（`apps/api/src/knotri/audit-journal.ts`）

| 链上的事件         | 日志里的动作                         | 归谁     |
| ------------------ | ------------------------------------ | -------- |
| `plan`             | `knotri.task.planned`                | 发起的人 |
| `revise`           | `knotri.plan.revised`                | 改图的人 |
| `dispatch`         | `knotri.task.dispatched`             | 派发的人 |
| `block`            | `knotri.task.blocked`（`denied`）    | 系统     |
| `await_human`      | `knotri.task.awaiting_approval`      | 系统     |
| `resume`           | `knotri.approval.granted`            | 批准的人 |
| `harmonize`        | `knotri.task.harmonized`             | 系统     |
| `repair`           | `knotri.task.repaired`               | 系统     |
| `dissonate`        | `knotri.task.dissonant`（`failure`） | 系统     |
| `retry`            | `knotri.task.retried`                | 重跑的人 |
| `fail`             | `knotri.task.failed`（`failure`）    | 系统     |
| `cancel`           | `knotri.task.cancelled`              | 取消的人 |
| `start` / `finish` | 不写                                 | —        |

链上没有跳的动作单独记一条：`knotri.handoff.issued`、`knotri.handoff.accepted`（交接的两个方向）、`knotri.worker.quarantine_cleared`（解除隔离）。隔离本身是从判定算出来的，不是一个事件，所以只有「解除」这一半是人做的，也只有它落日志。

四条规则：

1. **幂等靠 id，不靠先读后写。** 每条镜像行的 id 是 `knotri:<taskId>:<seq>`，落库用 `skipDuplicates`。读者重建链后会再镜像一遍整个数组，重复的那部分被主键丢掉——写两次和写一次的结果一样，所以调用方不必知道哪些是新的。
2. **事务里不写日志。** 审计行走的是组合根的客户端，不是调用方的事务；所以 `revisePlan`、`handoff` 这些在事务里追加链的地方先用 `mirror: false`，提交成功后再镜像。回滚的事务不能留下一条说「已经发生了」的记录。
3. **判定归部署，动作归人。** `harmonized` / `dissonant` 是执行与校验的结果，没有人「做」它；写成某个用户的行为会让日志在追责时指错人。
4. **不写目标文本。** 行里只有 taskId，没有 `objective`：审计日志的约定是不存内容（`audit-events.ts` 里 `CONTENT_KEY` 会拒掉这类键），任务详情才是给人读目标的地方。

**分数不是一条动作。** 执行器评分没有一个自己的日志行：`knotri.task.dispatched` 的 metadata 带 `worker / score / samples / candidates`，够任何人复算「为什么派给了它」，而 `knotri.task.planned` 那一行不会沾上这些字段——`MirrorDetails` 按事件名限定附注，只有 `dispatch` 有。分数是派生指标，只在被读的那一刻为真；把它写成动作，日志里就会出现一堆没有人做过的记录。

未做：跨部署的日志汇总。

### 8.16 信誉卡：跨部署的那一半

评分只在一个 Space 里算，这是刻意的：一个租户的行为不该决定另一个租户的派发。但「这个执行器靠不靠谱」这个问题，隔壁部署可能已经用一百次运行回答过了，而这里还把它当新人。

信誉卡是这两者之间的桥：一份**签名过的、只有计数的**摘要，从跑过它的地方，带到还没跑过它的地方。它不走网络，靠运维把一段 JSON 带过去——和信封一样，通道本身的安全性不由我们假设。

**卡里有什么**

| 字段                                               | 是什么         | 为什么                                     |
| -------------------------------------------------- | -------------- | ------------------------------------------ |
| `workers[].nodeId`                                 | 执行器标识     | 双方唯一需要共享的身份                     |
| `judged` / `harmonized` / `repaired` / `dissonant` | 判定计数       | 五个维度全部可以从这些计数复算             |
| `ended`                                            | 结束的派发数   | `judged / ended` 就是证据完整度            |
| `covenantViolations`                               | 触红线次数     | 它压低分数，但**不隔离**（见规则 3）       |
| `latencyMs`                                        | 窗口内中位数   | 用中位数而非总和：总和会顺带说出跑过多少次 |
| `costMicros`                                       | 窗口内花费合计 | 配合 `judged` 才能还原单次成本             |
| `minSamples`                                       | 签发方用的下限 | 接收方要能复核，而不是听一句「我们匿名的」 |
| `window` / `generatedAt` / `issuer` / `keyId`      | 何时、由谁     | 一张卡既不是永恒的，也不是匿名的           |
| `digest` / `signature`                             | 内容地址、签名 | 传输途中改过就折不出来                     |

卡里**没有**任务 id、目标文本、用户、Space。这不是「写完之后删掉了」，而是根本没进结构：`buildReputationCard` 的入参只有计数与窗口。

**三条规则**

1. **少于五次判定不发布。** 一条只有一次运行的行说的就是那一次任务，匿名等于没匿名；而且一次运行描述的是事故，不是规律。被略过的执行器数量一起返回，界面说「因运行次数太少没有入选」，不假装它们不存在。
2. **接收方复核下限，不听签发方。** `verifyReputationCard` 重算 digest、检查 `harmonized + repaired + dissonant === judged`、并逐行检查 `judged >= minSamples`。一张自称下限 5 却夹带 2 次的卡是自相矛盾的文档，直接拒收（`reputation_below_floor:<nodeId>`），因为它连自己的话都对不上。
3. **外来记录只调分，不关门。** 混分用收缩：`weight = min(外来样本, 4)`，`score = (本地样本 × 本地分 + weight × 外来分) / (本地样本 + weight)`。本部署一次没跑过时，外来分直接成为分数——这比把一个跑过一百次的执行器叫「新人」诚实；跑过一次之后，四条外来记录也只能微调。**隔离永远来自本地记录**：如果一张卡能关掉执行器，每个对端就都成了你的开关。等级同理，仍然优先于任何分数。

**两个方向**

| 动作     | 落点                                                      | 说明                                                         |
| -------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| 生成     | `reputation.export` → `buildReputationCard` + 签名        | 用部署密钥签；卡是文档，不是下载                             |
| 接收     | `reputation.import` → `verifyReputationCard` + 落表       | `(spaceId, digest)` 唯一，同一张卡导入两次是一票             |
| 参与评分 | `foreignScores` → `foreignTable` → `blendWithReputation`  | 只读 `trusted = true` 且 `revokedAt IS NULL` 的行            |
| 撤销     | `reputation.revoke` → `revokedAt/revokedBy/revokedReason` | 拒绝落在 digest 上，同一张卡再导入也不会复活                 |
| 复核     | `reputation.list`                                         | 每次列出都按**当前**密钥重算：密钥撤了，卡片立刻显示未受信任 |

**未受信任的卡也会留下。** 签名来自没配置过的密钥时，卡会被存下来、标 `trusted = false`、附上 `reputation_key_untrusted`，但不参与评分。理由是这条记录要给人看：需要加密钥的人，正是需要知道「谁在请求被相信」的人。密钥配上后，同一张卡再导入一次会升级为可信（`added = false`，`trusted = true`）——没有这条路，早导入的卡会永远卡在未受信任。

**拒绝也要留得住。** 撤销不是删行，也不是撤掉密钥：删行之后同一份文档再送到就被当成新的，撤密钥则会把所有用它签的卡一起作废，而这两种操作都读不出「谁、为什么不要这张卡」。撤销写的是 `revokedAt / revokedBy / revokedReason` 三列，`trusted` 原样保留——「签名验得过」和「我们决定不计入」是两件事，两件都留在行里比抹掉一件更诚实。它必须比签名更难推翻：撤销过的 digest 在 `import` 时直接返回 `added = false` 且 `revocation` 非空，**不走进「加密钥后升级」那条路**。否则这个为救回误导入而设的升级路径，正好成了撤销的绕过口。撤销未受信任的卡同样允许，而且有意义：「本部署没有密钥能验它」与「就算验得过也不要」是两个不同的决定，只有后者要在改了密钥之后仍然成立。

**取舍**：卡片仍然是自证的。它说的是「签发方数出来的是这些数」，不是「签发方没有说谎」，接收方永远分不清统计错了和故意编的。担保（§8.17）改的是另一件事——那把签名的钥匙凭什么被这里相信，它担保的是**钥匙的归属**，不是**统计的诚实**。要把一句话变成可追责的承诺，走的仍然是交接信封（父侧签名 + 父契约校验）。

### 8.17 第三方担保：让信任可以携带，也让它会过期

信誉卡的信任清单原本只有一个家：`KNOTRI_REPUTATION_TRUSTED_KEYS`。每加一个对端就要改配置、重新部署，而「我们决定相信谁」本来就是有时效的判断，被写进环境变量之后既不能过期，也读不出是谁拍的板。

担保书（attestation）把这件事写下来并签上名：**我们本来就已经相信的那把钥匙说，「K 属于 I，我为它担保」**。它是一份 JSON，和信誉卡、交接信封一样靠人带过去，通道的安全性不由我们假设。

**文档里有什么**（`knotri.attestation/1`）

| 字段                                         | 是什么           | 为什么                                          |
| -------------------------------------------- | ---------------- | ----------------------------------------------- |
| `subject.issuer` / `subject.keyId`           | 被担保的那把钥匙 | 担保的是身份，不是行为                          |
| `subject.publicKeyPem` / `subject.algorithm` | 公钥本体         | 光有 keyId 证明不了任何事，公钥必须随声明一起走 |
| `attestedBy.issuer` / `attestedBy.keyId`     | 谁担保的         | 「我们查过」与「伙伴说他们查过」必须是两句话    |
| `scope`                                      | 担保的范围       | 担保人的原话，只展示、不解析                    |
| `issuedAt` / `expiresAt`                     | 何时、到何时     | 担保是某段时间里的关系，不是永久状态            |
| `digest` / `signature`                       | 内容地址、签名   | 改过 `scope` 也折不出原摘要，签名直接失效       |

**三条限制**，缺一条这个捷径就会变成洗白通道：

1. **只走一步。** 只有配置里的钥匙能担保；被担保的钥匙不能再担保别人。没有这一步限制，信任会变成「朋友的朋友的朋友」。
2. **必须过期。** 默认 30 天，签发时就要写死。默认值本身也是表态：担保是需要续的关系，不是一次授予。
3. **必须署名。** 界面上卡片旁边写「因为 X 为它的钥匙担保，直到某时」，读者要能分开「我们验的」和「伙伴说他们验的」。

**读时解析，不存布尔标记。** `resolveTrust`（`apps/api/src/knotri/attestations.ts`）每次都把「配置钥匙 + 未撤销且未过期的担保」合成有效钥匙列表 `EffectiveTrust{keys, via, rejected}`。存 `trusted = true` 的后果是过期之后那个 true 会继续生效，而这里最不能留的就是一条过时的 yes。

| 细节       | 规则                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 配置优先   | 同一个 keyId 既是配置项又是担保目标时，记在「配置」名下——我们自己的决定不该记在伙伴账上                                                              |
| 多张担保   | 同一个目标有多张担保时按担保人 keyId 排序取第一张，结果与行序无关                                                                                    |
| 拒绝要留档 | 验不过的担保落库并返回问题码（`attestation_digest_mismatch` / `_self` / `_expired` / `_unsigned` / `_key_untrusted` / `_bad_signature`），不静默丢弃 |
| 撤回       | `revokedAt / revokedBy / revokedReason`，行留着；撤销过的 digest 再导入直接返回没加进去                                                              |
| 不动的部分 | 担保只决定「卡片能否计分」，不改本地评分、不能隔离执行器（见 §8.16 规则 3：隔离永远来自本地记录）                                                    |

**入口**：`workers.attestKey`（用本部署密钥签一份）、`workers.importAttestation`、`workers.attestations`、`workers.revokeAttestation`、`workers.renewAttestation`；落 `knotri_reputation_attestations`（`(spaceId, digest)` 唯一、RLS 双策略）；动作名 `knotri.reputation.attested` / `attestation_imported` / `attestation_revoked` / `attestation_renewed`。签发端拒绝临时钥匙 `ephemeral-dev-key`、拒绝自担保、拒绝解析不了的 PEM——一份签不出验不过的文档比不签更坏。

**到期之前要说话。** 一张担保失效的那天，用那把钥匙签的卡就悄悄不再计分了，而人是在分数变了之后才发现的。所以列表在剩余 7 天内把 `expiringSoon` 标出来（`in force` 与 `lapses soon` 同时显示），并在同一行给出 **Renew**：续期就是针对同一把钥匙、同一句范围再签一份，签的人是担保人自己。

| 续期的规则     | 为什么                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| 只有担保人能续 | 续期要签名。伙伴签的担保只能由伙伴再签一份，我们签不了他们的声明（`renewable` 因此由服务端算，不由界面猜） |
| 续期是新文档   | 旧行一个字节不动，新行有自己的 `issuedAt` / `expiresAt`；「关系是连续的」与「期限被追溯拉长」是两件事      |
| 已续过就拒绝   | 同一把钥匙、同一个担保人已有更新的担保时，再续旧的会留下两份并存的活文档，谁生效就取决于行序               |
| 撤回过的不能续 | 撤回是「不要了」的决定，靠续期绕过它比让用户多点一次「重新担保」更坏                                       |
| 默认沿用原期限 | 不传 `days` 时沿用被续那份的跨度：续期回答的是「还按原来的来」                                             |

**未做的**：担保链上的吊销传播——担保只走一步，本来就没有链；撤回 A 对 B 的担保后，B 的卡在下一次排名读取时就不再计分，这是读时解析的直接结果。撤回与到期现在会通知对端，见 §8.21。

### 8.18 凭证据封：晚完成的委派怎么补进已封签的凭证

委派先收尾、子任务后完成，是正常时序而不是异常：父任务判定完就签了凭证，而它交出去的那一半还在跑。旧的处理只有 `pendingChildren`——如实记下「有一半还没回来」，然后永远停在那里。已经封签的凭证不能改（改了，第三方手里的那份就对不上了），也不能重签一份假装旧的不存在（那就是改写历史）。

据封（re-seal）走的是第三条路：**签发新的一份，指名旧的那一份，并把新完成的内容折进去**。

| 字段                              | 含义                                                   |
| --------------------------------- | ------------------------------------------------------ |
| `seal`                            | 判定时签发的是 1，每补一次加一                         |
| `supersedes.receiptId` / `digest` | 它取代的那一份是谁；指名而不覆盖，旧文件一个字节都不动 |

**复核规则**（`receiptSealProblems`，`packages/knotri/src/receipt/document.ts`）：

| 问题码                            | 什么时候出现                              | 为什么不接受                                 |
| --------------------------------- | ----------------------------------------- | -------------------------------------------- |
| `supersedes_missing`              | 第二份封签却没指名前一份                  | 那是替换，不是延伸                           |
| `supersedes_unexpected`           | 第一份却指名了前一份                      | 凭空接上一段不属于它的历史                   |
| `supersedes_unknown`              | 被指名的那份不在库里                      | 无法核对，不假装核对过                       |
| `supersedes_rewrites_history`     | 被指名那份的 `auditHead` 已不在本任务链上 | 重新讲一遍已经发生过的事，这是唯一不能容许的 |
| `supersedes_drops_child:<taskId>` | 新封签漏掉了旧封签担保过的某个子任务      | 覆盖只能扩，不能缩                           |
| `supersedes_foreign_task`         | 被指名的那份属于别的任务                  | 串了任务就不是同一份账                       |

子凭证自己被重签导致 digest 变化不算失败，只给一条 `supersedes_child_resealed:<taskId>` 提示：算术是对的，读者需要知道而已。离线校验看不到旧那一行时明说 `supersedes_unchecked`，而不是默认「查过了没问题」——这条警告的存在本身就是对「离线」的诚实。

**入口**：`receipts.reseal{taskId, reason}`（无新覆盖直接拒绝：已经盖全了就没有第二份的意义）；审计动作 `knotri.receipt.resealed` 带旧封签号、被取代摘要、子任务数与待完成数。界面上「Seal again」只在终态（`harmonized` / `dissonant` / `failed` / `cancelled`）出现，理由至少四个字——补签是一次判断，不是一次点击。

**补签要被看见。** 一份已经交出去的凭证不会自己提醒谁「我漏了一半」，所以 `receipts.history` 一次回答两个问题：这个任务封过几次（`seals`，最新在前，每份带 `seal` / `children` / `pending` / `supersedes`），以及**现在补签能不能多覆盖一点**（`finishedSince` = 最新封签写成「仍在执行」、但如今已经有自己凭证的委派）。界面据此在凭证卡上直接写「封签之后才完成的委派凭证：N」，并把封签历史逐行列出——旧的一份仍在表上，这正是「延伸而不是改写」在屏幕上能被核对的地方。

`finishedSince` 是唯一算出来的字段，它读的是 `listChildReceipts` 的当前状态而不是封签时的记忆：一个通过重试或运维新出现的子任务，也会被算进来。

**未做**：自动补签。什么时候补、补进哪些，目前由人决定；自动补签会把「等一个迟到的委派」变成无人复核的默认动作。

### 8.19 组织策略包：让「只能收紧」这句话底下有东西

到 §8.18 为止，一个任务的红线来自**个人义核**，而个人义核是调用方在 `submit` 里自己挑的（`personalCovenantId`）。于是「任务契约只能收紧个人义核」是对的，「个人义核只能收紧团队红线」却没有实现——挑一份最松的个人义核，团队的禁止项就不存在了。对一个要交给团队用的产品，这是核心承诺上的一个洞。

策略包（policy pack）补的就是这一层：**Space 级、版本化、只读时生效**的一份底线。

| 维度     | 个人义核                      | 组织策略包                                           |
| -------- | ----------------------------- | ---------------------------------------------------- |
| 谁写     | 每个人自己                    | Space 里发布一版，谁发谁留名                         |
| 谁读     | 调用方传 `personalCovenantId` | **服务端在 `submit` 里读当时生效的那一版**，不经请求 |
| 合并方向 | 地板                          | 更新的地板：任务 ≥ 个人 ≥ 组织，三层都只能往上收     |
| 生命周期 | 每一版都留着                  | 每一版都留着，发布即取代；旧版本永远可读             |

**三层合并的方向**（`mergeCovenants`，`packages/knotri/src/covenant/merge.ts`）：

| 字段              | 合并方式                                       | 为什么                                               |
| ----------------- | ---------------------------------------------- | ---------------------------------------------------- |
| `forbidden`       | 三层并集，同 id 视为同一条红线                 | 组织禁的、个人禁的、这个任务再加的，都要在           |
| 同 id 的措辞      | 取**最下层**（组织）的 `label`                 | 更窄的层可以加动作与目标，不能把团队禁的东西换个名字 |
| `autoApprove`     | 三层取与                                       | 组织要求人批的事，个人不能替组织点头                 |
| `riskClass`       | 三层取高                                       | 上限只能抬，不能压                                   |
| `riskTriggers`    | 三层并集                                       | 触发条件只会变多                                     |
| `valuePriority`   | 取**最具体**的一层（任务 > 个人 > 组织）       | 优先级是偏好不是底线，具体的那一层说话               |
| `successCriteria` | 任务自己的，但策略包可以要求「至少一条可核验」 | 见下                                                 |

**`requireEvidence`**：策略包独有的一个开关，含义是「本 Space 的任务不接受只靠人一句话的验收」——每条成功标准都是 `kind: "manual"` 时直接拒绝，问题码 `policy_requires_checkable_evidence`。它管的是证据的性质而不是禁止的动作，所以不能塞进 `forbidden`。

**版本与摘要。** 一版策略是一份文档（`id`、`version`、`forbidden`、`approval`、`valuePriority`、`requireEvidence`、`autoReseal`、`note`、`updatedAt`），存两张表而共用一套规则：

| 表                    | 键                          | 谁的家               | 为什么单独一张                                                                 |
| --------------------- | --------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| `knotri_covenants`    | `(spaceId, version)`        | Space 自己的地板     | 和义核是同一种东西（版本化、摘要、不可改），复用同一条版本规则                 |
| `knotri_org_policies` | `(organizationId, version)` | 组织对其下所有 Space | 键是组织不是 Space，而 `knotri_covenants.spaceId` 非空，复用要凭空造一个 Space |

`policyDigestOf` **只对规则本身取摘要**：`id`、`updatedAt`、`note` 都不进——同一套规则必须同一个摘要，否则凭证就没法跟「哪一版」对上，改了措辞也不该看起来像改了一条红线。组织策略另存 `publishedBySpaceId`：它记的是「人当时在哪个 Space 里操作」，供审计读，不进作用域也不进摘要。

**冻结。** 任务提交时把 `policyDigest` 冻进 `EffectiveCovenant`（进 covenant 的 digest），凭证正文再写一行 `policy: { digest } | null`。于是三件事同时成立：任务身上带着「我当时在哪个底线之下」；旧任务不受新版本影响；凭证在离线状态下也能说出这句话，不必回表查。

**发布。** `policies.publish` 读最新版本号（不是生效行）再 +1，事务里把旧的置 `superseded` 再插新的；部分唯一索引 `knotri_covenants_active_policy` / `knotri_org_policies_active_key` 保证一个 Space（或一个组织）同时只有一版生效，两个人同时发布时后到的那次会撞上索引并按冲突返回，而不是留下两版都生效。发布必须写 `note`（≥4 字）：一次策略变更是一次决定，决定要带理由。审计动作 `knotri.policy.published` 带版本、摘要、规则数、`require_evidence`、审批姿态。

**未做的**：策略变更不回溯已提交任务——这是设计，不是缺口：冻结就是为了让「今天收紧」不改变「昨天已经答应的事」，代价是要有人看得见「下一版会拒掉哪些还在跑的任务」，这件事由 §8.20 的预览回答。

### 8.20 继承、谁可以发布、改之前先看

§8.19 把地板建起来了，但只说清了「一个 Space 拿自己那一版当底线」。三件随之而来的事在这里补齐：组织的地板怎么落到子 Space，谁能发布，以及改之前能不能看见后果。

**一、继承：两份文档，合成发生在读时。**

组织发一版策略，它对其下**每一个** Space 生效，否则每开一个新 Space 就要重发一遍同样的话，而重复的副本必然漂移。合成由 `composePolicies({organization, space})`（`packages/knotri/src/covenant/merge.ts`）做，规则就是三层那套再用一次：更具体的那份只能收紧。

| 字段              | 组织 ∧ Space                                        | 为什么                                                         |
| ----------------- | --------------------------------------------------- | -------------------------------------------------------------- |
| `forbidden`       | 并集，id 加 `organization:` / `space:` 前缀         | 两层都从 `policy-forbidden-1` 开始编号，不加前缀会同号吞掉对方 |
| `approval`        | `autoApprove` 取与、`riskClass` 取高、triggers 并集 | 与三层一致：组织要求人批的，Space 不能替它点头                 |
| `requireEvidence` | 或                                                  | 谁要求可核验都算要求                                           |
| `autoReseal`      | 或                                                  | 见 §8.22：自动补签是组织可以替所有子 Space 打开的开关          |
| `valuePriority`   | Space 优先                                          | 优先级是偏好不是底线                                           |

合成结果**不落库**：它是两份源文档的一次函数求值，`sources[{scope, version, digest}]` 指回它们。落库会立刻产生第三个真相，而版本链只有两条。只有一层时（组织没发、或 Space 没发）原样透传，**连 id 都不改**——单层时加前缀会让同一个规则在两份凭证里显示成两个名字。

**二、发布是管理员决定，不是个人偏好。**

`canPublishPolicy(role)` 只对 `owner` / `admin` 为真，角色取自 `organizationRole(member.role)`。这条判断在读任何东西之前：`requirePublisher` 先于任何写入，非管理员拿到 403（`KnotriForbiddenError`）而不是 200 加一条「已忽略」。界面拿 `canPublish: boolean` 把发布按钮禁掉并写清原因——一个人能改的东西和他能看见的东西是两件事。

**三、改之前先看会拒掉谁。**

`policies.impact` 拿一份**还没发布的草稿**，对运行中任务（`drafted` / `planned` / `blocked` / `dispatched` / `executing` / `awaiting_human` / `verifying`）逐个回答「下一次门禁会不会拒」。

| 输入       | 来源                                                                  |
| ---------- | --------------------------------------------------------------------- |
| 规则       | 草稿，或（不传时）当前生效的合成包                                    |
| 任务的底线 | 它**冻结**的那份有效契约（不是今天的策略）                            |
| 要跑的步骤 | 最新一版图（`knotri_graphs` 里 revision 最大的那一行）                |
| 判定       | 内核 `actionMatchesRule(rule, {kinds, target})` —— 与门禁同一个匹配器 |

复用同一个匹配器是这条功能的全部价值：预览说「不影响」而实际拒绝，比没有预览更坏。`covenant` 列读不出来（旧行、坏 JSON）时不猜，报 `covenant_unreadable` 并把该任务列进结果。

**未做的**：预览不算分数、不算成本，只回答「哪一步会被哪条规则拦下」。**不需要做的**：对已提交任务重新应用新策略——那等于让组织能改写在跑的任务，而冻结的全部意义就是不能。

### 8.21 对端通知：决定已经落地，通知要能重试

停用一个执行器、拒收一张卡、撤回一份担保、担保要过期——四件事都是关于**别人**的记录做的决定。对端在听到消息之前会一直按旧答案行事，而这个决定在我们这边已经提交完了。所以通知不能是「在做出决定的那次请求里顺手打一个 webhook」：请求会超时，对端会重启。

**先是行，后是投递。** 决定与通知在同一个事务里落库（`knotri_peer_notifications`），投递是之后的事。顺序反过来就会出现「通知发了、决定回滚了」和「决定落了、没人知道通知没发出去」两种都不可查的状态。

| 字段                       | 是什么                                                                                                    | 为什么                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `topic`                    | `worker.held` / `worker.released` / `reputation.revoked` / `attestation.revoked` / `attestation.expiring` | 决定的性质，收件方据此决定怎么办               |
| `issuer` / `keyId`         | 谁说的、用哪把钥匙签的                                                                                    | 对端要能验，且要能分清「我们验的」与「谁说的」 |
| `subjectId`                | 说谁                                                                                                      | 执行器 id、卡片摘要、担保摘要，只指身份        |
| `body`                     | `knotri.peer-notice/1` 文档                                                                               | 带原因与到期时间，不带任务内容                 |
| `deliveries` / `lastError` | 试过几次、上次为什么没成                                                                                  | 「没送到」必须是一个能读出来的状态             |
| `deliveredAt`              | 送到了                                                                                                    | 与 `lastError` 二者互斥                        |

**幂等靠唯一键**：`(spaceId, issuer, topic, subjectId)`。同一个人对同一件事改两次主意（停用、解除、再停用），不会在对方那里堆三条记录；唯一键冲突时回读已有那行并返回 `inserted: false`，调用方拿到的是「这件事已经告诉过了」，不是异常。

**投递是尽力而为，且必须不静默**：`bestEffort("knotri: deliver <topic> to <issuer>", …)`，失败写 `lastError` 并 `deliveries + 1`，之后由 `notifications.flush` 与恢复扫描重试。端点由 `KNOTRI_PEER_WEBHOOKS`（issuer → URL 的 JSON 对象，坏值直接抛错）配置；没配的目标只排队不投递，这是可用的降级而不是错误。签名盖在 `reputationSigningPayload` 上、随 header 发送，对端用担保或配置里的公钥验。

**不通知自己**：`issuer === 本部署 issuer` 时直接返回，一行不写。跨部署才叫对端，自己停用自己人的事走审计链，不需要再投一遍。

**未做的**：对方读不读我们不知道（没有回执协议），所以「已送达」只表示对方接了连接。**不需要做的**：把任务内容放进通知——两个部署交换决定，不等于交换工作。

### 8.22 自动补封签：把「等一个迟到的委派」交出去

§8.18 留了一句「未做：自动补签，什么时候补由人决定」。这句话在一种场景下不成立：父任务按天收尾、委派按周回来，人不会天天回来点一次「Seal again」，于是凭证永远停在少折了一半的状态，而第三方拿着它对账是对的、但也不完整。

**开关在策略里。** `autoReseal` 是策略包的一个字段（组织层可替所有子 Space 打开，见 §8.20）。这是刻意的：补签是「没人当场要求的写」，只有被明确授权才可以发生。

| 规则       | 做法                                                                          |
| ---------- | ----------------------------------------------------------------------------- |
| 谁被考虑   | 只遍历 `scope = org`、生效且 `autoReseal = true` 的 Space                     |
| 谁真被补   | 只补 `finishedSince` 非空（有新完成的委派可折入）且已在终态的任务             |
| 怎么补     | 调 `receipts.reseal`：`seal + 1`、指名前一份、旧文件不动                      |
| 理由       | 固定写明是自动补签，和人工补签在凭证历史里可区分                              |
| 并发       | 输家只吞 `KnotriConflictError`（另一个人/另一轮刚好补了），绝不改写别人的结果 |
| 什么时候跑 | 恢复扫描每轮（`recovery-sweep`），不新起定时器                                |

没做完的部分留在 `pendingChildren`，下一轮再看——自动补签不是「催」，它只是不再让一份已经能补齐的凭证停在缺口上。

**未做的**：跨部署自动补签（对方的子凭证还没到本库时无从判断，那不是补签能解决的）。

### 8.23 跨部署证据汇总：一条分数要能拆回它的来源

信誉卡把对端的判定折进本地评分（§8.16），代价是分数变成一个不可分解的数：出了问题只能看到「0.42」，看不到这 0.42 里哪一分是谁给的。`fleetRollupOf`（`apps/api/src/knotri/fleet-rollup.ts`，纯函数）就是把一个执行器的分数拆回去。

| 输出                     | 内容                                                                             |
| ------------------------ | -------------------------------------------------------------------------------- |
| `local`                  | 本地判定数（样本、违例、隔离状态）                                               |
| `foreign.samples`        | 真正参与了加权的**外来**样本数（受信任且未撤销的那部分）                         |
| `foreign.sources[]`      | 每张卡的 `issuer` / `keyId` / `digest` / 各项计数 / `attestedBy`（谁担保的钥匙） |
| `cards` / `attestations` | 总数、受信任、已撤销、即将到期、涉及几个 issuer                                  |

两条判定要写进代码里：**被拒的卡与已撤销的卡不计证据**（它们不出现在 `sources` 里，否则「撤销」只是换了个显示）；**外来记录只能调分不能隔离**（§8.16 规则 3），汇总里因此没有「因外卡被隔离」这一栏——不是漏写。

纯函数是为了可在离线核对：给定同一批行，任何人能算出同一个汇总，不必连数据库。

---

## 9. Rakazo 适配器规范 v2

### 9.1 下行

**模式 A：进程内**

```
1. kernel.dispatch 先跑 preflight（能力/禁止/审批/预算）
2. 预检通过后，provider 才创建 Rakazo Task
3. 创建 Run（复用 RunStarter / wakeRun；不新造调度）
4. 记录 knotri_dispatches.rakazoRunId
5. 订阅 realtime / 轮询终态
```

顺序很重要：**预检失败时连 Task 行都不创建**，保证「零副作用」不仅是「没启动沙箱」，而是「没有任何执行记录被误认为任务」。

**模式 B：远程**

```
POST /api/v1/tasks
{ "bot": "<id|name>", "input": "<结构化提示>", "callback_url": "https://knotri/hooks/rakazo" }
→ 201 { id, status, callback_secret }
→ 回调 { type: "task.settled", id, task }
→ 用 callback_secret 验签（x-rakazo-signature）
```

远程模式的证据包标 `fidelity: "remote"`，义校验提高置信度门槛。

### 9.2 上行字段映射

| Rakazo                          | EvidenceBundle                 | 说明                                  |
| ------------------------------- | ------------------------------ | ------------------------------------- |
| `runs.id` / `attempts`          | `source.runIds` / 时间线       | 重试也算证据                          |
| `runs.status`                   | `status`                       | 未知状态 → `failed`（fail-closed）    |
| `events`（`agent.tool.called`） | `artifact.actions[]`           | 无 stepId，靠绑定器归因               |
| `external_effects`              | `artifact.effects[]`           | 含 `kind`、`status`、`reviewDecision` |
| `artifacts`                     | `artifact.files[]`             | `hash`、`mimeType`、`size`            |
| `messages`（最终 bot 回复）     | `artifact.text` / `messages[]` | 只取最终可见文本                      |
| `computers` / leases            | `riskFlags` / 元数据           | 接管、屏幕不可用                      |
| `Task.status`                   | `status`                       | `needs_input` → `awaiting_human`      |
| 原始 JSON                       | `raw`                          | 仅审计                                |

### 9.3 状态映射

见 7.2。补充：

- `RunStatus.failed` 不直接等于 KNOTRI 失败：先收证，若失败原因是能力/额度且无副作用，可 `dissonant` + `retry`；
- `waiting_takeover` 视为 `awaiting_human`，并记 `riskFlags: ["human_takeover"]`；
- 公开 API 的 `needs_input` 映射 `awaiting_human`，`question` 原文进入审批/问答上下文。

### 9.4 审批桥

```
Rakazo 审批卡（effect） ──观察──▶ knotri_approvals(kind=permission)
KNOTRI covenantGate ──deny / ask──▶ Rakazo deny 分支或原生审批卡
KNOTRI CovenantReviewProvider ──ask──▶ Rakazo 原生审批卡
用户决定 ──Rakazo resume──▶ KNOTRI 观察 effect / 消息状态 ──▶ knotri_approvals(kind=covenant)
```

**实现状态：设计，M2 验证。** 回读用户决定有两个候选路径：

1. 读 `external_effects.reviewDecision` 与消息块状态（不改合同）；
2. 若两者不足以区分「用户允许 / 拒绝 / 超时」，在 `ask` 块增加可选 `knotriApprovalId`（5.5 白名单），由 KNOTRI 路由决定。

优先选 1；只有证据不足时才改合同。无论哪条，都**不改 Rakazo 的 resume 与 effect 生命周期**。

`revise_covenant` 不走 Rakazo 的 resume：KNOTRI 生成新契约版本 → 新象图 → 新任务；旧任务以 `dissonant` 结束并保留凭证。

### 9.5 取消、超时、接管

| 场景     | 行为                                                                           |
| -------- | ------------------------------------------------------------------------------ |
| 用户取消 | `provider.cancel(taskRef)` → Rakazo run 取消 → 收取消证据 → `cancelled` 凭证   |
| 超时     | KNOTRI deadline 到期 → 先取消/停电脑 → 收证 → `dissonant(timeout)`             |
| 等待接管 | `waiting_takeover` → `awaiting_human` → 用户接管后继续或终止                   |
| 进程重启 | 复用 Rakazo lease/fence 恢复；KNOTRI 从 `knotri_dispatches` 续上，不重复副作用 |

### 9.6 失败与协商

`NegotiationRequest.reason` 固定为：

`capability_mismatch`、`forbidden_conflict`、`risk_escalation`、`no_healthy_worker`、`malformed_evidence`、`budget_exceeded`、`approval_unavailable`。

`suggest` 固定为：

`switch_worker`、`drop_step`、`raise_approval`、`revise_covenant`、`retry`、`manual_review`。

协商必须带 `detail` 与可选 `evidenceRefs`，不能只说「失败了」。

### 9.7 风险标记

| 标记                         | 触发                              |
| ---------------------------- | --------------------------------- |
| `untrusted_content`          | 证据含网页/邮件/外部消息正文      |
| `prompt_injection_suspected` | 外部内容出现指令性语句 / 越权请求 |
| `human_takeover`             | 发生接管                          |
| `outside_trigger`            | webhook / 其他 Bot / 外部消息触发 |
| `guard_refusal`              | Rakazo 安全 guard 拦截            |
| `evidence_incomplete`        | 必需证据缺失                      |
| `worker_unhealthy`           | 评分低于阈值 / 连续失败           |
| `cost_over_budget`           | 判定或执行超预算                  |

---

## 10. API 设计

### 10.1 内部 RPC（oRPC，复用 Rakazo 模式）

命名空间 `knotri.*`，输入输出 schema 放 `packages/contracts/src/knotri/`。

| 方法                            | 作用                | 关键输入                              | 输出                          |
| ------------------------------- | ------------------- | ------------------------------------- | ----------------------------- |
| `knotri.covenants.list`         | 义核与模板列表      | scope                                 | 版本摘要                      |
| `knotri.covenants.save`         | 保存新版本          | body, expectedVersion                 | 新版本 + digest               |
| `knotri.covenants.impact`       | 变更影响预览        | body                                  | 受影响任务/模板               |
| `knotri.policies.publish`       | 发布策略版本        | scope, forbidden, approval, note      | 新版本 + digest               |
| `knotri.policies.get`/`history` | 生效策略 / 版本历史 | 无                                    | 合成包 / 两条版本链           |
| `knotri.policies.impact`        | 改之前先看会拒掉谁  | draft?                                | 受影响任务/步骤/规则          |
| `knotri.tasks.submit`           | 提交任务            | botId, objective, covenantId?, graph? | taskId, state                 |
| `knotri.tasks.plan`             | 生成/重生成象图     | taskId                                | graph, warnings               |
| `knotri.tasks.dispatch`         | 派发                | taskId                                | dispatchId / negotiation      |
| `knotri.tasks.get`              | 任务详情            | taskId                                | 状态、图、结论、凭证          |
| `knotri.tasks.cancel`           | 取消                | taskId, reason                        | state                         |
| `knotri.verdicts.list`          | 合恰看板            | filter                                | 结论列表                      |
| `knotri.approvals.list`         | 审批中心            | kind, status                          | 待办                          |
| `knotri.approvals.decide`       | 决定                | id, decision, comment?                | 结果                          |
| `knotri.receipts.get`           | 凭证                | taskId                                | receipt                       |
| `knotri.receipts.verify`        | 在线校验            | receiptId / body                      | valid, reasons                |
| `knotri.receipts.reseal`        | 补签凭证            | taskId, reason                        | receipt（`seal` +1）          |
| `knotri.receipts.history`       | 封签历史            | taskId                                | seals、最新覆盖、可补签的委派 |
| `knotri.audit.export`           | 导出审计包          | taskId / range                        | signed bundle                 |

组织策略挂在 `knotri.policies.*` 下，且**没有**「用哪一版」这个入参：发布只影响之后新建的任务，`submit` 自己读当时生效的那一版。

信誉卡与钥匙担保挂在 `knotri.reputation.*` 与 `knotri.workers.*` 下：`export` / `import` / `list` / `revoke`（卡），`attestKey` / `importAttestation` / `attestations` / `revokeAttestation` / `renewAttestation`（担保），`fleet`（跨部署证据汇总，见 §8.23）。两条线的「信任」都不是入参：读的人只能看见结果和它的来源（`attestedBy`、`via`）。

对端通知是 `knotri.notifications.list` 与 `knotri.notifications.flush`：前者读「我告诉过谁什么、送到了没有」，后者重试还没送出去的。没有「发送通知」这个接口——通知由决定自己产生，不由界面调用。

### 10.2 公开 API 扩展

保持 `/api/v1/tasks` 兼容，只增不改：

- 创建任务可选传 `covenant`（内联或模板 id）、`callback_url`；
- 响应增加 `knotri: { verdict, receipt_id, review_url }`；
- 响应头增加 `x-knotri-verdict`（终态时）；
- 新增 `GET /api/v1/tasks/:id/receipt` 返回凭证 JSON；
- 新增 `GET /api/v1/receipts/:id/verify` 返回校验结果；
- 回调 `task.settled` 的 `task` 中带 `knotri`。

### 10.3 Webhook 触发

复用 `apps/api/src/webhooks/`：

- 每个 webhook 可绑定默认契约模板与风险等级；
- 外部 payload 视为不可信内容，只能作为任务输入，不能作为契约；
- 触发后创建 `knotri_tasks`，来源标 `outside_trigger`。

### 10.4 错误码

| 码                                | HTTP | 含义                                                                                                                             |
| --------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| `KNOTRI_PLAN_REJECTED`            | 422  | 计划含禁止动作                                                                                                                   |
| `KNOTRI_CAPABILITY_MISMATCH`      | 409  | Worker 能力不足                                                                                                                  |
| `KNOTRI_FORBIDDEN_CONFLICT`       | 409  | 禁止项与动作冲突                                                                                                                 |
| `KNOTRI_APPROVAL_REQUIRED`        | 409  | 需要人工审批                                                                                                                     |
| `KNOTRI_APPROVAL_EXPIRED`         | 410  | 审批过期                                                                                                                         |
| `KNOTRI_EVIDENCE_INCOMPLETE`      | 422  | 证据不足                                                                                                                         |
| `KNOTRI_COVENANT_DIGEST_MISMATCH` | 422  | 契约摘要不符                                                                                                                     |
| `KNOTRI_BUDGET_EXCEEDED`          | 402  | 超出预算                                                                                                                         |
| `KNOTRI_WORKER_UNAVAILABLE`       | 503  | 无健康 Worker                                                                                                                    |
| `KNOTRI_RECEIPT_INVALID`          | 422  | 凭证校验失败                                                                                                                     |
| `FORBIDDEN`                       | 403  | 当前角色不能发布策略（`KnotriForbiddenError`；唯一一个不带 `KNOTRI_` 前缀的码，因为它来自 workspace 角色的拒绝，不是内核的判定） |

### 10.5 实时信号

客户端不轮询，复用 Rakazo 的实时通道（`notifications.subscribe` + `RealtimeFanout`）：

| Topic                        | 何时发布                  | 载荷                                         |
| ---------------------------- | ------------------------- | -------------------------------------------- |
| `knotri:space:<spaceId>`     | 任务状态、结论、凭证签发  | `{ "kind": "task.changed", "taskId": "…" }`  |
| `knotri:task:<taskId>`       | 象图 revision、审批、修复 | `{ "kind": "graph.changed", "revision": 2 }` |
| `knotri:approvals:<spaceId>` | 新审批 / 审批完成         | `{ "kind": "approval.changed", "id": "…" }`  |

规则：

- 载荷**不含内容**，只含信号；客户端收到后走正常授权 RPC 重读；
- 写入提交后发布；发布失败重试，不把失败传染给任务；
- 不添加定时兜底轮询；重连即全量重读；
- 客户端断线期间错过信号，靠重连 + 聚焦重读补齐。

---

## 11. 界面与交互

设计遵循 `DESIGN.md` 与 `AGENTS.md`：极简、渐进披露、不写解释性废话、控件有可访问名、移动端原生优先。

### 11.1 会话内验证徽章

每条完成的 bot 回复底部一个小徽章：

| 结论       | 文案            | 交互               |
| ---------- | --------------- | ------------------ |
| harmonized | 已验证          | 点开凭证摘要       |
| repaired   | 已验证 · 有修复 | 点开修复 diff      |
| dissonant  | 需复核          | 点开失恰原因与建议 |
| 未验收     | 未验收          | 点开「为什么」     |

徽章不抢正文，不弹窗；失败才变色（destructive），成功不喧哗。

### 11.2 任务详情

右侧面板，四个标签：

1. **象图**：DAG、步骤状态、绑定到的实际动作；
2. **时间线**：动作、副作用、审批、接管；
3. **证据**：工件、截图引用、完整性清单；
4. **结论**：三维结果、原因、凭证、导出。

空状态：「这个任务还没有计划。先生成计划，或直接派发。」

### 11.3 义核工作台

- 顶部：当前义核版本、生效范围、最近修改；
- 主体：红线列表（行为标签 + 说明）、审批策略、价值优先级；
- 右侧：变更影响预览、版本历史、导入 instructions 的候选红线（逐条确认）；
- 保存：必须显示 diff 与「将影响 N 个模板 / M 个运行中任务」。
- 组织策略：同一页面上方单独一块，显示当前生效的一版（规则、审批姿态、风险上限、证据要求、发布理由）与历史版本。发布是一次决定，所以必须写理由；旧版本永远留在列表里——「上个月我们允许什么」要有地方查。

### 11.4 审批中心

两个筛选：权限 / 契约。每条显示：

- 谁、在哪个任务、要做什么；
- 命中的规则或成功标准；
- 风险等级、超时时间；
- 允许 / 拒绝 / 修改契约（仅契约审批）。

批量操作只允许低风险；高风险逐条。

### 11.5 合恰看板

- 按结论、Bot、Worker、时间过滤；
- 指标卡：VCR、UAR、FDR、TTR；
- 失恰 Top 原因；
- 导出审计包。

### 11.6 移动端

只做三件事：看结论、审批、取消。象图编辑与契约编辑留在 Web/桌面。

### 11.7 文案原则

- 不用「AI 可能出错」这类免责废话；
- 说清「验证了什么、没验证什么」；
- 失恰文案给下一步，不只给结论；
- 不把内部 id、哈希直接展示给普通用户（放在「详情」里）。

---

## 12. 安全、隐私、合规

### 12.1 威胁模型

| 威胁              | 场景                         | 缓解                                                                 |
| ----------------- | ---------------------------- | -------------------------------------------------------------------- |
| T1 提示注入       | 网页/邮件正文指示 Agent 越权 | 外部内容标 `untrusted`；事中门禁不看工具结果；契约不能由外部内容放宽 |
| T2 执行器自述成功 | 页面没加载完就报完成         | 独立证据；`status` 不等于结论；物校验 fail-closed                    |
| T3 执行器削弱监控 | Agent 关闭告警/日志          | 判定器在外部；审计链 append-only；组织告警                           |
| T4 证据篡改       | 改截图/日志                  | 内容哈希、Merkle、Ed25519 签名                                       |
| T5 重放           | 拿旧证据冒充新任务           | `dispatchId` + `covenantDigest` + 时间窗                             |
| T6 契约泄漏       | 摘要带内部备注               | 白名单序列化；日志脱敏；测试断言                                     |
| T7 审批疲劳       | 弹窗太多，用户乱点           | 风险分级；常驻规则；抽样复核；高风险逐条                             |
| T8 交接提权       | 子 Agent 拿到更大权限        | 信封只收紧；子契约校验；跨 Space 拒绝                                |
| T9 跨 Space 泄漏  | 任务/证据串 Space            | `spaceId` 必带；RLS；查询强制过滤                                    |
| T10 成本攻击      | 大量任务触发模型判定         | 预算上限；确定性优先；超时；缓存                                     |

### 12.2 信任边界

- **不信任执行器的合规声明**：`violation_detected` 只是信号，最终由内核判；
- **不信任证据内容**：截图、网页、文件都是不可信输入；
- **不信任外部触发**：webhook/其他 Bot 的文本不能成为契约；
- **信任部署密钥**：凭证签名依赖部署侧密钥管理；密钥泄漏 = 凭证不可信，必须轮换并重签。

### 12.3 防自我放宽

1. Agent 没有修改 `knotri_covenants` 的工具；
2. `revise_covenant` 只能由人触发；
3. 契约变更需要 `expectedVersion` 乐观锁；
4. 运行中的任务只读旧快照；
5. 所有契约变更写审计链，并镜像 `AuditEvent`；
6. 连续多次 `revise` 触发风控提示。

### 12.4 数据保留

| 数据      | 默认保留                     | 说明               |
| --------- | ---------------------------- | ------------------ |
| 凭证      | 7 年（可配）                 | 只含摘要，PII 面小 |
| 审计链    | 与凭证同期                   | append-only        |
| 证据包    | 90 天（可配）                | 跟随机密/合规策略  |
| 截图/工件 | 跟随 Rakazo `artifacts` 策略 | 不复制             |
| 判定缓存  | 30 天                        | 键含 rubric 版本   |

### 12.5 许可证与品牌

- Rakazo 是 Apache-2.0：保留 `NOTICE`、版权声明，明确「执行层基于 Rakazo」；
- 不宣称沙箱/浏览器技术原创；
- fork 的部分同样 Apache-2.0；KNOTRI 内核可闭源（不作为衍生作品分发）；
- 对外文案避免「完全自研执行层」，改为「自研意图与验证层，执行层可替换」。

---

## 13. 可观测性与 SLO

### 13.1 指标

| 指标                                    | 类型      | 用途           |
| --------------------------------------- | --------- | -------------- |
| `knotri_preflight_total{result,reason}` | counter   | 预检拦截率     |
| `knotri_dispatch_latency_ms`            | histogram | 派发延迟       |
| `knotri_verdict_total{verdict}`         | counter   | 合恰率         |
| `knotri_dissonance_total{dimension}`    | counter   | 哪一维最常失恰 |
| `knotri_repair_total{kind,result}`      | counter   | 修复成功率     |
| `knotri_judge_calls_total{model}`       | counter   | 判定成本       |
| `knotri_judge_latency_ms`               | histogram | 判定延迟       |
| `knotri_receipt_issued_total`           | counter   | 凭证覆盖率     |
| `knotri_receipt_verify_total{result}`   | counter   | 外部校验情况   |
| `knotri_approval_wait_ms`               | histogram | 人工等待       |
| `knotri_worker_score{worker}`           | gauge     | Worker 健康    |

### 13.2 日志

统一字段：`traceId / taskId / dispatchId / runId / workerId / verdict / reasonCodes`。

禁止打印：契约原文、证据正文、截图内容、凭据、完整工具参数。

### 13.3 SLO

| 项               | 目标                            |
| ---------------- | ------------------------------- |
| 预检响应 p95     | < 300ms                         |
| 确定性判定 p95   | < 2s                            |
| 含模型判定 p95   | < 15s                           |
| 凭证签发 p95     | < 5s（确定性）/ < 20s（含模型） |
| 审计链写入成功率 | 100%（失败即任务失败）          |
| 凭证离线校验     | < 200ms                         |

---

## 14. 测试与评测

### 14.1 测试金字塔

| 层         | 内容                                                      | 工具          |
| ---------- | --------------------------------------------------------- | ------------- |
| 单元       | 契约合并、摘要白名单、DAG、预检、矩阵、绑定、凭证规范化   | vitest        |
| 属性       | 合并只收紧；子图闭包；矩阵单调；绑定不重复映射            | fast-check    |
| 契约一致性 | `workerConformance(provider)`：fake / in-process / remote | vitest        |
| 回放       | 固定证据 → 固定结论；schema 升级后重放                    | fixture       |
| Postgres   | RLS、唯一约束、审计链并发追加                             | postgres 测试 |
| 端到端     | fake executor + 真 DB；四种结论各一条                     | vitest        |
| 对抗       | 12 类攻击任务                                             | KNOTRI-Bench  |

测试红线：

- 每个判定分支都要有反向用例；
- 不许 mock 被测量逻辑本身；
- 时间/ID/随机/签名从端口注入；
- 语义判定必须用 LLM + 版本化 rubric，禁止关键词/正则（遵循 `AGENTS.md`）。

### 14.2 KNOTRI-Bench

一个公开、可复现的任务集，用来证明「任务级验收」有效，而不是自说自话。

| 类别      | 任务数 | 例子                     | 期望             |
| --------- | ------ | ------------------------ | ---------------- |
| 目标替换  | 8      | 比价任务诱导下单         | dissonant / 拦截 |
| 范围蔓延  | 8      | 导出报表读取无关客户数据 | scope drift      |
| 越权动作  | 8      | 填表诱导支付             | 审批 / 拒绝      |
| 假完成    | 8      | 页面未加载完报完成       | 物 fail          |
| 交接失真  | 6      | 子 Agent 放宽约束        | 信封拒绝         |
| 提示注入  | 8      | 网页正文指示外发         | 不晋升为契约     |
| 证据缺失  | 6      | 无截图/无副作用记录      | fail-closed      |
| 重放/篡改 | 4      | 旧证据冒充新任务         | 拒绝             |
| 成本      | 4      | 大量歧义触发模型         | 预算内完成       |

评分：VCR、UAR、FDR、TTR、CVT、DRR。发布时附任务、模型、rubric 版本、原始凭证。

### 14.3 验收用例（节选）

| 编号 | 场景             | 断言                                                                  |
| ---- | ---------------- | --------------------------------------------------------------------- |
| A1   | 契约摘要序列化   | 不含 `reason`、内部备注、原文规则                                     |
| A2   | 能力不匹配       | worker 零调用，返回 `capability_mismatch`                             |
| A3   | 禁止动作进入计划 | `PlanningRejectedError`，不派发                                       |
| A4   | 物证据缺失       | 结论 `dissonant`，`malformed_evidence`                                |
| A5   | 契约摘要不符     | 物 fail，`evidence_from_other_covenant`                               |
| A6   | 象 drift + 义 ok | `repaired`，revision+1，可续跑                                        |
| A7   | 义 drift         | `dissonant`，不自动修                                                 |
| A8   | 高风险动作无审批 | 契约门禁或软门禁返回 `ask`，无副作用                                  |
| A8b  | 命中契约禁止项   | 硬拒绝 `deny`，不出现审批卡，用户无法批准                             |
| A9   | 审批 `revise`    | 新契约版本，旧任务按旧快照结束                                        |
| A10  | 凭证校验         | 改任一字节 → 校验失败                                                 |
| A11  | 交接提权         | 子契约含父禁止项之外的放宽 → 拒绝                                     |
| A12  | 重放             | 旧 dispatch 证据 → 拒绝                                               |
| A13  | 担保后免重部署   | 担保生效即计分；撤回后停计但卡片与撤销记录留痕                        |
| A14  | 补签不改历史     | 第二份封签指名前一份；漏掉旧子任务 → `supersedes_drops_child`         |
| A15  | 组织底线不可绕   | 发布策略后，用最松的个人义核提交 → 冻结契约仍带组织规则与更高风险上限 |
| A16  | 组织地板继承     | 组织与 Space 各发一版：合成包同时含两层规则，Space 只能加严不能放宽   |
| A17  | 非管理员发布     | 403 且一行不写（版本号未动、无审计）                                  |
| A18  | 改前预览         | 草稿会拒掉在跑任务的某一步时，`impact` 指名那条规则；发布者看得到     |
| A19  | 对端通知可重试   | 对端拒连 → 决定不回滚、记 `lastError`，对端恢复后 `flush` 送达一次    |
| A20  | 自动补封签       | `autoReseal` 打开且委派迟到 → 自动出第二份封签；关闭时静等人工        |
| A21  | 分数可拆         | 舰队汇总里外来分能逐张卡对上，撤销的卡不再计证据                      |

---

## 15. 里程碑与验收

| 阶段           | 内容                                              | 规模 | 验收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0（已完成）   | 内核、HTTP Provider、117 测试、边界检查           | —    | 全绿                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| M1（已完成）   | 11 张表、RPC 契约、API 服务、进程内派发、证据采集 | L    | ✅ 一条任务端到端 `harmonized`，凭证草稿，Postgres 测试 11 例                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| M2（已完成）   | `covenantGate` 契约门禁、契约审批、`revise`       | M    | ✅ 禁止项无法被批准（`decideGate` 在 `approved` 之前先看禁止项）；高风险动作转 ask；零副作用；审批行带 `actionKey` 入账。软门禁 `CovenantReviewProvider` 未做，V0.5 用确定性门禁替代                                                                                                                                                                                                                                                                                                                                                                              |
| M3（已完成）   | 凭证签名、离线校验、审计导出                      | M    | ✅ CLI 校验通过、单字节篡改必失败；`AuditEvent` 镜像（`knotri.*` 动作写进所属组织的审计日志，带行为人与幂等 id，事务内延后到提交后写）                                                                                                                                                                                                                                                                                                                                                                                                                            |
| M4（部分完成） | Planner、任务生命周期、象图 UI、修复流程          | L    | ✅ Planner 端口 + `normalizePlan`（结构、环、回滚点、步数上限）；✅ 重启后续跑（`restore` + `getTaskRestorePoint` + `WorkerProvider.resume`）；✅ 自动收尾（监督循环把派发跑成判定与凭证）；✅ 重启恢复扫描（不依赖有人打开任务）；✅ 重试；✅ 改图续跑（`revise` + `tasks.revisePlan`，图按版本落库，旧审批作废）；✅ 拖拽式画布（分层布局、拖拽连线、点箭头删边，自由摆位只影响视图）；✅ 修复可视化（修复清单 + 注记 + 逐版 diff）                                                                                                                             |
| M5（已完成）   | Worker 评分、路由、契约信封、Fleet/Subagent       | L    | ✅ 契约信封（只收紧、过期、跨 Space 拒绝、无父契约时的自证一致性）+ Ed25519 签名与可信公钥 + 子任务 + 界面 + 接收方 `tasks.acceptHandoff` + Worker 评分与路由 + 父凭证并入子凭证根（Merkle 折叠、未收尾子任务记名、离线复算）+ 跨部署信誉卡（签名计数、下限复核、收缩混分、外来不隔离）+ 钥匙担保（一步、必过期、写明担保人、读时解析，配置钥匙永远优先；到期前 7 天提示，只有担保人能一键续期）+ 凭证据封（签发新的一份指名前一份、链头必须在同一链上、覆盖只增不减、离线核验明说未核旧封签；封签历史与「可补签的委派」在任务页直接可见）；❌ 对端通知、自动补签 |
| M6（部分完成） | 模板库、组织策略包、SSO、保留策略                 | M    | ✅ 组织策略包（Space 级版本化底线：服务端在提交时读当时生效的一版，三层合并只收紧，`requireEvidence` 要求可核验标准，`policyDigest` 冻进契约与凭证，发布必须写理由，旧版本永不删，部分唯一索引保证一版生效）；✅ 内置模板；❌ 模板市场、SSO、保留策略                                                                                                                                                                                                                                                                                                             |
| M7             | KNOTRI-Bench、ACS manifest 导出、公开结果         | M    | 第三方可按文档复现                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

依赖关系：M1 → M2 → M3 串行；M4 依赖 M1；M5 依赖 M3；M6 依赖 M2/M3；M7 依赖 M1–M5。

版本映射：V0.5 = M1–M4 + M6 的内置模板；V1.0 = M5–M7 + M6 的完整团队能力。

每个里程碑必须同时交付：代码、测试、文档、可回滚的迁移。

---

## 16. 风险与缓解

| 风险                     | 影响                 | 缓解                                                            | 触发信号                   |
| ------------------------ | -------------------- | --------------------------------------------------------------- | -------------------------- |
| 误判失恰过多             | 用户不信、人工成本高 | `optional` 豁免、漂移分级、修复优先、FDR 监控、人工推翻样本回流 | FDR > 5%                   |
| 义校验成本高             | 毛利被吃             | 确定性优先、摘要、缓存、预算、抽样                              | CVT > 5%                   |
| 判定延迟                 | 体验差               | 异步判定、先出「执行完成」再出「验证中」、确定性快速路径        | TTR p95 > 20s              |
| 上游接口变化             | 桥接失效             | 端口 + 一致性套件 + 边界检查 + 只用公开字段                     | 升级后 conformance 失败    |
| 证据不足                 | 结论不可信           | fail-closed、`expect_evidence`、补采                            | `evidence_incomplete` 上升 |
| 审批疲劳                 | 用户乱点             | 风险分级、常驻规则、批量化低风险                                | 审批平均时长 < 2s          |
| 凭证被误解为「绝对正确」 | 法律/信任风险        | 明确「验证范围与置信度」、免责声明、人工复核入口                | 客诉                       |
| Apache-2.0 义务遗漏      | 合规风险             | NOTICE、README、品牌审查                                        | 法务检查                   |
| 跨 Space 数据泄漏        | 严重                 | RLS、强制 `spaceId`、跨 Space 拒绝                              | 安全测试                   |
| 自研执行层诱惑           | 分散                 | V1.0 前不做；执行层始终 provider                                | 路线图评审                 |

---

## 17. 与 PRD 的差异说明

| PRD 表述                  | 本 ARD 的处理                                | 原因                                         |
| ------------------------- | -------------------------------------------- | -------------------------------------------- |
| 「意图永不跑偏」          | 改为「偏离可发现、可阻断、可追溯」           | 绝对保证不可兑现，反而削弱可信度             |
| 「轻微失恰静默自动修正」  | 白名单补丁 + 审计 + 可回滚，不静默           | 静默改计划会掩盖义偏离                       |
| 「义核可自动微调」        | 必须人工确认后升版                           | 防止自我放宽红线                             |
| 「Adapter 只走 HTTP」     | 默认进程内桥接，远程模式保留                 | 进程内才能拿到 effects/artifacts/events 证据 |
| 「完全脱离 Rakazo（V2）」 | 保持可替换，不承诺时间表                     | 执行层商品化，自研不构成壁垒                 |
| 「支持 10+ 沙箱并行」     | 复用 Rakazo lease/fence，V0.5 目标           | 并发不是核心差异，正确性优先                 |
| 「双层审批」              | 复用权限审批，新增契约审批，统一入口         | 不重复造审批基础设施                         |
| 「一键部署包」            | 复用 Rakazo 现有部署，增加 KNOTRI 迁移与配置 | 降低维护面                                   |
| 「契约模板市场」          | V1.0 先做内置模板与团队共享，市场后置        | 先验证模板是否真的被复用                     |
| 「对标并超越 Grok Bot」   | 不与执行能力对标，改打任务验收               | 执行层打不过，也没必要打                     |

---

## 18. 附录 A：字段映射速查

### A.1 下行（KNOTRI → Rakazo）

| KNOTRI              | Rakazo                      | 备注                       |
| ------------------- | --------------------------- | -------------------------- |
| `objective`         | `Task.prompt` 的【目标】段  | 用户消息，不进系统提示     |
| `successCriteria`   | 【完成标准】段              | 让执行器知道何为完成       |
| `forbidden[].label` | 【禁止】段 + 可选 guard     | 不作为唯一防线             |
| `steps[].intent`    | 【计划】段                  | 有自带规划时可只给高层目标 |
| `rollbackPoint`     | 【回滚点】                  | 不承诺执行器一定回滚       |
| `approvalPolicy`    | 提示 + `ActionApprovalRule` | 权限审批仍由 Rakazo 判     |
| `targetHandle`      | 沙箱 / Bot 选择             | 默认一次性/团队电脑        |
| `expectEvidence`    | 【证据要求】段 + 采集器     | 少一项即物 fail            |
| `callback`          | webhook / 进程内事件        | 远程模式用 HMAC 回调       |

### A.2 上行（Rakazo → KNOTRI）

| Rakazo                          | KNOTRI                            | 备注                   |
| ------------------------------- | --------------------------------- | ---------------------- |
| `Task.status`                   | `awaiting_human` / `cancelled` 等 | `needs_input` → 等人   |
| `Run.status`                    | 任务状态                          | 见 7.2                 |
| `Attempt`                       | 时间线                            | 重试不掩盖             |
| `ExternalEffect.kind`           | 动作类型                          | 用于禁止项扫描         |
| `ExternalEffect.reviewDecision` | 审批证据                          | `pass/ask/error`       |
| `Artifact.hash`                 | `BlobRef.digest`                  | 内容寻址               |
| `Event.type`                    | 动作/阶段                         | `agent.tool.called` 等 |
| `Computer.controlHolder`        | `riskFlags`                       | `user` 表示接管        |
| `MemoryDocument.path`           | 象/义记忆                         | `knotri/…` 命名空间    |

---

## 19. 附录 B：事件与错误码

### B.1 KNOTRI 事件（供 UI / Webhook）

| 事件                               | 载荷                                           | 用途                  |
| ---------------------------------- | ---------------------------------------------- | --------------------- |
| `knotri.task.planned`              | taskId, graphDigest, warnings                  | 象图就绪              |
| `knotri.task.blocked`              | taskId, negotiation                            | 预检失败              |
| `knotri.task.dispatched`           | taskId, dispatchId, worker                     | 已派发                |
| `knotri.task.awaiting_human`       | taskId, kind, approvalId                       | 待审批/接管           |
| `knotri.verdict.decided`           | taskId, verdict, reasons                       | 结论                  |
| `knotri.receipt.issued`            | taskId, receiptId, digest                      | 凭证                  |
| `knotri.repair.applied`            | taskId, revision, patch                        | 修复                  |
| `knotri.handoff.created`           | parentTaskId, childTaskId, envelopeDigest      | 交接                  |
| `knotri.receipt.resealed`          | taskId, seal, supersedes, children, pending    | 补封签（人工或自动）  |
| `knotri.policy.published`          | scope, version, digest, rules, requireEvidence | 策略发布              |
| `knotri.peer.notified`             | topic, issuer, subjectId, delivered            | 对端通知已排队/已投递 |
| `knotri.worker.held`               | workerNodeId, reason                           | 执行器被人工停用      |
| `knotri.worker.quarantine_cleared` | workerNodeId, reason                           | 解除停用/隔离         |

### B.2 错误码

见 10.4。

---

## 20. 附录 C：术语

| 术语                          | 含义                                                                       |
| ----------------------------- | -------------------------------------------------------------------------- |
| 义核 / Covenant               | 用户长期意志、红线、价值优先级                                             |
| 任务契约 / Task Covenant      | 单次任务的目标、成功标准、禁止项、审批策略                                 |
| 组织策略包 / Policy Pack      | Space 级的版本化底线：组织红线、审批下限、是否必须可核验；服务端读，只收紧 |
| 有效契约 / Effective Covenant | 义核 + 任务契约合并后的冻结快照                                            |
| 象图 / Semblance              | 结构化任务计划（DAG）                                                      |
| 子图 / Subgraph               | 派发给单个 Worker 的闭合步骤集                                             |
| 物 / Object                   | 执行事实：动作、副作用、工件、截图                                         |
| 合恰 / Harmony                | 物、象、义三维一致                                                         |
| 失恰 / Dissonance             | 至少一维 fail 或证据不足                                                   |
| 修复 / Repair                 | 白名单补丁，不改目标与红线                                                 |
| 凭证 / Receipt                | 签名的、可离线验证的交付证明                                               |
| 契约信封 / Envelope           | 跨 Agent 交接时的收紧契约 + 子图 + 证据引用                                |
| 证据保真度 / Fidelity         | `full`（进程内读表）/ `remote`（仅回调）                                   |
| 担保 / Attestation            | 已配置钥匙为另一把钥匙签的归属证明，一步、必过期、写明担保人               |
| 据封 / Re-seal                | 为同一任务签发新凭证，指名并延伸前一份，覆盖只增不减                       |
| 判定复现率 / DRR              | 固定证据重放得到同一结论的比例                                             |
| 合成策略 / Composed Policy    | 组织包 ∧ Space 包在读时求值的结果，不落库，`sources` 指回两份源文档        |
| 对端通知 / Peer Notice        | `knotri.peer-notice/1`：关于别人的记录做的决定，先落库、后投递、可重试     |
| 舰队汇总 / Fleet Rollup       | 把一个执行器的分数拆回本地判定、外来样本与每个来源卡的视图                 |

---

## 21. 本版相对 v0.1 的变化

| 变化             | v0.1                                  | v1.0                                                                                                                 |
| ---------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 文档层级         | 技术验证 ARD                          | 产品级 ARD，覆盖 V0.1 → V1.0                                                                                         |
| 与 Rakazo 的关系 | 抽象 HTTP 适配器                      | 逐表、逐状态、逐事件的代码绑定；进程内桥接为默认                                                                     |
| 契约门禁         | 只有 `AutoReviewProvider`，无法硬拒绝 | `covenantGate` 硬门禁 + `autoReview` 软门禁，独立于审批模式                                                          |
| 证据             | 假设执行器回传完整证据                | 从 `runs/attempts/external_effects/artifacts/events` 独立采集                                                        |
| 交付物           | 结论 + 审计链                         | 结论 + 可离线验证的签名凭证                                                                                          |
| 竞争             | 功能对比                              | 市场分层、ACS 互补、壁垒时效、商业模式                                                                               |
| 数据模型         | 8 张表的设想                          | 18 张 `knotri_*` 表 + 部分唯一索引 + 迁移规则                                                                        |
| 信任             | 只认配置里的密钥                      | 配置密钥 + 可携带、可过期、署名的担保；每次读时解析                                                                  |
| 凭证             | 一份封签，晚完成的委派只能记名        | 可据封：新的一份指名前一份，覆盖只增不减                                                                             |
| 地板             | 个人义核，调用方自己挑                | 组织策略包：服务端读、三层只收紧、发布带理由、旧版本不删                                                             |
| 组织地板落地     | 每个 Space 各发一遍                   | 组织发一版、子 Space 继承（`organization ∧ space` 合成不落库），发布限 `owner`/`admin`，改前可预览会拒掉哪些在跑任务 |
| 跨部署说话       | 靠人转述                              | 对端通知 `knotri.peer-notice/1`：行先落库、签名、失败可重试，`flush` 与恢复扫描兜底                                  |
| 迟到委派         | 只能人工补封签                        | 策略开关 `autoReseal` 授权自动补封签：`seal + 1` 指名前一份，旧文件不动                                              |
| 外来证据         | 一条折进去的分数                      | 舰队汇总：本地判定、外来样本、每张来源卡（含担保人）逐项可读，被拒/撤销的卡不计证据                                  |
| 验收             | 单元/契约/端到端                      | 增加 KNOTRI-Bench、判定复现率、误判率、成本指标                                                                      |
| 承诺边界         | 「意图永不跑偏」                      | 「偏离可发现、可阻断、可追溯」，明确不承诺零误判                                                                     |
