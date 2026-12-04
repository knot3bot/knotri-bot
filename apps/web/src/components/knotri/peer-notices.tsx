import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

/**
 * What this deployment decided that its peers have not heard yet.
 *
 * Stopping a worker, refusing a card and withdrawing a vouch are decisions about somebody else's
 * record. The peer keeps acting on the old answer until the notice arrives, so "still owed" is a
 * state a person has to be able to see — not a webhook that either worked or disappeared.
 */
export function KnotriPeerNotices() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const queries = useSpaceQueries();
  const notices = useQuery(queries.knotri.notifications.list.queryOptions());

  const flush = useMutation({
    mutationFn: () => rpc.knotri.notifications.flush(),
    onSuccess: async (result) => {
      if (result.pending === 0) toast.success(t`Every peer has heard`);
      else toast.error(t`${result.pending} notices are still owed`);
      await queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const items = notices.data?.items ?? [];
  const pending = notices.data?.pending ?? 0;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>
          <Trans>Peer notices</Trans>
        </CardTitle>
        <Button
          size="sm"
          variant="outline"
          onClick={() => flush.mutate()}
          disabled={flush.isPending || pending === 0}
        >
          <Send className="size-4" />
          <Trans>Send what is owed</Trans>
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {notices.isLoading ? (
          <Spinner />
        ) : items.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>Nothing owed. A stopped worker or a refused card is announced here.</Trans>
          </p>
        ) : (
          <>
            <p className="text-caption text-muted-foreground">
              {pending === 0 ? (
                <Trans>Everything has been delivered.</Trans>
              ) : (
                <Trans>{pending} notices are still owed.</Trans>
              )}
            </p>
            <ul className="space-y-1 text-caption">
              {items.slice(0, 8).map((notice) => {
                const delivered = notice.deliveredAt
                  ? formatRelativeTime(notice.deliveredAt)
                  : null;
                return (
                  <li
                    key={notice.id}
                    className="flex flex-wrap items-baseline gap-2 border-b border-border/60 py-1.5 last:border-0"
                  >
                    <Badge variant={notice.deliveredAt ? "secondary" : "destructive"}>
                      {notice.topic}
                    </Badge>
                    <span className="font-mono">{notice.issuer}</span>
                    <span className="text-muted-foreground">{notice.subjectId}</span>
                    <span className="text-muted-foreground">
                      {notice.deliveredAt ? (
                        <Trans>Delivered {delivered}</Trans>
                      ) : (
                        <Trans>Tried {notice.deliveries} times</Trans>
                      )}
                    </span>
                    {notice.lastError ? (
                      <span className="text-destructive">{notice.lastError}</span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
