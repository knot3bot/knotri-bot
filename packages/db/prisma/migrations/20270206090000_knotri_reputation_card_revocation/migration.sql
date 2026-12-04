-- A card can be withdrawn. Importing one is a decision that some other deployment's counts may
-- nudge our ranking; withdrawing it is the same decision reversed, and it has to stick: the digest
-- is the claim's identity, so without a stored refusal a re-import would quietly undo the person
-- who refused it — including the "add the key and re-import" upgrade path, which is precisely how
-- a card that was revoked for good reason could come back to life.
--
-- `trusted` is left as it was. Revocation is not "we changed our mind about the signature"; it is
-- "we do not want this claim counted", and keeping both facts lets a reader see a signed card that
-- this Space chose to refuse.

ALTER TABLE "knotri_reputation_cards"
  ADD COLUMN "revokedAt" TIMESTAMP(3),
  ADD COLUMN "revokedBy" TEXT,
  ADD COLUMN "revokedReason" TEXT;
