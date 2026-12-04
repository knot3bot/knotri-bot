import { Trans, useLingui } from "@lingui/react/macro";
import type {
  KnotriHandoff,
  KnotriPlanRepair,
  KnotriVerdict,
  KnotriTaskDetail as TaskDetail,
} from "@rakazo/contracts";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Download,
  GitBranch,
  Play,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { KnotriStateBadge } from "../../components/knotri/verdict-badge";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { KnotriHandoffDialog } from "./handoff-dialog";
import { KnotriPlanCard } from "./plan-card";
import { readPlan } from "./plan-draft";
import { KnotriPlanHistory } from "./plan-history";

const DIMENSIONS = ["object", "semblance", "covenant"] as const;

function dimensionLabel(dimension: (typeof DIMENSIONS)[number]) {
  if (dimension === "object") return <Trans>What happened</Trans>;
  if (dimension === "semblance") return <Trans>Against the plan</Trans>;
  return <Trans>Against your rules</Trans>;
}

function severityTone(severity: "none" | "drift" | "fail") {
  if (severity === "fail") return "text-destructive";
  if (severity === "drift") return "text-amber-600 dark:text-amber-500";
  return "text-emerald-600 dark:text-emerald-500";
}

/** One repair, said in the words the person who reads the verdict needs. */
function RepairLine({ repair }: { repair: KnotriPlanRepair }) {
  if (repair.kind === "annotate_step") {
    return (
      <Trans>
        Note added to step {repair.stepId}: {repair.note}
      </Trans>
    );
  }
  if (repair.kind === "mark_step_skipped") {
    return (
      <Trans>
        Step {repair.stepId} skipped: {repair.reason}
      </Trans>
    );
  }
  if (repair.afterStepId) {
    return (
      <Trans>
        A review step follows {repair.afterStepId}: {repair.note}
      </Trans>
    );
  }
  return <Trans>A review step was added before the first step: {repair.note}</Trans>;
}

function VerdictCard({ verdict }: { verdict: KnotriVerdict }) {
  const { t } = useLingui();
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-body-md">
          {verdict.verdict === "harmonized" ? (
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-500" />
              <Trans>Harmonized</Trans>
            </span>
          ) : verdict.verdict === "repaired" ? (
            <Trans>Repaired and continued</Trans>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlert className="size-4 text-destructive" />
              <Trans>Dissonant</Trans>
            </span>
          )}
        </CardTitle>
        <span className="text-caption text-muted-foreground">
          {formatRelativeTime(verdict.decidedAt)}
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-3">
          {DIMENSIONS.map((dimension) => {
            const check = verdict[dimension];
            return (
              <div key={dimension} className="rounded-md border border-border/60 p-2">
                <div className="text-caption text-muted-foreground">
                  {dimensionLabel(dimension)}
                </div>
                <div className={`text-body-sm font-medium ${severityTone(check.severity)}`}>
                  {check.severity === "none"
                    ? t`OK`
                    : check.severity === "drift"
                      ? t`Drift`
                      : t`Failed`}
                </div>
                {check.reasons.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 text-caption text-muted-foreground">
                    {check.reasons.slice(0, 4).map((reason) => (
                      <li key={reason} className="truncate font-mono">
                        {reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
        {verdict.dissonance ? (
          <p className="text-body-sm text-muted-foreground">{verdict.dissonance.summary}</p>
        ) : null}
        {verdict.repairs.length > 0 ? (
          <div className="space-y-1">
            <div className="text-caption text-muted-foreground">
              <Trans>What the repair changed</Trans>
            </div>
            <ul className="space-y-0.5 text-body-sm text-foreground">
              {verdict.repairs.map((repair, index) => (
                // A repair list is a record of one decision, not a thing that gets reordered.
                <li key={`${repair.kind}-${index}`}>
                  <RepairLine repair={repair} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The children this task handed work to. A link, not a copy: the child owns its own receipt. */
function HandoffsCard({
  items,
  onOpen,
}: {
  items: KnotriHandoff[];
  onOpen?: (taskId: string) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-body-md">
          <Trans>Handed off</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {items.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-body-sm text-foreground">{item.objective}</div>
              <div className="flex flex-wrap gap-x-2 text-caption text-muted-foreground">
                <span>
                  <Trans>steps</Trans> {item.stepIds.join(", ")}
                </span>
                <span>
                  <Trans>accepts until</Trans> {formatRelativeTime(item.expiresAt)}
                </span>
              </div>
            </div>
            {onOpen ? (
              <Button size="sm" variant="ghost" onClick={() => onOpen(item.childTaskId)}>
                <Trans>Open</Trans>
              </Button>
            ) : null}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/**
 * Seals the receipt again, folding in a delegate that finished after the first seal.
 *
 * The reason is required and kept: a second seal is a new document about the same work, and a later
 * reader has to see who decided it was needed. Refusing a seal that would cover nothing new is the
 * server's job — the dialog reports it rather than guessing here.
 */
function ResealDialog({
  taskId,
  open,
  onOpenChange,
}: {
  taskId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const usable = reason.trim().length >= 4;

  const reseal = useMutation({
    mutationFn: () => rpc.knotri.receipts.reseal({ taskId, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(t`Receipt sealed again`);
      setReason("");
      onOpenChange(false);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setReason("");
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Seal this receipt again</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-caption text-muted-foreground">
            <Trans>
              A sealed receipt is never edited. This issues a second one that names the first and
              folds in whatever finished since: same chain, more coverage. The first stays valid and
              stays readable.
            </Trans>
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-reseal-reason">
                <Trans>Why a second seal</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-reseal-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                placeholder={t`What finished late, and why it belongs in the parent's receipt.`}
              />
            </Field>
          </FieldGroup>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button onClick={() => reseal.mutate()} disabled={!usable || reseal.isPending}>
              <Trans>Seal again</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function KnotriTaskDetail({
  taskId,
  onOpenTask,
}: {
  taskId: string;
  /** Opens another task in the same board; the sheet only shows what it is given. */
  onOpenTask?: (taskId: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const [handingOff, setHandingOff] = useState(false);
  const [resealing, setResealing] = useState(false);

  const detailQuery = useQuery({
    ...queries.knotri.tasks.get.queryOptions({ input: { taskId } }),
    refetchInterval: (query) => {
      const state = (query.state.data as TaskDetail | undefined)?.state;
      return state && ["planned", "dispatched", "executing", "verifying"].includes(state)
        ? 2500
        : false;
    },
  });

  const handoffsQuery = useQuery(queries.knotri.tasks.handoffs.queryOptions({ input: { taskId } }));
  const handoffs = handoffsQuery.data?.items ?? [];

  // A task with no receipt has no seals to list, and asking would only return a 404.
  const historyQuery = useQuery({
    ...queries.knotri.receipts.history.queryOptions({ input: { taskId } }),
    enabled: detailQuery.data?.receipt != null,
  });
  const history = historyQuery.data;
  const finishedSince = history?.finishedSince ?? [];

  const refresh = () => queryClient.invalidateQueries();

  const dispatch = useMutation({
    mutationFn: () => rpc.knotri.tasks.dispatch({ taskId }),
    onSuccess: async (result) => {
      if (result.kind === "blocked") {
        toast.error(result.blockReasons[0] ?? t`Cannot dispatch this task`);
      } else if (result.kind === "awaiting_approval") {
        toast.success(t`Waiting for your approval before anything runs`);
      }
      await refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const approve = useMutation({
    mutationFn: () => rpc.knotri.tasks.approve({ taskId }),
    onSuccess: async () => {
      toast.success(t`Approved and dispatched`);
      await refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const retry = useMutation({
    mutationFn: () => rpc.knotri.tasks.retry({ taskId }),
    onSuccess: async (result) => {
      if (result.kind === "awaiting_approval") {
        toast.success(t`Waiting for your approval before this runs again`);
      } else if (result.kind === "blocked") {
        toast.error(result.blockReasons[0] ?? t`Cannot dispatch this task`);
      }
      await refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const cancel = useMutation({
    mutationFn: () => rpc.knotri.tasks.cancel({ taskId, reason: "cancelled from the task page" }),
    onSuccess: async () => {
      toast.success(t`Task cancelled`);
      await refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const verify = useMutation({
    mutationFn: (receiptId: string) => rpc.knotri.receipts.verify({ receiptId }),
    onSuccess: (result) => {
      if (!result.valid) {
        toast.error(result.reasons.join(", "));
        return;
      }
      // A valid receipt can still carry a caveat, such as a delegate that finished after it was
      // sealed. Saying "verified" and stopping there would hide the one thing worth reading.
      toast.success(
        result.warnings.length > 0 ? t`Receipt verified, with notes` : t`Receipt verified`,
      );
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const download = useMutation({
    mutationFn: () => rpc.knotri.receipts.export({ taskId }),
    onSuccess: (receipt) => {
      const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `knotri-receipt-${taskId}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    },
    onError: (error) => toast.error(errorText(error)),
  });

  if (detailQuery.isPending) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <p className="p-4 text-body-sm text-muted-foreground">{t`This task could not be loaded.`}</p>
    );
  }

  const task = detailQuery.data;
  const latestVerdict = task.verdicts.at(-1);
  const busy = dispatch.isPending || approve.isPending || cancel.isPending || retry.isPending;
  const canApprove = task.state === "awaiting_human";
  const canDispatch =
    task.state === "planned" || task.state === "blocked" || task.state === "repaired";
  const canRetry = task.state === "failed" || task.state === "dissonant";
  // A re-seal extends a settled receipt. A task still in flight has nothing to extend, and offering
  // it there would invite a second seal over work that is still being judged.
  const sealable =
    task.receipt !== null &&
    ["harmonized", "dissonant", "failed", "cancelled"].includes(task.state);
  // A plan can change until an executor has one. A task waiting on approval has not been sent
  // yet, so it can still be rewritten; one that a worker stopped to ask about cannot.
  const canEditPlan =
    task.state === "planned" ||
    task.state === "blocked" ||
    (task.state === "awaiting_human" && task.dispatches.length === 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h2 className="truncate text-body-lg font-medium text-foreground">{task.objective}</h2>
          <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
            <KnotriStateBadge state={task.state} />
            <span className="font-mono">{task.id}</span>
            {task.parentTaskId ? (
              <span>
                <Trans>handed off from</Trans>{" "}
                <span className="font-mono">{task.parentTaskId}</span>
              </span>
            ) : null}
            <span>{formatRelativeTime(task.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canApprove ? (
            <Button size="sm" onClick={() => approve.mutate()} disabled={busy}>
              <CheckCircle2 className="size-4" />
              <Trans>Approve and run</Trans>
            </Button>
          ) : null}
          {canDispatch ? (
            <Button size="sm" variant="outline" onClick={() => dispatch.mutate()} disabled={busy}>
              <Play className="size-4" />
              <Trans>Dispatch</Trans>
            </Button>
          ) : null}
          {canRetry ? (
            <Button size="sm" variant="outline" onClick={() => retry.mutate()} disabled={busy}>
              <RotateCcw className="size-4" />
              <Trans>Try again</Trans>
            </Button>
          ) : null}
          {task.graph !== null && task.state !== "cancelled" ? (
            <Button size="sm" variant="outline" onClick={() => setHandingOff(true)} disabled={busy}>
              <GitBranch className="size-4" />
              <Trans>Hand off</Trans>
            </Button>
          ) : null}
          {task.state !== "cancelled" && task.state !== "harmonized" ? (
            <Button size="sm" variant="ghost" onClick={() => cancel.mutate()} disabled={busy}>
              <XCircle className="size-4" />
              <Trans>Cancel</Trans>
            </Button>
          ) : null}
        </div>
      </div>

      {latestVerdict ? <VerdictCard verdict={latestVerdict} /> : null}

      <KnotriPlanCard taskId={task.id} graph={task.graph} canEdit={canEditPlan} />

      <KnotriPlanHistory taskId={task.id} />

      {handoffs.length > 0 ? <HandoffsCard items={handoffs} onOpen={onOpenTask} /> : null}

      <KnotriHandoffDialog
        taskId={task.id}
        plan={task.graph ? readPlan(task.graph.body) : null}
        open={handingOff}
        onOpenChange={setHandingOff}
        {...(onOpenTask ? { onCreated: onOpenTask } : {})}
      />

      <ResealDialog taskId={task.id} open={resealing} onOpenChange={setResealing} />

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="text-body-md">
            <Trans>Receipt</Trans>
          </CardTitle>
          {task.receipt ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => verify.mutate(task.receipt?.id ?? "")}
                disabled={verify.isPending}
              >
                <Trans>Verify</Trans>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => download.mutate()}
                disabled={download.isPending}
              >
                <Download className="size-4" />
                <Trans>Export</Trans>
              </Button>
              {sealable ? (
                <Button size="sm" variant="outline" onClick={() => setResealing(true)}>
                  <Trans>Seal again</Trans>
                </Button>
              ) : null}
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-1 text-caption text-muted-foreground">
          {task.receipt ? (
            <>
              <div>
                <Trans>Seal</Trans> {task.receipt.version}
                {task.receipt.version > 1 ? <Trans> (re-sealed)</Trans> : null}
              </div>
              <div>
                <Trans>Merkle root</Trans>:{" "}
                <span className="font-mono">{task.receipt.merkleRoot}</span>
              </div>
              <div>
                <Trans>Signed by</Trans>:{" "}
                <span className="font-mono">{task.receipt.keyId ?? t`not signed`}</span>
              </div>
              {finishedSince.length > 0 ? (
                <p className="pt-1 text-warning">
                  <Trans>Delegated receipts landed after this seal:</Trans> {finishedSince.length}
                  {". "}
                  <Trans>
                    Sealing again folds them in, and the current document stays readable.
                  </Trans>
                </p>
              ) : null}
              {history && history.seals.length > 1 ? (
                <div className="space-y-1 pt-2">
                  <div className="text-foreground">
                    <Trans>Seals</Trans>
                  </div>
                  <ul className="space-y-0.5">
                    {history.seals.map((seal) => (
                      <li key={seal.receiptId} className="flex flex-wrap items-center gap-x-2">
                        <span className="font-mono text-foreground">{seal.seal}</span>
                        <span>{formatRelativeTime(seal.issuedAt)}</span>
                        <span>
                          <Trans>covers</Trans> {seal.children}
                        </span>
                        {seal.pending > 0 ? (
                          <span>
                            <Trans>was waiting on</Trans> {seal.pending}
                          </span>
                        ) : null}
                        {seal.supersedes ? (
                          <span>
                            <Trans>replaces</Trans>{" "}
                            <span className="font-mono">{seal.supersedes}</span>
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <p>
              <Trans>A receipt is issued once the task is verified.</Trans>
            </p>
          )}
          {verify.data ? (
            <div className="space-y-1 pt-2">
              <div className="flex flex-wrap gap-x-3">
                <span>
                  <Trans>Covers delegated receipts</Trans> {verify.data.coverage.children.length}
                </span>
                <span>
                  <Trans>Still running</Trans> {verify.data.coverage.pending.length}
                </span>
                {verify.data.coverage.supersedes ? (
                  <span>
                    <Trans>Replaces seal</Trans>{" "}
                    <span className="font-mono">{verify.data.coverage.supersedes}</span>
                  </span>
                ) : null}
              </div>
              {verify.data.warnings.length > 0 ? (
                <ul className="space-y-0.5">
                  {verify.data.warnings.map((warning) => (
                    <li key={warning} className="font-mono text-muted-foreground">
                      {warning}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-body-md">
            <Trans>Timeline</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-1">
            {task.audit.map((entry) => (
              <li key={entry.seq} className="flex items-center gap-2 text-caption">
                <span className="w-10 shrink-0 text-muted-foreground">#{entry.seq}</span>
                <span className="font-mono text-foreground">{entry.event}</span>
                <span className="text-muted-foreground">
                  {entry.from} → {entry.to}
                </span>
                <span className="ml-auto text-muted-foreground">
                  {formatRelativeTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
