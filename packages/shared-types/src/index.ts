import { z } from 'zod';

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('eventhall-api')
}).strict();

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1)
  }).strict()
}).strict();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export * from './auth';
export * from './spaces';
export * from './inquiries';
export * from './operations-inquiries';
export * from './quotes';
export * from './quote-lifecycle';
export * from './portal-quotes';
export * from './payments';
export * from './webhooks';
export * from './calendar';
export * from './finance';
