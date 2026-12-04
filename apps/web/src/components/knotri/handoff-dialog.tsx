import { Trans, useLingui } from "@lingui/react/macro";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import type { Plan } from "./plan-draft";

/**
 * Hands part of a plan to a new task. What travels is the steps chosen here, closed over what they
 * wait for, under the parent's covenant - not this conversation. The child starts planned, so a
 * person still decides when it runs.
 */
export function KnotriHandoffDialog({
  taskId,
  plan,
  open,
  onOpenChange,
  onCreated,
}: {
  taskId: string;
  plan: Plan | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (childTaskId: string) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [objective, setObjective] = useState("");
  const [stepIds, setStepIds] = useState<string[]>(plan?.steps.map((step) => step.id) ?? []);
  const [ttl, setTtl] = useState("60");
  const ttlOptions = [
    { value: "30", label: t`30 minutes` },
    { value: "60", label: t`1 hour` },
    { value: "120", label: t`2 hours` },
    { value: "1440", label: t`1 day` },
  ];

  const submit = useMutation({
    mutationFn: () =>
      rpc.knotri.tasks.handoff({
        taskId,
        objective: objective.trim(),
        stepIds,
        ttlMinutes: Number(ttl),
      }),
    onSuccess: async (created) => {
      toast.success(t`Handed off to a new task`);
      onOpenChange(false);
      setObjective("");
      onCreated?.(created.childTaskId);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const toggle = (id: string, checked: boolean) => {
    setStepIds((current) =>
      checked ? [...new Set([...current, id])] : current.filter((item) => item !== id),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Hand off work</Trans>
          </DialogTitle>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel>
              <Trans>What should the other task do?</Trans>
            </FieldLabel>
            <Input
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              placeholder={t`Extract the prices and stop before checkout`}
            />
          </Field>
          <Field>
            <FieldLabel>
              <Trans>Steps it takes over</Trans>
            </FieldLabel>
            <ul className="space-y-1">
              {(plan?.steps ?? []).map((step, index) => (
                <li key={step.id} className="flex items-center gap-2">
                  <Checkbox
                    checked={stepIds.includes(step.id)}
                    aria-label={t`Hand step ${index + 1} over`}
                    onCheckedChange={(checked) => toggle(step.id, checked === true)}
                  />
                  <span className="text-body-sm text-foreground">
                    {index + 1}. {step.intent}
                  </span>
                </li>
              ))}
            </ul>
          </Field>
          <Field>
            <FieldLabel>
              <Trans>Accept within</Trans>
            </FieldLabel>
            <OptionSelect value={ttl} onValueChange={setTtl} options={ttlOptions} />
          </Field>
        </FieldGroup>
        <p className="text-caption text-muted-foreground">
          <Trans>
            The other task inherits your covenant and the steps it waits for. It can be stricter,
            never wider, and it starts planned rather than running.
          </Trans>
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            onClick={() => submit.mutate()}
            disabled={submit.isPending || stepIds.length === 0 || objective.trim().length === 0}
          >
            <Trans>Hand off</Trans>
            <ArrowRight className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
