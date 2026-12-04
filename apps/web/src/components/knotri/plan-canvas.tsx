import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@rakazo/ui-web";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import { useEventListener } from "../../lib/use-event-listener";
import type { Plan, PlanLinkProblem } from "./plan-draft";
import { connectSteps } from "./plan-draft";
import { edgePath, layoutPlan } from "./plan-layout";

type Offset = { x: number; y: number };
type Drag = { id: string; pointerX: number; pointerY: number; originX: number; originY: number };
type Link = { from: string; x: number; y: number };

const PROBLEM_TEXT: Record<PlanLinkProblem, ReactNode> = {
  self: <Trans>A step cannot wait for itself.</Trans>,
  unknown: <Trans>That step is no longer in the plan.</Trans>,
  exists: <Trans>These two steps are already connected.</Trans>,
  cycle: <Trans>That would make the plan circular, so it is not allowed.</Trans>,
};

/**
 * The plan as a graph: steps are boxes, `requires` are arrows, and a reader can rearrange what
 * waits for what by dragging from one step's handle onto another. Positions are only how the
 * picture is drawn - the plan that is saved is still the same list of steps and dependencies.
 *
 * Editing is off unless `onChange` is given, so the same component reads a finished task's plan.
 */
export function KnotriPlanCanvas({
  plan,
  selectedId,
  onSelect,
  onChange,
}: {
  plan: Plan;
  selectedId: string | null;
  onSelect: (stepId: string | null) => void;
  /** Absent means read-only: no handles, no removable edges, no dragging. */
  onChange?: (plan: Plan) => void;
}) {
  const { t } = useLingui();
  const editable = onChange !== undefined;
  const layout = useMemo(() => layoutPlan(plan), [plan]);
  const [offsets, setOffsets] = useState<Record<string, Offset>>({});
  const [drag, setDrag] = useState<Drag | null>(null);
  const [link, setLink] = useState<Link | null>(null);
  const [problem, setProblem] = useState<PlanLinkProblem | null>(null);
  const moved = useRef(false);
  const surface = useRef<HTMLDivElement>(null);

  const nodes = layout.nodes.map((node) => ({
    ...node,
    x: node.x + (offsets[node.id]?.x ?? 0),
    y: node.y + (offsets[node.id]?.y ?? 0),
  }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const order = new Map(plan.steps.map((step, index) => [step.id, index]));

  const inSurface = (clientX: number, clientY: number) => {
    const rect = surface.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  };

  useEventListener(drag ? window : null, "mousemove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.pointerX;
    const dy = event.clientY - drag.pointerY;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved.current = true;
    setOffsets((current) => ({
      ...current,
      [drag.id]: { x: drag.originX + dx, y: drag.originY + dy },
    }));
  });
  useEventListener(drag ? window : null, "mouseup", () => setDrag(null));

  useEventListener(link ? window : null, "mousemove", (event) => {
    const point = inSurface(event.clientX, event.clientY);
    setLink((current) => (current ? { ...current, x: point.x, y: point.y } : current));
  });
  useEventListener(link ? window : null, "mouseup", () => setLink(null));

  const finishLink = (toId: string) => {
    if (!link || !editable) return;
    const attempt = connectSteps(plan, link.from, toId);
    if (attempt.problem) setProblem(attempt.problem);
    else {
      setProblem(null);
      onChange(attempt.plan);
    }
    setLink(null);
  };

  const startDrag = (event: ReactMouseEvent, id: string) => {
    if (!editable) return;
    event.preventDefault();
    moved.current = false;
    setDrag({
      id,
      pointerX: event.clientX,
      pointerY: event.clientY,
      originX: offsets[id]?.x ?? 0,
      originY: offsets[id]?.y ?? 0,
    });
  };

  const startLink = (event: ReactMouseEvent, id: string) => {
    if (!editable) return;
    event.preventDefault();
    event.stopPropagation();
    moved.current = false;
    const point = inSurface(event.clientX, event.clientY);
    setLink({ from: id, x: point.x, y: point.y });
    setProblem(null);
  };

  const linkingFrom = link ? byId.get(link.from) : undefined;

  return (
    <div className="space-y-2">
      {editable ? (
        <p className="text-caption text-muted-foreground">
          <Trans>
            Drag a step to move it. Drag from its handle onto the step that should wait for it, and
            click an arrow to remove it.
          </Trans>
        </p>
      ) : null}
      {problem ? (
        <p role="status" className="text-caption text-amber-600 dark:text-amber-500">
          {PROBLEM_TEXT[problem]}
        </p>
      ) : null}
      <div className="overflow-auto rounded-md border border-border/60 bg-muted/20">
        <div
          ref={surface}
          className="relative"
          style={{ width: layout.width, height: Math.max(layout.height, 240) }}
          data-testid="plan-canvas"
        >
          <svg
            className="pointer-events-none absolute inset-0 text-border"
            width={layout.width}
            height={Math.max(layout.height, 240)}
            aria-hidden="true"
          >
            <defs>
              <marker
                id="knotri-plan-arrow"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 0 L 8 4 L 0 8 z" fill="currentColor" />
              </marker>
            </defs>
            {layout.edges.map((edge) => {
              const from = byId.get(edge.from);
              const to = byId.get(edge.to);
              if (!from || !to) return null;
              return (
                <path
                  key={`${edge.from}->${edge.to}`}
                  d={edgePath(from, to)}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  markerEnd="url(#knotri-plan-arrow)"
                />
              );
            })}
            {link && linkingFrom ? (
              <path
                d={`M ${linkingFrom.x + linkingFrom.width} ${linkingFrom.y + linkingFrom.height / 2} L ${link.x} ${link.y}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
            ) : null}
          </svg>

          {layout.edges.map((edge) => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            if (!from || !to || !editable) return null;
            const label = t`Remove dependency from step ${(order.get(edge.from) ?? 0) + 1} to step ${(order.get(edge.to) ?? 0) + 1}`;
            return (
              <button
                key={`remove-${edge.from}->${edge.to}`}
                type="button"
                aria-label={label}
                onClick={() => {
                  setProblem(null);
                  onChange({
                    ...plan,
                    steps: plan.steps.map((step) =>
                      step.id === edge.to
                        ? { ...step, requires: step.requires.filter((id) => id !== edge.from) }
                        : step,
                    ),
                  });
                }}
                className="absolute z-10 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background text-caption text-muted-foreground hover:text-foreground"
                style={{
                  left: (from.x + from.width + to.x) / 2,
                  top: (from.y + from.height / 2 + to.y + to.height / 2) / 2,
                }}
              >
                ×
              </button>
            );
          })}

          {nodes.map((node) => {
            const step = plan.steps.find((candidate) => candidate.id === node.id);
            if (!step) return null;
            const index = order.get(step.id) ?? 0;
            const selected = selectedId === step.id;
            const isRollback = plan.rollbackPoint === step.id;
            return (
              <div
                key={step.id}
                className="absolute"
                style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
              >
                <button
                  type="button"
                  onMouseDown={(event) => startDrag(event, step.id)}
                  onClick={() => {
                    if (moved.current) return;
                    // Clicking the selected step again is how a reader clears the selection.
                    onSelect(selected ? null : step.id);
                  }}
                  onMouseUp={() => finishLink(step.id)}
                  aria-pressed={selected}
                  // A repair's note is long for a 176px card; the list view carries the text.
                  {...(step.note ? { title: step.note } : {})}
                  className={`flex h-full w-full flex-col justify-between rounded-lg border p-2 text-left transition-colors ${
                    selected
                      ? "border-primary/60 bg-background shadow-sm"
                      : "border-border/60 bg-background hover:bg-muted/40"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-caption">
                      {index + 1}
                    </span>
                    <span className="truncate text-body-sm text-foreground">{step.intent}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1">
                    <Badge variant="outline" className="font-mono text-caption">
                      {step.action}
                    </Badge>
                    {step.optional ? (
                      <Badge variant="outline" className="text-caption">
                        <Trans>optional</Trans>
                      </Badge>
                    ) : null}
                    {isRollback ? (
                      <Badge variant="secondary" className="text-caption">
                        <Trans>restart here</Trans>
                      </Badge>
                    ) : null}
                  </span>
                </button>
                {editable ? (
                  <button
                    type="button"
                    aria-label={t`Link from step ${index + 1}`}
                    onMouseDown={(event) => startLink(event, step.id)}
                    className="absolute -right-2 top-1/2 size-4 -translate-y-1/2 rounded-full border border-border bg-background hover:border-primary/60"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
