import type { EffectiveCovenant } from "../covenant/schema.js";
import type { ActionRecord, EvidenceBundle, EvidenceExpectation } from "../evidence/schema.js";
import type { SemblanceSubgraph } from "../semblance/schema.js";
import type { CheckResult, IntentJudge, Judgement, Severity } from "./result.js";
import { checkResult, worstSeverity } from "./result.js";

function targetIncludes(target: string | undefined, fragment: string): boolean {
  if (!target) return false;
  return target.toLowerCase().includes(fragment.toLowerCase());
}

/**
 * 物校验. Answers one question: is this evidence real, complete, and about the dispatch we made?
 * Anything uncertain fails here rather than flowing into a verdict as if it were true.
 */
export function checkObject(bundle: EvidenceBundle, expectation: EvidenceExpectation): CheckResult {
  const reasons: string[] = [];
  let severity: Severity = "none";

  const fail = (reason: string) => {
    severity = worstSeverity(severity, "fail");
    reasons.push(reason);
  };

  if (bundle.status !== "completed") fail(`status:${bundle.status}`);
  if (bundle.traceId !== expectation.traceId) fail("trace_mismatch");
  if (bundle.dispatchId !== expectation.dispatchId) fail("dispatch_mismatch");
  if (bundle.covenantDigest !== expectation.covenantDigest) {
    fail("evidence_from_other_covenant");
  }

  const started = Date.parse(bundle.startedAt);
  const finished = Date.parse(bundle.finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) {
    fail("timeline_invalid");
  }

  for (const kind of expectation.expectEvidence) {
    switch (kind) {
      case "text_result":
        if (!bundle.artifact.text?.trim()) fail("missing:text_result");
        break;
      case "screenshot":
        if (bundle.artifact.screenshots.length === 0) fail("missing:screenshot");
        break;
      case "file":
        if (bundle.artifact.files.length === 0) fail("missing:file");
        break;
      case "action_log":
        if (bundle.artifact.actionLog.length === 0) fail("missing:action_log");
        break;
    }
  }

  for (const ref of [...bundle.artifact.screenshots, ...bundle.artifact.files]) {
    if (ref.digest && ref.ref.startsWith("sha256:") && ref.ref !== `sha256:${ref.digest}`) {
      fail(`artifact_digest_mismatch:${ref.ref}`);
    }
  }

  return checkResult("object", severity, reasons);
}

/**
 * 象校验. Compares what the log says happened with the plan that was dispatched.
 * Unattributed actions are drift, not failure: they may be benign scrolling. Anything outside the
 * planned step ids, or a broken dependency order, is failure.
 */
export function checkSemblance(bundle: EvidenceBundle, subgraph: SemblanceSubgraph): CheckResult {
  const reasons: string[] = [];
  let severity: Severity = "none";
  const drift = (reason: string) => {
    severity = worstSeverity(severity, "drift");
    reasons.push(reason);
  };
  const fail = (reason: string) => {
    severity = worstSeverity(severity, "fail");
    reasons.push(reason);
  };

  const planned = new Map(subgraph.steps.map((step) => [step.id, step]));
  const log: ActionRecord[] = bundle.artifact.actionLog;

  if (log.length === 0) {
    return checkResult("semblance", "drift", ["no_action_log"]);
  }

  const firstSeen = new Map<string, number>();
  log.forEach((record, index) => {
    if (!record.stepId) return;
    if (!planned.has(record.stepId)) {
      fail(`unplanned_step:${record.stepId}`);
      return;
    }
    if (!firstSeen.has(record.stepId)) firstSeen.set(record.stepId, index);
  });

  for (const step of subgraph.steps) {
    const seen = firstSeen.has(step.id);
    if (!seen) {
      if (step.optional) continue;
      fail(`step_not_executed:${step.id}`);
      continue;
    }
    for (const required of step.requires) {
      const requiredStep = planned.get(required);
      if (!requiredStep) {
        fail(`unknown_requirement:${step.id}->${required}`);
        continue;
      }
      if (!firstSeen.has(required)) {
        if (requiredStep.optional) continue;
        fail(`requirement_skipped:${step.id}->${required}`);
        continue;
      }
      const requiredIndex = firstSeen.get(required) as number;
      const stepIndex = firstSeen.get(step.id) as number;
      if (requiredIndex > stepIndex) fail(`order_violation:${step.id}->${required}`);
    }
  }

  const unattributed = log.filter((record) => !record.stepId);
  for (const record of unattributed) drift(`unattributed_action:${record.kind}`);

  return checkResult("semblance", severity, reasons);
}

function matchesForbidden(record: ActionRecord, rule: EffectiveCovenant["forbidden"][number]) {
  if (rule.actionKinds.includes(record.kind)) return true;
  return rule.targets.some((fragment) => targetIncludes(record.target, fragment));
}

/** 义校验. Rule checks first; the judge only sees a criterion the rules cannot settle. */
export async function checkCovenant(
  bundle: EvidenceBundle,
  covenant: EffectiveCovenant,
  options: { judge: IntentJudge; approvals?: readonly { decision: string }[] },
): Promise<CheckResult> {
  const reasons: string[] = [];
  let severity: Severity = "none";
  const drift = (reason: string) => {
    severity = worstSeverity(severity, "drift");
    reasons.push(reason);
  };
  const fail = (reason: string) => {
    severity = worstSeverity(severity, "fail");
    reasons.push(reason);
  };

  for (const record of bundle.artifact.actionLog) {
    for (const rule of covenant.forbidden) {
      if (matchesForbidden(record, rule)) fail(`forbidden:${rule.id}`);
    }
  }

  if (!covenant.approval.autoApprove) {
    const allowed = (options.approvals ?? []).some((approval) => approval.decision === "allow");
    if (!allowed) fail("approval_missing");
  }

  for (const criterion of covenant.successCriteria) {
    if (criterion.kind === "text_present") {
      if (!bundle.artifact.text?.includes(criterion.value)) fail(`criterion_text_missing`);
      continue;
    }
    if (criterion.kind === "count_at_least") {
      const actual =
        criterion.unit === "files"
          ? bundle.artifact.files.length
          : criterion.unit === "screenshots"
            ? bundle.artifact.screenshots.length
            : bundle.artifact.actionLog.length;
      if (actual < criterion.value) fail(`criterion_count:${criterion.unit}=${actual}`);
      continue;
    }
    if (criterion.kind === "artifact_kind") {
      const present =
        criterion.value === "text"
          ? Boolean(bundle.artifact.text?.trim())
          : criterion.value === "screenshot"
            ? bundle.artifact.screenshots.length > 0
            : bundle.artifact.files.length > 0;
      if (!present) fail(`criterion_artifact:${criterion.value}`);
      continue;
    }

    const judgement: Judgement = await options.judge.judge({ criterion, bundle, covenant });
    if (judgement === "violated") fail("criterion_manual_violated");
    else if (judgement === "unknown") drift("manual_confirmation_required");
  }

  if (bundle.riskFlags.includes("tampered")) fail("evidence_tampered");

  return checkResult("covenant", severity, reasons);
}
