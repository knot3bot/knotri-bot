import * as z from "zod";
import { Id, IsoDate } from "../ids.js";
import { KnotriRiskClass } from "./knotri.js";

/**
 * Cross-deployment documents: what one deployment tells another about a worker, and what it owes
 * the other side when a decision about a shared record changes.
 *
 * They live apart from the task contracts because they outlive one interaction: a card outlives the
 * import that brought it, and a notice outlives the request that decided it. Nothing here carries
 * task content, a plan, or an objective.
 */

/** Which imported card said what about one worker, so a score can be argued with line by line. */
export const KnotriFleetForeignSource = z.object({
  issuer: z.string().min(1),
  keyId: z.string().min(1),
  digest: z.string().min(1),
  /** Whether this card counts right now: the key checked out, the vouch holds, nobody revoked it. */
  counts: z.boolean(),
  /** Set when the card counts only because a partner vouched for its key. */
  attestedBy: z.string().min(1).nullable(),
  samples: z.number().int().nonnegative(),
});
export type KnotriFleetForeignSource = z.infer<typeof KnotriFleetForeignSource>;

/**
 * One worker's evidence, local and borrowed, in one place.
 *
 * The ranking already blends the two. This is the accounting behind the number: how much of it was
 * judged here, which deployments contributed the rest, and which of their cards stopped counting.
 * A cross-deployment score nobody can decompose is indistinguishable from a guess.
 */
export const KnotriFleetEvidence = z.object({
  nodeId: Id,
  provider: z.string().min(1),
  riskClass: KnotriRiskClass,
  /** The blended score the router uses. */
  score: z.number().min(0).max(1),
  local: z.object({
    samples: z.number().int().nonnegative(),
    judged: z.number().int().nonnegative(),
    harmonized: z.number().int().nonnegative(),
    repaired: z.number().int().nonnegative(),
    dissonant: z.number().int().nonnegative(),
    covenantViolations: z.number().int().nonnegative(),
  }),
  foreign: z
    .object({
      score: z.number().min(0).max(1),
      samples: z.number().int().nonnegative(),
      sources: z.array(KnotriFleetForeignSource),
    })
    .nullable(),
  quarantined: z.boolean(),
  quarantineReason: z.string().min(1).nullable(),
});
export type KnotriFleetEvidence = z.infer<typeof KnotriFleetEvidence>;

/** The cross-deployment accounting: per worker, and per source of evidence. */
export const KnotriFleetRollup = z.object({
  workers: z.array(KnotriFleetEvidence),
  cards: z.object({
    total: z.number().int().nonnegative(),
    trusted: z.number().int().nonnegative(),
    revoked: z.number().int().nonnegative(),
    issuers: z.array(z.string()),
  }),
  attestations: z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    expiringSoon: z.number().int().nonnegative(),
    revoked: z.number().int().nonnegative(),
    issuers: z.array(z.string()),
  }),
});
export type KnotriFleetRollup = z.infer<typeof KnotriFleetRollup>;

/**
 * A notice owed to another deployment. The row is the decision; delivery is an attempt.
 *
 * `signature` covers the body digest with this deployment's key, so the receiver can tell a notice
 * from us from one addressed as us. An undelivered notice is not an error: it is a promise still
 * being kept, and `deliveries` says how often we tried.
 */
export const KnotriPeerNotice = z.object({
  id: Id,
  issuer: z.string().min(1),
  topic: z.string().min(1),
  subjectId: z.string().min(1),
  digest: z.string().min(1),
  signature: z.string().nullable(),
  keyId: z.string().nullable(),
  createdAt: IsoDate,
  deliveries: z.number().int().nonnegative(),
  deliveredAt: IsoDate.nullable(),
  lastError: z.string().nullable(),
});
export type KnotriPeerNotice = z.infer<typeof KnotriPeerNotice>;

export const KnotriPeerNoticeList = z.object({
  items: z.array(KnotriPeerNotice),
  /** Notices still owed. Zero means every peer has heard everything we decided. */
  pending: z.number().int().nonnegative(),
});
export type KnotriPeerNoticeList = z.infer<typeof KnotriPeerNoticeList>;
