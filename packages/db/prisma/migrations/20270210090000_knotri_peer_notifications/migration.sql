-- What we have to tell a peer, written down before we try to tell them.
--
-- Stopping a worker, revoking a card and withdrawing a vouch are decisions about somebody else's
-- record, and the peer keeps acting on the old answer until it hears otherwise. A webhook fired
-- from the request handler would lose the notice whenever the peer is down, and the decision itself
-- would already be committed — so the notice is a row first and a delivery second.
--
-- `(spaceId, issuer, topic, subjectId)` is unique: deciding the same thing twice is one notice, not
-- two, and retrying a delivery cannot duplicate it. `deliveredAt` empty means "still owed".
--
-- The row carries the body we signed and the signature, so a retry re-sends the same document
-- rather than re-signing a slightly different one.

CREATE TABLE "knotri_peer_notifications" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "signature" TEXT,
    "keyId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveries" INTEGER NOT NULL DEFAULT 0,
    "deliveredAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "knotri_peer_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "knotri_peer_notifications_spaceId_issuer_topic_subjectId_key"
  ON "knotri_peer_notifications"("spaceId", "issuer", "topic", "subjectId");

CREATE INDEX "knotri_peer_notifications_spaceId_createdAt_idx"
  ON "knotri_peer_notifications"("spaceId", "createdAt");

-- "What is still owed?" is asked on every flush, and by a sweep that has no request.
CREATE INDEX "knotri_peer_notifications_pending_idx"
  ON "knotri_peer_notifications"("deliveredAt")
  WHERE "deliveredAt" IS NULL;

DO $$
BEGIN
  ALTER TABLE "knotri_peer_notifications" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_peer_notifications_system" ON "knotri_peer_notifications"
    USING (current_setting('app.rls_bypass', true) = 'on');
  CREATE POLICY "knotri_peer_notifications_tenant" ON "knotri_peer_notifications"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
END $$;
