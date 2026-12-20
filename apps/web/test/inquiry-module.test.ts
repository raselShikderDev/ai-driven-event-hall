import assert from 'node:assert/strict';
import test from 'node:test';
import { configureStore } from '@reduxjs/toolkit';
import {
  InquiryFormSchema,
  buildInquiryPayload,
  computePayloadFingerprint,
  normalizeInquiryResponse
} from '../src/modules/inquiry/inquiry.schema';
import {
  inquiryReducer,
  prepareSubmissionAttempt,
  resetInquiryFlow,
  resolveIdempotencyKeyForAttempt,
  submitInquiry
} from '../src/modules/inquiry/inquiry.slice';
import type { InquiryHttpClient } from '../src/modules/inquiry/inquiry.api';

const baseValidValues = {
  spaceSlug: 'grand-hall',
  eventType: 'Corporate Conference',
  eventDate: '2026-09-15',
  startTime: '10:00',
  endTime: '14:00',
  guestCount: 90,
  contactName: 'Alex Morgan',
  contactEmail: 'alex@example.com',
  contactPhone: '',
  eventDescription: 'Annual product summit with keynote and lunch.',
  termsAccepted: true,
  marketingConsent: false,
  companyWebsite: ''
};

test('InquiryFormSchema validates inputs and builds ISO payload without empty optionals', () => {
  const parsed = InquiryFormSchema.parse(baseValidValues);
  const payload = buildInquiryPayload(parsed);
  assert.equal(payload.spaceSlug, 'grand-hall');
  assert.equal('contactPhone' in payload, false);
  assert.equal(payload.marketingConsent, false);
  assert.equal(payload.companyWebsite, '');
  assert.match(payload.preferredStart, /^2026-09-15T10:00:00[+-]\d{2}:\d{2}$/);
  assert.match(payload.preferredEnd, /^2026-09-15T14:00:00[+-]\d{2}:\d{2}$/);
});

test('InquiryFormSchema rejects missing terms and endTime before startTime', () => {
  const bad = InquiryFormSchema.safeParse({
    ...baseValidValues,
    endTime: '09:00',
    termsAccepted: false
  });
  assert.equal(bad.success, false);
  if (!bad.success) {
    const paths = bad.error.issues.map((item) => item.path[0]);
    assert.equal(paths.includes('endTime'), true);
    assert.equal(paths.includes('termsAccepted'), true);
  }
});

test('resolveIdempotencyKeyForAttempt reuses key on identical retry and rotates on edit', () => {
  const payloadA = buildInquiryPayload(InquiryFormSchema.parse(baseValidValues));
  const fpA = computePayloadFingerprint(payloadA);
  let counter = 0;
  const keyFactory = () => 'key-' + String(++counter);

  const first = resolveIdempotencyKeyForAttempt(
    { activeIdempotencyKey: null, lastFingerprint: null },
    fpA,
    keyFactory
  );
  assert.equal(first.idempotencyKey, 'key-1');

  const retrySame = resolveIdempotencyKeyForAttempt(
    { activeIdempotencyKey: first.idempotencyKey, lastFingerprint: first.fingerprint },
    fpA,
    keyFactory
  );
  assert.equal(retrySame.idempotencyKey, 'key-1');

  const payloadB = buildInquiryPayload(
    InquiryFormSchema.parse({ ...baseValidValues, guestCount: 110 })
  );
  const fpB = computePayloadFingerprint(payloadB);
  const edited = resolveIdempotencyKeyForAttempt(
    { activeIdempotencyKey: first.idempotencyKey, lastFingerprint: first.fingerprint },
    fpB,
    keyFactory
  );
  assert.equal(edited.idempotencyKey, 'key-2');
});

test('submitInquiry thunk transitions Redux state cleanly on success and reset', async () => {
  const store = configureStore({ reducer: { inquiry: inquiryReducer } });
  const payload = buildInquiryPayload(InquiryFormSchema.parse(baseValidValues));
  const fingerprint = computePayloadFingerprint(payload);
  let capturedKey: string | undefined;

  const fakeClient: InquiryHttpClient = {
    async get() {
      throw new Error('Unexpected GET');
    },
    async post(_url, _body, config) {
      capturedKey = String((config?.headers as Record<string, string>)['Idempotency-Key']);
      return {
        data: {
          inquiry: {
            reference: 'EH-2026-0042',
            status: 'new',
            availability: 'open'
          }
        }
      } as never;
    }
  };

  store.dispatch(prepareSubmissionAttempt({ idempotencyKey: 'idem-123', fingerprint }));
  await store.dispatch(
    submitInquiry({
      payload,
      idempotencyKey: 'idem-123',
      fingerprint,
      client: fakeClient
    })
  );

  const state = store.getState().inquiry;
  assert.equal(capturedKey, 'idem-123');
  assert.equal(state.submitStatus, 'succeeded');
  assert.equal(state.submissionResult?.reference, 'EH-2026-0042');
  assert.equal(state.submissionResult?.reserved, false);
  assert.equal(state.activeIdempotencyKey, null);

  store.dispatch(resetInquiryFlow());
  assert.equal(store.getState().inquiry.submitStatus, 'idle');
  assert.equal(store.getState().inquiry.submissionResult, null);
});

test('normalizeInquiryResponse supports both wrapped and flat inquiry responses', () => {
  const wrapped = normalizeInquiryResponse({
    inquiry: { reference: 'EH-1', status: 'new', availability: 'overlap' }
  });
  assert.equal(wrapped.reference, 'EH-1');
  assert.equal(wrapped.availability, 'overlap');
  assert.equal(wrapped.reserved, false);

  const flat = normalizeInquiryResponse({
    reference: 'EH-2',
    status: 'new',
    availability: 'open'
  });
  assert.equal(flat.reference, 'EH-2');
  assert.equal(flat.availability, 'open');
});
