import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriWorkerPolicy } from "@rakazo/contracts";
import {
  Badge,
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
import { useState } from "react";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** The kernel's code for "a person stopped it", kept in sync with `MANUAL_HOLD_REASON`. */
const MANUAL_HOLD = "manual_hold";

function ScoreBar({ score }: { score: number }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: percent(score) }} />
      </div>
      <span className="w-9 text-right font-mono text-caption text-muted-foreground">
        {percent(score)}
      </span>
    </div>
  );
}

/**
 * Releases a worker a person has decided to trust again.
 *
 * The reason is required and required to be a sentence, not because the server would accept
 * anything shorter, but because the record is the only thing a later reader has to disagree with.
 */
function ReleaseDialog({
  worker,
  open,
  onOpenChange,
}: {
  worker: KnotriWorkerPolicy;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const usable = reason.trim().length >= 4;

  const release = useMutation({
    mutationFn: () =>
      rpc.knotri.workers.clearQuarantine({ nodeId: worker.nodeId, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(t`Released ${worker.nodeId} back into rotation`);
      onOpenChange(false);
      setReason("");
      // The list, the scores and anything a dispatch is about to read all come from these rows.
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
            <Trans>Release {worker.nodeId}</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-caption text-muted-foreground">
            {worker.hold ? (
              <Trans>
                A person stopped this worker. Releasing it puts it back into rotation; its score and
                its record stay exactly as they were.
              </Trans>
            ) : (
              <Trans>
                It crossed the red lines {worker.stats.covenantViolations} times in this window and
                was taken out of rotation. Releasing it starts the count again from now; its score
                still reflects everything it did.
              </Trans>
            )}
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-release-reason">
                <Trans>Why it is safe to run again</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-release-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                placeholder={t`What you checked, or what changed.`}
              />
            </Field>
          </FieldGroup>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button onClick={() => release.mutate()} disabled={!usable || release.isPending}>
              <Trans>Release</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ClearanceNote({ worker }: { worker: KnotriWorkerPolicy }) {
  const clearance = worker.clearance;
  if (!clearance) return null;
  return (
    <p className="text-caption text-muted-foreground">
      <Trans>
        Released {formatRelativeTime(clearance.at)} by {clearance.by}: {clearance.reason}
      </Trans>
    </p>
  );
}

function HoldNote({ worker }: { worker: KnotriWorkerPolicy }) {
  const hold = worker.hold;
  if (!hold) return null;
  return (
    <p className="text-caption text-muted-foreground">
      <Trans>
        Stopped {formatRelativeTime(hold.at)} by {hold.by}: {hold.reason}
      </Trans>
    </p>
  );
}

/**
 * Stops a worker without waiting for its record to condemn it.
 *
 * The dialog exists for the same reason the release one does: the decision is a sentence somebody
 * has to write down, and it stays attached to the worker afterwards.
 */
function HoldDialog({
  worker,
  open,
  onOpenChange,
}: {
  worker: KnotriWorkerPolicy;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const usable = reason.trim().length >= 4;

  const stop = useMutation({
    mutationFn: () =>
      rpc.knotri.workers.holdWorker({ nodeId: worker.nodeId, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(t`Stopped ${worker.nodeId}`);
      onOpenChange(false);
      setReason("");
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
            <Trans>Stop {worker.nodeId}</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-caption text-muted-foreground">
            <Trans>
              Dispatch stops now, before the third red line. The score and the record are not
              touched: the worker is simply no longer a candidate until someone releases it, with
              grounds, on the record.
            </Trans>
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-hold-reason">
                <Trans>Why it should stop</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-hold-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                placeholder={t`What you saw, or what it did.`}
              />
            </Field>
          </FieldGroup>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="destructive"
              onClick={() => stop.mutate()}
              disabled={!usable || stop.isPending}
            >
              <Trans>Stop it</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WorkerRow({
  worker,
  onRelease,
  onHold,
}: {
  worker: KnotriWorkerPolicy;
  onRelease?: () => void;
  onHold?: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border/60 py-2 last:border-0">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-mono text-body-sm">{worker.nodeId}</span>
          <Badge variant="secondary">{worker.riskClass}</Badge>
          {worker.quarantined && worker.quarantineReason !== MANUAL_HOLD ? (
            <Badge variant="destructive">{t`Quarantined`}</Badge>
          ) : null}
          {worker.hold ? <Badge variant="destructive">{t`Stopped by hand`}</Badge> : null}
        </div>
        <div className="flex flex-wrap gap-x-3 text-caption text-muted-foreground">
          <span>{worker.provider}</span>
          <span>
            {worker.samples === 0 ? t`no history yet` : `${worker.stats.judged} ${t`judged`}`}
          </span>
          {worker.samples === 0 ? null : (
            <span>{`${worker.stats.covenantViolations} ${t`red-line hits`}`}</span>
          )}
          {worker.foreign ? (
            <span>{`${t`foreign`} ${percent(worker.foreign.score)} (${worker.foreign.samples} ${t`runs`})`}</span>
          ) : null}
        </div>
        <ClearanceNote worker={worker} />
        <HoldNote worker={worker} />
      </div>
      <div className="shrink-0 space-y-0.5 text-right">
        <ScoreBar score={worker.score} />
        <div className="flex justify-end gap-x-3 text-caption text-muted-foreground">
          <span>{`${worker.stats.harmonized} ${t`harmonized`}`}</span>
          <span>{`${worker.stats.dissonant} ${t`dissonant`}`}</span>
        </div>
        {worker.quarantined && onRelease ? (
          <Button variant="outline" size="sm" onClick={onRelease}>
            <Trans>Release</Trans>
          </Button>
        ) : null}
        {!worker.quarantined && onHold ? (
          <Button variant="outline" size="sm" onClick={onHold}>
            <Trans>Stop now</Trans>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What the router knows about each executor, from the record this Space already wrote.
 *
 * The list is deliberately a statement of fact rather than a leaderboard: it shows the samples
 * behind a score, so a worker that has run twice does not look as settled as one that has run two
 * hundred times, and a quarantined worker says so instead of quietly disappearing.
 */
export function KnotriWorkers() {
  const queries = useSpaceQueries();
  const workers = useQuery(queries.knotri.workers.list.queryOptions({ input: {} }));
  const [releasing, setReleasing] = useState<KnotriWorkerPolicy | null>(null);
  const [holding, setHolding] = useState<KnotriWorkerPolicy | null>(null);

  if (workers.isPending) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const items = workers.data?.items ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-body-md">
          <Trans>Workers</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-caption text-muted-foreground">
          <Trans>
            Scored from this Space's own record over the last {workers.data?.windowDays ?? 7} days.
            Clearance comes first: a good score never buys a worker a permission it lacks. A
            borrowed score is marked as such and only ever nudges the ranking.
          </Trans>
        </p>
        {items.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No workers are registered yet.</Trans>
          </p>
        ) : (
          <div>
            {items.map((worker) => (
              <WorkerRow
                key={worker.nodeId}
                worker={worker}
                onRelease={() => setReleasing(worker)}
                onHold={() => setHolding(worker)}
              />
            ))}
          </div>
        )}
      </CardContent>
      {releasing ? (
        <ReleaseDialog
          worker={releasing}
          open
          onOpenChange={(open) => {
            if (!open) setReleasing(null);
          }}
        />
      ) : null}
      {holding ? (
        <HoldDialog
          worker={holding}
          open
          onOpenChange={(open) => {
            if (!open) setHolding(null);
          }}
        />
      ) : null}
    </Card>
  );
}
