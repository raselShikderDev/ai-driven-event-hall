import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCalendarQuery } from '../src/modules/calendar/calendar.api';
import { fetchStaffCalendar, staffCalendarReducer, initialCalendarState } from '../src/modules/calendar/calendar.slice';

test('UTC date bounds are inclusive of selected days and exclusive of the following day', () => {
  const query = buildCalendarQuery('2026-05-01', '2026-05-03');
  assert.equal(query.start, '2026-05-01T00:00:00.000Z');
  assert.equal(query.end, '2026-05-04T00:00:00.000Z');
});

test('invalid dates and invalid space ids are rejected before a network call', () => {
  assert.throws(() => buildCalendarQuery('2026-02-30', '2026-03-01'));
  assert.throws(() => buildCalendarQuery('2026-05-03', '2026-05-01'));
  assert.throws(() => buildCalendarQuery('2026-05-01', '2026-05-02', 'other-customer'));
});

test('calendar state handles pending and success without losing the filter', () => {
  const query = buildCalendarQuery('2026-05-01', '2026-05-01');
  const pending = staffCalendarReducer(initialCalendarState, fetchStaffCalendar.pending('req-1', query));
  assert.equal(pending.loading, true);
  assert.deepEqual(pending.lastQuery, query);
  const success = staffCalendarReducer(pending, fetchStaffCalendar.fulfilled({ events: [], turnaroundMinutes: 0 }, 'req-1', query));
  assert.equal(success.loading, false);
  assert.deepEqual(success.events, []);
  assert.equal(success.turnaroundMinutes, 0);
});

test('failed refresh labels previously loaded data as stale rather than clearing it', () => {
  const query = buildCalendarQuery('2026-05-01', '2026-05-01');
  const previous = { ...initialCalendarState, turnaroundMinutes: 60 };
  const failed = staffCalendarReducer(previous, {
    type: fetchStaffCalendar.rejected.type,
    payload: 'Cannot reach the API.',
    error: { message: 'Rejected' },
    meta: { arg: query, requestId: 'req-2', requestStatus: 'rejected' }
  });
  assert.equal(failed.error, 'Cannot reach the API.');
  assert.equal(failed.turnaroundMinutes, 60);
  assert.equal(failed.loading, false);
});
