import { Router } from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import {
  draftQuote,
  sendQuote,
  mapQuoteToResponse,
  type QuotesRepository
} from './quotes.service';

const ALLOWED_STAFF = [
  'SUPER_ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR'
] as const;

export function createQuotesRouter(repository: QuotesRepository): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(ALLOWED_STAFF as unknown as any));

  router.post('/', async (req, res, next) => {
    try {
      const result = await draftQuote(repository, req.body);
      res.status(201).json({ quote: result });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: err.message }
        });
        return;
      }
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const quote = await repository.findById(req.params.id);
      if (!quote) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Quote not found.' }
        });
        return;
      }
      res.status(200).json({ quote: mapQuoteToResponse(quote) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/send', async (req, res, next) => {
    try {
      const result = await sendQuote(repository, req.params.id, req.body || {});
      res.status(200).json({ quote: result });
    } catch (err: any) {
      if (err.message === 'QUOTE_NOT_FOUND') {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Quote not found.' }
        });
        return;
      }
      if (err.message === 'ONLY_DRAFT_CAN_BE_SENT') {
        res.status(409).json({
          error: { code: 'INVALID_STATE_TRANSITION', message: 'Only DRAFT quotes can be sent.' }
        });
        return;
      }
      next(err);
    }
  });

  return router;
}

import { prismaQuotesRepository } from './quotes-prisma.repository';
export const operationsQuotesRouter = createQuotesRouter(prismaQuotesRepository);
