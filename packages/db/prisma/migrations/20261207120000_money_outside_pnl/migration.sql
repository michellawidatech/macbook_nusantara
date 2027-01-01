-- Money that moves the cash or the bank but is not profit (owner 2026-12-07).
--
-- Staff had filed an old-system customer's payment for units as a balance
-- mismatch (SELISIH) and an old-system receivable as interest (BUNGA),
-- because Add adjustment offered nothing better, and Profit & Loss showed
-- both as income. Units are bought and sold: money for a unit goes through a
-- sale or a purchase invoice, never an adjustment. What remains gets a
-- category of its own, on both sides, which Profit & Loss does not read:
--
-- * SISTEM_LAMA — a receivable or payable from before this app (B2Soft)
--   settled.
-- * MODAL — the owner putting money in, or taking it out (prive).
--
-- Both still move the cash and bank balances and both reconciliations.
--
-- Additive: four enum values. Nothing is backfilled and nothing is rewritten.
ALTER TYPE "IncomeReason" ADD VALUE IF NOT EXISTS 'SISTEM_LAMA';
ALTER TYPE "IncomeReason" ADD VALUE IF NOT EXISTS 'MODAL';
ALTER TYPE "ExpenseKind" ADD VALUE IF NOT EXISTS 'SISTEM_LAMA';
ALTER TYPE "ExpenseKind" ADD VALUE IF NOT EXISTS 'MODAL';
