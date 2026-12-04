import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, IsoDate } from "../ids.js";
import {
  KnotriApproval,
  KnotriApprovalDecisionInput,
  KnotriApprovalListFilter,
  KnotriAuditExport,
  KnotriCovenantScope,
  KnotriCovenantVersion,
  KnotriDispatchOutput,
  KnotriGraph,
  KnotriGraphInput,
  KnotriHandoff,
  KnotriHandoffAcceptance,
  KnotriPlanHistory,
  KnotriPolicyHistory,
  KnotriPolicyImpact,
  KnotriPolicyImpactInput,
  KnotriPolicyPack,
  KnotriPolicyPublishInput,
  KnotriPolicyView,
  KnotriReceipt,
  KnotriReceiptHistory,
  KnotriReceiptPublicKey,
  KnotriReceiptVerification,
  KnotriReputationAttestation,
  KnotriReputationAttestationImport,
  KnotriReputationAttestationSummary,
  KnotriReputationCard,
  KnotriReputationCardSummary,
  KnotriReputationImport,
  KnotriStats,
  KnotriSubmitInput,
  KnotriSubmitOutput,
  KnotriTaskDetail,
  KnotriTaskState,
  KnotriTaskSummary,
  KnotriTemplate,
  KnotriVerdict,
  KnotriVerdictListFilter,
  KnotriWorkerPolicy,
} from "./knotri.js";
import { KnotriFleetRollup, KnotriPeerNoticeList } from "./knotri-governance.js";

/**
 * The `knotri.*` RPC surface. Inputs never carry `spaceId` or the acting user: the router takes
 * both from the session, so a caller cannot ask for another tenant's task by guessing an id.
 */

const CovenantSaveInput = z.object({
  scope: KnotriCovenantScope,
  name: z.string().min(1).max(120),
  /** The version the caller edited. A mismatch means somebody else saved first. */
  expectedVersion: z.number().int().nonnegative(),
  body: z.unknown(),
  botId: Id.optional(),
});

const CovenantImpact = z.object({
  affectedTasks: z.number().int().nonnegative(),
  affectedTemplates: z.number().int().nonnegative(),
});

export const knotriRpc = {
  knotri: {
    covenants: {
      list: oc
        .input(z.object({ scope: KnotriCovenantScope.optional() }))
        .output(z.object({ items: z.array(KnotriCovenantVersion) })),
      save: oc.input(CovenantSaveInput).output(KnotriCovenantVersion),
      impact: oc.input(z.object({ id: Id })).output(CovenantImpact),
      /** A new version from an approval. Always leaves the old one superseded, never edited. */
      revise: oc.input(CovenantSaveInput).output(KnotriCovenantVersion),
    },
    policies: {
      /**
       * Three floors, deliberately apart: the Space's own pack, the organization's, and the one a
       * task submitted right now would inherit. `canPublish` comes from the caller's role because
       * publishing a floor is an admin decision, not a preference.
       */
      get: oc.output(KnotriPolicyView),
      /** Publishing supersedes the version in force. Every version, and its reason, stays readable. */
      publish: oc.input(KnotriPolicyPublishInput).output(KnotriPolicyPack),
      history: oc.output(KnotriPolicyHistory),
      /**
       * What the candidate floor would stop in the tasks already running. Sending no draft previews
       * the pack in force, which answers "did the last publish break anything".
       */
      impact: oc.input(KnotriPolicyImpactInput).output(KnotriPolicyImpact),
    },
    tasks: {
      submit: oc.input(KnotriSubmitInput).output(KnotriSubmitOutput),
      list: oc
        .input(
          z.object({
            state: KnotriTaskState.optional(),
            limit: z.number().int().min(1).max(200).optional(),
          }),
        )
        .output(z.object({ items: z.array(KnotriTaskSummary) })),
      /** Used by a chat message to show the verdict of the run behind it. */
      byRun: oc
        .input(z.object({ runId: Id }))
        .output(z.object({ task: KnotriTaskSummary.nullable() })),
      plan: oc
        .input(z.object({ taskId: Id }))
        .output(z.object({ graph: KnotriGraph, warnings: z.array(z.string()) })),
      /**
       * Replaces the plan. Only a task that has not reached an executor can take one; the revision
       * the caller edited is optional, and a mismatch means somebody else saved first.
       */
      revisePlan: oc
        .input(
          z.object({
            taskId: Id,
            graph: KnotriGraphInput,
            expectedRevision: z.number().int().positive().optional(),
          }),
        )
        .output(KnotriTaskDetail),
      dispatch: oc.input(z.object({ taskId: Id })).output(KnotriDispatchOutput),
      /** Reads the executor once. Answers the task's state and, when the run is done, its verdict. */
      collect: oc
        .input(z.object({ taskId: Id }))
        .output(z.object({ state: KnotriTaskState, verdict: KnotriVerdict.nullable() })),
      get: oc.input(z.object({ taskId: Id })).output(KnotriTaskDetail),
      /** Every stored revision of this task's plan, oldest first. Used to show what a repair did. */
      graphHistory: oc.input(z.object({ taskId: Id })).output(KnotriPlanHistory),
      cancel: oc
        .input(z.object({ taskId: Id, reason: z.string().max(500).optional() }))
        .output(z.object({ state: KnotriTaskState, cancelledAt: IsoDate })),
      /** Approves every pending step of a task, then dispatches it again. */
      approve: oc
        .input(z.object({ taskId: Id, comment: z.string().max(2000).optional() }))
        .output(KnotriDispatchOutput),
      /** Puts a failed or dissonant task back on its plan and runs it again. */
      retry: oc.input(z.object({ taskId: Id })).output(KnotriDispatchOutput),
      /**
       * Cuts a child task out of this one's plan. The child inherits the parent's red lines and the
       * named steps, closed over what they wait for - nothing wider, and no chat history.
       */
      handoff: oc
        .input(
          z.object({
            taskId: Id,
            objective: z.string().min(1).max(500),
            stepIds: z.array(Id).min(1).max(100),
            /** How long the child's envelope stays acceptable. Defaults to one hour. */
            ttlMinutes: z.number().int().min(5).max(1440).optional(),
          }),
        )
        .output(z.object({ handoff: KnotriHandoff, childTaskId: Id, state: KnotriTaskState })),
      /** The children this task handed work to, newest first. */
      handoffs: oc
        .input(z.object({ taskId: Id }))
        .output(z.object({ items: z.array(KnotriHandoff) })),
      /**
       * The other half of `handoff`: takes an envelope cut elsewhere and starts the child task in
       * this Space. The envelope is re-verified from the document, so an edited or expired one is
       * refused rather than trusted because it arrived.
       */
      acceptHandoff: oc.input(z.object({ envelope: z.unknown() })).output(KnotriHandoffAcceptance),
    },
    verdicts: {
      list: oc.input(KnotriVerdictListFilter).output(z.object({ items: z.array(KnotriVerdict) })),
    },
    approvals: {
      list: oc.input(KnotriApprovalListFilter).output(z.object({ items: z.array(KnotriApproval) })),
      decide: oc.input(KnotriApprovalDecisionInput).output(KnotriApproval),
    },
    receipts: {
      get: oc.input(z.object({ taskId: Id })).output(KnotriReceipt),
      verify: oc.input(z.object({ receiptId: Id })).output(KnotriReceiptVerification),
      /** The key a third party needs. Public by design; it cannot sign anything. */
      publicKey: oc.output(KnotriReceiptPublicKey.nullable()),
      /** Checks a receipt the caller holds, without reading any of our tables. */
      verifyOffline: oc.input(z.object({ receipt: z.unknown() })).output(KnotriReceiptVerification),
      /** The full signed document, ready to be archived or handed to a counterparty. */
      export: oc.input(z.object({ taskId: Id })).output(z.unknown()),
      /**
       * Seals the task's receipt again, folding in the delegates that finished after the first seal.
       * The reason is required and kept: a second seal is a new document about the same work, and a
       * reader has to be able to see who decided it was needed and why.
       */
      reseal: oc
        .input(z.object({ taskId: Id, reason: z.string().trim().min(4).max(500) }))
        .output(KnotriReceipt),
      /** Every seal this task has, newest first, and which delegates are still unfoldable. */
      history: oc.input(z.object({ taskId: Id })).output(KnotriReceiptHistory),
    },
    stats: {
      overview: oc.output(KnotriStats),
    },
    /** Registered workers and how each has actually behaved in this Space. */
    workers: {
      list: oc.input(z.object({ windowDays: z.number().int().min(1).max(90).optional() })).output(
        z.object({
          items: z.array(KnotriWorkerPolicy),
          windowDays: z.number().int().positive(),
          since: IsoDate,
        }),
      ),
      /**
       * Stops a worker by hand, now, without waiting for the record to condemn it. The reason is
       * required and kept: this is a decision about a run somebody watched, and a later reader has
       * to be able to disagree with it. Holding a worker that is already out of rotation is refused
       * rather than recorded as a second, meaningless stop.
       */
      holdWorker: oc
        .input(z.object({ nodeId: Id, reason: z.string().trim().min(4).max(500) }))
        .output(KnotriWorkerPolicy),
      /**
       * Releases a worker that is out of rotation, whether the record quarantined it or a person
       * held it. The reason is required and kept: a release without grounds is indistinguishable
       * from the state it replaced, and the point of the record is that a later reader can
       * disagree with it.
       */
      clearQuarantine: oc
        .input(z.object({ nodeId: Id, reason: z.string().trim().min(4).max(500) }))
        .output(KnotriWorkerPolicy),
      /**
       * Cuts a card for the chosen window. It is a document, not a download: the operator carries it
       * to the other deployment by whatever channel the two of them already trust.
       */
      exportReputation: oc
        .input(z.object({ windowDays: z.number().int().min(1).max(90).optional() }))
        .output(
          z.object({
            card: KnotriReputationCard,
            /** Workers the card left out for having too few runs to describe a pattern. */
            omitted: z.number().int().nonnegative(),
            since: IsoDate,
          }),
        ),
      /** Imports a card. The same claim twice is one vote, and an untrusted key never counts. */
      importReputation: oc
        .input(z.object({ card: KnotriReputationCard }))
        .output(KnotriReputationImport),
      /**
       * Withdraws a card this Space holds. The refusal is stored against the claim's digest, so the
       * same card arriving again stays refused — including through the "add the key, re-import"
       * path, which must not be able to resurrect a decision somebody already made.
       */
      revokeReputation: oc
        .input(z.object({ digest: z.string().min(1), reason: z.string().trim().min(4).max(500) }))
        .output(KnotriReputationCardSummary),
      reputationCards: oc.output(z.object({ items: z.array(KnotriReputationCardSummary) })),
      /**
       * Vouches for another deployment's key, so its cards can be checked without a redeploy on this
       * side. Carries the subject's public key: a vouch that does not say what the key is cannot be
       * used to check anything.
       */
      attestKey: oc
        .input(
          z.object({
            subject: z.object({
              issuer: z.string().min(1),
              keyId: z.string().min(1),
              publicKeyPem: z.string().min(1),
            }),
            scope: z.string().trim().min(4).max(500),
            /** Days the vouch holds. Defaults to 30: a vouch is renewed, not granted forever. */
            days: z.number().int().min(1).max(365).optional(),
          }),
        )
        .output(KnotriReputationAttestation),
      /** Takes in a vouch. One that cannot be checked is kept, shown, and adds nothing. */
      importAttestation: oc
        .input(z.object({ attestation: KnotriReputationAttestation }))
        .output(KnotriReputationAttestationImport),
      /**
       * Withdraws a vouch. The cards it let in stay where they are; they simply stop being trusted
       * once the key leaves the list, which is decided when the ranking is read.
       */
      revokeAttestation: oc
        .input(z.object({ digest: z.string().min(1), reason: z.string().trim().min(4).max(500) }))
        .output(KnotriReputationAttestationSummary),
      /**
       * Issues a fresh vouch for the same key, so a lapsing one can be carried forward without
       * retyping the subject. Only the attester can renew: it has to sign the new document itself.
       */
      renewAttestation: oc
        .input(
          z.object({
            digest: z.string().min(1),
            /** Days the new vouch holds. Defaults to the span of the one being renewed. */
            days: z.number().int().min(1).max(365).optional(),
          }),
        )
        .output(KnotriReputationAttestationImport),
      attestations: oc.output(z.object({ items: z.array(KnotriReputationAttestationSummary) })),
      /**
       * The cross-deployment accounting behind the ranking: local counts, which cards contributed
       * the rest, and which of them stopped counting. Read-only; it changes nothing.
       */
      fleet: oc.output(KnotriFleetRollup),
    },
    notifications: {
      /** Notices owed to peers, newest first, with how many are still undelivered. */
      list: oc.output(KnotriPeerNoticeList),
      /**
       * Retries every undelivered notice once. A peer that is still down leaves the notice owed,
       * which is the same state it was already in.
       */
      flush: oc.output(KnotriPeerNoticeList),
    },
    templates: {
      list: oc.output(z.object({ items: z.array(KnotriTemplate) })),
    },
    audit: {
      export: oc.input(z.object({ taskId: Id })).output(KnotriAuditExport),
    },
  },
};
