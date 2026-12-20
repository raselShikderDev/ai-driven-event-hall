import crypto from 'node:crypto';
import { prisma } from '@eventhall/database';
import type { WebhookProcessingResult } from '@eventhall/shared-types';

export interface WebhookVerificationOptions {
  toleranceSeconds?: number;
  secret?: string;
}

export function computeStripeHmac(payload: Buffer | string, timestamp: number, secret: string): string {
  const signedPayload = timestamp + '.' + (typeof payload === 'string' ? payload : payload.toString('utf8'));
  return crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
}

export function verifyStripeSignature(
  rawBody: Buffer | string,
  sigHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300
): { verified: boolean; error?: string } {
  if (!sigHeader) {
    return { verified: false, error: 'MISSING_SIGNATURE' };
  }
  if (!secret) {
    return { verified: false, error: 'WEBHOOK_SECRET_UNCONFIGURED' };
  }

  const items = sigHeader.split(',').map((p) => p.trim());
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const item of items) {
    const [k, v] = item.split('=');
    if (k === 't' && v) timestamp = parseInt(v, 10);
    if (k === 'v1' && v) signatures.push(v);
  }

  if (!timestamp || Number.isNaN(timestamp) || signatures.length === 0) {
    return { verified: false, error: 'MALFORMED_SIGNATURE_HEADER' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > toleranceSeconds) {
    return { verified: false, error: 'SIGNATURE_TIMESTAMP_OUT_OF_TOLERANCE' };
  }

  const expected = computeStripeHmac(rawBody, timestamp, secret);
  const matched = signatures.some((sig) => {
    try {
      return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
    } catch {
      return false;
    }
  });

  if (!matched) {
    return { verified: false, error: 'INVALID_SIGNATURE' };
  }

  return { verified: true };
}

export interface WebhookHandlerRepository {
  claimEvent?(eventId: string, eventType: string, payload: any): Promise<'CLAIMED' | 'ALREADY_PROCESSED'>;
  isEventProcessed(eventId: string): Promise<boolean>;
  recordProcessedEvent(eventId: string, eventType: string, payload: any): Promise<void>;
  findPaymentByProviderSession(sessionId: string): Promise<{
    paymentId: string;
    reservationId: string;
    quoteId: string | null;
    amountCents: number;
    status: string;
    depositRequiredCents: number;
    reservationStatus: string;
    holdExpiresAt: Date | null;
  } | null>;
  confirmReservationAndPayment(params: {
    paymentId: string;
    reservationId: string;
    amountCents: number;
    eventId: string;
    providerPaymentIntentId?: string | null;
  }): Promise<{ action: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' }>;
}

export const prismaWebhookRepository: WebhookHandlerRepository = {
  async claimEvent(eventId: string, eventType: string, payload: any): Promise<'CLAIMED' | 'ALREADY_PROCESSED'> {
    try {
      await (prisma as any).outboxEvent.create({
        data: {
          aggregateType: 'STRIPE_WEBHOOK',
          aggregateId: eventId,
          eventType,
          payload,
          status: 'PROCESSED'
        }
      });
      return 'CLAIMED';
    } catch (err: any) {
      if (err.code === 'P2002' || err.message?.includes('unique') || err.message?.includes('duplicate')) {
        return 'ALREADY_PROCESSED';
      }
      throw err;
    }
  },

  async isEventProcessed(eventId: string): Promise<boolean> {
    const existing = await (prisma as any).outboxEvent.findFirst({
      where: { aggregateType: 'STRIPE_WEBHOOK', aggregateId: eventId }
    });
    return !!existing;
  },

  async recordProcessedEvent(eventId: string, eventType: string, payload: any): Promise<void> {
    try {
      await (prisma as any).outboxEvent.create({
        data: {
          aggregateType: 'STRIPE_WEBHOOK',
          aggregateId: eventId,
          eventType,
          payload,
          status: 'PROCESSED'
        }
      });
    } catch (err: any) {
      if (err.code === 'P2002') return;
      throw err;
    }
  },

  async findPaymentByProviderSession(sessionId: string) {
    const payment = await (prisma as any).payment.findUnique({
      where: { providerSessionId: sessionId },
      include: {
        reservation: {
          select: { id: true, depositRequiredCents: true, status: true, holdExpiresAt: true }
        }
      }
    });
    if (!payment) return null;
    return {
      paymentId: payment.id,
      reservationId: payment.reservation.id,
      quoteId: payment.quoteId,
      amountCents: payment.amountCents,
      status: payment.status,
      depositRequiredCents: payment.reservation.depositRequiredCents,
      reservationStatus: payment.reservation.status,
      holdExpiresAt: payment.reservation.holdExpiresAt
    };
  },

  async confirmReservationAndPayment(params): Promise<{ action: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' }> {
    try {
      return await (prisma as any).$transaction(async (tx: any) => {
        // 1. Mark payment as SUCCEEDED immediately because funds were authorized/captured
        await tx.payment.update({
          where: { id: params.paymentId },
          data: {
            status: 'SUCCEEDED',
            providerPaymentIntentId: params.providerPaymentIntentId || null
          }
        });

        // 2. Fetch fresh reservation and quote state inside the transaction
        const reservation = await tx.reservation.findUnique({
          where: { id: params.reservationId },
          include: { quotes: { orderBy: { version: 'desc' }, take: 1 } }
        });

        if (!reservation) {
          throw new Error('RESERVATION_NOT_FOUND_FOR_PAYMENT');
        }

        const isPayableState = reservation.status === 'HELD' || reservation.status === 'AWAITING_PAYMENT';
        const isHoldExpired = reservation.holdExpiresAt && reservation.holdExpiresAt.getTime() < Date.now();
        const latestQuote = reservation.quotes[0];
        const isQuoteAccepted = latestQuote && latestQuote.status === 'ACCEPTED';
        const isDepositSufficient = params.amountCents >= reservation.depositRequiredCents;

        // If business preconditions fail, do not confirm reservation. Record payment exception.
        if (!isPayableState || isHoldExpired || !isQuoteAccepted || !isDepositSufficient) {
          await tx.auditLog.create({
            data: {
              action: 'PAYMENT_EXCEPTION_UNCONFIRMED',
              entityType: 'RESERVATION',
              entityId: params.reservationId,
              newData: {
                paymentId: params.paymentId,
                amountCents: params.amountCents,
                reservationStatus: reservation.status,
                isHoldExpired,
                isQuoteAccepted,
                isDepositSufficient
              },
              reason: 'Payment succeeded on provider but preconditions failed; manual staff review required'
            }
          });

          await tx.outboxEvent.create({
            data: {
              aggregateType: 'PAYMENT_EXCEPTION',
              aggregateId: params.paymentId,
              eventType: 'payment.exception_requires_staff_action',
              payload: {
                reservationId: params.reservationId,
                paymentId: params.paymentId,
                amountCents: params.amountCents,
                reason: 'Preconditions violated during webhook processing'
              },
              status: 'PENDING'
            }
          });

          return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' as const };
        }

        // 3. Mark reservation as CONFIRMED and adjust balance
        await tx.reservation.update({
          where: { id: params.reservationId },
          data: {
            status: 'CONFIRMED',
            depositPaidCents: { increment: params.amountCents },
            balanceDueCents: { decrement: params.amountCents }
          }
        });

        // 4. Activate allocations with database exclusion conflict protection
        await tx.allocation.updateMany({
          where: { reservationId: params.reservationId },
          data: { isActive: true }
        });

        // 5. Record immutable audit log
        await tx.auditLog.create({
          data: {
            action: 'RESERVATION_CONFIRMED_VIA_STRIPE_WEBHOOK',
            entityType: 'RESERVATION',
            entityId: params.reservationId,
            newData: {
              paymentId: params.paymentId,
              eventId: params.eventId,
              amountCents: params.amountCents
            },
            reason: 'Verified Stripe checkout.session.completed webhook processed successfully'
          }
        });

        // 6. Enqueue downstream Outbox Event for customer notifications
        await tx.outboxEvent.create({
          data: {
            aggregateType: 'RESERVATION',
            aggregateId: params.reservationId,
            eventType: 'reservation.confirmed',
            payload: {
              reservationId: params.reservationId,
              paymentId: params.paymentId,
              amountCents: params.amountCents
            },
            status: 'PENDING'
          }
        });

        return { action: 'CONFIRMED' as const };
      });
    } catch (err: any) {
      if (err.code === 'P2002' || err.code === 'P2034' || err.message?.includes('exclusion') || err.message?.includes('overlap')) {
        await (prisma as any).$transaction([
          (prisma as any).payment.update({
            where: { id: params.paymentId },
            data: { status: 'SUCCEEDED', providerPaymentIntentId: params.providerPaymentIntentId || null }
          }),
          (prisma as any).auditLog.create({
            data: {
              action: 'PAYMENT_EXCEPTION_UNCONFIRMED',
              entityType: 'RESERVATION',
              entityId: params.reservationId,
              newData: { error: err.message, paymentId: params.paymentId },
              reason: 'Allocation GiST exclusion conflict detected during confirmation; double-booking prevented'
            }
          }),
          (prisma as any).outboxEvent.create({
            data: {
              aggregateType: 'PAYMENT_EXCEPTION',
              aggregateId: params.paymentId,
              eventType: 'payment.exception_requires_staff_action',
              payload: {
                reservationId: params.reservationId,
                paymentId: params.paymentId,
                amountCents: params.amountCents,
                reason: 'GiST exclusion conflict'
              },
              status: 'PENDING'
            }
          })
        ]);
        return { action: 'PAYMENT_EXCEPTION_UNCONFIRMED' as const };
      }
      throw err;
    }
  }
};

export async function processStripeWebhook(
  rawBody: Buffer | string,
  sigHeader: string | undefined,
  secret: string,
  repo: WebhookHandlerRepository = prismaWebhookRepository
): Promise<WebhookProcessingResult> {
  const verification = verifyStripeSignature(rawBody, sigHeader, secret);
  if (!verification.verified) {
    throw new Error(verification.error || 'INVALID_SIGNATURE');
  }

  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const event = JSON.parse(bodyStr);

  const eventId = event.id;
  const eventType = event.type;

  // Batch 20 safety interlock: production processing must not claim or confirm
  // Stripe events until paid-proof and confirmation gates are transactional.
  if (repo === prismaWebhookRepository && eventType === 'checkout.session.completed') {
    throw new Error('STRIPE_CONFIRMATION_PAUSED');
  }

  // Replay protection: if already processed, return 200 DUPLICATE without duplicate execution
  if (typeof repo.claimEvent === 'function') {
    const claim = await repo.claimEvent(eventId, eventType, event);
    if (claim === 'ALREADY_PROCESSED') {
      return {
        received: true,
        eventId,
        eventType,
        action: 'DUPLICATE'
      };
    }
  } else {
    const alreadyProcessed = await repo.isEventProcessed(eventId);
    if (alreadyProcessed) {
      return {
        received: true,
        eventId,
        eventType,
        action: 'DUPLICATE'
      };
    }
  }

  if (eventType === 'checkout.session.completed') {
    const session = event.data.object;
    const sessionId = session.id;
    const paymentIntentId = session.payment_intent || null;
    const paymentStatus = session.payment_status;
    const amountTotal = session.amount_total;

    const paymentInfo = await repo.findPaymentByProviderSession(sessionId);
    if (!paymentInfo) {
      await repo.recordProcessedEvent(eventId, eventType, event);
      return {
        received: true,
        eventId,
        eventType,
        action: 'IGNORED'
      };
    }

    let confirmationAction: 'CONFIRMED' | 'PAYMENT_EXCEPTION_UNCONFIRMED' = 'CONFIRMED';
    if (paymentInfo.status !== 'SUCCEEDED') {
      // Validate payment_status is 'paid' and amount matches deposit
      if (paymentStatus && paymentStatus !== 'paid') {
        confirmationAction = 'PAYMENT_EXCEPTION_UNCONFIRMED';
      } else if (typeof amountTotal === 'number' && amountTotal < paymentInfo.depositRequiredCents) {
        confirmationAction = 'PAYMENT_EXCEPTION_UNCONFIRMED';
      } else {
        const outcome = await repo.confirmReservationAndPayment({
          paymentId: paymentInfo.paymentId,
          reservationId: paymentInfo.reservationId,
          amountCents: typeof amountTotal === 'number' ? amountTotal : paymentInfo.amountCents,
          eventId,
          providerPaymentIntentId: paymentIntentId
        });
        confirmationAction = outcome?.action || 'CONFIRMED';
      }
    }

    await repo.recordProcessedEvent(eventId, eventType, event);

    return {
      received: true,
      eventId,
      eventType,
      action: confirmationAction,
      reservationId: paymentInfo.reservationId
    };
  }

  // Other unhandled Stripe events
  await repo.recordProcessedEvent(eventId, eventType, event);
  return {
    received: true,
    eventId,
    eventType,
    action: 'IGNORED'
  };
}
