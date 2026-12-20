import { prisma } from '@eventhall/database';
import type { ExpiredHoldCandidate, HoldExpiryRepository } from './hold-expiry.service';
import type { InquiryOutboxRecord, OutboxEventRecord, OutboxRepository } from './outbox-relayer.service';

export const prismaOutboxRepository: OutboxRepository = {
  async fetchPendingOutboxEvents(limit: number): Promise<OutboxEventRecord[]> {
    const rows = await (prisma as any).outboxEvent.findMany({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        id: true,
        aggregateType: true,
        aggregateId: true,
        eventType: true,
        payload: true,
        retryCount: true
      }
    });
    return rows;
  },

  async markOutboxProcessed(id: string, processedAt: Date): Promise<void> {
    await (prisma as any).outboxEvent.update({
      where: { id },
      data: {
        status: 'PROCESSED',
        processedAt,
        lastError: null
      }
    });
  },

  async markOutboxFailed(
    id: string,
    nextRetryCount: number,
    errorMessage: string,
    terminal: boolean
  ): Promise<void> {
    await (prisma as any).outboxEvent.update({
      where: { id },
      data: {
        status: terminal ? 'FAILED' : 'PENDING',
        retryCount: nextRetryCount,
        lastError: errorMessage
      }
    });
  },

  async fetchPendingInquiryOutbox(limit: number): Promise<InquiryOutboxRecord[]> {
    const rows = await (prisma as any).inquiryOutbox.findMany({
      where: { publishedAt: null },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        id: true,
        inquiryId: true,
        type: true,
        payload: true
      }
    });
    return rows;
  },

  async markInquiryOutboxPublished(id: string, publishedAt: Date): Promise<void> {
    await (prisma as any).inquiryOutbox.update({
      where: { id },
      data: { publishedAt }
    });
  }
};

export const prismaHoldExpiryRepository: HoldExpiryRepository = {
  async findExpiredHolds(now: Date, limit: number): Promise<ExpiredHoldCandidate[]> {
    const rows = await (prisma as any).reservation.findMany({
      where: {
        status: { in: ['HELD', 'AWAITING_PAYMENT'] },
        holdExpiresAt: { lt: now }
      },
      orderBy: { holdExpiresAt: 'asc' },
      take: limit,
      select: {
        id: true,
        referenceNumber: true,
        status: true,
        holdExpiresAt: true
      }
    });
    return rows;
  },

  async expireHoldAtomically(reservationId: string, now: Date): Promise<{ expired: boolean }> {
    return await (prisma as any).$transaction(async (tx: any) => {
      const updated = await tx.reservation.updateMany({
        where: {
          id: reservationId,
          status: { in: ['HELD', 'AWAITING_PAYMENT'] },
          holdExpiresAt: { lt: now }
        },
        data: { status: 'EXPIRED' }
      });

      if (updated.count === 0) {
        return { expired: false };
      }

      await tx.allocation.updateMany({
        where: { reservationId },
        data: { isActive: false }
      });

      await tx.auditLog.create({
        data: {
          action: 'RESERVATION_HOLD_EXPIRED',
          entityType: 'RESERVATION',
          entityId: reservationId,
          newData: {
            status: 'EXPIRED',
            expiredAt: now.toISOString()
          },
          reason: 'Hold expired before confirmation; space allocations released'
        }
      });

      await tx.outboxEvent.create({
        data: {
          aggregateType: 'RESERVATION',
          aggregateId: reservationId,
          eventType: 'reservation.hold_expired',
          payload: {
            reservationId,
            expiredAt: now.toISOString()
          },
          status: 'PENDING'
        }
      });

      return { expired: true };
    });
  }
};
