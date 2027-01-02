-- Migration: invoice_paid_date
-- Records the day the money for an invoice arrived. Income tax on a cash basis
-- (§ 11 EStG) depends on that day, not on the invoice date, and the status
-- 'paid' alone does not say when.
--
-- Existing paid invoices stay NULL on purpose: guessing a date could move income
-- into the wrong tax year. The tax export lists them as missing a date.

-- ── UP ──────────────────────────────────────────────────────────────────────

ALTER TABLE "public"."invoices"
  ADD COLUMN "paid_date" "date";

COMMENT ON COLUMN "public"."invoices"."paid_date" IS
  'Day the full payment arrived. Only meaningful for paid invoices. NULL = not recorded; never filled in automatically.';

-- ── DOWN (run manually to reverse) ──────────────────────────────────────────
-- ALTER TABLE public.invoices DROP COLUMN paid_date;
