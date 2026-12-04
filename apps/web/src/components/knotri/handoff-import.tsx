import { Trans, useLingui } from "@lingui/react/macro";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine } from "lucide-react";
import { useState } from "react";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

/**
 * A half-pasted envelope is a state, not a failure: the dialog says so and keeps the button off
 * until the text is a single JSON value.
 */
function parsesAsJson(text: string): boolean {
  if (text.trim().length === 0) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes an envelope from another deployment and starts its child task here.
 *
 * The server re-verifies the document, so nothing is trusted because it was pasted. This dialog is
 * only the door: read the JSON, send it, and say what actually happened. The two outcomes are worth
 * telling apart, so the toast says whether the parent's own rows were available for the check.
 */
export function KnotriHandoffImport({
  open,
  onOpenChange,
  onAccepted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccepted?: (taskId: string) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const readable = parsesAsJson(text);

  const accept = useMutation({
    mutationFn: () => rpc.knotri.tasks.acceptHandoff({ envelope: JSON.parse(text) }),
    onSuccess: async (accepted) => {
      // Three outcomes, not two: a signature can check out, be unverifiable here, or be missing.
      toast.success(
        accepted.signatureVerified
          ? accepted.verifiedAgainstParent
            ? t`Accepted: the signature checked out and the plan matches the parent's own covenant`
            : t`Accepted: the signature checked out`
          : accepted.signedBy
            ? t`Accepted, but no trusted key here could check the signature`
            : t`Accepted without a signature`,
      );
      onOpenChange(false);
      setText("");
      onAccepted?.(accepted.taskId);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Accept a handoff</Trans>
          </DialogTitle>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel>
              <Trans>Envelope</Trans>
            </FieldLabel>
            <Textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="min-h-48 font-mono text-caption"
              spellCheck={false}
              placeholder={t`Paste the envelope the other deployment handed you`}
            />
          </Field>
        </FieldGroup>
        <p className="text-caption text-muted-foreground">
          <Trans>
            The envelope is checked here before a task is created: it must be intact, unexpired, for
            this Space, and carry every red line it says it inherited. When this deployment has
            trusted keys, it must also be signed by one of them. A plan the covenant forbids is
            refused rather than started.
          </Trans>
        </p>
        {text.trim().length > 0 && !readable ? (
          <p className="text-caption text-warning">
            <Trans>That is not a complete JSON document yet.</Trans>
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button onClick={() => accept.mutate()} disabled={accept.isPending || !readable}>
            <Trans>Accept</Trans>
            <ArrowDownToLine className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
