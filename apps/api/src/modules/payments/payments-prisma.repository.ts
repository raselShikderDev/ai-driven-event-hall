import { prisma } from '@eventhall/database';
import type { QuoteStatus, PaymentStatus } from '@eventhall/shared-types';
import type {
  CheckoutQuoteContext,
  PaymentsRepository,
  PaymentWithCustomer,
  ReservationLifecycleStatus
} from './payments.service';

function mapPaymentRow(row: any): PaymentWithCustomer {
  return {
    id: row.id,
    reservationId: row.reservationId,
    quoteId: row.quoteId ?? null,
    amountCents: row.amountCents,
    currency: (row.currency || 'USD').trim(),
    status: row.status as PaymentStatus,
    provider: row.provider,
    providerSessionId: row.providerSessionId,
    providerPaymentIntentId: row.providerPaymentIntentId ?? null,
    checkoutUrl: row.checkoutUrl ?? null,
    idempotencyKey: row.idempotencyKey,
    requestFingerprint: row.requestFingerprint ?? null,
    createdAt: row.createdAt,
    customerId: row.reservation.customerId,
    reservationStatus: row.reservation.status as ReservationLifecycleStatus
  };
}

export const prismaPaymentsRepository: PaymentsRepository = {
  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentWithCustomer | null> {
    const row = await (prisma as any).payment.findUnique({
      where: { idempotencyKey },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return mapPaymentRow(row);
  },

  async findByIdWithCustomer(paymentId: string): Promise<PaymentWithCustomer | null> {
    const row = await (prisma as any).payment.findUnique({
      where: { id: paymentId },
      include: {
        reservation: {
          select: { customerId: true, status: true }
        }
      }
    });
    if (!row) return null;
    return mapPaymentRow(row);
  },

  async findQuoteCheckoutContext(quoteId: string): Promise<CheckoutQuoteContext | null> {
    const row = await (prisma as any).quote.findUnique({
      where: { id: quoteId },
      include: {
        reservation: {
          select: {
            id: true,
            customerId: true,
            status: true,
            holdExpiresAt: true,
            depositPaidCents: true
          }
        }
      }
    });
    if (!row) return null;

    return {
      quoteId: row.id,
      reservationId: row.reservation.id,
      customerId: row.reservation.customerId,
      quoteStatus: row.status as QuoteStatus,
      quoteExpiresAt: row.expiresAt,
      depositRequiredMinor: row.depositCents,
      currency: 'USD',
      reservationStatus: row.reservation.status as ReservationLifecycleStatus,
      holdExpiresAt: row.reservation.holdExpiresAt,
      settledDepositMinor: row.reservation.depositPaidCents
    };
  },

  async createPendingCheckoutPayment(input): Promise<PaymentWithCustomer> {
    return await (prisma as any).$transaction(async (tx: any) => {
      const created = await tx.payment.create({
        data: {
          id: input.paymentId,
          reservationId: input.reservationId,
          quoteId: input.quoteId,
          amountCents: input.amountCents,
          currency: input.currency,
          status: 'PENDING',
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          providerPaymentIntentId: input.providerPaymentIntentId,
          checkoutUrl: input.checkoutUrl,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: input.requestFingerprint
        },
        include: {
          reservation: {
            select: { customerId: true, status: true }
          }
        }
      });

      // Move HELD reservation to AWAITING_PAYMENT without ever confirming it
      if (created.reservation.status === 'HELD') {
        const updatedReservation = await tx.reservation.update({
          where: { id: input.reservationId },
          data: { status: 'AWAITING_PAYMENT' },
          select: { status: true }
        });
        created.reservation.status = updatedReservation.status;
      }

      await tx.auditLog.create({
        data: {
          userId: input.userId,
          action: 'PAYMENT_CHECKOUT_INITIATED',
          entityType: 'PAYMENT',
          entityId: created.id,
          newData: {
            reservationId: input.reservationId,
            quoteId: input.quoteId,
            provider: input.provider,
            amountCents: input.amountCents,
            currency: input.currency
          },
          ipAddress: input.ipAddress || null,
          reason: 'Customer initiated hosted deposit checkout session'
        }
      });

      return mapPaymentRow(created);
    });
  }
};
