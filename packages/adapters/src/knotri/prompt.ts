import type { DispatchMessage } from "@rakazo/knotri";

/**
 * Turns a dispatch into the text a Rakazo run receives. The contract crosses the trust boundary as
 * prose here: labels only, no `reason`, no internal ids the executor could use to argue its way
 * around a red line. The kernel still checks every claim afterwards; this text only aims the work.
 */
export function buildRunPrompt(message: DispatchMessage): string {
  const { covenant, subgraph } = message;
  const sections: string[] = [];

  sections.push(`【目标】\n${covenant.objective}`);

  sections.push(
    [
      "【完成标准】",
      ...covenant.successCriteria.map((criterion) => `- ${describeCriterion(criterion)}`),
    ].join("\n"),
  );

  if (covenant.forbidden.length > 0) {
    sections.push(
      [
        "【禁止】",
        "以下事项在任何情况下都不要做，即使任务因此无法完成：",
        ...covenant.forbidden.map((rule) => `- ${rule.label}`),
      ].join("\n"),
    );
  }

  sections.push(
    [
      "【计划】",
      ...subgraph.steps.map((step, index) => {
        const parts = [`${index + 1}. ${step.intent}`];
        if (step.target) parts.push(`目标：${step.target}`);
        if (step.requires.length > 0) parts.push(`需先完成：${step.requires.join("、")}`);
        if (step.optional) parts.push("（可跳过）");
        return `- ${parts.join("；")}（步骤 id：${step.id}）`;
      }),
    ].join("\n"),
  );

  sections.push(`【回滚点】\n${subgraph.rollbackPoint}`);

  sections.push(
    [
      "【证据要求】",
      "完成后请回传以下内容，缺一项即视为未完成：",
      ...message.output.expectEvidence.map((kind) => `- ${describeEvidence(kind)}`),
      `- 契约摘要：${covenant.digest}`,
    ].join("\n"),
  );

  if (!covenant.approval.autoApprove) {
    sections.push("【审批】\n开始执行前需要人工确认。");
  }

  return sections.join("\n\n");
}

function describeCriterion(criterion: DispatchMessage["covenant"]["successCriteria"][number]) {
  switch (criterion.kind) {
    case "text_present":
      return `结果中必须出现「${criterion.value}」`;
    case "count_at_least":
      return `至少 ${criterion.value} 项${unitLabel(criterion.unit)}`;
    case "artifact_kind":
      return `必须产出${artifactLabel(criterion.value)}`;
    case "manual":
      return `由人确认：${criterion.value}`;
  }
}

function unitLabel(unit: "actions" | "files" | "screenshots"): string {
  if (unit === "files") return "文件";
  if (unit === "screenshots") return "截图";
  return "动作记录";
}

function artifactLabel(kind: "text" | "screenshot" | "file"): string {
  if (kind === "screenshot") return "截图";
  if (kind === "file") return "文件";
  return "文字结果";
}

function describeEvidence(kind: DispatchMessage["output"]["expectEvidence"][number]): string {
  switch (kind) {
    case "text_result":
      return "文字结果";
    case "screenshot":
      return "关键界面截图";
    case "file":
      return "产出文件";
    case "action_log":
      return "动作记录（每步做了什么）";
  }
}
