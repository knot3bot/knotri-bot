-- An organization's floor, applied to every Space it owns.
--
-- A Space policy is a Space's own decision. An organization that has published red lines expects
-- them to hold in the Spaces it owns, otherwise every new Space starts without them and the only
-- way to keep the promise is to publish the same pack again and again, which is how the copies
-- drift apart. The composition rule is the same one the other layers already use: the more specific
-- document may only tighten.
--
-- It is a separate table because it is a separate key. A Space policy is unique per Space, this one
-- per organization, and `knotri_covenants.spaceId` is not nullable, so reusing that table would
-- mean inventing a Space to hold an organization's rules. `publishedBySpaceId` records which Space
-- the person was working in, for the audit trail, and is not part of the scope.

CREATE TABLE "knotri_org_policies" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "publishedBySpaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "supersedesId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knotri_org_policies_pkey" PRIMARY KEY ("id")
);

-- A version number is never reused, even after the active row was archived.
CREATE UNIQUE INDEX "knotri_org_policies_organizationId_version_key"
  ON "knotri_org_policies"("organizationId", "version");

-- One floor per organization. Concurrent publishes are refused by the database, not just by the
-- read-then-write in the API.
CREATE UNIQUE INDEX "knotri_org_policies_active_key"
  ON "knotri_org_policies"("organizationId")
  WHERE "status" = 'active';

CREATE INDEX "knotri_org_policies_organizationId_status_idx"
  ON "knotri_org_policies"("organizationId", "status");

-- Same shape as the Space-owning tables, keyed by the organization of the Space the connection
-- set. The tenant expression needs the `spaces` table; the guard keeps this migration runnable on
-- the reduced test database that only carries the `knotri_*` tables.
DO $$
BEGIN
  ALTER TABLE "knotri_org_policies" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_org_policies_system" ON "knotri_org_policies"
    USING (current_setting('app.rls_bypass', true) = 'on');
  IF to_regclass('public.spaces') IS NOT NULL THEN
    CREATE POLICY "knotri_org_policies_tenant" ON "knotri_org_policies"
      USING (
        "organizationId" = (
          SELECT s."organizationId" FROM "spaces" s
          WHERE s."id" = NULLIF(current_setting('app.space_id', true), '')
        )
      );
  END IF;
END $$;
