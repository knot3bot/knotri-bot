import type {
  KnotriCovenantVersion,
  KnotriPolicyDraft,
  KnotriPolicyHistory,
  KnotriPolicyImpact,
  KnotriPolicyPack,
  KnotriPolicyPublishInput,
  KnotriPolicyVersionSet,
  KnotriPolicyView,
} from "@rakazo/contracts";
import type { KnotriClient, KnotriOrgPolicyRow, KnotriTransactionalClient } from "@rakazo/db";
import {
  getActiveOrgPolicy,
  getActiveSpacePolicy,
  insertCovenantVersion,
  insertOrgPolicyVersion,
  listCovenantVersions,
  listOrgPolicyVersions,
  supersedeCovenant,
  supersedeOrgPolicy,
} from "@rakazo/db";
import type { PolicyPack } from "@rakazo/knotri";
import { composePolicies, PolicyPackSchema, policyDigestOf } from "@rakazo/knotri";
import { noteKnotriAudit } from "./audit-journal.js";
import { KnotriConflictError, KnotriForbiddenError } from "./errors.js";
import type { createPolicyImpact } from "./policy-impact.js";

/**
 * The Space's policy pack: read the floor in force, publish the next one, keep the old ones.
 *
 * Three decisions are worth stating, because each one has an obvious alternative that is worse:
 *
 * A pack is stored as a covenant row under the `org` scope. It is the same kind of document
 * (versioned, digested, never edited) and it joins the same merge, so a separate table would only
 * be a second place to get versioning wrong. An organization's pack gets its own table because it
 * is keyed by the organization: a covenant row needs a Space, and inventing one to hold rules that
 * outlive it would be the lie that later breaks a join.
 *
 * Publishing never edits. A task frozen last month ran under the pack of that month, and the only
 * way to answer "what were the rules then" is to keep the row that was in force.
 *
 * The digest names the rules, not the row. A receipt quotes the covenant, the covenant quotes this
 * digest, so two tasks can be told apart by which floor they ran under without either of them
 * carrying a copy of the pack.
 *
 * Publishing is an organization admin decision. A floor that applies to everybody cannot be set by
 * whoever happens to be editing the screen, and guests cannot be handed the pen at all.
 */

type Actor = { userId: string; spaceId: string };

export type PublisherRole = "owner" | "admin" | "member" | null;

/** Both the label a person sees in the covenant list and the name this module writes. */
const POLICY_NAME = "space-policy";

export type PolicyOptions = {
  prisma: KnotriTransactionalClient;
  now: () => string;
  ids: (prefix: string) => string;
  /** The organization the Space belongs to. Null for a Space whose owner is gone. */
  organizationOf: (spaceId: string) => Promise<string | null>;
  /** The caller's organization role, so publishing can be refused before anything is written. */
  roleOf: (actor: Actor) => Promise<PublisherRole>;
  /** Reads running tasks and asks the candidate floor what it would stop. */
  impact: ReturnType<typeof createPolicyImpact>;
};

export function canPublishPolicy(role: PublisherRole): boolean {
  return role === "owner" || role === "admin";
}

/**
 * A policy row nobody can read is worse than no policy: it would silently stop being a floor. The
 * caller decides what to do with a broken one, so this says what is wrong rather than throwing.
 */
function packOf(row: KnotriCovenantVersion): KnotriPolicyPack | null {
  const parsed = PolicyPackSchema.safeParse(row.body);
  if (!parsed.success) return null;
  return toPack(parsed.data, row);
}

function toPack(
  policy: PolicyPack,
  row: { id: string; createdBy: string | null; createdAt: string },
): KnotriPolicyPack {
  return {
    id: row.id,
    version: policy.version,
    digest: policyDigestOf(policy),
    forbidden: policy.forbidden.map((rule) => ({
      id: rule.id,
      label: rule.label,
      actionKinds: rule.actionKinds,
      targets: rule.targets,
    })),
    approval: policy.approval,
    valuePriority: policy.valuePriority,
    requireEvidence: policy.requireEvidence,
    autoReseal: policy.autoReseal,
    sources: policy.sources.map((source) => ({ ...source })),
    note: policy.note ?? null,
    publishedBy: row.createdBy,
    publishedAt: row.createdAt,
  };
}

/**
 * The version a new publish gets. Read from the newest row rather than from the active one, so
 * archiving the active pack cannot make the next version reuse a number.
 */
function nextVersion(rows: readonly { version: number }[]): number {
  return rows.reduce((highest, row) => Math.max(highest, row.version), 0) + 1;
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "P2002";
}

/** A person writes a label; the id is ours, and an existing rule keeps the one it had. */
function ruleId(input: { id?: string }, index: number): string {
  return input.id ?? `policy-forbidden-${index + 1}`;
}

/** The document a draft becomes. Used by both publish and the impact preview, so they agree. */
function documentOf(draft: KnotriPolicyDraft, input: { id: string; version: number; at: string }) {
  return PolicyPackSchema.parse({
    id: input.id,
    version: input.version,
    forbidden: draft.forbidden.map((rule, index) => ({
      id: ruleId(rule, index),
      label: rule.label,
      actionKinds: rule.actionKinds,
      targets: [],
    })),
    approval: draft.approval,
    valuePriority: draft.valuePriority,
    requireEvidence: draft.requireEvidence,
    autoReseal: draft.autoReseal,
    note: draft.note,
    updatedAt: input.at,
  });
}

function versionSet(items: KnotriPolicyPack[], current: string | null): KnotriPolicyVersionSet {
  return { current, items };
}

export function createPolicies(options: PolicyOptions) {
  const { prisma, now, ids } = options;

  async function organizationPack(spaceId: string): Promise<{
    organizationId: string | null;
    row: KnotriOrgPolicyRow | null;
    pack: PolicyPack | null;
  }> {
    const organizationId = await options.organizationOf(spaceId);
    if (!organizationId) return { organizationId: null, row: null, pack: null };
    const row = await getActiveOrgPolicy(prisma, { organizationId });
    if (!row) return { organizationId, row: null, pack: null };
    const parsed = PolicyPackSchema.safeParse(row.body);
    return { organizationId, row, pack: parsed.success ? parsed.data : null };
  }

  async function spacePack(spaceId: string): Promise<{
    row: KnotriCovenantVersion | null;
    pack: PolicyPack | null;
  }> {
    const row = await getActiveSpacePolicy(prisma, { spaceId });
    if (!row) return { row: null, pack: null };
    const parsed = PolicyPackSchema.safeParse(row.body);
    return { row, pack: parsed.success ? parsed.data : null };
  }

  async function requirePublisher(actor: Actor): Promise<void> {
    const role = await options.roleOf(actor);
    if (!canPublishPolicy(role)) {
      throw new KnotriForbiddenError(
        "Only an organization owner or admin can publish a policy pack.",
      );
    }
  }

  async function publishSpace(actor: Actor, draft: KnotriPolicyDraft): Promise<KnotriPolicyPack> {
    const publishedAt = now();
    // Read inside the transaction: two people publishing at once must not both see the same
    // version. The partial unique index is the backstop, not the plan.
    try {
      return await prisma.$transaction(async (tx: KnotriClient) => {
        const rows = await listCovenantVersions(tx, {
          spaceId: actor.spaceId,
          scope: "org",
          limit: 200,
        });
        const current = rows.find((row) => row.status === "active") ?? null;
        const version = nextVersion(rows);
        const nextId = ids("cv-policy");
        const document = documentOf(draft, { id: nextId, version, at: publishedAt });

        if (current) {
          await supersedeCovenant(tx, { previousId: current.id, nextId });
        }
        const row = await insertCovenantVersion(tx, {
          id: nextId,
          spaceId: actor.spaceId,
          scope: "org",
          ownerUserId: null,
          botId: null,
          name: POLICY_NAME,
          version,
          digest: policyDigestOf(document),
          status: "active",
          supersedesId: current?.id ?? null,
          body: document,
          createdBy: actor.userId,
        });

        await auditPublish(actor, {
          scope: "space",
          id: row.id,
          version,
          digest: row.digest,
          document,
        });
        return toPack(document, row);
      });
    } catch (error) {
      // The index refused a second active pack. Saying so is better than a stack trace: the
      // person can read the version that won and decide whether to change it.
      if (isUniqueViolation(error)) {
        throw new KnotriConflictError(
          "Another policy version was published at the same time. Reload and try again.",
        );
      }
      throw error;
    }
  }

  async function publishOrganization(
    actor: Actor,
    organizationId: string,
    draft: KnotriPolicyDraft,
  ): Promise<KnotriPolicyPack> {
    const publishedAt = now();
    try {
      return await prisma.$transaction(async (tx: KnotriClient) => {
        const rows = await listOrgPolicyVersions(tx, { organizationId, limit: 200 });
        const current = rows.find((row) => row.status === "active") ?? null;
        const version = nextVersion(rows);
        const nextId = ids("org-policy");
        const document = documentOf(draft, { id: nextId, version, at: publishedAt });

        if (current) await supersedeOrgPolicy(tx, { previousId: current.id });
        const row = await insertOrgPolicyVersion(tx, {
          id: nextId,
          organizationId,
          publishedBySpaceId: actor.spaceId,
          version,
          digest: policyDigestOf(document),
          body: document,
          status: "active",
          supersedesId: current?.id ?? null,
          createdBy: actor.userId,
        });

        await auditPublish(actor, {
          scope: "organization",
          id: row.id,
          version,
          digest: row.digest,
          document,
        });
        return toPack(document, row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new KnotriConflictError(
          "Another organization policy version was published at the same time. Reload and try again.",
        );
      }
      throw error;
    }
  }

  async function auditPublish(
    actor: Actor,
    input: {
      scope: "space" | "organization";
      id: string;
      version: number;
      digest: string;
      document: PolicyPack;
    },
  ): Promise<void> {
    await noteKnotriAudit(actor, {
      id: `knotri:policy:published:${input.id}`,
      action: "knotri.policy.published",
      target: { type: "knotri_policy", id: input.id },
      metadata: {
        scope: input.scope,
        version: input.version,
        digest: input.digest,
        forbidden: input.document.forbidden.length,
        require_evidence: input.document.requireEvidence,
        auto_reseal: input.document.autoReseal,
        auto_approve: input.document.approval.autoApprove,
        risk_class: input.document.approval.riskClass,
        note: input.document.note ?? null,
      },
    });
  }

  return {
    /** The three floors and whether this caller may set one. */
    async get(actor: Actor): Promise<KnotriPolicyView> {
      const [space, organization, role] = await Promise.all([
        spacePack(actor.spaceId),
        organizationPack(actor.spaceId),
        options.roleOf(actor),
      ]);
      const effective = composePolicies({
        organization: organization.pack,
        space: space.pack,
      });
      // The composed floor has no row of its own; it inherits the newest publication time so the
      // screen can say when the rules last changed rather than when they were read.
      const latest =
        [space.row?.createdAt, organization.row?.createdAt]
          .filter((value): value is string => typeof value === "string")
          .sort()
          .at(-1) ?? now();
      return {
        pack: space.pack && space.row ? toPack(space.pack, space.row) : null,
        organization:
          organization.pack && organization.row
            ? toPack(organization.pack, organization.row)
            : null,
        effective: effective
          ? toPack(effective, { id: effective.id, createdBy: null, createdAt: latest })
          : null,
        canPublish: canPublishPolicy(role),
      };
    },

    /**
     * The pack a task started right now would inherit. Handed to the kernel as the floor, so the
     * submit path and the workbench read the same row.
     */
    async inForce(spaceId: string): Promise<PolicyPack | null> {
      const [space, organization] = await Promise.all([
        spacePack(spaceId),
        organizationPack(spaceId),
      ]);
      return composePolicies({ organization: organization.pack, space: space.pack });
    },

    async publish(actor: Actor, input: KnotriPolicyPublishInput): Promise<KnotriPolicyPack> {
      await requirePublisher(actor);
      if (input.scope === "space") return publishSpace(actor, input);
      const { organizationId } = await organizationPack(actor.spaceId);
      if (!organizationId) {
        throw new KnotriConflictError(
          "This Space has no organization, so there is no organization policy to publish.",
        );
      }
      return publishOrganization(actor, organizationId, input);
    },

    async history(spaceId: string): Promise<KnotriPolicyHistory> {
      const [rows, organization] = await Promise.all([
        listCovenantVersions(prisma, { spaceId, scope: "org", limit: 100 }),
        organizationPack(spaceId),
      ]);
      const sorted = [...rows].sort((left, right) => right.version - left.version);
      const items = sorted
        .map((row) => packOf(row))
        .filter((pack): pack is KnotriPolicyPack => pack !== null);
      const current = sorted.find((row) => row.status === "active") ?? null;

      const orgRows = organization.organizationId
        ? await listOrgPolicyVersions(prisma, {
            organizationId: organization.organizationId,
            limit: 100,
          })
        : [];
      const orgItems = orgRows.flatMap((row) => {
        const parsed = PolicyPackSchema.safeParse(row.body);
        return parsed.success ? [toPack(parsed.data, row)] : [];
      });
      const orgCurrent = orgRows.find((row) => row.status === "active") ?? null;

      return {
        space: versionSet(items, current?.id ?? null),
        organization: versionSet(orgItems, orgCurrent?.id ?? null),
      };
    },

    /**
     * What publishing would do to the tasks already running. A draft is previewed without being
     * written; no draft previews the floor in force, which answers "did the last publish break
     * anything" without needing a second endpoint.
     */
    async impact(actor: Actor, input: { draft?: KnotriPolicyDraft }): Promise<KnotriPolicyImpact> {
      const candidate = input.draft
        ? documentOf(input.draft, { id: "policy-preview", version: 1, at: now() })
        : await this.inForce(actor.spaceId);
      if (!candidate)
        return { digest: null, tasks: [], counts: { running: 0, affected: 0, steps: 0 } };
      const read = await options.impact(actor.spaceId, candidate);
      return {
        digest: policyDigestOf(candidate),
        tasks: read.tasks,
        counts: {
          running: read.running,
          affected: read.tasks.length,
          steps: read.tasks.reduce((total, task) => total + task.steps.length, 0),
        },
      };
    },
  };
}
