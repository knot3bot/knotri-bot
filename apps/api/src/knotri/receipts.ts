import type {
  KnotriReceipt,
  KnotriReceiptHistory,
  KnotriReceiptPublicKey,
  KnotriReceiptVerification,
  KnotriVerdict,
} from "@rakazo/contracts";
import type { KnotriTransactionalClient } from "@rakazo/db";
import {
  getReceiptById,
  getReceiptForTask,
  insertReceipt,
  listChildReceipts,
  listReceiptRows,
  readAudit,
} from "@rakazo/db";
import type { ReceiptSigner, SignedReceipt, TaskView } from "@rakazo/knotri";
import {
  digestOf,
  RECEIPT_VERSION,
  receiptCoverageOf,
  receiptMerkleRoot,
  receiptSealOf,
  receiptSealProblems,
  verifySignedReceipt,
} from "@rakazo/knotri";
import { noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import { asEnvelope, receiptBodyFields, receiptDocument } from "./receipt-document.js";

/**
 * The receipt boundary: the only place a verdict becomes a signed document, and the only place a
 * document handed back to us is checked. It reads tasks and writes receipts; it never changes what
 * a task is doing, which is what makes "the row is the receipt" a property worth trusting.
 *
 * A receipt covers its own chain *and* the receipts of the tasks it delegated to. The parent's root
 * is folded from the child digests, so "the parent vouches for the child's work" is arithmetic a
 * third party can redo, not a sentence in the body.
 */
export function createKnotriReceipts(options: {
  prisma: KnotriTransactionalClient;
  signer: ReceiptSigner;
  now: () => string;
  ids: (prefix: string) => string;
}) {
  const { prisma, signer, now, ids } = options;

  /**
   * Compares what the receipt claims to cover with the children this Space actually has.
   *
   * A child that produced a receipt the parent did not fold in is a warning, not a lie: the parent
   * told the truth about the moment it was sealed, it just cannot vouch for work that landed later.
   * A child digest that does not match the row it names is a reason — that is a document
   * disagreeing with the database about the same work.
   */
  async function reconcileChildren(input: {
    spaceId: string;
    parentTaskId: string;
    coverage: ReturnType<typeof receiptCoverageOf>;
    reasons: Set<string>;
    warnings: string[];
  }): Promise<void> {
    const rows = await listChildReceipts(prisma, {
      spaceId: input.spaceId,
      parentTaskId: input.parentTaskId,
    });
    const listed = new Map(
      input.coverage.children.map((child) => [child.taskId, child.receiptDigest]),
    );
    const pending = new Set(input.coverage.pending.map((child) => child.taskId));

    for (const row of rows) {
      const folded = listed.get(row.taskId);
      if (row.receipt && folded === undefined) {
        input.warnings.push(`child_receipt_missing:${row.taskId}`);
      } else if (row.receipt && folded !== row.receipt.digest) {
        input.reasons.add(`child_receipt_mismatch:${row.taskId}`);
      } else if (!row.receipt && !pending.has(row.taskId)) {
        input.warnings.push(`child_receipt_unlisted:${row.taskId}`);
      }
    }

    const known = new Set(rows.map((row) => row.taskId));
    for (const child of input.coverage.children) {
      if (!known.has(child.taskId)) input.warnings.push(`child_receipt_unknown:${child.taskId}`);
    }
    for (const taskId of pending) {
      const row = rows.find((entry) => entry.taskId === taskId);
      if (row?.receipt) input.warnings.push(`child_receipt_stale_pending:${taskId}`);
    }
  }

  return {
    async get(spaceId: string, taskId: string): Promise<KnotriReceipt> {
      const receipt = await getReceiptForTask(prisma, { spaceId, taskId });
      if (!receipt) throw new KnotriNotFoundError(`Receipt for task ${taskId}`);
      return receipt;
    },

    /**
     * Every seal this task's receipt has had, newest first, and what a re-seal could still fold in.
     *
     * The list is read from the rows rather than from a log: a seal is a document, and the document
     * is the record. Old rows are never rewritten, so the list itself is the evidence that the
     * history was extended rather than replaced — which is the one thing a reader of a re-seal has
     * to be able to check without trusting us.
     *
     * `finishedSince` is the only computed part, and it answers the question a person actually has
     * when a delegate lands late: is there any point sealing again?
     */
    async history(spaceId: string, taskId: string): Promise<KnotriReceiptHistory> {
      const rows = await listReceiptRows(prisma, { spaceId, taskId });

      const parsed = rows.map((row) => {
        const envelope = asEnvelope(row.body, row.merkleRoot, signer.issuer);
        const seal = receiptSealOf(envelope.body);
        const coverage = receiptCoverageOf(envelope.body, row.merkleRoot);
        return {
          record: {
            receiptId: row.id,
            version: row.version,
            seal: seal.seal,
            digest: row.digest,
            merkleRoot: row.merkleRoot,
            issuedAt: row.issuedAt,
            keyId: row.keyId,
            supersedes: seal.supersedes?.receiptId ?? null,
            children: coverage.children.length,
            pending: coverage.pending.length,
          },
          coverage,
        };
      });

      const newest = parsed[0];
      if (!newest) throw new KnotriNotFoundError(`Receipt for task ${taskId}`);
      const children = await listChildReceipts(prisma, { spaceId, parentTaskId: taskId });
      const withReceipt = new Set(
        children.filter((row) => row.receipt !== null).map((row) => row.taskId),
      );

      return {
        seals: parsed.map((entry) => entry.record),
        coverage: {
          seal: newest.record.seal,
          supersedes: newest.record.supersedes,
          children: newest.coverage.children,
          pending: newest.coverage.pending.map((child) => child.taskId),
        },
        finishedSince: newest.coverage.pending
          .map((child) => child.taskId)
          .filter((id) => withReceipt.has(id)),
      };
    },

    /**
     * Checks five things at once: the stored body still hashes to the recorded digest, the
     * signature verifies against this deployment's key, the merkle root is the fold of the chain
     * head and the child receipts it names, the audit chain still ends where the receipt says, and a
     * re-seal really is an extension of the seal it names.
     *
     * Anything it cannot redo is a reason; anything it can only partially see is a warning. A child
     * that finished after the parent was sealed shows up as `child_receipt_missing`, which is the
     * honest reading: the parent's root does not cover work that did not exist yet.
     */
    async verify(spaceId: string, receiptId: string): Promise<KnotriReceiptVerification> {
      const receipt = await getReceiptById(prisma, { spaceId, id: receiptId });
      if (!receipt) throw new KnotriNotFoundError(`Receipt ${receiptId}`);
      const stored = await prisma.knotriReceipt.findUnique({
        where: { id: receiptId },
        select: { body: true, taskId: true, merkleRoot: true },
      });
      if (!stored) throw new KnotriNotFoundError(`Receipt ${receiptId}`);

      const envelope = asEnvelope(stored.body, stored.merkleRoot, signer.issuer);
      const signature = verifySignedReceipt(envelope, { publicKeyPem: signer.publicKeyPem });
      const reasons = new Set(signature.reasons);
      const warnings: string[] = [];
      if (signature.bodyDigest !== receipt.digest) reasons.add("digest_mismatch");

      const coverage = receiptCoverageOf(envelope.body, stored.merkleRoot);
      const seal = receiptSealOf(envelope.body);
      const sealed = coverage.version === RECEIPT_VERSION;
      if (sealed) {
        const recomputed = receiptMerkleRoot({
          auditHead: coverage.auditHead,
          children: coverage.children,
        });
        if (recomputed !== envelope.merkleRoot) reasons.add("merkle_root_mismatch");
      }

      const audit = await readAudit(prisma, stored.taskId);
      let previous: string | null = null;
      for (const entry of audit) {
        if (entry.prevDigest !== previous) {
          reasons.add("audit_chain_broken");
          break;
        }
        previous = entry.digest;
      }
      // Version 1 receipts named the chain head as the root itself; for those `auditHead` is that
      // same value, so the comparison below is the old one without a second code path.
      if (previous !== coverage.auditHead) reasons.add("audit_head_mismatch");

      // A re-seal is only as good as the seal it replaces: it has to name a document of this task,
      // extend the same chain, and not quietly drop a delegate that document vouched for.
      const replaced = seal.supersedes
        ? await prisma.knotriReceipt.findFirst({
            where: { id: seal.supersedes.receiptId },
            select: { taskId: true, body: true, merkleRoot: true, digest: true },
          })
        : null;
      // A document of another task is not a predecessor at all; saying "unknown" would understate
      // it, so it gets its own code and the rest of the comparison is skipped.
      const foreignPredecessor = replaced !== null && replaced.taskId !== stored.taskId;
      if (foreignPredecessor) reasons.add("supersedes_foreign_task");
      // The column holds the signed envelope, not the bare body: the coverage is one level in.
      const replacedEnvelope = replaced
        ? asEnvelope(replaced.body, replaced.merkleRoot, signer.issuer)
        : null;
      const replacedCoverage =
        replacedEnvelope && !foreignPredecessor
          ? receiptCoverageOf(replacedEnvelope.body, replacedEnvelope.merkleRoot)
          : null;
      if (!foreignPredecessor) {
        for (const problem of receiptSealProblems({
          seal: seal.seal,
          supersedes: seal.supersedes,
          previous: replacedCoverage
            ? { auditHead: replacedCoverage.auditHead, children: replacedCoverage.children }
            : null,
          current: { children: coverage.children },
          chain: audit.map((entry) => entry.digest),
        })) {
          reasons.add(problem);
        }
      }
      if (replacedCoverage) {
        for (const child of replacedCoverage.children) {
          const nowFolded = coverage.children.find((entry) => entry.taskId === child.taskId);
          if (nowFolded && nowFolded.receiptDigest !== child.receiptDigest) {
            warnings.push(`supersedes_child_resealed:${child.taskId}`);
          }
        }
      }

      // Only a sealed (v2) receipt claims coverage, so only a sealed one is held to it.
      if (sealed) {
        await reconcileChildren({
          spaceId,
          parentTaskId: stored.taskId,
          coverage,
          reasons,
          warnings,
        });
      }

      return {
        valid: reasons.size === 0,
        reasons: [...reasons],
        warnings,
        verifiedAt: now(),
        keyId: signature.keyId,
        bodyDigest: signature.bodyDigest,
        signed: envelope.signature !== null,
        coverage: {
          seal: seal.seal,
          supersedes: seal.supersedes?.receiptId ?? null,
          children: coverage.children,
          pending: coverage.pending.map((it) => it.taskId),
        },
      };
    },

    /**
     * Verifies a receipt the caller already holds. Nothing is read from our tables, which is the
     * whole promise: a counterparty with the public key can check it after we are gone.
     *
     * Without a database it can still redo the merkle fold, so a tampered child list is caught. It
     * cannot see whether a delegation row exists, and it says so instead of implying it looked.
     */
    verifyOffline(input: unknown): KnotriReceiptVerification {
      const held = input as Partial<SignedReceipt> | null;
      const envelope = asEnvelope(held?.body ?? input, held?.merkleRoot ?? "", signer.issuer);
      const candidate = held?.bodyDigest !== undefined ? (input as SignedReceipt) : envelope;
      const result = verifySignedReceipt(candidate, { publicKeyPem: signer.publicKeyPem });
      const reasons = [...result.reasons];
      const warnings: string[] = [];

      const coverage = receiptCoverageOf(envelope.body, candidate.merkleRoot);
      const seal = receiptSealOf(envelope.body);
      if (coverage.version === RECEIPT_VERSION) {
        const recomputed = receiptMerkleRoot({
          auditHead: coverage.auditHead,
          children: coverage.children,
        });
        if (recomputed !== candidate.merkleRoot) reasons.push("merkle_root_mismatch");
      }
      if (coverage.children.length > 0) warnings.push("child_receipts_unchecked");
      if (coverage.pending.length > 0) warnings.push("child_receipts_pending");
      // The seal it replaces lives in our database, and this check reads nothing from there.
      if (seal.supersedes) warnings.push("supersedes_unchecked");

      return {
        valid: reasons.length === 0,
        reasons,
        warnings,
        verifiedAt: now(),
        keyId: result.keyId,
        bodyDigest: result.bodyDigest,
        signed: result.keyId !== null,
        coverage: {
          seal: seal.seal,
          supersedes: seal.supersedes?.receiptId ?? null,
          children: coverage.children,
          pending: coverage.pending.map((it) => it.taskId),
        },
      };
    },

    /** The verify key, published. It cannot sign anything, so there is nothing to protect. */
    publicKey(): KnotriReceiptPublicKey {
      return {
        keyId: signer.keyId,
        issuer: signer.issuer,
        publicKeyPem: signer.publicKeyPem,
        algorithm: "Ed25519",
      };
    },

    /** The signed document itself, for archiving or handing to a counterparty. */
    async export(spaceId: string, taskId: string): Promise<unknown> {
      const receipt = await getReceiptForTask(prisma, { spaceId, taskId });
      if (!receipt) throw new KnotriNotFoundError(`Receipt for task ${taskId}`);
      const stored = await prisma.knotriReceipt.findUnique({
        where: { id: receipt.id },
        select: { body: true, merkleRoot: true },
      });
      if (!stored) throw new KnotriNotFoundError(`Receipt ${receipt.id}`);
      return asEnvelope(stored.body, stored.merkleRoot, signer.issuer);
    },

    /**
     * Signs the document and stores the envelope, so a row out of the table is enough to verify.
     *
     * Children are read from the task table, not from a list the caller passed in: a delegation
     * this deployment forgot about still belongs in the parent's root. Children with no receipt yet
     * are named as pending rather than dropped, so the document never claims more coverage than it
     * has.
     */
    async issue(
      spaceId: string,
      taskId: string,
      view: TaskView,
      verdict: KnotriVerdict,
    ): Promise<KnotriReceipt> {
      const audit = await readAudit(prisma, taskId);
      const auditHead = audit.at(-1)?.digest ?? digestOf({ taskId });

      const childRows = await listChildReceipts(prisma, { spaceId, parentTaskId: taskId });
      const children = childRows.flatMap((row) =>
        row.receipt ? [{ taskId: row.taskId, receiptDigest: row.receipt.digest }] : [],
      );
      const pending = childRows.flatMap((row) =>
        row.receipt ? [] : [{ taskId: row.taskId, state: row.state }],
      );
      const merkleRoot = receiptMerkleRoot({ auditHead, children });

      const body = receiptDocument({
        spaceId,
        taskId,
        covenant: view.covenant,
        verdict,
        auditHead,
        children,
        pending,
        merkleRoot,
        issuedAt: now(),
        seal: 1,
        supersedes: null,
      });
      const signed = signer.sign(body, merkleRoot, now());
      return insertReceipt(prisma, {
        id: ids("receipt"),
        taskId,
        version: 1,
        merkleRoot,
        digest: signed.bodyDigest,
        signature: signed.signature?.value ?? null,
        keyId: signed.signature?.keyId ?? null,
        body: signed,
      });
    },

    /**
     * Seals the task's receipt again, folding in the delegates that finished after the first seal.
     *
     * A sealed document cannot be edited — that is what sealing means — so the way to cover work
     * that landed later is a second document that names the first. Everything the first one judged
     * is copied across untouched: the verdict was decided once, and a re-seal is about coverage, not
     * a second opinion on the work.
     *
     * Refusing a re-seal that would change nothing is the same rule the release path follows: a
     * document claiming new coverage it does not have is worse than no document, because it invites
     * a reader to trust a seal that carries no new information.
     */
    async reseal(
      actor: { userId: string; spaceId: string },
      input: { taskId: string; reason: string },
    ): Promise<KnotriReceipt> {
      const latest = await getReceiptForTask(prisma, {
        spaceId: actor.spaceId,
        taskId: input.taskId,
      });
      if (!latest) throw new KnotriNotFoundError(`Receipt for task ${input.taskId}`);
      const stored = await prisma.knotriReceipt.findUnique({
        where: { id: latest.id },
        select: { body: true, merkleRoot: true },
      });
      if (!stored) throw new KnotriNotFoundError(`Receipt ${latest.id}`);

      const envelope = asEnvelope(stored.body, stored.merkleRoot, signer.issuer);
      const previousCoverage = receiptCoverageOf(envelope.body, stored.merkleRoot);
      const previousSeal = receiptSealOf(envelope.body);

      const audit = await readAudit(prisma, input.taskId);
      const auditHead = audit.at(-1)?.digest ?? digestOf({ taskId: input.taskId });
      const childRows = await listChildReceipts(prisma, {
        spaceId: actor.spaceId,
        parentTaskId: input.taskId,
      });
      const children = childRows.flatMap((row) =>
        row.receipt ? [{ taskId: row.taskId, receiptDigest: row.receipt.digest }] : [],
      );
      const pending = childRows.flatMap((row) =>
        row.receipt ? [] : [{ taskId: row.taskId, state: row.state }],
      );

      const sameChildren =
        children.length === previousCoverage.children.length &&
        children.every((child) =>
          previousCoverage.children.some(
            (entry) => entry.taskId === child.taskId && entry.receiptDigest === child.receiptDigest,
          ),
        );
      if (auditHead === previousCoverage.auditHead && sameChildren) {
        throw new KnotriConflictError(
          `Receipt for task ${input.taskId} already covers everything it can`,
        );
      }

      const merkleRoot = receiptMerkleRoot({ auditHead, children });
      const issuedAt = now();
      // Copy the judged content, replace the coverage. Spreading an unsealed v1 body upgrades it to
      // the folded version, which is exactly what a re-seal is for.
      const body: Record<string, unknown> = {
        ...receiptBodyFields(envelope.body),
        version: RECEIPT_VERSION,
        auditHead,
        children,
        pendingChildren: pending,
        merkleRoot,
        issuedAt,
        seal: previousSeal.seal + 1,
        supersedes: { receiptId: latest.id, digest: latest.digest },
      };
      const signed = signer.sign(body, merkleRoot, issuedAt);
      const receipt = await insertReceipt(prisma, {
        id: ids("receipt"),
        taskId: input.taskId,
        version: latest.version + 1,
        merkleRoot,
        digest: signed.bodyDigest,
        signature: signed.signature?.value ?? null,
        keyId: signed.signature?.keyId ?? null,
        body: signed,
      });

      await noteKnotriAudit(actor, {
        id: `knotri:receipt:reseal:${receipt.id}`,
        action: "knotri.receipt.resealed",
        target: { type: "knotri_task", id: input.taskId },
        metadata: {
          seal: previousSeal.seal + 1,
          supersedes: latest.digest,
          children: children.length,
          pending: pending.length,
          reason: input.reason,
        },
      });
      return receipt;
    },
  };
}

export type KnotriReceipts = ReturnType<typeof createKnotriReceipts>;
