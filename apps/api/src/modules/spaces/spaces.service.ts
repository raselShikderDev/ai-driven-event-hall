import { prisma } from '@eventhall/database';

export interface AllocationWindow {
  startTime: Date;
  endTime: Date;
}

export interface SpaceRecord {
  id: string;
  name: string;
  slug: string;
  capacitySeated: number;
  capacityStanding: number;
  basePriceCents: number;
  isActive: boolean;
}

export interface SpacesRepository {
  listActiveSpaces(): Promise<SpaceRecord[]>;
  findActiveSpaceBySlug(slug: string): Promise<SpaceRecord | null>;
  listActiveAllocations(spaceId: string): Promise<AllocationWindow[]>;
}

const SPACE_SELECT = {
  id: true,
  name: true,
  slug: true,
  capacitySeated: true,
  capacityStanding: true,
  basePriceCents: true,
  isActive: true
} as const;

const SAFETY_CAP_MINUTES = 10080;

export function readTurnaroundMinutes(env: NodeJS.ProcessEnv = process.env): {
  minutes: number;
  policy: 'unset' | 'configured';
} {
  const raw = env.VENUE_TURNAROUND_MINUTES;
  if (raw === undefined || raw.trim() === '') {
    return { minutes: 0, policy: 'unset' };
  }
  const digitsOnly = raw.trim().split('').every((char) => char >= '0' && char <= '9');
  if (!digitsOnly) {
    throw new Error('VENUE_TURNAROUND_MINUTES must be a whole number of minutes when set.');
  }
  const minutes = Number(raw.trim());
  if (minutes > SAFETY_CAP_MINUTES) {
    throw new Error('VENUE_TURNAROUND_MINUTES exceeds the 10080 minute safety cap.');
  }
  return { minutes, policy: 'configured' };
}

export function windowsOverlap(
  requestedStart: Date,
  requestedEnd: Date,
  existingStart: Date,
  existingEnd: Date,
  turnaroundMinutes: number
): boolean {
  const bufferMs = turnaroundMinutes * 60 * 1000;
  const blockedStart = existingStart.getTime() - bufferMs;
  const blockedEnd = existingEnd.getTime() + bufferMs;
  return requestedStart.getTime() < blockedEnd && requestedEnd.getTime() > blockedStart;
}

export async function checkAvailability(
  repository: SpacesRepository,
  slug: string,
  start: Date,
  end: Date,
  env: NodeJS.ProcessEnv = process.env
): Promise<
  | { status: 'not_found' }
  | { status: 'invalid_range' }
  | {
      status: 'ok';
      available: boolean;
      reason: 'open' | 'overlap';
      turnaroundPolicy: 'unset' | 'configured';
      turnaroundMinutes: number;
    }
> {
  if (
    !(start instanceof Date) ||
    !(end instanceof Date) ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end.getTime() <= start.getTime()
  ) {
    return { status: 'invalid_range' };
  }

  const space = await repository.findActiveSpaceBySlug(slug);
  if (!space) return { status: 'not_found' };

  const turnaround = readTurnaroundMinutes(env);
  const allocations = await repository.listActiveAllocations(space.id);
  const overlap = allocations.some((item) =>
    windowsOverlap(start, end, item.startTime, item.endTime, turnaround.minutes)
  );

  return {
    status: 'ok',
    available: !overlap,
    reason: overlap ? 'overlap' : 'open',
    turnaroundPolicy: turnaround.policy,
    turnaroundMinutes: turnaround.minutes
  };
}

type SpaceDelegate = {
  findMany(args: unknown): Promise<SpaceRecord[]>;
  findUnique(args: unknown): Promise<SpaceRecord | null>;
};

type AllocationDelegate = {
  findMany(args: unknown): Promise<AllocationWindow[]>;
};

type DatabaseClient = {
  space: SpaceDelegate;
  allocation: AllocationDelegate;
};

const db = prisma as unknown as DatabaseClient;

export const prismaSpacesRepository: SpacesRepository = {
  async listActiveSpaces() {
    return db.space.findMany({
      where: { isActive: true },
      select: SPACE_SELECT,
      orderBy: { name: 'asc' }
    });
  },
  async findActiveSpaceBySlug(slug) {
    const row = await db.space.findUnique({
      where: { slug },
      select: SPACE_SELECT
    });
    if (!row || !row.isActive) return null;
    return row;
  },
  async listActiveAllocations(spaceId) {
    return db.allocation.findMany({
      where: { spaceId, isActive: true },
      select: { startTime: true, endTime: true }
    });
  }
};
