import { z } from 'zod';

export const ReservationLifecycleStatusEnum = z.enum([
  'HELD',
  'AWAITING_PAYMENT',
  'CONFIRMED',
  'CANCELED',
  'COMPLETED',
  'EXPIRED'
]);
export type ReservationLifecycleStatus = z.infer<typeof ReservationLifecycleStatusEnum>;

export const CalendarQuerySchema = z.object({
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
  spaceId: z.string().uuid().optional()
}).strict();

export const CalendarEventSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  referenceNumber: z.string().min(1),
  spaceId: z.string().uuid(),
  spaceName: z.string().min(1),
  spaceSlug: z.string().min(1),
  start: z.string().datetime(),
  end: z.string().datetime(),
  bufferStart: z.string().datetime(),
  bufferEnd: z.string().datetime(),
  status: ReservationLifecycleStatusEnum,
  customerName: z.string().min(1),
  customerEmail: z.string().email(),
  guestCount: z.number().int().nonnegative()
}).strict();

export const CalendarResponseSchema = z.object({
  events: z.array(CalendarEventSchema),
  turnaroundMinutes: z.number().int().nonnegative()
}).strict();

export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;
