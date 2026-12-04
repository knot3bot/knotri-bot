import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriReputationCardSummary } from "@rakazo/contracts";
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
import { ClipboardCopy, FileDown, Upload } from "lucide-react";
import { useState } from "react";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

/** Half-pasted text is a state, not a failure: it keeps the button off until it parses. */
function isJson(text: string): boolean {
  if (text.trim().length === 0) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function CardRow({ card, onRevoke }: { card: KnotriReputationCardSummary; onRevoke?: () => void }) {
  const { t } = useLingui();
  return (
    <div className="border-b border-border/60 py-2 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-body-sm">{card.issuer}</span>
        {card.revocation ? (
          <Badge variant="destructive">{t`revoked`}</Badge>
        ) : card.trusted ? (
          <Badge variant="secondary">{t`trusted`}</Badge>
        ) : (
          <Badge variant="outline">{t`untrusted`}</Badge>
        )}
        <span className="text-caption text-muted-foreground">
          {`${card.workers} ${t`workers`}`}
        </span>
        {!card.revocation && onRevoke ? (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onRevoke}>
            <Trans>Revoke</Trans>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-3 text-caption text-muted-foreground">
        <span className="font-mono">{card.keyId}</span>
        <span>{formatRelativeTime(card.importedAt)}</span>
      </div>
      {card.attestedBy ? (
        <p className="text-caption text-muted-foreground">
          <Trans>
            Counts because {card.attestedBy.keyId} vouched for its key, until{" "}
            {formatRelativeTime(card.attestedBy.expiresAt)}
          </Trans>
        </p>
      ) : null}
      {card.revocation ? (
        <p className="text-caption text-muted-foreground">
          <Trans>
            Refused {formatRelativeTime(card.revocation.at)} by {card.revocation.by}:{" "}
            {card.revocation.reason}
          </Trans>
        </p>
      ) : null}
      {card.problems.length > 0 ? (
        <p className="font-mono text-caption text-warning">{card.problems.join(", ")}</p>
      ) : null}
    </div>
  );
}

/**
 * Withdraws a card.
 *
 * Needed because the only other ways out are deleting the row or removing the key, and neither is a
 * decision anyone can read later — nor do they stop the same claim coming back through the very
 * "add the key and import again" path that exists to fix an untrusted card.
 */
function RevokeDialog({
  card,
  open,
  onOpenChange,
}: {
  card: KnotriReputationCardSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const usable = reason.trim().length >= 4;

  const revoke = useMutation({
    mutationFn: () =>
      rpc.knotri.workers.revokeReputation({ digest: card.digest, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(t`Card revoked`);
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
            <Trans>Revoke this card</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-caption text-muted-foreground">
            <Trans>
              The card stops counting the moment you refuse it, and importing the same card again
              will not undo this. The record stays, with your reason on it.
            </Trans>
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-revoke-reason">
                <Trans>Why it should not count</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-revoke-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                placeholder={t`What the card gets wrong, or what changed.`}
              />
            </Field>
          </FieldGroup>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="destructive"
              onClick={() => revoke.mutate()}
              disabled={!usable || revoke.isPending}
            >
              <Trans>Revoke</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Reputation that crosses a deployment border.
 *
 * Two directions, one document. Cutting a card turns this Space's counted outcomes into a signed,
 * anonymised summary; importing one keeps it as it arrived and lets the server decide whether it
 * counts. The screen says `untrusted` rather than hiding the card, because the person who has to add
 * a key is exactly the person who needs to see who is asking.
 */
export function KnotriReputation() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const cards = useQuery(queries.knotri.workers.reputationCards.queryOptions({ input: {} }));

  const [exported, setExported] = useState<string | null>(null);
  const [omitted, setOmitted] = useState(0);
  const [pasted, setPasted] = useState("");
  const [revoking, setRevoking] = useState<KnotriReputationCardSummary | null>(null);
  const readable = isJson(pasted);

  const cut = useMutation({
    mutationFn: () => rpc.knotri.workers.exportReputation({}),
    onSuccess: (data) => {
      setExported(JSON.stringify(data.card, null, 2));
      setOmitted(data.omitted);
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const take = useMutation({
    mutationFn: () => rpc.knotri.workers.importReputation({ card: JSON.parse(pasted) }),
    onSuccess: async (result) => {
      // Four truths worth telling apart: it counted, it was already here and now counts, a card
      // this Space refused stays refused, and it is held but nobody here can vouch for it.
      toast.success(
        result.summary.revocation
          ? t`This card was revoked here, and importing it again does not undo that`
          : result.summary.trusted
            ? result.added
              ? t`Card imported and verified`
              : t`This card was already here, and now it verifies`
            : t`Card kept for inspection: no trusted key here can check it`,
      );
      setPasted("");
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  async function copy() {
    if (!exported) return;
    try {
      await navigator.clipboard.writeText(exported);
      toast.success(t`Card copied`);
    } catch {
      toast.error(t`The browser blocked the copy; select the text instead.`);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-body-md">
          <Trans>Reputation from other deployments</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-caption text-muted-foreground">
          <Trans>
            A card is counted outcomes and nothing else: no task, no objective, no person. Workers
            with fewer than five judged runs are left out, and the receiver re-checks that floor
            rather than taking the issuer's word for it. Only cards signed by a key this deployment
            lists can move a ranking, and a foreign record never quarantines a worker.
          </Trans>
        </p>

        <div className="space-y-2">
          <Button variant="outline" size="sm" onClick={() => cut.mutate()} disabled={cut.isPending}>
            <FileDown className="size-4" />
            <Trans>Cut a card</Trans>
          </Button>
          {exported ? (
            <>
              <Textarea
                readOnly
                value={exported}
                spellCheck={false}
                className="min-h-40 font-mono text-caption"
                aria-label={t`Reputation card`}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" onClick={copy}>
                  <ClipboardCopy className="size-4" />
                  <Trans>Copy</Trans>
                </Button>
                {omitted > 0 ? (
                  <span className="text-caption text-muted-foreground">
                    {`${omitted} ${t`workers were left out for having too few runs`}`}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </div>

        <div className="space-y-2 border-t border-border/60 pt-3">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-reputation-card">
                <Trans>Take a card from another deployment</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-reputation-card"
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                spellCheck={false}
                className="min-h-32 font-mono text-caption"
                placeholder={t`Paste the card exactly as it was handed to you`}
              />
            </Field>
          </FieldGroup>
          {pasted.trim().length > 0 && !readable ? (
            <p className="text-caption text-warning">
              <Trans>That is not a complete JSON document yet.</Trans>
            </p>
          ) : null}
          <Button onClick={() => take.mutate()} disabled={!readable || take.isPending}>
            <Upload className="size-4" />
            <Trans>Import</Trans>
          </Button>
        </div>

        <div className="border-t border-border/60 pt-3">
          {cards.isPending ? (
            <div className="flex h-16 items-center justify-center">
              <Spinner />
            </div>
          ) : (cards.data?.items.length ?? 0) === 0 ? (
            <p className="text-body-sm text-muted-foreground">
              <Trans>No cards have been imported into this Space.</Trans>
            </p>
          ) : (
            cards.data?.items.map((card) => (
              <CardRow key={card.id} card={card} onRevoke={() => setRevoking(card)} />
            ))
          )}
        </div>
      </CardContent>
      {revoking ? (
        <RevokeDialog
          card={revoking}
          open
          onOpenChange={(open) => {
            if (!open) setRevoking(null);
          }}
        />
      ) : null}
    </Card>
  );
}
