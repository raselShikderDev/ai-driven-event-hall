import { z } from 'zod';

export const SpaceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  capacitySeated: z.number().int().nonnegative(),
  capacityStanding: z.number().int().nonnegative(),
  basePriceCents: z.number().int().nonnegative(),
  isActive: z.boolean()
}).strict();

export const SpaceListResponseSchema = z.object({
  spaces: z.array(SpaceSchema)
}).strict();

export const AvailabilityQuerySchema = z.object({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true })
}).strict();

export const AvailabilityResponseSchema = z.object({
  available: z.boolean(),
  reason: z.enum(['open', 'overlap']),
  turnaroundPolicy: z.enum(['unset', 'configured']),
  turnaroundMinutes: z.number().int().nonnegative()
}).strict();

export type Space = z.infer<typeof SpaceSchema>;
export type SpaceListResponse = z.infer<typeof SpaceListResponseSchema>;
export type AvailabilityQuery = z.infer<typeof AvailabilityQuerySchema>;
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;
