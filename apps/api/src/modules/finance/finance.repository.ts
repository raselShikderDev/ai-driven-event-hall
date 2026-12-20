import { prisma } from '@eventhall/database';
import type { FinancePaymentsQuery } from '@eventhall/shared-types';
import type { FinanceRepository, FinancePaymentRow } from './finance.service';

export const prismaFinanceRepository: FinanceRepository = {
  async listPayments(query: FinancePaymentsQuery) {
    const rows = await (prisma as any).payment.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...((query.from || query.to) ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lt: new Date(query.to) } : {})
          }
        } : {})
      },
      select: {
        id: true,
        reservationId: true,
        quoteId: true,
        amountCents: true,
        currency: true,
        provider: true,
        status: true,
        createdAt: true,
        reservation: { select: { referenceNumber: true, status: true } }
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      take: query.limit + 1
    });
    const hasNext = rows.length > query.limit;
    const page = rows.slice(0, query.limit);
    const payments: FinancePaymentRow[] = page.map((row: any) => ({
      id: row.id,
      reservationId: row.reservationId,
      reservationReference: row.reservation.referenceNumber,
      quoteId: row.quoteId ?? null,
      provider: row.provider,
      currency: (row.currency || 'USD').trim(),
      amountMinor: row.amountCents,
      paymentStatus: row.status,
      reservationStatus: row.reservation.status,
      createdAt: row.createdAt.toISOString()
    }));
    return { payments, nextCursor: hasNext ? page[page.length - 1]!.id : null };
  }
};
