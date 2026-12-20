import { prisma } from '@eventhall/database';
import {
  CalendarQuerySchema,
  CalendarResponseSchema,
  type CalendarEvent,
  type CalendarResponse
} from '@eventhall/shared-types';
import { readTurnaroundMinutes } from '../spaces/spaces.service';

export interface CalendarEventRow {
  allocationId: string;
  reservationId: string;
  referenceNumber: string;
  spaceId: string;
  spaceName: string;
  spaceSlug: string;
  startTime: Date;
  endTime: Date;
  status: 'HELD' | 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELED' | 'COMPLETED' | 'EXPIRED';
  customerName: string;
  customerEmail: string;
  guestCount: number;
}

export interface CalendarRepository {
  findAllocationsInWindow(
    windowStart: Date,
    windowEnd: Date,
    spaceId?: string
  ): Promise<CalendarEventRow[]>;
}

export const prismaCalendarRepository: CalendarRepository = {
  async findAllocationsInWindow(windowStart: Date, windowEnd: Date, spaceId?: string): Promise<CalendarEventRow[]> {
    const whereClause: any = {
      startTime: { lt: windowEnd },
      endTime: { gt: windowStart },
      isActive: true
    };
    if (spaceId) {
      whereClause.spaceId = spaceId;
    }

    const rows = await (prisma as any).allocation.findMany({
      where: whereClause,
      include: {
        space: {
          select: { id: true, name: true, slug: true }
        },
        reservation: {
          include: {
            customer: {
              select: { fullName: true, email: true }
            }
          }
        }
      },
      orderBy: { startTime: 'asc' }
    });

    return rows.map((r: any) => ({
      allocationId: r.id,
      reservationId: r.reservation.id,
      referenceNumber: r.reservation.referenceNumber,
      spaceId: r.space.id,
      spaceName: r.space.name,
      spaceSlug: r.space.slug,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.reservation.status,
      customerName: r.reservation.customer.fullName,
      customerEmail: r.reservation.customer.email,
      guestCount: 0
    }));
  }
};

export async function getOperationsCalendarEvents(
  repository: CalendarRepository,
  rawQuery: unknown,
  env: NodeJS.ProcessEnv = process.env
): Promise<CalendarResponse> {
  const query = CalendarQuerySchema.parse(rawQuery);
  const start = new Date(query.start);
  const end = new Date(query.end);

  if (end.getTime() <= start.getTime()) {
    throw new Error('INVALID_DATE_RANGE');
  }

  const turnaround = readTurnaroundMinutes(env);
  const bufferMs = turnaround.minutes * 60 * 1000;

  const rows = await repository.findAllocationsInWindow(start, end, query.spaceId);

  const events: CalendarEvent[] = rows.map((row) => {
    const bufferStart = new Date(row.startTime.getTime() - bufferMs);
    const bufferEnd = new Date(row.endTime.getTime() + bufferMs);

    return {
      id: row.allocationId,
      reservationId: row.reservationId,
      referenceNumber: row.referenceNumber,
      spaceId: row.spaceId,
      spaceName: row.spaceName,
      spaceSlug: row.spaceSlug,
      start: row.startTime.toISOString(),
      end: row.endTime.toISOString(),
      bufferStart: bufferStart.toISOString(),
      bufferEnd: bufferEnd.toISOString(),
      status: row.status,
      customerName: row.customerName,
      customerEmail: row.customerEmail,
      guestCount: row.guestCount
    };
  });

  return CalendarResponseSchema.parse({
    events,
    turnaroundMinutes: turnaround.minutes
  });
}
