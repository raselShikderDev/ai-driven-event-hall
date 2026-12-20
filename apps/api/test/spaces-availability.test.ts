import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { createSpacesRouter } from '../src/modules/spaces/spaces.routes';
import type { SpacesRepository } from '../src/modules/spaces/spaces.service';

const space = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Grand Hall',
  slug: 'grand-hall',
  capacitySeated: 120,
  capacityStanding: 180,
  basePriceCents: 250000,
  isActive: true
};

function appFor(repository: SpacesRepository) {
  const app = express();
  app.use('/api/v1/spaces', createSpacesRouter(repository));
  return app;
}

const openRepository: SpacesRepository = {
  async listActiveSpaces() {
    return [space];
  },
  async findActiveSpaceBySlug(slug) {
    return slug === space.slug ? space : null;
  },
  async listActiveAllocations() {
    return [];
  }
};

async function withTurnaround(value: string | undefined, run: () => Promise<void>): Promise<void> {
  const previous = process.env.VENUE_TURNAROUND_MINUTES;
  if (value === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
  else process.env.VENUE_TURNAROUND_MINUTES = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.VENUE_TURNAROUND_MINUTES;
    else process.env.VENUE_TURNAROUND_MINUTES = previous;
  }
}

test('GET /api/v1/spaces returns active spaces', async () => {
  const response = await request(appFor(openRepository)).get('/api/v1/spaces');
  assert.equal(response.status, 200);
  assert.equal(response.body.spaces.length, 1);
  assert.equal(response.body.spaces[0].slug, 'grand-hall');
});

test('GET /api/v1/spaces/:slug returns one active space', async () => {
  const response = await request(appFor(openRepository)).get('/api/v1/spaces/grand-hall');
  assert.equal(response.status, 200);
  assert.equal(response.body.slug, 'grand-hall');
  assert.equal(response.body.name, 'Grand Hall');
});

test('availability is open when nothing overlaps and turnaround is unset', async () => {
  await withTurnaround(undefined, async () => {
    const response = await request(appFor(openRepository)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T10:00:00.000Z&end=2026-06-01T14:00:00.000Z'
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.available, true);
    assert.equal(response.body.reason, 'open');
    assert.equal(response.body.turnaroundPolicy, 'unset');
    assert.equal(response.body.turnaroundMinutes, 0);
  });
});

test('overlap response does not include another customer booking', async () => {
  const busy: SpacesRepository = {
    async listActiveSpaces() {
      return [space];
    },
    async findActiveSpaceBySlug(slug) {
      return slug === space.slug ? space : null;
    },
    async listActiveAllocations() {
      return [{
        startTime: new Date('2026-06-01T12:00:00.000Z'),
        endTime: new Date('2026-06-01T16:00:00.000Z')
      }];
    }
  };

  await withTurnaround(undefined, async () => {
    const response = await request(appFor(busy)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T15:00:00.000Z&end=2026-06-01T18:00:00.000Z'
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.available, false);
    assert.equal(response.body.reason, 'overlap');
    const serialized = JSON.stringify(response.body);
    assert.equal(serialized.includes('customer'), false);
    assert.equal(serialized.includes('reservation'), false);
    assert.equal(serialized.includes('email'), false);
  });
});

test('configured turnaround blocks the buffer only, and bad lookups fail cleanly', async () => {
  const buffered: SpacesRepository = {
    async listActiveSpaces() {
      return [space];
    },
    async findActiveSpaceBySlug(slug) {
      return slug === space.slug ? space : null;
    },
    async listActiveAllocations() {
      return [{
        startTime: new Date('2026-06-01T10:00:00.000Z'),
        endTime: new Date('2026-06-01T12:00:00.000Z')
      }];
    }
  };

  await withTurnaround('60', async () => {
    const blocked = await request(appFor(buffered)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T12:30:00.000Z&end=2026-06-01T14:00:00.000Z'
    );
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.available, false);
    assert.equal(blocked.body.reason, 'overlap');
    assert.equal(blocked.body.turnaroundPolicy, 'configured');
    assert.equal(blocked.body.turnaroundMinutes, 60);

    const openAfterBuffer = await request(appFor(buffered)).get(
      '/api/v1/spaces/grand-hall/availability?start=2026-06-01T13:00:00.000Z&end=2026-06-01T15:00:00.000Z'
    );
    assert.equal(openAfterBuffer.status, 200);
    assert.equal(openAfterBuffer.body.available, true);
    assert.equal(openAfterBuffer.body.reason, 'open');
  });

  const missing = await request(appFor(openRepository)).get(
    '/api/v1/spaces/missing-hall/availability?start=2026-06-01T10:00:00.000Z&end=2026-06-01T12:00:00.000Z'
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const bad = await request(appFor(openRepository)).get(
    '/api/v1/spaces/grand-hall/availability?start=not-a-date&end=also-bad'
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
});
