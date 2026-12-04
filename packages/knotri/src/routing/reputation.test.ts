import { describe, expect, it } from "vitest";
import { createReceiptSigner, generateSigningKeyPair } from "../receipt/sign.js";
import type { ReputationCard } from "./reputation.js";
import {
  blendWithReputation,
  buildReputationCard,
  foreignTable,
  MIN_REPUTATION_SAMPLES,
  REPUTATION_PRIOR_CAP,
  reputationDigest,
  signReputationCard,
  verifyReputationCard,
} from "./reputation.js";
import type { WorkerOutcomeStats } from "./worker-score.js";
import { scoreWorker } from "./worker-score.js";

const WINDOW = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z" };
const AT = "2026-01-08T00:00:00.000Z";

function stats(nodeId: string, overrides: Partial<WorkerOutcomeStats> = {}): WorkerOutcomeStats {
  return {
    nodeId,
    judged: 10,
    harmonized: 8,
    repaired: 1,
    dissonant: 1,
    ended: 10,
    covenantViolations: 0,
    consecutiveCovenantViolations: 0,
    latencyMs: 30_000,
    costMicros: 100_000,
    ...overrides,
  };
}

function signerFor(issuer = "knotri.alpha") {
  const { privateKeyPem } = generateSigningKeyPair();
  return createReceiptSigner({ privateKeyPem, keyId: `key-${issuer}`, issuer });
}

function signedCard(
  rows: WorkerOutcomeStats[],
  signer = signerFor(),
  minSamples = MIN_REPUTATION_SAMPLES,
): ReputationCard {
  const { card } = buildReputationCard({
    issuer: signer.issuer,
    keyId: signer.keyId,
    window: WINDOW,
    generatedAt: AT,
    minSamples,
    stats: rows,
  });
  return signReputationCard(card, signer);
}

describe("reputation cards", () => {
  it("publishes only workers with enough runs, and says how many it left out", () => {
    const { card, omitted } = buildReputationCard({
      issuer: "knotri.alpha",
      keyId: "key-alpha",
      window: WINDOW,
      generatedAt: AT,
      stats: [
        stats("worker-thin", { judged: 4, harmonized: 4, repaired: 0, dissonant: 0, ended: 4 }),
        stats("worker-b", { judged: 9 }),
        stats("worker-a", { judged: 12 }),
      ],
    });
    expect(card.workers.map((row) => row.nodeId)).toEqual(["worker-a", "worker-b"]);
    expect(card.minSamples).toBe(MIN_REPUTATION_SAMPLES);
    // The omitted one is counted, not rounded up: a published floor that hides a row is a lie.
    expect(omitted).toBe(1);
  });

  it("covers the counts and the issuer in the digest", () => {
    const base = {
      issuer: "knotri.alpha",
      keyId: "key-alpha",
      window: WINDOW,
      generatedAt: AT,
      stats: [stats("worker-a")],
    };
    const first = buildReputationCard(base).card;
    const renumbered = buildReputationCard({
      ...base,
      stats: [stats("worker-a", { harmonized: 7, repaired: 2 })],
    }).card;
    const renamed = buildReputationCard({ ...base, issuer: "knotri.beta" }).card;

    expect(renumbered.digest).not.toBe(first.digest);
    expect(renamed.digest).not.toBe(first.digest);
    // Re-importing the identical claim yields the identical address, which is what makes it
    // idempotent on the receiving side.
    expect(buildReputationCard(base).card.digest).toBe(first.digest);
  });

  it("verifies a card signed by a trusted key", () => {
    const signer = signerFor();
    const card = signedCard([stats("worker-a")], signer);
    const verdict = verifyReputationCard(card, [
      { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem },
    ]);
    expect(verdict.problems).toEqual([]);
    expect(verdict.valid).toBe(true);
    expect(verdict.trusted).toBe(true);
    expect(verdict.issuer).toBe("knotri.alpha");
  });

  it("separates an untrusted signer from a broken signature", () => {
    const signer = signerFor();
    const stranger = signerFor("knotri.stranger");
    const card = signedCard([stats("worker-a")], signer);
    const verdict = verifyReputationCard(card, [
      { keyId: stranger.keyId, publicKeyPem: stranger.publicKeyPem },
    ]);
    expect(verdict.problems).toEqual(["reputation_key_untrusted"]);
    expect(verdict.trusted).toBe(false);
  });

  it("refuses a card whose counts were edited after signing", () => {
    const signer = signerFor();
    const card = signedCard([stats("worker-a")], signer);
    const edited: ReputationCard = {
      ...card,
      workers: [{ ...card.workers[0]!, harmonized: 10, repaired: 0, dissonant: 0 }],
    };
    const verdict = verifyReputationCard(edited, [
      { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem },
    ]);
    expect(verdict.valid).toBe(false);
    expect(verdict.problems).toContain("reputation_digest_mismatch");
  });

  it("re-checks the floor instead of trusting the issuer's word for it", () => {
    const signer = signerFor();
    // Built honestly at a floor of two, then relabelled as a five-run floor: the counts still add
    // up, the digest still matches, and only a reader who re-checks the floor catches it.
    const card = signedCard(
      [stats("worker-thin", { judged: 2, harmonized: 2, repaired: 0, dissonant: 0, ended: 2 })],
      signer,
      2,
    );
    const relabelled = { ...card, minSamples: 5 };
    const resealed = { ...relabelled, digest: reputationDigest(relabelled) };
    const verdict = verifyReputationCard(resealed, [
      { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem },
    ]);
    expect(verdict.valid).toBe(false);
    expect(verdict.problems).toContain("reputation_below_floor:worker-thin");
  });

  it("refuses counts that cannot all be true", () => {
    const signer = signerFor();
    const card = signedCard([stats("worker-a")], signer);
    const broken = {
      ...card,
      workers: [{ ...card.workers[0]!, judged: 3 }],
    };
    const unsigned = { ...broken, digest: reputationDigest(broken) };
    const verdict = verifyReputationCard(unsigned, [
      { keyId: signer.keyId, publicKeyPem: signer.publicKeyPem },
    ]);
    expect(verdict.valid).toBe(false);
    expect(verdict.problems).toContain("reputation_counts_inconsistent:worker-a");
  });

  it("reports an unsigned card as unproven, not as intact", () => {
    const { card } = buildReputationCard({
      issuer: "knotri.alpha",
      keyId: "key-alpha",
      window: WINDOW,
      generatedAt: AT,
      stats: [stats("worker-a")],
    });
    const verdict = verifyReputationCard(card, []);
    expect(verdict.valid).toBe(false);
    expect(verdict.problems).toContain("reputation_unsigned");
  });
});

describe("blending a foreign record with the local one", () => {
  const local = scoreWorker(
    stats("worker-a", { judged: 20, harmonized: 12, costMicros: 2_000_000 }),
  );
  const foreign = scoreWorker(
    stats("worker-a", { judged: 12, harmonized: 12, costMicros: 600_000 }),
  );

  it("leaves a score alone when nothing foreign applies", () => {
    const blended = blendWithReputation(local, null);
    expect(blended.score).toBe(local.score);
    expect(blended.foreign).toBeNull();
  });

  it("borrows the foreign score when this deployment has never run the worker", () => {
    const unproven = scoreWorker(stats("worker-a", { judged: 0 }));
    const blended = blendWithReputation(unproven, foreign, 2);
    // Cold start would say 0.5; a hundred runs next door is better evidence than that.
    expect(blended.samples).toBe(0);
    expect(blended.score).toBe(foreign.score);
    expect(blended.breakdown).toEqual(foreign.breakdown);
    expect(blended.foreign).toEqual({ score: foreign.score, samples: 12, cards: 2 });
  });

  it("caps the foreign weight so a local record still outvotes it", () => {
    const blended = blendWithReputation(local, foreign, 1);
    const expected =
      (local.samples * local.score + REPUTATION_PRIOR_CAP * foreign.score) /
      (local.samples + REPUTATION_PRIOR_CAP);
    expect(blended.score).toBeCloseTo(expected, 4);
    expect(blended.score).toBeGreaterThan(local.score);
    expect(blended.samples).toBe(local.samples);
    // The breakdown stays local: the local record is what the number is mostly made of.
    expect(blended.breakdown).toEqual(local.breakdown);
  });

  it("never lets a foreign record quarantine a worker", () => {
    const quarantinedForeign = scoreWorker(
      stats("worker-a", { judged: 30, covenantViolations: 9, consecutiveCovenantViolations: 9 }),
    );
    expect(quarantinedForeign.quarantined).toBe(true);

    const healthyLocal = scoreWorker(stats("worker-a", { judged: 2, harmonized: 2 }));
    const blended = blendWithReputation(healthyLocal, quarantinedForeign, 1);
    expect(blended.quarantined).toBe(false);
    expect(blended.quarantineReason).toBeNull();
  });

  it("sums cards into one record per worker, keeping the quarantine streak at zero", () => {
    const table = foreignTable([
      { workers: [{ ...stats("worker-a", { judged: 6, harmonized: 6 }), latencyMs: 10_000 }] },
      { workers: [{ ...stats("worker-a", { judged: 6, harmonized: 6 }), latencyMs: 30_000 }] },
    ]);
    const row = table["worker-a"];
    expect(row?.judged).toBe(12);
    expect(row?.harmonized).toBe(12);
    // Judged-weighted: six runs at ten seconds and six at thirty is twenty, not the mean of medians
    // of a hundred and one.
    expect(row?.latencyMs).toBe(20_000);
    expect(row?.consecutiveCovenantViolations).toBe(0);
  });
});
