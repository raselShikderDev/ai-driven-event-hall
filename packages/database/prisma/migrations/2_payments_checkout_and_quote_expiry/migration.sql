-- Sync Batch 14 nullable quote expiry with PostgreSQL schema
ALTER TABLE "quotes" ALTER COLUMN "expires_at" DROP NOT NULL;

-- Extend payments table for provider-agnostic checkout sessions and idempotency
ALTER TABLE "payments"
  ADD COLUMN "quote_id" UUID,
  ADD COLUMN "provider" VARCHAR(50) NOT NULL DEFAULT 'unconfigured',
  ADD COLUMN "currency" CHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN "checkout_url" TEXT,
  ADD COLUMN "request_fingerprint" TEXT,
  ADD COLUMN "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "payments_reservation_id_status_idx" ON "payments"("reservation_id", "status");
