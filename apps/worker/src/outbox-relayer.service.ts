export interface OutboxEventRecord {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  retryCount: number;
}

export interface InquiryOutboxRecord {
  id: string;
  inquiryId: string;
  type: string;
  payload: unknown;
}

export interface OutboxRepository {
  fetchPendingOutboxEvents(limit: number): Promise<OutboxEventRecord[]>;
  markOutboxProcessed(id: string, processedAt: Date): Promise<void>;
  markOutboxFailed(
    id: string,
    nextRetryCount: number,
    errorMessage: string,
    terminal: boolean
  ): Promise<void>;
  fetchPendingInquiryOutbox(limit: number): Promise<InquiryOutboxRecord[]>;
  markInquiryOutboxPublished(id: string, publishedAt: Date): Promise<void>;
}

export interface NotificationDispatchPayload {
  id: string;
  source: 'outbox_events' | 'inquiry_outbox';
  eventType: string;
  payload: unknown;
}

export interface NotificationDispatcher {
  dispatch(event: NotificationDispatchPayload): Promise<void>;
}

export interface RelayBatchResult {
  outboxProcessed: number;
  outboxFailed: number;
  inquiryOutboxPublished: number;
  inquiryOutboxFailed: number;
}

export function createNotificationDispatcher(
  provider: 'unconfigured' | 'console'
): NotificationDispatcher {
  return {
    async dispatch(event: NotificationDispatchPayload): Promise<void> {
      if (provider === 'unconfigured') {
        throw new Error('NOTIFICATION_PROVIDER_UNCONFIGURED');
      }
      console.log(
        '[outbox-console]',
        JSON.stringify({
          id: event.id,
          source: event.source,
          eventType: event.eventType
        })
      );
    }
  };
}

export async function relayOutboxBatch(
  repository: OutboxRepository,
  dispatcher: NotificationDispatcher,
  options: { batchSize: number; maxRetries: number; now?: Date }
): Promise<RelayBatchResult> {
  const now = options.now ?? new Date();
  const result: RelayBatchResult = {
    outboxProcessed: 0,
    outboxFailed: 0,
    inquiryOutboxPublished: 0,
    inquiryOutboxFailed: 0
  };

  const outboxEvents = await repository.fetchPendingOutboxEvents(options.batchSize);
  for (const event of outboxEvents) {
    try {
      await dispatcher.dispatch({
        id: event.id,
        source: 'outbox_events',
        eventType: event.eventType,
        payload: event.payload
      });
      await repository.markOutboxProcessed(event.id, now);
      result.outboxProcessed += 1;
    } catch (error) {
      const nextRetryCount = event.retryCount + 1;
      const terminal = nextRetryCount >= options.maxRetries;
      const message = error instanceof Error ? error.message : 'Unknown dispatch error';
      await repository.markOutboxFailed(event.id, nextRetryCount, message.slice(0, 500), terminal);
      result.outboxFailed += 1;
    }
  }

  const inquiryEvents = await repository.fetchPendingInquiryOutbox(options.batchSize);
  for (const inquiryEvent of inquiryEvents) {
    try {
      await dispatcher.dispatch({
        id: inquiryEvent.id,
        source: 'inquiry_outbox',
        eventType: inquiryEvent.type,
        payload: inquiryEvent.payload
      });
      await repository.markInquiryOutboxPublished(inquiryEvent.id, now);
      result.inquiryOutboxPublished += 1;
    } catch {
      result.inquiryOutboxFailed += 1;
    }
  }

  return result;
}
