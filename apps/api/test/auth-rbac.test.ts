import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { app } from '../src/app';
import { signToken } from '../src/modules/auth/auth.service';

const mockSuperAdminToken = signToken({
  sub: 'a0000000-0000-0000-0000-000000000001',
  email: 'owner@eventhall.local',
  role: 'SUPER_ADMIN',
  fullName: 'Venue Owner'
});

const mockManagerToken = signToken({
  sub: 'b0000000-0000-0000-0000-000000000002',
  email: 'manager@eventhall.local',
  role: 'VENUE_MANAGER',
  fullName: 'Venue Manager'
});

const mockCustomerToken = signToken({
  sub: 'c0000000-0000-0000-0000-000000000003',
  email: 'customer@example.com',
  role: 'CUSTOMER',
  fullName: 'Regular Customer'
});

test('POST /api/v1/owner/staff rejects unauthenticated requests with 401', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('POST /api/v1/owner/staff strictly returns 403 Forbidden for VENUE_MANAGER', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockManagerToken)
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('POST /api/v1/owner/staff strictly returns 403 Forbidden for CUSTOMER', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockCustomerToken)
    .send({
      email: 'test@eventhall.local',
      fullName: 'Test Staff',
      role: 'COORDINATOR',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('POST /api/v1/owner/staff rejects attempt to create SUPER_ADMIN role with 400', async () => {
  const res = await request(app)
    .post('/api/v1/owner/staff')
    .set('Authorization', 'Bearer ' + mockSuperAdminToken)
    .send({
      email: 'another_owner@eventhall.local',
      fullName: 'Fake Owner',
      role: 'SUPER_ADMIN',
      temporaryPassword: 'TempPassword123!'
    });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('GET /api/v1/auth/me returns 401 when no token is present', async () => {
  const res = await request(app).get('/api/v1/auth/me');
  assert.equal(res.status, 401);
});

test('GET /api/v1/auth/me returns user profile when Bearer token is provided', async () => {
  const res = await request(app)
    .get('/api/v1/auth/me')
    .set('Authorization', 'Bearer ' + mockSuperAdminToken);

  assert.equal(res.status, 200);
  assert.equal(res.body.user.role, 'SUPER_ADMIN');
  assert.equal(res.body.user.email, 'owner@eventhall.local');
});
