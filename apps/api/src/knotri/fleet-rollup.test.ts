import type {
  KnotriReputationAttestationSummary,
  KnotriReputationCardSummary,
  KnotriWorkerPolicy,
} from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { fleetRollupOf } from "./fleet-rollup.js";

/**
 * The ledger behind a borrowed score. The number matters less than its provenance: a card this
 * Space refused must not appear as evidence, and a worker with no borrowed record must not carry an
 * empty explanation that reads like one.
 */
const AT = "2026-12-04T09:00:00.000Z";

function worker(overrides: Partial<KnotriWorkerPolicy> = {}): KnotriWorkerPolicy {
  return {
    nodeId: "worker-1",
    provider: "in-process",
    capabilities: ["browser"],
    riskClass: "low",
    score: 0.8,
    breakdown: {
      harmonizedRate: 0.9,
      unauthorizedRate: 0,
      evidenceCompleteness: 1,
      latencyScore: 0.7,
      costScore: 0.8,
    },
    samples: 6,
    quarantined: false,
    quarantineReason: null,
    stats: {
      judged: 6,
      harmonized: 5,
      repaired: 1,
      dissonant: 0,
      ended: 6,
      covenantViolations: 0,
      latencyMs: 1200,
      costMicros: 500,
    },
    clearance: null,
    foreign: null,
    hold: null,
    ...overrides,
  };
}

function card(overrides: Partial<KnotriReputationCardSummary> = {}): KnotriReputationCardSummary {
  return {
    id: "card-1",
    issuer: "peer-a",
    keyId: "key-a",
    digest: "digest-a",
    trusted: true,
    workers: 1,
    window: { from: AT, to: AT },
    generatedAt: AT,
    importedBy: "user-1",
    importedAt: AT,
    problems: [],
    revocation: null,
    attestedBy: null,
    ...overrides,
  };
}

describe("fleetRollupOf", () => {
  it("explains the borrowed part of a score by source", () => {
    const rollup = fleetRollupOf({
      workers: [
        worker({
          foreign: { score: 0.7, samples: 12, cards: 2 },
        }),
      ],
      cards: [card()],
      bodies: [
        {
          issuer: "peer-a",
          keyId: "key-a",
          digest: "digest-a",
          workers: [{ nodeId: "worker-1", judged: 12 }],
        },
      ],
      vouches: [],
      at: AT,
    });

    expect(rollup.workers[0]?.foreign).toMatchObject({ score: 0.7, samples: 12 });
    expect(rollup.workers[0]?.foreign?.sources).toEqual([
      {
        issuer: "peer-a",
        keyId: "key-a",
        digest: "digest-a",
        counts: true,
        attestedBy: null,
        samples: 12,
      },
    ]);
    expect(rollup.cards).toMatchObject({ total: 1, trusted: 1, revoked: 0, issuers: ["peer-a"] });
  });

  it("never lists a refused card as evidence", () => {
    const rollup = fleetRollupOf({
      workers: [worker()],
      cards: [card({ revocation: { at: AT, by: "user-1", reason: "claims do not add up" } })],
      bodies: [
        {
          issuer: "peer-a",
          keyId: "key-a",
          digest: "digest-a",
          workers: [{ nodeId: "worker-1", judged: 12 }],
        },
      ],
      vouches: [],
      at: AT,
    });

    expect(rollup.workers[0]?.foreign).toBeNull();
    expect(rollup.cards).toMatchObject({ total: 1, trusted: 0, revoked: 1 });
  });

  it("counts a card that only counts because a partner vouched for its key", () => {
    const rollup = fleetRollupOf({
      workers: [worker({ foreign: { score: 0.6, samples: 5, cards: 1 } })],
      cards: [
        card({
          attestedBy: { issuer: "peer-b", keyId: "key-b", digest: "vouch-1", expiresAt: AT },
        }),
      ],
      bodies: [
        {
          issuer: "peer-a",
          keyId: "key-a",
          digest: "digest-a",
          workers: [{ nodeId: "worker-1", judged: 5 }],
        },
      ],
      vouches: [],
      at: AT,
    });
    expect(rollup.workers[0]?.foreign?.sources[0]).toMatchObject({
      counts: true,
      attestedBy: "peer-b",
    });
  });

  it("keeps the tenant apart from the source: two cards for one worker are two sources", () => {
    const rollup = fleetRollupOf({
      workers: [worker({ foreign: { score: 0.75, samples: 9, cards: 2 } })],
      cards: [card(), card({ id: "card-2", issuer: "peer-b", keyId: "key-b", digest: "digest-b" })],
      bodies: [
        {
          issuer: "peer-a",
          keyId: "key-a",
          digest: "digest-a",
          workers: [{ nodeId: "worker-1", judged: 4 }],
        },
        {
          issuer: "peer-b",
          keyId: "key-b",
          digest: "digest-b",
          workers: [{ nodeId: "worker-1", judged: 5 }],
        },
      ],
      vouches: [],
      at: AT,
    });
    expect(rollup.workers[0]?.foreign?.sources.map((source) => source.issuer)).toEqual([
      "peer-a",
      "peer-b",
    ]);
  });

  it("summarises vouches by their state, including the ones about to lapse", () => {
    const vouch = (
      overrides: Partial<KnotriReputationAttestationSummary> = {},
    ): KnotriReputationAttestationSummary => ({
      id: "vouch-1",
      digest: "vouch-1",
      subject: { issuer: "peer-a", keyId: "key-a" },
      attester: { issuer: "peer-b", keyId: "key-b" },
      scope: "until audit",
      issuedAt: AT,
      expiresAt: "2026-12-08T09:00:00.000Z",
      trusted: true,
      expiringSoon: true,
      renewable: false,
      problems: [],
      importedBy: "user-1",
      importedAt: AT,
      revocation: null,
      ...overrides,
    });
    const rollup = fleetRollupOf({
      workers: [],
      cards: [],
      bodies: [],
      vouches: [
        vouch(),
        vouch({
          id: "vouch-2",
          digest: "vouch-2",
          revocation: { at: AT, by: "user-1", reason: "withdrawn" },
        }),
        vouch({
          id: "vouch-3",
          digest: "vouch-3",
          expiringSoon: false,
          expiresAt: "2027-06-01T00:00:00.000Z",
        }),
      ],
      at: AT,
    });
    expect(rollup.attestations).toEqual({
      total: 3,
      active: 2,
      expiringSoon: 1,
      revoked: 1,
      issuers: ["peer-a"],
    });
  });
});
