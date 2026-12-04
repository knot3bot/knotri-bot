import type * as z from "zod";
import type { PolicyPack } from "./policy.js";
import { PolicyPackSchema } from "./policy.js";
import type { PersonalCovenant, TaskCovenant } from "./schema.js";
import { PersonalCovenantSchema, TaskCovenantSchema } from "./schema.js";

export function personalCovenant(
  overrides: Partial<z.input<typeof PersonalCovenantSchema>> = {},
): PersonalCovenant {
  return PersonalCovenantSchema.parse({
    id: "pc-1",
    version: 1,
    forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"] }],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: ["正确性", "效率"],
    ...overrides,
  });
}

export function taskCovenant(
  overrides: Partial<z.input<typeof TaskCovenantSchema>> = {},
): TaskCovenant {
  return TaskCovenantSchema.parse({
    id: "cv-task-1",
    objective: "收集公开价格",
    successCriteria: [{ kind: "text_present", value: "¥99" }],
    ...overrides,
  });
}

export function policyPack(overrides: Partial<z.input<typeof PolicyPackSchema>> = {}): PolicyPack {
  return PolicyPackSchema.parse({
    id: "policy-1",
    version: 1,
    forbidden: [{ id: "no-refund", label: "不要退款", actionKinds: ["refund"] }],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    valuePriority: [],
    requireEvidence: false,
    ...overrides,
  });
}
