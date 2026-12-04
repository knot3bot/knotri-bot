import { describe, expect, it } from "vitest";
import { composePolicies, mergeCovenants } from "./merge.js";
import { policyDigestOf, policyProblems } from "./policy.js";
import { personalCovenant, policyPack, taskCovenant } from "./test-fixtures.test-support.js";

/**
 * The floor is the whole point: a person may tighten what their Space allows, never widen it. These
 * cases pin the direction of every merge, because a merge that quietly widens is not a bug you
 * notice until a task does something nobody authorized.
 */

const base = { covenantId: "cv-task-1", personal: personalCovenant(), task: taskCovenant() };

describe("policyDigestOf", () => {
  it("names the rules and nothing else", () => {
    const first = policyDigestOf(policyPack());
    const renamed = policyDigestOf(
      policyPack({ version: 7, note: "换了个版本号", updatedAt: "2027-01-01T00:00:00.000Z" }),
    );
    expect(renamed).toBe(first);
  });

  it("changes when a rule changes", () => {
    const first = policyDigestOf(policyPack());
    const added = policyDigestOf(
      policyPack({
        forbidden: [
          { id: "no-refund", label: "不要退款", actionKinds: ["refund"] },
          { id: "no-email", label: "不要发邮件", actionKinds: ["send_email"] },
        ],
      }),
    );
    expect(added).not.toBe(first);
  });
});

describe("policyProblems", () => {
  it("accepts a task that carries evidence the kernel can check", () => {
    expect(policyProblems(policyPack({ requireEvidence: true }), taskCovenant())).toEqual([]);
  });

  it("rejects a task accepted only on somebody's say-so", () => {
    const problems = policyProblems(
      policyPack({ requireEvidence: true }),
      taskCovenant({ successCriteria: [{ kind: "manual", value: "看起来可以" }] }),
    );
    expect(problems).toEqual(["policy_requires_checkable_evidence"]);
  });
});

describe("mergeCovenants with a Space policy", () => {
  it("records the policy digest on the frozen covenant", () => {
    const policy = policyPack();
    const covenant = mergeCovenants({ ...base, policy });
    expect(covenant.policyDigest).toBe(policyDigestOf(policy));
  });

  it("leaves the digest null when the Space has no policy", () => {
    expect(mergeCovenants(base).policyDigest).toBeNull();
  });

  it("folds three layers of forbidden rules into one sorted list", () => {
    const covenant = mergeCovenants({
      ...base,
      policy: policyPack(),
      personal: personalCovenant({
        forbidden: [{ id: "no-pay", label: "不要付款", actionKinds: ["pay"] }],
      }),
      task: taskCovenant({
        forbidden: [{ id: "task-forbidden-1", label: "不要动生产库" }],
      }),
    });
    expect(covenant.forbidden.map((rule) => rule.id)).toEqual([
      "no-pay",
      "no-refund",
      "task-forbidden-1",
    ]);
  });

  it("keeps the floor's wording when the same rule is named twice", () => {
    // The task may narrow a rule by naming more actions, but not by renaming it: the screen has to
    // show what the team banned, whoever wrote the task.
    const covenant = mergeCovenants({
      ...base,
      policy: policyPack({
        forbidden: [{ id: "no-pay", label: "团队规定：不许付款", actionKinds: ["pay"] }],
      }),
      task: taskCovenant({
        forbidden: [{ id: "no-pay", label: "别付钱", actionKinds: ["refund"] }],
      }),
    });
    expect(covenant.forbidden).toHaveLength(1);
    expect(covenant.forbidden[0]?.label).toBe("团队规定：不许付款");
    expect(covenant.forbidden[0]?.actionKinds).toEqual(["pay", "refund"]);
  });

  it("does not let a person auto-approve what the Space holds for approval", () => {
    const covenant = mergeCovenants({
      ...base,
      policy: policyPack({
        approval: { autoApprove: false, riskTriggers: [], riskClass: "low" },
      }),
      personal: personalCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
    });
    expect(covenant.approval.autoApprove).toBe(false);
  });

  it("does not let a task lower the risk ceiling", () => {
    const covenant = mergeCovenants({
      ...base,
      policy: policyPack({ approval: { autoApprove: true, riskTriggers: [], riskClass: "high" } }),
      personal: personalCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "medium" },
      }),
      task: taskCovenant({
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
      }),
    });
    expect(covenant.approval.riskClass).toBe("high");
  });

  it("unions the risk triggers of every layer", () => {
    const covenant = mergeCovenants({
      ...base,
      policy: policyPack({
        approval: { autoApprove: true, riskTriggers: ["payment"], riskClass: "low" },
      }),
      personal: personalCovenant({
        approval: { autoApprove: true, riskTriggers: ["delete"], riskClass: "low" },
      }),
      task: taskCovenant({
        approval: { autoApprove: true, riskTriggers: ["publish"], riskClass: "low" },
      }),
    });
    expect(covenant.approval.riskTriggers).toEqual(["payment", "delete", "publish"]);
  });

  it("takes the priority order from the most specific layer that states one", () => {
    const policy = policyPack({ valuePriority: ["安全", "速度"] });
    const bare = personalCovenant({ valuePriority: [] });
    expect(mergeCovenants({ ...base, policy, personal: bare }).valuePriority).toEqual([
      "安全",
      "速度",
    ]);
    expect(mergeCovenants({ ...base, policy }).valuePriority).toEqual(["正确性", "效率"]);
    expect(
      mergeCovenants({ ...base, policy, task: taskCovenant({ valuePriority: ["可追溯"] }) })
        .valuePriority,
    ).toEqual(["可追溯"]);
  });

  it("changes the covenant digest when the floor changes", () => {
    const first = mergeCovenants({ ...base, policy: policyPack() });
    const second = mergeCovenants({
      ...base,
      policy: policyPack({ forbidden: [{ id: "no-email", label: "不要发邮件" }] }),
    });
    expect(second.digest).not.toBe(first.digest);
  });
});

describe("composePolicies", () => {
  const org = policyPack({
    id: "org-policy-1",
    forbidden: [{ id: "no-refund", label: "不要退款", actionKinds: ["refund"] }],
    approval: { autoApprove: false, riskTriggers: ["payment"], riskClass: "medium" },
    requireEvidence: false,
  });
  const space = policyPack({
    id: "space-policy-1",
    version: 3,
    forbidden: [{ id: "no-email", label: "不要发邮件", actionKinds: ["send_email"] }],
    approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
    requireEvidence: true,
    autoReseal: true,
  });

  it("returns nothing when neither document exists", () => {
    expect(composePolicies({})).toBeNull();
    expect(composePolicies({ organization: null, space: null })).toBeNull();
  });

  it("keeps every rule and names the document each one came from", () => {
    const composed = composePolicies({ organization: org, space });
    expect(composed?.forbidden.map((rule) => rule.label).sort()).toEqual([
      "不要发邮件",
      "不要退款",
    ]);
    // Two packs both number their first rule `policy-forbidden-1` in real use; namespacing is what
    // keeps one from swallowing the other.
    expect(composed?.forbidden.map((rule) => rule.id).sort()).toEqual([
      "organization:no-refund",
      "space:no-email",
    ]);
    expect(composed?.sources.map((source) => source.scope)).toEqual(["organization", "space"]);
    expect(composed?.sources[0]?.digest).toBe(policyDigestOf(org));
    expect(composed?.sources[1]?.digest).toBe(policyDigestOf(space));
  });

  it("lets the Space only tighten what the organization decided", () => {
    const composed = composePolicies({ organization: org, space });
    expect(composed?.approval).toMatchObject({
      autoApprove: false,
      riskClass: "medium",
      riskTriggers: ["payment"],
    });
    expect(composed?.requireEvidence).toBe(true);
    expect(composed?.autoReseal).toBe(true);
  });

  it("is deterministic, so the same pair hashes the same", () => {
    expect(policyDigestOf(composePolicies({ organization: org, space }) ?? org)).toBe(
      policyDigestOf(composePolicies({ organization: org, space }) ?? space),
    );
  });

  it("leaves a single layer's rule ids alone", () => {
    const composed = composePolicies({ space });
    expect(composed?.forbidden.map((rule) => rule.id)).toEqual(["no-email"]);
    expect(composed?.sources).toEqual([
      { scope: "space", version: space.version, digest: policyDigestOf(space) },
    ]);
  });
});
