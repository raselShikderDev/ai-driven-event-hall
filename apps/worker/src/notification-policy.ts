import { relayOutboxBatch, type NotificationDispatcher, type OutboxRepository, type RelayBatchResult } from './outbox-relayer.service';

export type NotificationPolicy =
  | { enabled: true; reason: null }
  | { enabled: false; reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' | 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' };

export function getNotificationPolicy(
  provider: 'unconfigured' | 'console',
  environment: 'development' | 'test' | 'production'
): NotificationPolicy {
  if (provider === 'unconfigured') {
    return { enabled: false, reason: 'NOTIFICATION_PROVIDER_UNCONFIGURED' };
  }
  if (environment === 'production') {
    return { enabled: false, reason: 'CONSOLE_DELIVERY_FORBIDDEN_IN_PRODUCTION' };
  }
  return { enabled: true, reason: null };
}

export async function relayIfNotificationsConfigured(
  repository: OutboxRepository,
  dispatcher: NotificationDispatcher,
  options: { batchSize: number; maxRetries: number; now?: Date },
  policy: NotificationPolicy
): Promise<RelayBatchResult | { skipped: true; reason: NonNullable<NotificationPolicy["reason"]> }> {
  if (!policy.enabled) return { skipped: true, reason: policy.reason };
  return relayOutboxBatch(repository, dispatcher, options);
}
