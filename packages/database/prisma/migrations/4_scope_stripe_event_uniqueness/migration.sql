-- The old global unique index prevented unrelated outbox events for the same reservation.
-- Keep event-id uniqueness only for Stripe webhook receipts.
DROP INDEX IF EXISTS "outbox_events_aggregate_type_aggregate_id_key";
CREATE UNIQUE INDEX "outbox_events_stripe_webhook_event_id_key"
ON "outbox_events" ("aggregate_id")
WHERE "aggregate_type" = 'STRIPE_WEBHOOK';
