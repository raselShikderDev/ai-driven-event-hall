import { Router } from 'express';
import { HealthResponseSchema } from '@eventhall/shared-types';

export const healthRouter = Router();

healthRouter.get('/', (_request, response) => {
  const body = HealthResponseSchema.parse({
    status: 'ok',
    service: 'eventhall-api'
  });
  response.status(200).json(body);
});
