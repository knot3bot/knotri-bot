import { createPublicKey } from "node:crypto";
import type {
  KnotriReputationAttestation,
  KnotriReputationAttestationImport,
  KnotriReputationAttestationSummary,
} from "@rakazo/contracts";
import type { KnotriClient, ReputationAttestationRow } from "@rakazo/db";
import {
  findReputationAttestation,
  insertReputationAttestation,
  listReputationAttestations,
  readJsonColumn,
  revokeReputationAttestation,
} from "@rakazo/db";
import type { AttestationSigner, EffectiveKey, ReputationAttestation } from "@rakazo/knotri";
import {
  attestedKeys,
  buildAttestation,
  EPHEMERAL_KEY_ID,
  ReputationAttestationSchema,
  verifyAttestation,
} from "@rakazo/knotri";
import { noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriNotFoundError } from "./errors.js";
import type { PeerNotifier } from "./peer-notifications.js";
import type { TrustedKey } from "./signing.js";

/**
 * Keys a deployment did not configure but was persuaded to accept.
 *
 * The list of keys a card may be checked against used to be an environment variable, which made
 * every new peer a deploy. A vouch moves that decision into a document: a key we already trust says
 * "key K is issuer I", and K joins the list until the vouch expires or somebody withdraws it.
 *
 * The shape of the trust is deliberately shallow and time-boxed — one step, always expiring — and it
 * is resolved from documents on every read rather than stored as a flag. A flag would keep counting
 * after the expiry date, and a stale yes is exactly the kind of fact this codebase refuses to keep.
 */

const DAY_MS = 86_400_000;
/** A month by default: a vouch is renewed, not granted forever. */
const DEFAULT_ATTESTATION_DAYS = 30;
/**
 * How long before the expiry the list starts saying so. A vouch that lapses silently takes the
 * cards it let in out of the ranking on the same day; the point of the window is that somebody can
 * renew it while it still works.
 */
const EXPIRING_NOTICE_DAYS = 7;

type Actor = { userId: string; spaceId: string };

/** A key on the effective list, with where its place came from. */
export type TrustOrigin = EffectiveKey["origin"];

export type EffectiveTrust = {
  keys: EffectiveKey[];
  /** Per key id, the vouch that put it on the list. Absent for keys this deployment configured. */
  via: Record<string, Extract<TrustOrigin, { kind: "attestation" }>>;
  /** Vouches that were read and added nothing, with the codes that say why. */
  rejected: { digest: string; problems: string[] }[];
};

/**
 * The keys this Space may check a card against, as of now: what the deployment configured, plus
 * every subject an unexpired vouch from one of those keys names.
 *
 * No caching. It is one indexed read of a table that holds a handful of rows, and it runs on the
 * same path that already reads verdicts and cards to build a ranking.
 */
export async function resolveTrust(
  prisma: KnotriClient,
  input: { configured: readonly TrustedKey[]; now: string },
  spaceId: string,
): Promise<EffectiveTrust> {
  const rows = await listReputationAttestations(prisma, { spaceId });
  const documents = rows
    .filter((row) => row.revokedAt === null)
    .map((row) => documentOf(row))
    .filter((document): document is ReputationAttestation => document !== null);

  const resolved = attestedKeys({
    configured: input.configured,
    attestations: documents,
    now: input.now,
  });
  const via: EffectiveTrust["via"] = {};
  for (const key of resolved.keys) {
    if (key.origin.kind === "attestation") via[key.keyId] = key.origin;
  }
  return { keys: resolved.keys, via, rejected: resolved.rejected };
}

function documentOf(row: ReputationAttestationRow): ReputationAttestation | null {
  return readJsonColumn(
    ReputationAttestationSchema.nullable(),
    row.body,
    { table: "knotri_reputation_attestations", column: "body", id: row.id },
    { fallback: null },
  );
}

/**
 * Whether the list should say this vouch lapses soon.
 *
 * Only a vouch that still works can be about to stop working: one that is already lapsed or
 * withdrawn has a louder label, and saying both would just be noise. Kept in one function because
 * the freshly imported document and the stored row have to answer it the same way.
 */
function expiringSoonOf(input: { expiresAt: string; at: string; inForce: boolean }): boolean {
  if (!input.inForce) return false;
  const remaining = Date.parse(input.expiresAt) - Date.parse(input.at);
  return remaining > 0 && remaining <= EXPIRING_NOTICE_DAYS * DAY_MS;
}

function summaryOf(
  row: ReputationAttestationRow,
  problems: readonly string[],
  now: string,
  renewable: boolean,
): KnotriReputationAttestationSummary {
  return {
    id: row.id,
    digest: row.digest,
    subject: { issuer: row.subjectIssuer, keyId: row.subjectKeyId },
    attester: { issuer: row.attesterIssuer, keyId: row.attesterKeyId },
    scope: row.scope,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    trusted: problems.length === 0,
    expiringSoon: expiringSoonOf({
      expiresAt: row.expiresAt,
      at: now,
      inForce: row.revokedAt === null && problems.length === 0,
    }),
    renewable,
    problems: [...problems],
    importedBy: row.importedBy,
    importedAt: row.importedAt,
    revocation: row.revokedAt
      ? {
          at: row.revokedAt,
          by: row.revokedBy ?? "unknown",
          reason: row.revokedReason ?? "unspecified",
        }
      : null,
  };
}

export type AttestationOptions = {
  prisma: KnotriClient;
  now: () => string;
  ids: (prefix: string) => string;
  signer: AttestationSigner & { publicKeyPem?: string };
  /** Keys this deployment configured itself. Only these may vouch; an attested key never can. */
  roots: readonly TrustedKey[];
  /** Tells the subject's deployment that we withdrew the vouch for its key. */
  notify?: PeerNotifier;
};

export function createAttestations(options: AttestationOptions) {
  const { prisma, now, ids, signer, roots } = options;

  /** Re-checks a stored vouch against the keys configured *now*, not against the ones at import. */
  function problemsOf(row: ReputationAttestationRow, at: string): string[] {
    const document = documentOf(row);
    if (!document) return ["attestation_body_unreadable"];
    return verifyAttestation(document, roots, at).problems;
  }

  /** One reading of the clock for both the verdict and the expiry window. */
  function summaryOfNow(row: ReputationAttestationRow): KnotriReputationAttestationSummary {
    const at = now();
    return summaryOf(row, problemsOf(row, at), at, renewableOf(row));
  }

  /**
   * Whether this Space can carry the vouch forward itself. Renewing means signing, so it is only
   * possible for a vouch we made: a partner's vouch has to be renewed by the partner.
   */
  function renewableOf(row: {
    attesterKeyId: string;
    attesterIssuer: string;
    revokedAt: string | null;
  }): boolean {
    return (
      row.revokedAt === null &&
      row.attesterKeyId === signer.keyId &&
      row.attesterIssuer === signer.issuer
    );
  }

  return {
    /**
     * Vouches for another deployment's key.
     *
     * Refused when this deployment has no lasting key of its own: an attestation signed with the
     * ephemeral development key would look official and prove nothing, and the recipient has no way
     * to tell from the document alone.
     */
    async export(
      actor: Actor,
      input: {
        subject: { issuer: string; keyId: string; publicKeyPem: string };
        scope: string;
        days?: number;
      },
    ): Promise<KnotriReputationAttestation> {
      if (signer.keyId === EPHEMERAL_KEY_ID) {
        throw new KnotriConflictError(
          "This deployment signs with a throwaway key, so a vouch from it would prove nothing. Configure KNOTRI_RECEIPT_PRIVATE_KEY first.",
        );
      }
      if (input.subject.keyId === signer.keyId) {
        throw new KnotriConflictError("A vouch cannot be about the key that signs it");
      }
      // A PEM that does not parse produces a document nobody can use, signed by us. Better to say
      // so now than to hand a counterparty a vouch that fails on their side.
      try {
        createPublicKey(input.subject.publicKeyPem.replace(/\\n/g, "\n"));
      } catch {
        throw new KnotriConflictError("That public key is not a usable PEM document");
      }

      const issuedAt = now();
      const days = input.days ?? DEFAULT_ATTESTATION_DAYS;
      const document = buildAttestation({
        subject: {
          issuer: input.subject.issuer,
          keyId: input.subject.keyId,
          publicKeyPem: input.subject.publicKeyPem.replace(/\\n/g, "\n"),
          algorithm: "Ed25519",
        },
        signer,
        scope: input.scope,
        issuedAt,
        expiresAt: new Date(Date.parse(issuedAt) + days * DAY_MS).toISOString(),
      });

      // Cutting a vouch changes nothing here — it is for somebody else's list — but the record of
      // having made the claim belongs to whoever made it.
      await noteKnotriAudit(actor, {
        id: `knotri:attestation:issued:${document.digest}`,
        action: "knotri.reputation.attested",
        target: { type: "knotri_reputation_key", id: input.subject.keyId },
        metadata: {
          attester: signer.keyId,
          expires_at: document.expiresAt,
          scope: input.scope,
        },
      });
      return document;
    },

    /**
     * Takes in a vouch.
     *
     * A document that contradicts itself is refused (that is not a peer we have not decided about,
     * it is a document lying about itself). One that is merely lapsed, or signed by a key we do not
     * know, is kept and shown with its reasons — the person who has to decide whether to trust the
     * attester is exactly the person who needs to see who is claiming what.
     */
    async import(
      actor: Actor,
      input: { attestation: KnotriReputationAttestation },
    ): Promise<KnotriReputationAttestationImport> {
      const verdict = verifyAttestation(input.attestation, roots, now());
      const structural = verdict.problems.filter(
        (problem) =>
          problem.startsWith("attestation_digest_mismatch") ||
          problem.startsWith("attestation_self"),
      );
      if (structural.length > 0) {
        throw new KnotriConflictError(
          `Reputation attestation is not self-consistent: ${structural.join(", ")}`,
        );
      }

      const existing = await findReputationAttestation(prisma, {
        spaceId: actor.spaceId,
        digest: input.attestation.digest,
      });
      if (existing) {
        // Same document, same row. Unlike a card there is no "re-import to upgrade": trust is
        // decided when the ranking is read, so configuring the attester's key is enough on its own.
        return { added: false, summary: summaryOfNow(existing) };
      }

      const id = ids("kra");
      const importedAt = now();
      await insertReputationAttestation(prisma, {
        id,
        spaceId: actor.spaceId,
        subjectIssuer: input.attestation.subject.issuer,
        subjectKeyId: input.attestation.subject.keyId,
        attesterIssuer: input.attestation.attestedBy.issuer,
        attesterKeyId: input.attestation.attestedBy.keyId,
        digest: input.attestation.digest,
        scope: input.attestation.scope,
        expiresAt: input.attestation.expiresAt,
        issuedAt: input.attestation.issuedAt,
        importedBy: actor.userId,
        importedAt,
        body: input.attestation,
      });
      await noteKnotriAudit(actor, {
        id: `knotri:attestation:imported:${input.attestation.digest}`,
        action: "knotri.reputation.attestation_imported",
        target: { type: "knotri_reputation_key", id: input.attestation.subject.keyId },
        metadata: {
          attester: input.attestation.attestedBy.keyId,
          trusted: verdict.trusted,
          expires_at: input.attestation.expiresAt,
        },
      });

      return {
        added: true,
        summary: summaryOf(
          {
            id,
            subjectIssuer: input.attestation.subject.issuer,
            subjectKeyId: input.attestation.subject.keyId,
            attesterIssuer: input.attestation.attestedBy.issuer,
            attesterKeyId: input.attestation.attestedBy.keyId,
            digest: input.attestation.digest,
            scope: input.attestation.scope,
            expiresAt: input.attestation.expiresAt,
            issuedAt: input.attestation.issuedAt,
            importedBy: actor.userId,
            importedAt,
            revokedAt: null,
            revokedBy: null,
            revokedReason: null,
            body: input.attestation,
          },
          verdict.problems,
          importedAt,
          renewableOf({
            attesterKeyId: input.attestation.attestedBy.keyId,
            attesterIssuer: input.attestation.attestedBy.issuer,
            revokedAt: null,
          }),
        ),
      };
    },

    /** Every vouch this Space holds, with what it is worth right now rather than at import. */
    async list(spaceId: string): Promise<{ items: KnotriReputationAttestationSummary[] }> {
      const rows = await listReputationAttestations(prisma, { spaceId });
      return { items: rows.map((row) => summaryOfNow(row)) };
    },

    /**
     * Withdraws a vouch.
     *
     * The cards it let in are left alone on purpose: they are documents somebody imported, and this
     * decision is about the key, not about them. They stop counting the moment this row does, which
     * the next ranking read decides by itself.
     */
    async revoke(
      actor: Actor,
      input: { digest: string; reason: string },
    ): Promise<KnotriReputationAttestationSummary> {
      const existing = await findReputationAttestation(prisma, {
        spaceId: actor.spaceId,
        digest: input.digest,
      });
      if (!existing) throw new KnotriNotFoundError(`Reputation attestation ${input.digest}`);
      if (existing.revokedAt) {
        throw new KnotriConflictError(`Reputation attestation ${input.digest} is already revoked`);
      }

      const revokedAt = now();
      const revoked = await revokeReputationAttestation(prisma, {
        spaceId: actor.spaceId,
        digest: input.digest,
        revokedBy: actor.userId,
        reason: input.reason,
        revokedAt,
      });
      if (revoked === 0) {
        throw new KnotriConflictError(`Reputation attestation ${input.digest} is already revoked`);
      }

      await noteKnotriAudit(actor, {
        id: `knotri:attestation:revoked:${input.digest}`,
        action: "knotri.reputation.attestation_revoked",
        target: { type: "knotri_reputation_key", id: existing.subjectKeyId },
        metadata: { attester: existing.attesterKeyId },
      });
      await options.notify?.attestationRevoked({
        spaceId: actor.spaceId,
        issuer: existing.subjectIssuer,
        digest: input.digest,
        reason: input.reason,
      });

      const at = now();
      // A withdrawn vouch cannot be renewed: the row says why it was withdrawn, and reviving it by
      // signing a new one would be exactly the "undo a decision by renewing" path this avoids.
      return summaryOf(
        { ...existing, revokedAt, revokedBy: actor.userId, revokedReason: input.reason },
        problemsOf(existing, at),
        at,
        false,
      );
    },

    /**
     * Carries a vouch forward by issuing a new one for the same key.
     *
     * Renewal is not an extension of the old document: it is a second decision, made now, with its
     * own expiry. That is why the old row stays exactly as it was — a reader can see that the
     * relationship was continuous rather than retroactively lengthened.
     *
     * Only the attester can renew, because renewing means signing. A vouch from a partner cannot be
     * renewed here; the partner has to issue the next one.
     */
    async renew(
      actor: Actor,
      input: { digest: string; days?: number },
    ): Promise<KnotriReputationAttestationImport> {
      const existing = await findReputationAttestation(prisma, {
        spaceId: actor.spaceId,
        digest: input.digest,
      });
      if (!existing) throw new KnotriNotFoundError(`Reputation attestation ${input.digest}`);
      if (existing.revokedAt) {
        throw new KnotriConflictError(
          `Reputation attestation ${input.digest} was withdrawn; vouch for the key again if that decision has changed`,
        );
      }
      if (existing.attesterKeyId !== signer.keyId || existing.attesterIssuer !== signer.issuer) {
        throw new KnotriConflictError(
          `Only ${existing.attesterKeyId} can renew this vouch: the new document has to be signed by whoever made the claim`,
        );
      }

      const document = documentOf(existing);
      if (!document) {
        throw new KnotriConflictError(
          `Reputation attestation ${input.digest} has no readable body`,
        );
      }

      // Renewing something that has already been renewed would leave two live documents for one
      // key and make "which expiry counts" depend on row order. A later vouch for the same key by
      // the same attester is the successor, whether or not it happens to last as long.
      const siblings = await listReputationAttestations(prisma, { spaceId: actor.spaceId });
      const newer = siblings.find(
        (row) =>
          row.subjectKeyId === existing.subjectKeyId &&
          row.attesterKeyId === existing.attesterKeyId &&
          row.revokedAt === null &&
          row.digest !== existing.digest &&
          Date.parse(row.issuedAt) >= Date.parse(existing.issuedAt),
      );
      if (newer) {
        throw new KnotriConflictError(
          `This vouch was already renewed as ${newer.digest}; renew that one instead`,
        );
      }

      const issuedAt = now();
      const spanMs = input.days
        ? input.days * DAY_MS
        : Math.max(DAY_MS, Date.parse(existing.expiresAt) - Date.parse(existing.issuedAt));
      const renewed = buildAttestation({
        subject: document.subject,
        signer,
        scope: document.scope,
        issuedAt,
        expiresAt: new Date(Date.parse(issuedAt) + spanMs).toISOString(),
      });

      const id = ids("kra");
      await insertReputationAttestation(prisma, {
        id,
        spaceId: actor.spaceId,
        subjectIssuer: renewed.subject.issuer,
        subjectKeyId: renewed.subject.keyId,
        attesterIssuer: renewed.attestedBy.issuer,
        attesterKeyId: renewed.attestedBy.keyId,
        digest: renewed.digest,
        scope: renewed.scope,
        expiresAt: renewed.expiresAt,
        issuedAt: renewed.issuedAt,
        importedBy: actor.userId,
        importedAt: issuedAt,
        body: renewed,
      });
      await noteKnotriAudit(actor, {
        id: `knotri:attestation:renewed:${renewed.digest}`,
        action: "knotri.reputation.attestation_renewed",
        target: { type: "knotri_reputation_key", id: renewed.subject.keyId },
        metadata: {
          attester: renewed.attestedBy.keyId,
          renewed_from: existing.digest,
          expires_at: renewed.expiresAt,
        },
      });

      return {
        added: true,
        summary: summaryOf(
          {
            id,
            subjectIssuer: renewed.subject.issuer,
            subjectKeyId: renewed.subject.keyId,
            attesterIssuer: renewed.attestedBy.issuer,
            attesterKeyId: renewed.attestedBy.keyId,
            digest: renewed.digest,
            scope: renewed.scope,
            expiresAt: renewed.expiresAt,
            issuedAt: renewed.issuedAt,
            importedBy: actor.userId,
            importedAt: issuedAt,
            revokedAt: null,
            revokedBy: null,
            revokedReason: null,
            body: renewed,
          },
          [],
          issuedAt,
          true,
        ),
      };
    },
  };
}

export type KnotriAttestations = ReturnType<typeof createAttestations>;
