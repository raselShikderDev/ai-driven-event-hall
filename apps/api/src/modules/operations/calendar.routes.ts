import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import {
  getOperationsCalendarEvents,
  prismaCalendarRepository,
  type CalendarRepository
} from './calendar.service';

const ALLOWED_OPERATIONS_ROLES = [
  'SUPER_ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'OPERATIONS',
  'FINANCE'
] as const;

export function createOperationsCalendarRouter(repo: CalendarRepository = prismaCalendarRepository): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(ALLOWED_OPERATIONS_ROLES as any));

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getOperationsCalendarEvents(repo, req.query);
      res.status(200).json(data);
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: err.message }
        });
        return;
      }
      if (err.message === 'INVALID_DATE_RANGE') {
        res.status(400).json({
          error: { code: 'INVALID_DATE_RANGE', message: 'end timestamp must be after start timestamp.' }
        });
        return;
      }
      next(err);
    }
  });

  return router;
}

export const operationsCalendarRouter = createOperationsCalendarRouter();
