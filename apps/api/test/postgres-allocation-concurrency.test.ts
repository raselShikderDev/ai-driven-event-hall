import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

test('PostgreSQL allows exactly one of 50 overlapping active allocations', { timeout: 120000 }, async () => {
  if (process.env.RUN_EVENTHALL_DB_TESTS !== '1') {
    throw new Error('Set RUN_EVENTHALL_DB_TESTS=1 to allow this test to write temporary local database rows.');
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing from the environment or root .env.');
  const url = new URL(process.env.DATABASE_URL);
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^eventhall.*_(dev|test)$/.test(databaseName)) {
    throw new Error('Refusing to write outside a local EventHall _dev or _test database.');
  }

  const prisma = new PrismaClient();
  const userId = crypto.randomUUID();
  const firstSpaceId = crypto.randomUUID();
  const secondSpaceId = crypto.randomUUID();
  const reservationIds = Array.from({ length: 50 }, () => crypto.randomUUID());
  const createdSpaces: string[] = [];
  let userCreated = false;
  let reservationsCreated = false;
  try {
    await prisma.$connect();
    const constraints = await prisma.$queryRaw<Array<{ present: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'no_overlapping_active_allocations'
      AND conrelid = to_regclass('public.allocations')) AS present
    `;
    assert.equal(constraints[0]?.present, true, 'The exclusion constraint is missing. Check migrations first.');

    await prisma.user.create({ data: {
      id: userId,
      email: 'b21-' + userId + '@example.test',
      fullName: 'Batch 21 Test Customer',
      role: 'CUSTOMER'
    } });
    userCreated = true;
    for (const [id, label] of [[firstSpaceId, "first"], [secondSpaceId, "second"]] as const) {
      await prisma.space.create({ data: {
        id,
        name: 'Batch 21 ' + label,
        slug: 'b21-' + id,
        capacitySeated: 50,
        capacityStanding: 100,
        basePriceCents: 1000
      } });
      createdSpaces.push(id);
    }
    await prisma.reservation.createMany({ data: reservationIds.map((id) => ({
      id,
      referenceNumber: 'B21' + id.replaceAll('-', '').slice(0, 12),
      customerId: userId,
      status: 'HELD' as const,
      totalAmountCents: 1000,
      depositRequiredCents: 0,
      balanceDueCents: 1000
    })) });
    reservationsCreated = true;

    const startTime = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const endTime = new Date(startTime.getTime() + 2 * 60 * 60 * 1000);
    const results = await Promise.allSettled(reservationIds.map((reservationId) =>
      prisma.allocation.create({ data: {
        reservationId, spaceId: firstSpaceId, startTime, endTime, isActive: true
      } })
    ));
    const succeeded = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(succeeded.length, 1, 'Exactly one concurrent active allocation must succeed.');
    assert.equal(rejected.length, 49, 'The other 49 conflicting allocations must fail.');
    assert.equal(await prisma.allocation.count({
      where: { spaceId: firstSpaceId, isActive: true, startTime, endTime }
    }), 1);

    await prisma.allocation.create({ data: {
      reservationId: reservationIds[0]!, spaceId: firstSpaceId,
      startTime: endTime, endTime: new Date(endTime.getTime() + 60 * 60 * 1000), isActive: true
    } });
    await prisma.allocation.create({ data: {
      reservationId: reservationIds[1]!, spaceId: secondSpaceId, startTime, endTime, isActive: true
    } });
    await prisma.allocation.create({ data: {
      reservationId: reservationIds[2]!, spaceId: firstSpaceId, startTime, endTime, isActive: false
    } });
    console.log('PASS: 1 accepted, 49 blocked; adjacent, other-space and inactive cases accepted.');
  } finally {
    try {
      if (reservationsCreated) {
        await prisma.allocation.deleteMany({ where: { reservationId: { in: reservationIds } } });
        await prisma.reservation.deleteMany({ where: { id: { in: reservationIds } } });
      }
      for (const id of createdSpaces) await prisma.space.delete({ where: { id } });
      if (userCreated) await prisma.user.delete({ where: { id: userId } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
