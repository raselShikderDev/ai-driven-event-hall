import { Router } from 'express';
import {
  AvailabilityQuerySchema,
  AvailabilityResponseSchema,
  SpaceListResponseSchema,
  SpaceSchema
} from '@eventhall/shared-types';
import {
  checkAvailability,
  prismaSpacesRepository,
  type SpacesRepository
} from './spaces.service';

function readSlug(value: string | string[] | undefined): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim() !== '') return value[0];
  return null;
}

function validationError(message: string) {
  return {
    error: {
      code: 'VALIDATION_ERROR',
      message
    }
  };
}

function notFound(message: string) {
  return {
    error: {
      code: 'NOT_FOUND',
      message
    }
  };
}

export function createSpacesRouter(repository: SpacesRepository = prismaSpacesRepository): Router {
  const router = Router();

  router.get('/', async (_request, response, next) => {
    try {
      const spaces = await repository.listActiveSpaces();
      response.status(200).json(SpaceListResponseSchema.parse({ spaces }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:slug/availability', async (request, response, next) => {
    try {
      const slug = readSlug(request.params.slug);
      if (!slug) {
        response.status(400).json(validationError('A space slug is required.'));
        return;
      }

      const parsed = AvailabilityQuerySchema.safeParse({
        start: request.query.start,
        end: request.query.end
      });
      if (!parsed.success) {
        response.status(400).json(validationError('start and end must be valid timestamps with a timezone.'));
        return;
      }

      const result = await checkAvailability(
        repository,
        slug,
        new Date(parsed.data.start),
        new Date(parsed.data.end)
      );

      if (result.status === 'not_found') {
        response.status(404).json(notFound('That space was not found.'));
        return;
      }
      if (result.status === 'invalid_range') {
        response.status(400).json(validationError('end must be after start.'));
        return;
      }

      response.status(200).json(AvailabilityResponseSchema.parse({
        available: result.available,
        reason: result.reason,
        turnaroundPolicy: result.turnaroundPolicy,
        turnaroundMinutes: result.turnaroundMinutes
      }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:slug', async (request, response, next) => {
    try {
      const slug = readSlug(request.params.slug);
      if (!slug) {
        response.status(400).json(validationError('A space slug is required.'));
        return;
      }
      const space = await repository.findActiveSpaceBySlug(slug);
      if (!space) {
        response.status(404).json(notFound('That space was not found.'));
        return;
      }
      response.status(200).json(SpaceSchema.parse(space));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const spacesRouter = createSpacesRouter();
