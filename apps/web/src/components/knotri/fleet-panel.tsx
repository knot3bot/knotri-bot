import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Card, CardContent, CardHeader, CardTitle, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../lib/query/query";

/**
 * Where a borrowed score came from.
 *
 * The ranking blends this Space's judged outcomes with cards other deployments sent. The blend is
 * one number; this is the ledger behind it. A score nobody can decompose is indistinguishable from
 * a guess, and a refused card that still appeared as evidence would be worse than no explanation.
 */
export function KnotriFleet() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const rollup = useQuery(queries.knotri.workers.fleet.queryOptions());
  const data = rollup.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Cross-deployment evidence</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {rollup.isLoading ? (
          <Spinner />
        ) : !data || data.workers.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>No workers registered yet.</Trans>
          </p>
        ) : (
          <>
            <ul className="space-y-2 text-body-sm">
              {data.workers.map((worker) => (
                <li key={worker.nodeId} className="space-y-1 border-b py-2 last:border-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{worker.nodeId}</span>
                    <Badge variant="secondary">{worker.score.toFixed(2)}</Badge>
                    {worker.quarantined ? (
                      <Badge variant="destructive">{worker.quarantineReason ?? t`stopped`}</Badge>
                    ) : null}
                    <span className="text-caption text-muted-foreground">
                      {worker.local.samples} <Trans>judged here</Trans>
                    </span>
                  </div>
                  {worker.foreign ? (
                    <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                      <span>
                        {worker.foreign.samples} <Trans>borrowed</Trans>{" "}
                        {worker.foreign.score.toFixed(2)}
                      </span>
                      {worker.foreign.sources.map((source) => (
                        <span key={source.digest} className="font-mono">
                          {source.issuer}
                          {source.counts ? null : (
                            <span className="text-destructive"> ({t`not counted`})</span>
                          )}
                          {source.attestedBy ? <span> via {source.attestedBy}</span> : null}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-caption text-muted-foreground">
                      <Trans>Everything here came from this Space.</Trans>
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
              <span>
                {data.cards.trusted}/{data.cards.total} <Trans>cards count</Trans>
              </span>
              <span>
                {data.cards.revoked} <Trans>cards refused</Trans>
              </span>
              <span>
                {data.attestations.active}/{data.attestations.total} <Trans>vouches hold</Trans>
              </span>
              <span>
                {data.attestations.expiringSoon} <Trans>vouches lapse soon</Trans>
              </span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
