import type { DispatchMessage } from "@rakazo/knotri";
import { DispatchMessageSchema } from "@rakazo/knotri";
import { describe, expect, it } from "vitest";
import { buildRunPrompt } from "./prompt.js";

const message: DispatchMessage = DispatchMessageSchema.parse({
  msgId: "kt-1",
  traceId: "harmony-1",
  taskId: "task-1",
  covenant: {
    covenantId: "cv-1",
    version: 2,
    digest: "sha256:covenant",
    objective: "对比三款耳机的公开价格并给出结论",
    successCriteria: [
      { kind: "text_present", value: "¥999" },
      { kind: "count_at_least", value: 3, unit: "screenshots" },
      { kind: "artifact_kind", value: "file" },
      { kind: "manual", value: "确认三款都是同一型号" },
    ],
    forbidden: [{ id: "no-buy", label: "不要下单、不要加入购物车" }],
    approval: { autoApprove: false, riskTriggers: ["checkout"], riskClass: "medium" },
    valuePriority: ["正确性", "效率"],
  },
  subgraph: {
    rootGoal: "比价",
    steps: [
      {
        id: "s1",
        intent: "打开三个商品页",
        action: "navigate",
        requires: [],
        risk: "low",
        optional: false,
      },
      {
        id: "s2",
        intent: "截图价格区域",
        action: "capture",
        target: "价格",
        requires: ["s1"],
        risk: "low",
        optional: true,
      },
    ],
    rollbackPoint: "s1",
  },
  targetHandle: "ephemeral",
  output: { expectEvidence: ["text_result", "screenshot"], ttlMs: 60_000 },
  callbacks: { onComplete: "kernel://harmony/evidence" },
  createdAt: "2026-12-03T02:00:00.000Z",
});

describe("buildRunPrompt", () => {
  it("states the goal, the standards, the red lines, the plan and the evidence asked for", () => {
    const prompt = buildRunPrompt(message);

    expect(prompt).toContain("【目标】\n对比三款耳机的公开价格并给出结论");
    expect(prompt).toContain("结果中必须出现「¥999」");
    expect(prompt).toContain("至少 3 项截图");
    expect(prompt).toContain("不要下单、不要加入购物车");
    expect(prompt).toContain("截图价格区域");
    expect(prompt).toContain("需先完成：s1");
    expect(prompt).toContain("（可跳过）");
    expect(prompt).toContain("【回滚点】\ns1");
    expect(prompt).toContain("关键界面截图");
    expect(prompt).toContain("契约摘要：sha256:covenant");
    expect(prompt).toContain("【审批】\n开始执行前需要人工确认。");
  });

  it("never leaks the reason a red line exists", () => {
    const prompt = buildRunPrompt({
      ...message,
      covenant: {
        ...message.covenant,
        forbidden: [{ id: "no-buy", label: "不要下单" }],
      },
    });
    // The snippet has no reason field at all; this asserts the prompt does not invent one.
    expect(prompt).not.toContain("因为");
    expect(prompt).not.toContain("no-buy");
  });

  it("omits the approval note when the contract allows automatic approval", () => {
    const prompt = buildRunPrompt({
      ...message,
      covenant: {
        ...message.covenant,
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      },
    });
    expect(prompt).not.toContain("【审批】");
  });
});
