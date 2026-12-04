import { describe, expect, it } from "vitest";
import { applyGate, decideGate, isForbidden, stricter } from "./gate.js";
import { mergeCovenants } from "./merge.js";
import { personalCovenant, taskCovenant } from "./test-fixtures.test-support.js";

function covenantWith(
  forbidden: { id: string; label: string; actionKinds?: string[]; targets?: string[] }[] = [],
  approval: { autoApprove: boolean; riskTriggers: string[]; riskClass: "low" | "medium" | "high" },
) {
  return mergeCovenants({
    personal: personalCovenant({
      forbidden: forbidden.map((rule) => ({
        id: rule.id,
        label: rule.label,
        actionKinds: rule.actionKinds ?? [],
        targets: rule.targets ?? [],
      })),
      approval,
    }),
    task: taskCovenant(),
    covenantId: "cv-gate",
  });
}

const permissive = { autoApprove: true, riskTriggers: [], riskClass: "medium" as const };

describe("covenant gate", () => {
  it("denies a forbidden action even when a person already approved it", () => {
    const covenant = covenantWith(
      [{ id: "no-pay", label: "不要付款", actionKinds: ["purchase"] }],
      permissive,
    );

    const verdict = decideGate({
      covenant,
      action: { kinds: ["purchase"], risk: "low" },
      approved: true,
    });

    // The whole point of a red line: approval cannot reach it.
    expect(verdict.decision).toBe("deny");
    expect(verdict.source).toBe("covenant");
    expect(verdict.matchedRules).toEqual(["no-pay"]);
    expect(verdict.reasons).toContain("covenant_forbidden:no-pay");
  });

  it("denies on a forbidden target fragment, case-insensitively", () => {
    const covenant = covenantWith(
      [{ id: "no-checkout", label: "不要结账", targets: ["Checkout"] }],
      permissive,
    );

    const verdict = decideGate({
      covenant,
      action: { kinds: ["click"], target: "https://shop.example/checkout?step=2" },
    });

    expect(verdict.decision).toBe("deny");
    expect(verdict.matchedRules).toEqual(["no-checkout"]);
  });

  it("asks above the risk ceiling and allows that same action once approved", () => {
    const covenant = covenantWith([], { autoApprove: true, riskTriggers: [], riskClass: "low" });

    const rejected = decideGate({
      covenant,
      action: { kinds: ["upload"], risk: "high" },
    });
    expect(rejected.decision).toBe("ask");
    expect(rejected.reasons).toContain("risk_above:low");

    const approved = decideGate({
      covenant,
      action: { kinds: ["upload"], risk: "high" },
      approved: true,
    });
    expect(approved.decision).toBe("allow");
    expect(approved.source).toBe("approval");
  });

  it("asks on a named risk trigger regardless of the risk class", () => {
    const covenant = covenantWith([], {
      autoApprove: true,
      riskTriggers: ["send_email"],
      riskClass: "high",
    });

    const verdict = decideGate({ covenant, action: { kinds: ["send_email"], risk: "low" } });

    expect(verdict.decision).toBe("ask");
    expect(verdict.reasons).toContain("risk_trigger:send_email");
  });

  it("asks every action when the covenant forbids automatic approval", () => {
    const covenant = covenantWith([], {
      autoApprove: false,
      riskTriggers: [],
      riskClass: "high",
    });

    const verdict = decideGate({ covenant, action: { kinds: ["navigate"], risk: "low" } });

    expect(verdict.decision).toBe("ask");
    expect(verdict.reasons).toEqual(["manual_approval_required"]);
  });

  it("allows a low-risk action that no rule mentions", () => {
    const covenant = covenantWith([], permissive);
    const verdict = decideGate({ covenant, action: { kinds: ["extract"], risk: "low" } });
    expect(verdict.decision).toBe("allow");
    expect(verdict.source).toBe("default");
  });

  it("treats a target-only match on a rule without targets as no match", () => {
    const covenant = covenantWith(
      [{ id: "no-run", label: "不要跑命令", actionKinds: ["run"] }],
      permissive,
    );
    const verdict = decideGate({
      covenant,
      action: { kinds: ["navigate"], target: "https://shop.example" },
    });
    expect(verdict.decision).toBe("allow");
  });

  it("never lets an upstream allow soften a covenant denial", () => {
    const deny = decideGate({
      covenant: covenantWith(
        [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"] }],
        permissive,
      ),
      action: { kinds: ["pay"] },
    });

    expect(applyGate("allow", deny)).toBe("deny");
    expect(applyGate("ask", deny)).toBe("deny");
    expect(applyGate("deny", { ...deny, decision: "allow" })).toBe("deny");
    expect(stricter("allow", "ask")).toBe("ask");
  });

  it("reports the forbidden rules a plan step would break", () => {
    const covenant = covenantWith(
      [{ id: "no-export", label: "不要导出", actionKinds: ["download"] }],
      permissive,
    );
    expect(isForbidden(covenant, { kinds: ["download"], target: "crm.example" })).toEqual({
      forbidden: true,
      rules: ["no-export"],
    });
    expect(isForbidden(covenant, { kinds: ["extract"] })).toEqual({ forbidden: false, rules: [] });
  });

  it("keeps a rule that names both a kind and a target able to match either", () => {
    const covenant = covenantWith(
      [{ id: "no-pay", label: "不要付款", actionKinds: ["purchase"], targets: ["checkout"] }],
      permissive,
    );
    expect(decideGate({ covenant, action: { kinds: ["purchase"] } }).decision).toBe("deny");
    expect(
      decideGate({ covenant, action: { kinds: ["click"], target: "/checkout" } }).decision,
    ).toBe("deny");
  });
});
