import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Checkbox, Input, OptionSelect } from "@rakazo/ui-web";
import { Trash2 } from "lucide-react";
import type { PlanStep } from "./plan-draft";
import { PLAN_ACTIONS } from "./plan-draft";

const ACTION_OPTIONS = PLAN_ACTIONS.map((action) => ({ value: action, label: action }));

/**
 * The fields of one step, shared by the list editor and the canvas inspector so a step is edited
 * the same way wherever the reader picked it. Labels carry the step number: they are the only
 * handle a screen reader has once the boxes are drawn out of order on a canvas.
 */
export function KnotriStepFields({
  step,
  index,
  onChange,
  onRemove,
  canRemove,
}: {
  step: PlanStep;
  index: number;
  onChange: (patch: Partial<PlanStep>) => void;
  onRemove: () => void;
  canRemove: boolean;
}) {
  const { t } = useLingui();
  return (
    <div className="space-y-2 rounded-md border border-border/60 p-2">
      <div className="flex items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-caption">
          {index + 1}
        </span>
        <Input
          value={step.intent}
          aria-label={t`Step ${index + 1} purpose`}
          placeholder={t`What this step is for`}
          onChange={(event) => onChange({ intent: event.target.value })}
        />
        <Button
          size="sm"
          variant="ghost"
          aria-label={t`Remove step ${index + 1}`}
          disabled={!canRemove}
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-40">
          <OptionSelect
            value={step.action}
            options={ACTION_OPTIONS}
            aria-label={t`Step ${index + 1} action`}
            onValueChange={(action) => onChange({ action })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <Input
            value={step.target ?? ""}
            aria-label={t`Step ${index + 1} address`}
            placeholder="https://example.com/page"
            onChange={(event) => onChange({ target: event.target.value })}
          />
        </div>
        <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <Checkbox
            checked={step.optional}
            aria-label={t`Step ${index + 1} optional`}
            onCheckedChange={(checked) => onChange({ optional: checked === true })}
          />
          <Trans>Optional</Trans>
        </span>
      </div>
    </div>
  );
}
