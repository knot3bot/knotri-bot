-- A track record that stops at the deployment border is half a record: a worker with a hundred good
-- runs next door still looks unproven here. This table holds cards another deployment cut for us —
-- signed, anonymised counts, no tasks and no objectives. `digest` is unique per Space so the same
-- card imported twice is one vote, and `trusted` keeps a card from a key we never listed out of the
-- scoring path while still letting an operator see who asked to be believed.

CREATE TABLE "knotri_reputation_cards" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "trusted" BOOLEAN NOT NULL DEFAULT false,
    "workers" INTEGER NOT NULL DEFAULT 0,
    "windowFrom" TIMESTAMP(3) NOT NULL,
    "windowTo" TIMESTAMP(3) NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "importedBy" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "body" JSONB NOT NULL,

    CONSTRAINT "knotri_reputation_cards_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "knotri_reputation_cards_spaceId_digest_key"
  ON "knotri_reputation_cards"("spaceId", "digest");

CREATE INDEX "knotri_reputation_cards_spaceId_importedAt_idx"
  ON "knotri_reputation_cards"("spaceId", "importedAt");

-- Same shape as the other Space-owning knotri tables: a tenant policy for the Space the connection
-- set, and a system policy for the explicit cross-Space bypass.
DO $$
BEGIN
  ALTER TABLE "knotri_reputation_cards" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_reputation_cards_system" ON "knotri_reputation_cards"
    USING (current_setting('app.rls_bypass', true) = 'on');
  CREATE POLICY "knotri_reputation_cards_tenant" ON "knotri_reputation_cards"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
END $$;
