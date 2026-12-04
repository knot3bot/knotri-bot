import { Trans } from "@lingui/react/macro";
import type { KnotriTaskState } from "@rakazo/contracts";
import { Badge } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleDashed, ShieldAlert, Wrench } from "lucide-react";
import { Link } from "react-router-dom";
import { rpc } from "../../lib/query/rpc";

type Tone = "verified" | "repaired" | "dissonant" | "pending" | "none";

function toneFor(state: KnotriTaskState | undefined): Tone {
  if (!state) return "none";
  if (state === "harmonized") return "verified";
  if (state === "repaired") return "repaired";
  if (state === "dissonant" || state === "failed") return "dissonant";
  if (state === "cancelled") return "none";
  return "pending";
}

const VARIANT: Record<Tone, "default" | "secondary" | "destructive" | "outline"> = {
  verified: "default",
  repaired: "secondary",
  dissonant: "destructive",
  pending: "outline",
  none: "outline",
};

/**
 * The badge under a bot reply. It answers one question — "was this checked?" — and links to the
 * task page for everything else. A reply with no KNOTRI task renders nothing at all, so ordinary
 * chat is unchanged.
 *
 * The hooks live in the inner component so a message without a run never mounts a query: most
 * messages are not tasks, and a transcript can hold thousands.
 */
export function KnotriVerdictBadge({ runId }: { runId: string | null | undefined }) {
  if (!runId) return null;
  return <KnotriVerdictBadgeForRun runId={runId} />;
}

function KnotriVerdictBadgeForRun({ runId }: { runId: string }) {
  const query = useQuery({
    queryKey: ["knotri", "by-run", runId],
    queryFn: () => rpc.knotri.tasks.byRun({ runId }),
    staleTime: 30_000,
    retry: false,
  });

  const task = query.data?.task;
  if (!task) return null;
  const tone = toneFor(task.state);

  const label =
    tone === "verified" ? (
      <Trans>Verified</Trans>
    ) : tone === "repaired" ? (
      <Trans>Verified after a repair</Trans>
    ) : tone === "dissonant" ? (
      <Trans>Failed verification</Trans>
    ) : tone === "pending" ? (
      <Trans>Verifying…</Trans>
    ) : (
      <Trans>Not verified</Trans>
    );

  const Icon =
    tone === "verified"
      ? CheckCircle2
      : tone === "repaired"
        ? Wrench
        : tone === "dissonant"
          ? ShieldAlert
          : CircleDashed;

  return (
    <Link
      to={`/app/knotri?task=${encodeURIComponent(task.id)}`}
      className="inline-flex w-fit items-center gap-1.5 rounded-full py-0.5 text-caption text-muted-foreground underline-offset-2 hover:underline"
    >
      <Badge variant={VARIANT[tone]} className="gap-1 px-2 py-0 text-caption">
        <Icon aria-hidden className="size-3" />
        {label}
      </Badge>
      <span className="max-w-40 truncate">{task.objective}</span>
    </Link>
  );
}

/** A compact state chip, reused by the task list and the detail header. */
export function KnotriStateBadge({ state }: { state: KnotriTaskState }) {
  const tone = toneFor(state);
  const label =
    state === "drafted" ? (
      <Trans>Draft</Trans>
    ) : state === "planned" ? (
      <Trans>Planned</Trans>
    ) : state === "blocked" ? (
      <Trans>Blocked</Trans>
    ) : state === "dispatched" ? (
      <Trans>Dispatched</Trans>
    ) : state === "executing" ? (
      <Trans>Running</Trans>
    ) : state === "awaiting_human" ? (
      <Trans>Waiting for you</Trans>
    ) : state === "verifying" ? (
      <Trans>Verifying</Trans>
    ) : state === "harmonized" ? (
      <Trans>Verified</Trans>
    ) : state === "repaired" ? (
      <Trans>Repaired</Trans>
    ) : state === "dissonant" ? (
      <Trans>Dissonant</Trans>
    ) : state === "cancelled" ? (
      <Trans>Cancelled</Trans>
    ) : (
      <Trans>Failed</Trans>
    );
  return <Badge variant={VARIANT[tone]}>{label}</Badge>;
}
