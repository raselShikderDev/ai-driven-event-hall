import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { signToken } from '../src/modules/auth/auth.service';
import { createOperationsCalendarRouter } from '../src/modules/operations/calendar.routes';
import type { CalendarRepository, CalendarEventRow } from '../src/modules/operations/calendar.service';

const coordinatorToken = signToken({
  sub: '99999999-9999-4999-8999-999999999991',
  email: 'staff@eventhall.local',
  role: 'COORDINATOR',
  fullName: 'Event Coordinator'
});

const customerToken = signToken({
  sub: '99999999-9999-4999-8999-999999999992',
  email: 'cust@example.com',
  role: 'CUSTOMER',
  fullName: 'Normal Customer'
});

const mockRow: CalendarEventRow = {
  allocationId: '88888888-8888-4888-8888-888888888881',
  reservationId: '77777777-7777-4777-8777-777777777771',
  referenceNumber: 'EVT-2026-001',
  spaceId: '11111111-1111-4111-8111-111111111111',
  spaceName: 'Grand Ballroom',
  spaceSlug: 'grand-ballroom',
  startTime: new Date('2026-07-15T14:00:00.000Z'),
  endTime: new Date('2026-07-15T22:00:00.000Z'),
  status: 'CONFIRMED',
  customerName: 'Alice Johnson',
  customerEmail: 'alice@example.com',
  guestCount: 150
};

function appWithCalendarRepo(repo: CalendarRepository) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/operations/calendar', createOperationsCalendarRouter(repo));
  return app;
}

test('GET /api/v1/operations/calendar rejects unauthenticated requests with 401', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app).get('/api/v1/operations/calendar');
  assert.equal(res.status, 401);
});

test('GET /api/v1/operations/calendar forbids CUSTOMER with 403', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar')
    .set('Authorization', 'Bearer ' + customerToken);
  assert.equal(res.status, 403);
});

test('GET /api/v1/operations/calendar returns events with calculated turnaround buffers', async () => {
  const previous = process.env.VENUE_TURNAROUND_MINUTES;
  process.env.VENUE_TURNAROUND_MINUTES = '60';

  try {
    const app = appWithCalendarRepo({
      async findAllocationsInWindow() { return [mockRow]; }
    });

    const res = await request(app)
      .get('/api/v1/operations/calendar?start=2026-07-15T00:00:00.000Z&end=2026-07-16T00:00:00.000Z')
      .set('Authorization', 'Bearer ' + coordinatorToken);

    assert.equal(res.status, 200);
    assert.equal(res.body.events.length, 1);
    assert.equal(res.body.turnaroundMinutes, 60);

    const event = res.body.events[0];
    assert.equal(event.referenceNumber, 'EVT-2026-001');
    assert.equal(event.start, '2026-07-15T14:00:00.000Z');
    assert.equal(event.end, '2026-07-15T22:00:00.000Z');
    assert.equal(event.bufferStart, '2026-07-15T13:00:00.000Z'); // -60m
    assert.equal(event.bufferEnd, '2026-07-15T23:00:00.000Z');   // +60m
    assert.equal(event.customerName, 'Alice Johnson');
  } finally {
    if (previous === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
    else process.env.VENUE_TURNAROUND_MINUTES = previous;
  }
});

test('calendar query rejects invalid date formats with 400', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar?start=not-a-date&end=bad')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('calendar query rejects end date before start date with 400', async () => {
  const app = appWithCalendarRepo({ async findAllocationsInWindow() { return []; } });
  const res = await request(app)
    .get('/api/v1/operations/calendar?start=2026-07-16T00:00:00.000Z&end=2026-07-15T00:00:00.000Z')
    .set('Authorization', 'Bearer ' + coordinatorToken);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_DATE_RANGE');
});

test('calendar query passes spaceId filter to repository', async () => {
  let queriedSpaceId: string | undefined;
  const app = appWithCalendarRepo({
    async findAllocationsInWindow(_start, _end, spaceId) {
      queriedSpaceId = spaceId;
      return [];
    }
  });

  const res = await request(app)
    .get('/api/v1/operations/calendar?start=2026-07-15T00:00:00.000Z&end=2026-07-16T00:00:00.000Z&spaceId=11111111-1111-4111-8111-111111111111')
    .set('Authorization', 'Bearer ' + coordinatorToken);

  assert.equal(res.status, 200);
  assert.equal(queriedSpaceId, '11111111-1111-4111-8111-111111111111');
});
