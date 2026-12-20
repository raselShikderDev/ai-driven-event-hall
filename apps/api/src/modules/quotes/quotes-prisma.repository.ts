import { prisma } from '@eventhall/database';
import type { QuotesRepository, QuoteRecord } from './quotes.service';
import type { QuoteStatus } from '@eventhall/shared-types';

export interface ExtendedQuotesRepository extends QuotesRepository {
  findWithReservationCustomer(quoteId: string): Promise<{ quote: QuoteRecord; customerId: string } | null>;
  acceptQuoteTransaction(
    quoteId: string,
    userId: string,
    expectedVersion?: number,
    ipAddress?: string
  ): Promise<QuoteRecord>;
}

function mapRowToQuote(row: any, currency = 'USD'): QuoteRecord {
  let lines: any[] = [];
  if (Array.isArray(row.lineItemsJson)) {
    lines = row.lineItemsJson;
  } else if (row.lineItemsJson && typeof row.lineItemsJson === 'object' && Array.isArray((row.lineItemsJson as any).lines)) {
    lines = (row.lineItemsJson as any).lines;
  }

  return {
    id: row.id,
    reservationId: row.reservationId,
    version: row.version,
    status: row.status as QuoteStatus,
    currency,
    lines,
    subtotalMinor: row.totalCents,
    depositRequiredMinor: row.depositCents,
    termsContent: row.termsContent,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    createdAt: row.createdAt
  };
}

export const prismaQuotesRepository: ExtendedQuotesRepository = {
  async findLatestByReservation(reservationId: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findFirst({
      where: { reservationId },
      orderBy: { version: 'desc' }
    });
    if (!row) return null;
    return mapRowToQuote(row);
  },

  async findById(id: string): Promise<QuoteRecord | null> {
    const row = await (prisma as any).quote.findUnique({
      where: { id }
    });
    if (!row) return null;
    return mapRowToQuote(row);
  },

  async findWithReservationCustomer(quoteId: string) {
    const row = await (prisma as any).quote.findUnique({
      where: { id: quoteId },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return {
      quote: mapRowToQuote(row),
      customerId: row.reservation.customerId
    };
  },

  async createDraft(record) {
    const row = await (prisma as any).quote.create({
      data: {
        reservationId: record.reservationId,
        version: record.version,
        status: record.status,
        totalCents: record.subtotalMinor,
        depositCents: record.depositRequiredMinor,
        lineItemsJson: record.lines,
        termsContent: record.termsContent,
        expiresAt: null
      }
    });
    return mapRowToQuote(row, record.currency);
  },

  async supersedeOlderDrafts(reservationId: string, currentId: string) {
    await (prisma as any).quote.updateMany({
      where: {
        reservationId,
        id: { not: currentId },
        status: 'DRAFT'
      },
      data: { status: 'SUPERSEDED' }
    });
  },

  async updateStatus(id: string, status: QuoteStatus, expiresAt?: Date) {
    const data: any = { status };
    if (expiresAt !== undefined) data.expiresAt = expiresAt;
    if (status === 'ACCEPTED') data.acceptedAt = new Date();

    const row = await (prisma as any).quote.update({
      where: { id },
      data
    });
    return mapRowToQuote(row);
  },

  async acceptQuoteTransaction(quoteId: string, userId: string, expectedVersion?: number, ipAddress?: string) {
    return await (prisma as any).$transaction(async (tx: any) => {
      const now = new Date();

      const whereClause: any = {
        id: quoteId,
        status: 'SENT'
      };
      if (expectedVersion !== undefined) {
        whereClause.version = expectedVersion;
      }

      const updateResult = await tx.quote.updateMany({
        where: whereClause,
        data: {
          status: 'ACCEPTED',
          acceptedAt: now
        }
      });

      if (updateResult.count === 0) {
        throw new Error('CONCURRENT_MODIFICATION');
      }

      const updated = await tx.quote.findUniqueOrThrow({
        where: { id: quoteId }
      });

      // Immutable audit log recording legal terms acceptance
      await tx.auditLog.create({
        data: {
          userId,
          action: 'QUOTE_TERMS_ACCEPTED',
          entityType: 'QUOTE',
          entityId: quoteId,
          newData: {
            quoteId,
            version: updated.version,
            acceptedAt: now,
            termsLength: updated.termsContent.length
          },
          ipAddress: ipAddress || null,
          reason: 'Customer accepted terms of service and pricing snapshot'
        }
      });

      return mapRowToQuote(updated);
    });
  }
};
