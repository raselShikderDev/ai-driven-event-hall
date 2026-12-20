import { Router } from 'express';
import { CreateInquiryRequestSchema, InquiryAcknowledgementSchema } from '@eventhall/shared-types';
import { prismaInquiryRepository, submitInquiry, type InquiryRepository } from './inquiries.service';
import { prismaSpacesRepository, type SpacesRepository } from '../spaces/spaces.service';

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function createInquiriesRouter(
  inquiries: InquiryRepository = prismaInquiryRepository,
  spaces: SpacesRepository = prismaSpacesRepository
): Router {
  const router = Router();

  router.post('/', async (request, response, next) => {
    try {
      const parsed = CreateInquiryRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(422).json(errorBody(
          'VALIDATION_ERROR',
          'The inquiry request is invalid. Required terms must be accepted, and the contact, time, and guest fields must be valid.'
        ));
        return;
      }

      const { companyWebsite, ...inquiry } = parsed.data;
      if (companyWebsite) {
        response.status(422).json(errorBody('VALIDATION_ERROR', 'The inquiry request could not be accepted.'));
        return;
      }

      const result = await submitInquiry(
        inquiries,
        spaces,
        inquiry,
        request.header('Idempotency-Key') ?? undefined
      );

      if (result.status === 'invalid_idempotency_key' || result.status === 'invalid_range') {
        response.status(422).json(errorBody(
          'VALIDATION_ERROR',
          result.status === 'invalid_range'
            ? 'preferredEnd must be after preferredStart.'
            : 'Idempotency-Key must be 8 to 80 characters and use only letters, numbers, dots, underscores, colons, or hyphens.'
        ));
        return;
      }
      if (result.status === 'not_found') {
        response.status(404).json(errorBody('NOT_FOUND', 'That space was not found.'));
        return;
      }
      if (result.status === 'capacity') {
        response.status(422).json(errorBody(
          'CAPACITY_EXCEEDED',
          'The guest count does not fit the selected space. Change the guest count or choose another space. No date was reserved.'
        ));
        return;
      }
      if (result.status === 'idempotency_conflict') {
        response.status(409).json(errorBody(
          'IDEMPOTENCY_CONFLICT',
          'This Idempotency-Key was already used for a different inquiry request.'
        ));
        return;
      }

      response.status(result.replayed ? 200 : 201).json(InquiryAcknowledgementSchema.parse({
        reference: result.inquiry.reference,
        status: result.inquiry.status,
        dateReserved: false,
        availability: result.inquiry.availability,
        replayed: result.replayed,
        message: result.message
      }));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const inquiriesRouter = createInquiriesRouter();
