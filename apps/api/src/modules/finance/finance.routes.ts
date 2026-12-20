import { Router } from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import { InvalidFinanceQueryError, listFinancePayments, type FinanceRepository } from './finance.service';
import { prismaFinanceRepository } from './finance.repository';

export function createFinanceRouter(repository: FinanceRepository = prismaFinanceRepository): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(['SUPER_ADMIN', 'FINANCE']));

  router.get('/payments', async (request, response, next) => {
    try {
      const body = await listFinancePayments(repository, request.query);
      response.setHeader('Cache-Control', 'no-store');
      response.status(200).json(body);
    } catch (error) {
      if (error instanceof InvalidFinanceQueryError) {
        response.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Check payment status, dates, limit, and cursor.' }
        });
        return;
      }
      next(error);
    }
  });
  return router;
}

export const financeRouter = createFinanceRouter();
