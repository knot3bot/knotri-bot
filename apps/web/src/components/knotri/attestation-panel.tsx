import { Trans, useLingui } from "@lingui/react/macro";
import type { KnotriReputationAttestationSummary } from "@rakazo/contracts";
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
  Input,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCopy, KeyRound, ShieldCheck, Upload } from "lucide-react";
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

function AttestationRow({
  attestation,
  onRevoke,
  onRenew,
}: {
  attestation: KnotriReputationAttestationSummary;
  onRevoke?: () => void;
  onRenew?: () => void;
}) {
  const { t } = useLingui();
  const expired = Date.parse(attestation.expiresAt) <= Date.now();
  return (
    <div className="border-b border-border/60 py-2 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-body-sm">{attestation.subject.keyId}</span>
        {attestation.revocation ? (
          <Badge variant="destructive">{t`revoked`}</Badge>
        ) : attestation.trusted ? (
          <Badge variant="secondary">{t`in force`}</Badge>
        ) : expired ? (
          <Badge variant="outline">{t`expired`}</Badge>
        ) : (
          <Badge variant="outline">{t`untrusted`}</Badge>
        )}
        {/* A vouch that lapses still works today; the warning has to arrive before it stops. */}
        {attestation.expiringSoon ? <Badge variant="outline">{t`lapses soon`}</Badge> : null}
        <div className="ml-auto flex gap-1">
          {attestation.renewable && onRenew ? (
            <Button variant="ghost" size="sm" onClick={onRenew}>
              <Trans>Renew</Trans>
            </Button>
          ) : null}
          {!attestation.revocation && onRevoke ? (
            <Button variant="ghost" size="sm" onClick={onRevoke}>
              <Trans>Withdraw</Trans>
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-3 text-caption text-muted-foreground">
        <span>
          <Trans>vouched for by</Trans>{" "}
          <span className="font-mono">{attestation.attester.keyId}</span>
        </span>
        <span>
          <Trans>until</Trans> {formatRelativeTime(attestation.expiresAt)}
        </span>
      </div>
      <p className="text-caption text-muted-foreground">{attestation.scope}</p>
      {attestation.revocation ? (
        <p className="text-caption text-muted-foreground">
          <Trans>
            Withdrawn {formatRelativeTime(attestation.revocation.at)} by {attestation.revocation.by}
            : {attestation.revocation.reason}
          </Trans>
        </p>
      ) : null}
      {attestation.problems.length > 0 ? (
        <p className="font-mono text-caption text-warning">{attestation.problems.join(", ")}</p>
      ) : null}
    </div>
  );
}

/**
 * Issues a vouch for a peer's key.
 *
 * The PEM is what makes the document usable: without the subject's public key the recipient can
 * verify that we vouched for something and has nothing to check a card against. It is pasted rather
 * than fetched on purpose — the two deployments may share no channel except the operator.
 */
function VouchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const [issuer, setIssuer] = useState("");
  const [keyId, setKeyId] = useState("");
  const [pem, setPem] = useState("");
  const [scope, setScope] = useState("");
  const [days, setDays] = useState("30");
  const [issued, setIssued] = useState<string | null>(null);
  const usable =
    issuer.trim().length > 0 &&
    keyId.trim().length > 0 &&
    pem.includes("BEGIN PUBLIC KEY") &&
    scope.trim().length >= 4;

  const issue = useMutation({
    mutationFn: () =>
      rpc.knotri.workers.attestKey({
        subject: { issuer: issuer.trim(), keyId: keyId.trim(), publicKeyPem: pem.trim() },
        scope: scope.trim(),
        days: Number(days),
      }),
    onSuccess: (attestation) => {
      // The document is for the other side; it changes nothing here.
      setIssued(JSON.stringify(attestation, null, 2));
    },
    onError: (error) => toast.error(errorText(error)),
  });

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued);
      toast.success(t`Vouch copied`);
    } catch {
      toast.error(t`The browser blocked the copy; select the text instead.`);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setIssued(null);
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Vouch for another deployment's key</Trans>
          </DialogTitle>
        </DialogHeader>
        {issued ? (
          <div className="space-y-3">
            <p className="text-caption text-muted-foreground">
              <Trans>
                Hand this to them by whatever channel you already use. It says which key belongs to
                them and until when; it says nothing about how well they work.
              </Trans>
            </p>
            <Textarea
              readOnly
              value={issued}
              spellCheck={false}
              className="min-h-40 font-mono text-caption"
              aria-label={t`Attestation`}
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                <Trans>Done</Trans>
              </Button>
              <Button onClick={copy}>
                <ClipboardCopy className="size-4" />
                <Trans>Copy</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-caption text-muted-foreground">
              <Trans>
                Only a key this deployment configured can vouch, and only for one step: they cannot
                pass the vouch on. It expires, so trust is renewed rather than granted.
              </Trans>
            </p>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="knotri-vouch-issuer">
                  <Trans>Their issuer name</Trans>
                </FieldLabel>
                <Input
                  id="knotri-vouch-issuer"
                  value={issuer}
                  onChange={(event) => setIssuer(event.target.value)}
                  placeholder="knotri.partner"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="knotri-vouch-key">
                  <Trans>Their key id</Trans>
                </FieldLabel>
                <Input
                  id="knotri-vouch-key"
                  value={keyId}
                  onChange={(event) => setKeyId(event.target.value)}
                  placeholder="knotri-default"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="knotri-vouch-pem">
                  <Trans>Their public key</Trans>
                </FieldLabel>
                <Textarea
                  id="knotri-vouch-pem"
                  value={pem}
                  onChange={(event) => setPem(event.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="font-mono text-caption"
                  placeholder={t`-----BEGIN PUBLIC KEY-----`}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="knotri-vouch-scope">
                  <Trans>What you are vouching for</Trans>
                </FieldLabel>
                <Textarea
                  id="knotri-vouch-scope"
                  value={scope}
                  onChange={(event) => setScope(event.target.value)}
                  rows={2}
                  placeholder={t`Why you believe that key is theirs.`}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="knotri-vouch-days">
                  <Trans>Days it holds</Trans>
                </FieldLabel>
                <Input
                  id="knotri-vouch-days"
                  value={days}
                  onChange={(event) => setDays(event.target.value)}
                  inputMode="numeric"
                />
              </Field>
            </FieldGroup>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button onClick={() => issue.mutate()} disabled={!usable || issue.isPending}>
                <KeyRound className="size-4" />
                <Trans>Vouch</Trans>
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function WithdrawDialog({
  attestation,
  open,
  onOpenChange,
}: {
  attestation: KnotriReputationAttestationSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const usable = reason.trim().length >= 4;

  const revoke = useMutation({
    mutationFn: () =>
      rpc.knotri.workers.revokeAttestation({ digest: attestation.digest, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(t`Vouch withdrawn`);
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
            <Trans>Withdraw this vouch</Trans>
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-caption text-muted-foreground">
            <Trans>
              Their cards stop counting from the next read; the cards themselves stay where they
              are. Nobody has to re-import anything, and nothing is deleted.
            </Trans>
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-withdraw-reason">
                <Trans>Why it should no longer be trusted</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-withdraw-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                placeholder={t`What changed, or what you found out.`}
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
              <Trans>Withdraw</Trans>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Keys a partner vouched for, and keys this deployment vouched for somewhere else.
 *
 * The list is the answer to "why does a card from a key we never configured count?" — and to the
 * reverse question, which matters more: "who let this in, and when does that stop?". Trust here is
 * one step and always dated; the screen shows both facts rather than a single yes.
 */
export function KnotriAttestations() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const attestations = useQuery(queries.knotri.workers.attestations.queryOptions({ input: {} }));

  const [pasted, setPasted] = useState("");
  const [vouching, setVouching] = useState(false);
  const [withdrawing, setWithdrawing] = useState<KnotriReputationAttestationSummary | null>(null);
  const readable = isJson(pasted);

  /**
   * Renewing signs the same claim again with a new expiry. It is deliberately one click: the claim
   * does not change, and the audit row records which document it continues.
   */
  const renew = useMutation({
    mutationFn: (digest: string) => rpc.knotri.workers.renewAttestation({ digest }),
    onSuccess: async (result) => {
      toast.success(t`Vouch renewed until ${formatRelativeTime(result.summary.expiresAt)}`);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const take = useMutation({
    mutationFn: () => rpc.knotri.workers.importAttestation({ attestation: JSON.parse(pasted) }),
    onSuccess: async (result) => {
      toast.success(
        result.summary.revocation
          ? t`This vouch was withdrawn here, and importing it again does not undo that`
          : result.summary.trusted
            ? result.added
              ? t`Vouch accepted: that key's cards can count now`
              : t`This vouch was already here`
            : t`Vouch kept for inspection: it adds no key right now`,
      );
      setPasted("");
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="text-body-md">
          <Trans>Keys vouched for</Trans>
        </CardTitle>
        <Button variant="outline" size="sm" onClick={() => setVouching(true)}>
          <ShieldCheck className="size-4" />
          <Trans>Vouch for a key</Trans>
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-caption text-muted-foreground">
          <Trans>
            A vouch is one key saying which key belongs to whom, and it is the only way a card can
            be checked without a redeploy. It goes one step: a vouched key cannot vouch for the
            next. It expires too, so a partner's silence is what ends it.
          </Trans>
        </p>

        <div className="space-y-2">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="knotri-attestation-document">
                <Trans>Take a vouch from another deployment</Trans>
              </FieldLabel>
              <Textarea
                id="knotri-attestation-document"
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                spellCheck={false}
                className="min-h-28 font-mono text-caption"
                placeholder={t`Paste the vouch exactly as it was handed to you`}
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
          {attestations.isPending ? (
            <div className="flex h-16 items-center justify-center">
              <Spinner />
            </div>
          ) : (attestations.data?.items.length ?? 0) === 0 ? (
            <p className="text-body-sm text-muted-foreground">
              <Trans>No key here rests on somebody else's word.</Trans>
            </p>
          ) : (
            attestations.data?.items.map((attestation) => (
              <AttestationRow
                key={attestation.id}
                attestation={attestation}
                onRevoke={() => setWithdrawing(attestation)}
                onRenew={() => renew.mutate(attestation.digest)}
              />
            ))
          )}
        </div>
      </CardContent>
      <VouchDialog
        open={vouching}
        onOpenChange={(open) => {
          if (!open) setVouching(false);
        }}
      />
      {withdrawing ? (
        <WithdrawDialog
          attestation={withdrawing}
          open
          onOpenChange={(open) => {
            if (!open) setWithdrawing(null);
          }}
        />
      ) : null}
    </Card>
  );
}
