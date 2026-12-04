-- A vouch for another deployment's key, so trust can be extended without a redeploy.
--
-- The reputation list used to live in an env var only, which meant every new peer cost a deploy.
-- An attestation is that same decision written down and signed by a key we already trust: "key K is
-- issuer I". Only a configured key can attest (one step, never a chain), the vouch expires, and the
-- card screen shows who vouched — "we checked" and "our partner says they checked" are different
-- sentences and the reader has to be able to tell them apart.
--
-- The row keeps the document exactly as it arrived. Trust is resolved at read time from the body and
-- the deployment's configured keys, so a revoked or expired vouch stops counting the moment it
-- should instead of when somebody remembers to update a flag.

CREATE TABLE "knotri_reputation_attestations" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "subjectIssuer" TEXT NOT NULL,
    "subjectKeyId" TEXT NOT NULL,
    "attesterIssuer" TEXT NOT NULL,
    "attesterKeyId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "importedBy" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokedReason" TEXT,
    "body" JSONB NOT NULL,

    CONSTRAINT "knotri_reputation_attestations_pkey" PRIMARY KEY ("id")
);

-- The same vouch arriving twice is one entry: the digest is the claim's identity.
CREATE UNIQUE INDEX "knotri_reputation_attestations_spaceId_digest_key"
  ON "knotri_reputation_attestations"("spaceId", "digest");

CREATE INDEX "knotri_reputation_attestations_spaceId_importedAt_idx"
  ON "knotri_reputation_attestations"("spaceId", "importedAt");

-- "Do we already vouch for this key?" is asked on every ranking read, so it is indexed by subject.
CREATE INDEX "knotri_reputation_attestations_spaceId_subjectKeyId_idx"
  ON "knotri_reputation_attestations"("spaceId", "subjectKeyId");

DO $$
BEGIN
  ALTER TABLE "knotri_reputation_attestations" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "knotri_reputation_attestations_system" ON "knotri_reputation_attestations"
    USING (current_setting('app.rls_bypass', true) = 'on');
  CREATE POLICY "knotri_reputation_attestations_tenant" ON "knotri_reputation_attestations"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
END $$;
