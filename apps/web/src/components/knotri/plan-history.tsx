import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriGraph } from "@rakazo/contracts";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import type { PlanDiff, StepField } from "./plan-diff";
import { diffPlans } from "./plan-diff";
import { readPlan } from "./plan-draft";

function sourceLabel(source: KnotriGraph["source"]) {
  if (source === "planner") return <Trans>Planner</Trans>;
  if (source === "user") return <Trans>You</Trans>;
  if (source === "repair") return <Trans>Repair</Trans>;
  return <Trans>Hand off</Trans>;
}

function fieldLabel(field: StepField) {
  if (field === "intent") return <Trans>purpose</Trans>;
  if (field === "action") return <Trans>action</Trans>;
  if (field === "target") return <Trans>address</Trans>;
  if (field === "requires") return <Trans>dependencies</Trans>;
  if (field === "risk") return <Trans>risk</Trans>;
  return <Trans>optional</Trans>;
}

function Swap({ before, after }: { before: string; after: string }) {
  return (
    <span className="text-muted-foreground">
      <span className="line-through">{before}</span> →{" "}
      <span className="text-foreground">{after}</span>
    </span>
  );
}

/**
 * Two revisions side by side, as a list of edits. A repair is only worth trusting if the reader can
 * see that it added a note or a review step instead of quietly rewriting what they asked for.
 */
export function PlanDiffView({ diff }: { diff: PlanDiff }) {
  const { t } = useLingui();
  if (diff.unchanged) {
    return (
      <p className="text-caption text-muted-foreground">
        <Trans>This revision says the same thing as the one before it.</Trans>
      </p>
    );
  }

  return (
    <div className="space-y-1 rounded-md border border-border/60 p-2 text-caption">
      {diff.goal ? (
        <div>
          <span className="text-muted-foreground">{t`Goal`}: </span>
          <Swap before={diff.goal.before} after={diff.goal.after} />
        </div>
      ) : null}
      {diff.rollback ? (
        <div>
          <span className="text-muted-foreground">{t`Restart point`}: </span>
          <Swap before={diff.rollback.before} after={diff.rollback.after} />
        </div>
      ) : null}
      {diff.added.map((step) => (
        <div key={`added-${step.id}`} className="text-emerald-600 dark:text-emerald-500">
          + <span className="font-mono">{step.id}</span> {step.intent}
        </div>
      ))}
      {diff.removed.map((step) => (
        <div key={`removed-${step.id}`} className="text-destructive">
          − <span className="font-mono">{step.id}</span> {step.intent}
        </div>
      ))}
      {diff.edited.map((edit) => (
        <div key={`edited-${edit.id}`} className="text-amber-600 dark:text-amber-500">
          ~ <span className="font-mono">{edit.id}</span>{" "}
          {edit.fields.map((field, index) => (
            <span key={field}>
              {index > 0 ? ", " : ""}
              {fieldLabel(field)}
            </span>
          ))}
        </div>
      ))}
      {diff.linked.map((edge) => (
        <div key={`linked-${edge.from}-${edge.to}`} className="text-muted-foreground">
          <span className="font-mono">
            {edge.from} → {edge.to}
          </span>{" "}
          <Trans>now waits</Trans>
        </div>
      ))}
      {diff.unlinked.map((edge) => (
        <div key={`unlinked-${edge.from}-${edge.to}`} className="text-muted-foreground">
          <span className="font-mono">
            {edge.from} → {edge.to}
          </span>{" "}
          <Trans>no longer waits</Trans>
        </div>
      ))}
    </div>
  );
}

/**
 * The plan as it changed. Hidden until there is more than one revision: a plan nobody touched has no
 * history worth a card, and this component is rendered on every task.
 */
export function KnotriPlanHistory({ taskId }: { taskId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [openId, setOpenId] = useState<string | null>(null);
  const historyQuery = useQuery(
    queries.knotri.tasks.graphHistory.queryOptions({ input: { taskId } }),
  );
  const items = historyQuery.data?.items ?? [];
  if (items.length < 2) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-body-md">
          <Trans>Plan history</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {items.map((item, index) => {
          const previous = index > 0 ? items[index - 1] : undefined;
          const plan = readPlan(item.body);
          const before = previous ? readPlan(previous.body) : null;
          const diff = plan && before ? diffPlans(before, plan) : null;
          const expanded = openId === item.id;
          return (
            <div key={item.id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <span className="font-mono text-foreground">v{item.revision}</span>
                <span className="text-muted-foreground">{sourceLabel(item.source)}</span>
                <span className="text-muted-foreground">{formatRelativeTime(item.createdAt)}</span>
                {previous ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setOpenId(expanded ? null : item.id)}
                  >
                    {expanded ? <Trans>Hide changes</Trans> : <Trans>See changes</Trans>}
                  </Button>
                ) : null}
              </div>
              {expanded ? (
                diff ? (
                  <PlanDiffView diff={diff} />
                ) : (
                  <p className="text-caption text-muted-foreground">
                    {t`This revision cannot be read, so it cannot be compared.`}
                  </p>
                )
              ) : null}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
