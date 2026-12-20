import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSpaces, spacesReducer, type SpacesState } from './spaces.slice';

const initialState: SpacesState = { items: [], status: 'idle', error: null };
const sampleSpace = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Grand Hall',
  slug: 'grand-hall',
  capacitySeated: 120,
  capacityStanding: 180,
  basePriceCents: 250000,
  isActive: true
};

test('spaces reducer records loading state and clears an old error', () => {
  const state = spacesReducer({ ...initialState, error: 'previous failure' }, fetchSpaces.pending('request-1', undefined));
  assert.equal(state.status, 'loading');
  assert.equal(state.error, null);
});

test('spaces reducer stores validated catalog results', () => {
  const state = spacesReducer(initialState, fetchSpaces.fulfilled([sampleSpace], 'request-2', undefined));
  assert.equal(state.status, 'succeeded');
  assert.equal(state.items[0]?.slug, 'grand-hall');
  assert.equal(state.error, null);
});

test('spaces reducer exposes a safe rejected message', () => {
  const action = fetchSpaces.rejected(null, 'request-3', undefined, 'API unavailable');
  const state = spacesReducer(initialState, action);
  assert.equal(state.status, 'failed');
  assert.equal(state.error, 'API unavailable');
});
