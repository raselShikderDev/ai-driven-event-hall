import {
  FinancePaymentsQuerySchema,
  FinancePaymentsResponseSchema,
  type FinancePaymentsQuery,
  type FinancePaymentsResponse
} from '@eventhall/shared-types';

export interface FinancePaymentRow {
  id: string;
  reservationId: string;
  reservationReference: string;
  quoteId: string | null;
  provider: string;
  currency: string;
  amountMinor: number;
  paymentStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'PARTIALLY_REFUNDED' | 'REFUNDED';
  reservationStatus: 'HELD' | 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELED' | 'COMPLETED' | 'EXPIRED';
  createdAt: string;
}

export interface FinanceRepository {
  listPayments(query: FinancePaymentsQuery): Promise<{
    payments: FinancePaymentRow[];
    nextCursor: string | null;
  }>;
}

export class InvalidFinanceQueryError extends Error {
  constructor() {
    super('Invalid finance payment filters.');
    this.name = 'InvalidFinanceQueryError';
  }
}

export async function listFinancePayments(
  repository: FinanceRepository,
  rawQuery: unknown
): Promise<FinancePaymentsResponse> {
  const query = FinancePaymentsQuerySchema.safeParse(rawQuery);
  if (!query.success) throw new InvalidFinanceQueryError();
  if (query.data.from && query.data.to &&
      new Date(query.data.from).getTime() >= new Date(query.data.to).getTime()) {
    throw new InvalidFinanceQueryError();
  }
  return FinancePaymentsResponseSchema.parse(await repository.listPayments(query.data));
}
