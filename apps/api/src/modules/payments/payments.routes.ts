import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/auth.middleware';
import type { PaymentProviderAdapter } from './payment-provider';
import { prismaPaymentsRepository } from './payments-prisma.repository';
import {
  getCustomerPaymentStatus,
  initiateDepositCheckout,
  type PaymentsRepository
} from './payments.service';

const UuidSchema = z.string().uuid();

function mapCheckoutError(error: unknown, res: Response, next: NextFunction): void {
  const err = error as { name?: string; message?: string };
  if (err?.name === 'ZodError') {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.message || 'Invalid input.' } });
    return;
  }

  switch (err?.message) {
    case 'INVALID_IDEMPOTENCY_KEY':
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Idempotency-Key header (8-128 alphanumeric, underscore, or dash chars) is required.'
        }
      });
      return;
    case 'QUOTE_NOT_FOUND':
    case 'PAYMENT_NOT_FOUND':
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Requested record was not found.' } });
      return;
    case 'FORBIDDEN_QUOTE_OWNERSHIP':
    case 'FORBIDDEN_PAYMENT_ACCESS':
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'You do not have permission to access this payment resource.' }
      });
      return;
    case 'IDEMPOTENCY_KEY_CONFLICT':
      res.status(409).json({
        error: { code: 'IDEMPOTENCY_KEY_CONFLICT', message: 'Idempotency-Key was already used for another request.' }
      });
      return;
    case 'QUOTE_NOT_ACCEPTED':
      res.status(409).json({
        error: { code: 'QUOTE_NOT_ACCEPTED', message: 'Quote terms must be accepted before deposit checkout.' }
      });
      return;
    case 'QUOTE_EXPIRED':
      res.status(409).json({
        error: { code: 'QUOTE_EXPIRED', message: 'This quote has expired. Request an updated quote from venue staff.' }
      });
      return;
    case 'HOLD_EXPIRED':
      res.status(409).json({
        error: { code: 'HOLD_EXPIRED', message: 'The reservation hold has expired. Contact staff to re-check availability.' }
      });
      return;
    case 'NO_DEPOSIT_REQUIRED':
      res.status(409).json({
        error: { code: 'NO_DEPOSIT_REQUIRED', message: 'This quote requires no deposit; proceed with staff approval.' }
      });
      return;
    case 'DEPOSIT_ALREADY_PAID':
    case 'PAYMENT_ALREADY_FINALIZED':
    case 'RESERVATION_NOT_PAYABLE':
      res.status(409).json({
        error: { code: err.message, message: 'Checkout cannot be initiated for the current reservation or payment state.' }
      });
      return;
    case 'STRIPE_CHECKOUT_PAUSED':
    case 'PAYMENT_PROVIDER_UNCONFIGURED':
    case 'UNSUPPORTED_PAYMENT_PROVIDER':
    case 'SANDBOX_PROVIDER_FORBIDDEN_IN_PRODUCTION':
      res.status(503).json({
        error: {
          code: err.message,
          message: 'Online payment provider is not configured for this environment.'
        }
      });
      return;
    default:
      next(error);
  }
}

export function createPortalPaymentsRouter(
  repository: PaymentsRepository = prismaPaymentsRepository,
  provider?: PaymentProviderAdapter
): Router {
  const router = Router();
  router.use(requireAuth);

  router.post('/checkout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const idempotencyKey = req.header('Idempotency-Key');
      const ipAddress = req.ip || req.socket.remoteAddress;

      const session = await initiateDepositCheckout(repository, {
        userId: caller.sub,
        rawBody: req.body,
        idempotencyKey,
        ipAddress,
        provider
      });

      res.status(session.replayed ? 200 : 201).json({ checkout: session });
    } catch (error) {
      mapCheckoutError(error, res, next);
    }
  });

  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsedId = UuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Payment id must be a UUID.' } });
        return;
      }

      const detail = await getCustomerPaymentStatus(repository, parsedId.data, req.user!);
      res.status(200).json({ payment: detail });
    } catch (error) {
      mapCheckoutError(error, res, next);
    }
  });

  return router;
}

export const portalPaymentsRouter = createPortalPaymentsRouter();
