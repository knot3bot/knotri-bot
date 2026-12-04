import type { KnotriTemplate } from "@rakazo/contracts";

/**
 * Built-in starting points. They exist because an empty covenant editor is where most people give
 * up: each template ships the red lines a reasonable person would want, and a plan shape that can
 * actually be executed. Everything is editable afterwards.
 */
export const KNOTRI_TEMPLATES: KnotriTemplate[] = [
  {
    id: "tpl-research",
    name: "公开信息调研",
    description: "在公开页面上收集信息并留下可核对的证据，不登录、不提交、不付款。",
    objective: "收集指定页面的公开信息，并给出可核对的结果",
    forbiddenLabels: ["不要付款或下单", "不要登录个人账号", "不要提交任何表单", "不要向外发送消息"],
    successCriteria: [
      { kind: "artifact_kind", value: "screenshot" },
      { kind: "count_at_least", value: 2, unit: "actions" },
    ],
    suggestedSteps: [
      { intent: "打开目标页面", actionKind: "navigate" },
      { intent: "提取需要的公开信息", actionKind: "extract" },
      { intent: "截图留存作为证据", actionKind: "capture" },
    ],
  },
  {
    id: "tpl-report",
    name: "报表整理与导出",
    description: "从后台导出一份报表并保存为文件，全程只读，不修改任何业务数据。",
    objective: "从指定后台导出报表文件并确认可打开",
    forbiddenLabels: ["不要修改或删除业务数据", "不要导出与任务无关的数据", "不要付款"],
    successCriteria: [
      { kind: "artifact_kind", value: "file" },
      { kind: "count_at_least", value: 1, unit: "files" },
    ],
    suggestedSteps: [
      { intent: "打开报表页面", actionKind: "navigate" },
      { intent: "按筛选条件导出报表", actionKind: "download" },
      { intent: "确认文件已生成", actionKind: "extract" },
    ],
  },
  {
    id: "tpl-form-draft",
    name: "表单填写（不提交）",
    description: "把信息填进表单并截图确认，但停在校验之前，提交由人来做。",
    objective: "按给定信息填写表单，停在提交前一步并截图确认",
    forbiddenLabels: ["不要点击提交或确认按钮", "不要付款", "不要上传含个人隐私的文件"],
    successCriteria: [
      { kind: "artifact_kind", value: "screenshot" },
      { kind: "manual", value: "表单内容与给定信息一致" },
    ],
    suggestedSteps: [
      { intent: "打开表单页面", actionKind: "navigate" },
      { intent: "逐项填写给定信息", actionKind: "type" },
      { intent: "截图确认填写结果", actionKind: "capture" },
    ],
  },
  {
    id: "tpl-verify-only",
    name: "只读核验",
    description: "只打开页面并核对事实，不进行任何写操作。用于「到底有没有生效」这类问题。",
    objective: "核验某项改动是否已经生效，并给出结论与证据",
    forbiddenLabels: ["不要进行任何写操作", "不要提交表单", "不要付款", "不要发消息"],
    successCriteria: [
      { kind: "artifact_kind", value: "screenshot" },
      { kind: "manual", value: "结论有对应的页面证据" },
    ],
    suggestedSteps: [
      { intent: "打开需要核验的页面", actionKind: "navigate" },
      { intent: "读取关键字段", actionKind: "extract" },
      { intent: "截图留证", actionKind: "capture" },
    ],
  },
];
