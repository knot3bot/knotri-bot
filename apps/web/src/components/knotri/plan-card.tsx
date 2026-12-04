import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriGraph } from "@rakazo/contracts";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, toast } from "@rakazo/ui-web";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { KnotriPlanCanvas } from "./plan-canvas";
import type { Plan, PlanStep } from "./plan-draft";
import { addStep, planProblem, planToInput, readPlan, removeStep, updateStep } from "./plan-draft";
import { KnotriStepFields } from "./plan-step-fields";

/**
 * The plan a task will run, and the editor for it. Editing is only offered while nothing has run:
 * once an executor is following a plan, its evidence describes that plan and no other.
 *
 * Two views, one plan. The canvas shows the shape - what waits for what - and the list is there for
 * reading the steps in order; both write through the same draft, so a save always sends one plan.
 */
export function KnotriPlanCard({
  taskId,
  graph,
  canEdit,
}: {
  taskId: string;
  graph: KnotriGraph | null;
  canEdit: boolean;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Plan | null>(null);
  const [view, setView] = useState<"canvas" | "list">("canvas");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const plan = graph ? readPlan(graph.body) : null;

  const save = useMutation({
    mutationFn: (edited: Plan) =>
      rpc.knotri.tasks.revisePlan({
        taskId,
        graph: planToInput(edited),
        // The revision the person opened. A plan somebody else already moved is refused, not lost.
        ...(graph ? { expectedRevision: graph.revision } : {}),
      }),
    onSuccess: async () => {
      toast.success(t`Plan saved`);
      setDraft(null);
      setSelectedId(null);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  // A task with no plan at all has nothing to show; one whose plan cannot be read has to say so,
  // because the silence would look like a task that is simply empty.
  if (!graph) return null;
  if (!plan) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-body-md">
            <Trans>Plan</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-body-sm text-muted-foreground">
            <Trans>This task's plan cannot be read, so it cannot be resumed or edited.</Trans>
          </p>
        </CardContent>
      </Card>
    );
  }

  const shown = draft ?? plan;
  const problem = draft ? planProblem(draft) : null;
  const edit = (index: number, patch: Partial<PlanStep>) => {
    if (draft) setDraft(updateStep(draft, index, patch));
  };
  const selectedIndex = draft ? draft.steps.findIndex((step) => step.id === selectedId) : -1;
  const selectedStep = selectedIndex >= 0 ? draft?.steps[selectedIndex] : undefined;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-body-md">
          <Trans>Plan</Trans>
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {graph.revision > 1 ? <Badge variant="secondary">v{graph.revision}</Badge> : null}
          <div className="flex gap-1 rounded-md bg-muted/60 p-0.5">
            {(["canvas", "list"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={view === mode}
                onClick={() => setView(mode)}
                className={`rounded px-2 py-0.5 text-caption transition-colors ${
                  view === mode
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {mode === "canvas" ? <Trans>Canvas</Trans> : <Trans>List</Trans>}
              </button>
            ))}
          </div>
          {canEdit && !draft ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(plan);
                setSelectedId(plan.steps[0]?.id ?? null);
              }}
            >
              <Trans>Edit plan</Trans>
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {view === "canvas" ? (
          <KnotriPlanCanvas
            plan={shown}
            selectedId={selectedId}
            onSelect={setSelectedId}
            {...(draft ? { onChange: setDraft } : {})}
          />
        ) : null}

        {view === "list"
          ? shown.steps.map((step, index) =>
              draft ? (
                <KnotriStepFields
                  key={step.id}
                  step={step}
                  index={index}
                  canRemove={shown.steps.length > 1}
                  onChange={(patch) => edit(index, patch)}
                  onRemove={() => setDraft(removeStep(draft, index))}
                />
              ) : (
                <div key={step.id} className="flex gap-2 rounded-md border border-border/60 p-2">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-caption">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-body-sm text-foreground">{step.intent}</span>
                      <Badge variant="outline" className="font-mono text-caption">
                        {step.action}
                      </Badge>
                      {step.risk !== "low" ? (
                        <Badge variant={step.risk === "high" ? "destructive" : "secondary"}>
                          {step.risk}
                        </Badge>
                      ) : null}
                      {step.optional ? (
                        <Badge variant="outline">
                          <Trans>optional</Trans>
                        </Badge>
                      ) : null}
                    </div>
                    {step.target ? (
                      <div className="truncate text-caption text-muted-foreground">
                        {step.target}
                      </div>
                    ) : null}
                    {step.requires.length > 0 ? (
                      <div className="text-caption text-muted-foreground">
                        <Trans>after</Trans> {step.requires.join(", ")}
                      </div>
                    ) : null}
                    {step.note ? (
                      <div className="mt-1 flex gap-1.5 text-caption text-amber-600 dark:text-amber-500">
                        <span className="shrink-0 font-medium">
                          <Trans>note</Trans>
                        </span>
                        <span className="min-w-0">{step.note}</span>
                      </div>
                    ) : null}
                  </div>
                </div>
              ),
            )
          : null}

        {view === "canvas" && draft && selectedStep ? (
          <div className="space-y-1">
            <div className="text-caption text-muted-foreground">
              <Trans>Step {selectedIndex + 1}</Trans>
            </div>
            <KnotriStepFields
              step={selectedStep}
              index={selectedIndex}
              canRemove={draft.steps.length > 1}
              onChange={(patch) => edit(selectedIndex, patch)}
              onRemove={() => {
                const next = removeStep(draft, selectedIndex);
                setDraft(next);
                setSelectedId(next.steps[0]?.id ?? null);
              }}
            />
          </div>
        ) : null}

        {draft ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const next = addStep(draft);
                setDraft(next);
                setSelectedId(next.steps.at(-1)?.id ?? null);
              }}
            >
              <Plus className="size-4" />
              <Trans>Add step</Trans>
            </Button>
            <div className="ml-auto flex items-center gap-2">
              {problem ? (
                <span className="text-caption text-muted-foreground">
                  {problem === "empty" ? (
                    <Trans>A plan needs at least one step.</Trans>
                  ) : (
                    <Trans>Every step needs a purpose.</Trans>
                  )}
                </span>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDraft(null);
                  setSelectedId(null);
                }}
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button
                size="sm"
                disabled={problem !== null || save.isPending}
                onClick={() => save.mutate(draft)}
              >
                <Trans>Save plan</Trans>
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
