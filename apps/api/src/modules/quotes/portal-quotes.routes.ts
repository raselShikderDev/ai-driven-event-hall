import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '../auth/auth.middleware';
import {
  acceptCustomerQuote,
  type ExtendedQuotesRepository
} from './quotes.service';
import { prismaQuotesRepository } from './quotes-prisma.repository';
import { mapQuoteToResponse } from './quotes.service';

export function createPortalQuotesRouter(repository: ExtendedQuotesRepository = prismaQuotesRepository): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const quoteId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!quoteId) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Quote ID is required.' } });
        return;
      }
      const data = await repository.findWithReservationCustomer(quoteId);

      if (!data) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Quote not found.' } });
        return;
      }

      const isOwner = data.customerId === caller.sub;
      const isStaff = ['SUPER_ADMIN', 'VENUE_MANAGER', 'COORDINATOR'].includes(caller.role);

      if (!isOwner && !isStaff) {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'You do not have access to view this quote.' }
        });
        return;
      }

      res.status(200).json({ quote: mapQuoteToResponse(data.quote) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/accept', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = req.user!;
      const rawId = req.params.id;
      const quoteId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!quoteId) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Quote ID is required.' } });
        return;
      }
      const ipAddress = req.ip || req.socket.remoteAddress;

      const updatedQuote = await acceptCustomerQuote(
        repository,
        quoteId,
        caller.sub,
        req.body,
        ipAddress
      );

      res.status(200).json({
        quote: updatedQuote,
        message: 'Quote terms accepted successfully. Please proceed with deposit payment to confirm reservation.'
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.message } });
        return;
      }
      if (err.message === 'QUOTE_NOT_FOUND') {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Quote not found.' } });
        return;
      }
      if (err.message === 'FORBIDDEN_QUOTE_OWNERSHIP') {
        res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Only the reservation owner can accept this quote.' }
        });
        return;
      }
      if (err.message === 'VERSION_MISMATCH') {
        res.status(409).json({
          error: { code: 'VERSION_MISMATCH', message: 'The quote version submitted does not match the active version.' }
        });
        return;
      }
      if (err.message === 'QUOTE_EXPIRED') {
        res.status(409).json({
          error: { code: 'QUOTE_EXPIRED', message: 'This quote has expired. Please contact venue staff for a refreshed quote.' }
        });
        return;
      }
      if (err.message === 'INVALID_QUOTE_STATUS') {
        res.status(409).json({
          error: { code: 'INVALID_STATE_TRANSITION', message: 'Only active SENT quotes can be accepted.' }
        });
        return;
      }
      next(err);
    }
  });

  return router;
}

export const portalQuotesRouter = createPortalQuotesRouter();
