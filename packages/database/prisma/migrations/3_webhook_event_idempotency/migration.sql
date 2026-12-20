-- Create unique constraint for outbox_events (aggregate_type, aggregate_id) for atomic webhook deduplication
CREATE UNIQUE INDEX IF NOT EXISTS "outbox_events_aggregate_type_aggregate_id_key"
ON "outbox_events"("aggregate_type", "aggregate_id");
