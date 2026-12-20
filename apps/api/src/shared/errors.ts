import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ApiErrorResponseSchema } from '@eventhall/shared-types';

export const notFoundHandler: RequestHandler = (_request, response) => {
  response.status(404).json(ApiErrorResponseSchema.parse({
    error: {
      code: 'NOT_FOUND',
      message: 'The requested API route was not found.'
    }
  }));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  const candidate = error as { status?: unknown; statusCode?: unknown } | null;
  const rawStatus = candidate?.statusCode ?? candidate?.status;
  const status = typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
    ? rawStatus
    : 500;
  const body = ApiErrorResponseSchema.parse({
    error: {
      code: status === 500 ? 'INTERNAL_SERVER_ERROR' : 'INVALID_REQUEST',
      message: status === 500 ? 'An unexpected server error occurred.' : 'The request could not be processed.'
    }
  });
  response.status(status).json(body);
};
