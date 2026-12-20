import { Router } from 'express';
import { z } from 'zod';
import {
  StaffInquiryDetailSchema,
  StaffInquiryListResponseSchema,
  StaffInquiryStatusBodySchema,
  StaffInquiryStatusSchema
} from '@eventhall/shared-types';
import type { UserRole } from '@eventhall/shared-types';
import { requireAuth, requireRole } from '../auth/auth.middleware';
import {
  changeStaffInquiryStatus,
  getStaffInquiry,
  listStaffInquiries,
  prismaOperationsInquiryRepository,
  type InquiryRow,
  type OperationsInquiryRepository
} from './operations-inquiries.service';

const REVIEW_ROLES: UserRole[] = ['SUPER_ADMIN', 'VENUE_MANAGER', 'COORDINATOR', 'ADMIN'];
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function firstQuery(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function readLimit(value: unknown): number | null {
  if (value === undefined) return 20;
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null;
  const limit = Number(value);
  if (limit < 1 || limit > 50) return null;
  return limit;
}

function readId(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !ID_PATTERN.test(raw)) return null;
  return raw;
}

function summary(row: InquiryRow) {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    eventType: row.eventType,
    preferredStart: row.preferredStart.toISOString(),
    preferredEnd: row.preferredEnd.toISOString(),
    guestCount: row.guestCount,
    spaceSlug: row.spaceSlug,
    contactName: row.contactName,
    availability: row.availability,
    createdAt: row.createdAt.toISOString()
  };
}

function detail(row: InquiryRow) {
  return {
    ...summary(row),
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    eventDescription: row.eventDescription,
    termsAccepted: row.termsAccepted,
    marketingConsent: row.marketingConsent,
    updatedAt: row.updatedAt.toISOString()
  };
}

export function createOperationsInquiriesRouter(
  repository: OperationsInquiryRepository = prismaOperationsInquiryRepository
): Router {
  const router = Router();
  router.use(requireAuth);
  router.use(requireRole(REVIEW_ROLES));

  router.get('/', async (request, response, next) => {
    try {
      const limit = readLimit(firstQuery(request.query.limit));
      if (limit === null) {
        response.status(400).json(errorBody('VALIDATION_ERROR', 'limit must be a whole number from 1 to 50.'));
        return;
      }
      const statusRaw = firstQuery(request.query.status);
      let status;
      if (statusRaw !== undefined) {
        const parsed = StaffInquiryStatusSchema.safeParse(statusRaw);
        if (!parsed.success) {
          response.status(400).json(errorBody('VALIDATION_ERROR', 'status filter is not valid.'));
          return;
        }
        status = parsed.data;
      }
      const rows = await listStaffInquiries(repository, { status, limit });
      response.status(200).json(StaffInquiryListResponseSchema.parse({
        inquiries: rows.map(summary)
      }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/status', async (request, response, next) => {
    try {
      const id = readId(request.params.id);
      if (!id) {
        response.status(400).json(errorBody('VALIDATION_ERROR', 'A valid inquiry id is required.'));
        return;
      }
      const parsed = StaffInquiryStatusBodySchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json(errorBody('VALIDATION_ERROR', 'status must be reviewing or closed.'));
        return;
      }
      const result = await changeStaffInquiryStatus(repository, id, parsed.data.status);
      if (result.kind === 'not_found') {
        response.status(404).json(errorBody('NOT_FOUND', 'That inquiry was not found.'));
        return;
      }
      if (result.kind === 'conflict') {
        response.status(409).json(errorBody('CONFLICT', 'That status change is not allowed from the current inquiry status.'));
        return;
      }
      response.status(200).json(StaffInquiryDetailSchema.parse(detail(result.inquiry)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', async (request, response, next) => {
    try {
      const id = readId(request.params.id);
      if (!id) {
        response.status(400).json(errorBody('VALIDATION_ERROR', 'A valid inquiry id is required.'));
        return;
      }
      const row = await getStaffInquiry(repository, id);
      if (!row) {
        response.status(404).json(errorBody('NOT_FOUND', 'That inquiry was not found.'));
        return;
      }
      response.status(200).json(StaffInquiryDetailSchema.parse(detail(row)));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const operationsInquiriesRouter = createOperationsInquiriesRouter();

void z;
