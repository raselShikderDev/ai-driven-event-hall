import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { HealthResponseSchema } from '@eventhall/shared-types';
import { app } from '../src/app';

test('GET /api/v1/health returns the shared health contract', async () => {
  const response = await request(app).get('/api/v1/health');

  assert.equal(response.status, 200);
  assert.deepEqual(HealthResponseSchema.parse(response.body), {
    status: 'ok',
    service: 'eventhall-api'
  });
});

test('unknown API routes return the shared error contract', async () => {
  const response = await request(app).get('/api/v1/not-a-route');

  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
  assert.equal(typeof response.body.error.message, 'string');
});
