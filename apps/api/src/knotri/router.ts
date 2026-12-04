import { ORPCError } from "@orpc/server";
import type { RouterContext } from "../routes/context.js";
import type { KnotriActor } from "./service.js";
import { knotriServiceFor } from "./service-registry.js";

export function knotriRoutes(ctx: RouterContext) {
  const { deps, knotriEnabled } = ctx;
  const service = () => knotriServiceFor(deps.prisma);
  const actor = (context: { actor: KnotriActor | null }): KnotriActor => {
    if (!context.actor) throw new ORPCError("UNAUTHORIZED");
    return { userId: context.actor.userId, spaceId: context.actor.spaceId };
  };

  return {
    knotri: {
      covenants: {
        list: knotriEnabled.knotri.covenants.list.handler(({ context, input }) =>
          service().listCovenants(actor(context), input),
        ),
        save: knotriEnabled.knotri.covenants.save.handler(({ context, input }) =>
          service().saveCovenant(actor(context), input),
        ),
        impact: knotriEnabled.knotri.covenants.impact.handler(({ context, input }) =>
          service().covenantImpact(actor(context), input),
        ),
        // A revision is a new version written under the same optimistic lock as a manual save:
        // there is no path that edits an active covenant in place.
        revise: knotriEnabled.knotri.covenants.revise.handler(({ context, input }) =>
          service().saveCovenant(actor(context), input),
        ),
      },
      policies: {
        get: knotriEnabled.knotri.policies.get.handler(({ context }) =>
          service().policies.get(actor(context)),
        ),
        publish: knotriEnabled.knotri.policies.publish.handler(({ context, input }) =>
          service().policies.publish(actor(context), input),
        ),
        history: knotriEnabled.knotri.policies.history.handler(({ context }) =>
          service().policies.history(actor(context).spaceId),
        ),
        impact: knotriEnabled.knotri.policies.impact.handler(({ context, input }) =>
          service().policies.impact(actor(context), input),
        ),
      },
      tasks: {
        submit: knotriEnabled.knotri.tasks.submit.handler(({ context, input }) =>
          service().submit(actor(context), input),
        ),
        list: knotriEnabled.knotri.tasks.list.handler(({ context, input }) =>
          service().listTasks(actor(context), input),
        ),
        byRun: knotriEnabled.knotri.tasks.byRun.handler(({ context, input }) =>
          service().taskByRun(actor(context), input),
        ),
        plan: knotriEnabled.knotri.tasks.plan.handler(({ context, input }) =>
          service().plan(actor(context), input),
        ),
        revisePlan: knotriEnabled.knotri.tasks.revisePlan.handler(({ context, input }) =>
          service().revisePlan(actor(context), input),
        ),
        dispatch: knotriEnabled.knotri.tasks.dispatch.handler(({ context, input }) =>
          service().dispatch(actor(context), input),
        ),
        collect: knotriEnabled.knotri.tasks.collect.handler(({ context, input }) =>
          service().collect(actor(context), input),
        ),
        get: knotriEnabled.knotri.tasks.get.handler(({ context, input }) =>
          service().get(actor(context), input),
        ),
        graphHistory: knotriEnabled.knotri.tasks.graphHistory.handler(({ context, input }) =>
          service().graphHistory(actor(context), input),
        ),
        cancel: knotriEnabled.knotri.tasks.cancel.handler(({ context, input }) =>
          service().cancel(actor(context), input),
        ),
        approve: knotriEnabled.knotri.tasks.approve.handler(({ context, input }) =>
          service().approveTask(actor(context), input),
        ),
        retry: knotriEnabled.knotri.tasks.retry.handler(({ context, input }) =>
          service().retry(actor(context), input),
        ),
        handoff: knotriEnabled.knotri.tasks.handoff.handler(({ context, input }) =>
          service().handoff(actor(context), input),
        ),
        handoffs: knotriEnabled.knotri.tasks.handoffs.handler(({ context, input }) =>
          service().handoffs(actor(context), input),
        ),
        acceptHandoff: knotriEnabled.knotri.tasks.acceptHandoff.handler(({ context, input }) =>
          service().acceptHandoff(actor(context), input),
        ),
      },
      verdicts: {
        list: knotriEnabled.knotri.verdicts.list.handler(({ context, input }) =>
          service().listVerdicts(actor(context), input),
        ),
      },
      approvals: {
        list: knotriEnabled.knotri.approvals.list.handler(({ context, input }) =>
          service().listApprovals(actor(context), input),
        ),
        decide: knotriEnabled.knotri.approvals.decide.handler(({ context, input }) =>
          service().decideApproval(actor(context), input),
        ),
      },
      receipts: {
        get: knotriEnabled.knotri.receipts.get.handler(({ context, input }) =>
          service().getReceipt(actor(context), input),
        ),
        verify: knotriEnabled.knotri.receipts.verify.handler(({ context, input }) =>
          service().verifyReceipt(actor(context), input),
        ),
        publicKey: knotriEnabled.knotri.receipts.publicKey.handler(() => service().publicKey()),
        verifyOffline: knotriEnabled.knotri.receipts.verifyOffline.handler(({ context, input }) =>
          service().verifyOffline(actor(context), input),
        ),
        export: knotriEnabled.knotri.receipts.export.handler(({ context, input }) =>
          service().exportReceipt(actor(context), input),
        ),
        reseal: knotriEnabled.knotri.receipts.reseal.handler(({ context, input }) =>
          service().resealReceipt(actor(context), input),
        ),
        history: knotriEnabled.knotri.receipts.history.handler(({ context, input }) =>
          service().receiptHistory(actor(context), input),
        ),
      },
      stats: {
        overview: knotriEnabled.knotri.stats.overview.handler(({ context }) =>
          service().stats(actor(context)),
        ),
      },
      templates: {
        list: knotriEnabled.knotri.templates.list.handler(() => service().templates()),
      },
      workers: {
        list: knotriEnabled.knotri.workers.list.handler(({ context, input }) =>
          service().workerPolicy.list(actor(context).spaceId, input),
        ),
        holdWorker: knotriEnabled.knotri.workers.holdWorker.handler(({ context, input }) =>
          service().workerPolicy.hold(actor(context), input),
        ),
        clearQuarantine: knotriEnabled.knotri.workers.clearQuarantine.handler(
          ({ context, input }) => service().workerPolicy.clear(actor(context), input),
        ),
        exportReputation: knotriEnabled.knotri.workers.exportReputation.handler(
          ({ context, input }) => service().reputation.export(actor(context), input),
        ),
        importReputation: knotriEnabled.knotri.workers.importReputation.handler(
          ({ context, input }) => service().reputation.import(actor(context), input),
        ),
        revokeReputation: knotriEnabled.knotri.workers.revokeReputation.handler(
          ({ context, input }) => service().reputation.revoke(actor(context), input),
        ),
        reputationCards: knotriEnabled.knotri.workers.reputationCards.handler(({ context }) =>
          service().reputation.list(actor(context).spaceId),
        ),
        attestKey: knotriEnabled.knotri.workers.attestKey.handler(({ context, input }) =>
          service().attestations.export(actor(context), input),
        ),
        importAttestation: knotriEnabled.knotri.workers.importAttestation.handler(
          ({ context, input }) => service().attestations.import(actor(context), input),
        ),
        revokeAttestation: knotriEnabled.knotri.workers.revokeAttestation.handler(
          ({ context, input }) => service().attestations.revoke(actor(context), input),
        ),
        renewAttestation: knotriEnabled.knotri.workers.renewAttestation.handler(
          ({ context, input }) => service().attestations.renew(actor(context), input),
        ),
        attestations: knotriEnabled.knotri.workers.attestations.handler(({ context }) =>
          service().attestations.list(actor(context).spaceId),
        ),
        fleet: knotriEnabled.knotri.workers.fleet.handler(({ context }) =>
          service().fleet.rollup(actor(context).spaceId),
        ),
      },
      notifications: {
        list: knotriEnabled.knotri.notifications.list.handler(({ context }) =>
          service().notifications.list(actor(context).spaceId),
        ),
        flush: knotriEnabled.knotri.notifications.flush.handler(({ context }) =>
          service().notifications.flush({ spaceId: actor(context).spaceId }),
        ),
      },
      audit: {
        export: knotriEnabled.knotri.audit.export.handler(({ context, input }) =>
          service().exportAudit(actor(context), input),
        ),
      },
    },
  };
}
