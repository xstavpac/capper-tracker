-- An MLP leg with no price recorded at its exact line and side stores NULL odds (never a main-line or placeholder
-- price). Additive: every existing leg keeps its price; ParlayBet legs always carry one.
ALTER TABLE "legs" ALTER COLUMN "odds" DROP NOT NULL;
