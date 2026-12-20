#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const unknown = args.filter((arg) => arg !== '--dry-run' && arg !== '--force');
if (unknown.length) {
  console.error('Unknown argument(s): ' + unknown.join(', '));
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
const expected = [
  'apps/web/src/lib/store/index.ts',
  'apps/web/src/features/spaces/SpacesCatalog.tsx',
  'apps/web/src/app/globals.css',
  'apps/web/package.json'
];
for (const relative of expected) {
  const target = path.join(root, relative);
  if (!fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
    console.error('Required Batch 8 file is missing: ' + relative + '. No files changed.');
    process.exit(1);
  }
}

const manifest = new Map([
  ['apps/web/src/features/spaces/space-detail.slice.ts', String.raw`import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import axios from 'axios';
import { AvailabilityResponseSchema, SpaceSchema, type Space } from '@eventhall/shared-types';
import { apiClient } from '@/lib/api/client';

export type RequestStatus = 'idle' | 'loading' | 'succeeded' | 'failed';
export interface AvailabilityResult {
  available: boolean;
  reason: 'open' | 'overlap';
  turnaroundPolicy: 'unset' | 'configured';
  turnaroundMinutes: number;
}
export interface SpaceDetailState {
  slug: string | null;
  space: Space | null;
  spaceStatus: RequestStatus;
  spaceError: string | null;
  availability: AvailabilityResult | null;
  availabilityStatus: RequestStatus;
  availabilityError: string | null;
}

const initialState: SpaceDetailState = {
  slug: null,
  space: null,
  spaceStatus: 'idle',
  spaceError: null,
  availability: null,
  availabilityStatus: 'idle',
  availabilityError: null
};

function safeError(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data as { error?: { message?: unknown } } | undefined;
    if (typeof body?.error?.message === 'string') return body.error.message;
  }
  return fallback;
}

export const fetchSpaceDetail = createAsyncThunk<Space, string, { rejectValue: string }>(
  'spaceDetail/fetchSpace',
  async (slug, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<unknown>('/api/v1/spaces/' + encodeURIComponent(slug));
      const parsed = SpaceSchema.safeParse(response.data);
      if (!parsed.success) return rejectWithValue('The space response did not match the API contract.');
      return parsed.data;
    } catch (error: unknown) {
      return rejectWithValue(safeError(error, 'Could not load this space. Please retry.'));
    }
  }
);

export interface AvailabilityRequest {
  slug: string;
  start: string;
  end: string;
}

export const fetchSpaceAvailability = createAsyncThunk<
  AvailabilityResult,
  AvailabilityRequest,
  { rejectValue: string }
>(
  'spaceDetail/fetchAvailability',
  async ({ slug, start, end }, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<unknown>(
        '/api/v1/spaces/' + encodeURIComponent(slug) + '/availability',
        { params: { start, end } }
      );
      const parsed = AvailabilityResponseSchema.safeParse(response.data);
      if (!parsed.success) return rejectWithValue('The availability response did not match the API contract.');
      return parsed.data;
    } catch (error: unknown) {
      return rejectWithValue(safeError(error, 'Could not check availability. Please retry.'));
    }
  }
);

export const spaceDetailSlice = createSlice({
  name: 'spaceDetail',
  initialState,
  reducers: {
    clearSpaceDetail(state) {
      state.slug = null;
      state.space = null;
      state.spaceStatus = 'idle';
      state.spaceError = null;
      state.availability = null;
      state.availabilityStatus = 'idle';
      state.availabilityError = null;
    },
    clearAvailability(state) {
      state.availability = null;
      state.availabilityStatus = 'idle';
      state.availabilityError = null;
    }
  },
  extraReducers(builder) {
    builder
      .addCase(fetchSpaceDetail.pending, (state, action) => {
        state.slug = action.meta.arg;
        state.space = null;
        state.spaceStatus = 'loading';
        state.spaceError = null;
        state.availability = null;
        state.availabilityStatus = 'idle';
        state.availabilityError = null;
      })
      .addCase(fetchSpaceDetail.fulfilled, (state, action) => {
        state.slug = action.payload.slug;
        state.space = action.payload;
        state.spaceStatus = 'succeeded';
      })
      .addCase(fetchSpaceDetail.rejected, (state, action) => {
        state.spaceStatus = 'failed';
        state.spaceError = action.payload ?? 'Could not load this space. Please retry.';
      })
      .addCase(fetchSpaceAvailability.pending, (state) => {
        state.availability = null;
        state.availabilityStatus = 'loading';
        state.availabilityError = null;
      })
      .addCase(fetchSpaceAvailability.fulfilled, (state, action) => {
        state.availability = action.payload;
        state.availabilityStatus = 'succeeded';
        state.availabilityError = null;
      })
      .addCase(fetchSpaceAvailability.rejected, (state, action) => {
        state.availabilityStatus = 'failed';
        state.availabilityError = action.payload ?? 'Could not check availability. Please retry.';
      });
  }
});

export const { clearSpaceDetail, clearAvailability } = spaceDetailSlice.actions;
export const spaceDetailReducer = spaceDetailSlice.reducer;
`],
  ['apps/web/src/features/spaces/SpaceDetails.tsx', String.raw`'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { useAppDispatch, useAppSelector } from '@/lib/store/hooks';
import { fetchSpaceAvailability, fetchSpaceDetail } from './space-detail.slice';

function localDateTimeValue(date: Date): string {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function SpaceDetails({ slug }: { slug: string }) {
  const dispatch = useAppDispatch();
  const detail = useAppSelector((state) => state.spaceDetail);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (detail.slug !== slug || detail.spaceStatus === 'idle' || detail.spaceStatus === 'failed') {
      void dispatch(fetchSpaceDetail(slug));
    }
  }, [detail.slug, detail.spaceStatus, dispatch, slug]);

  function submitAvailability(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!start || !end) {
      setFormError('Choose both a start and end date and time.');
      return;
    }
    const startDate = new Date(start);
    const endDate = new Date(end);
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= startDate) {
      setFormError('The end date and time must be later than the start.');
      return;
    }
    void dispatch(fetchSpaceAvailability({ slug, start: startDate.toISOString(), end: endDate.toISOString() }));
  }

  return (
    <main className="page-shell detail-shell">
      <header className="site-header">
        <Link className="brand" href="/" aria-label="EventHall home">
          <span className="brand-mark" aria-hidden="true">E</span><span>EventHall</span>
        </Link>
        <Link className="back-link" href="/">All spaces</Link>
      </header>

      {detail.spaceStatus === 'loading' && <div className="state-card" role="status">Loading space details…</div>}
      {detail.spaceStatus === 'failed' && (
        <div className="state-card error-card" role="alert">
          <h1>Space details unavailable</h1>
          <p>{detail.spaceError}</p>
          <button className="btn" type="button" onClick={() => void dispatch(fetchSpaceDetail(slug))}>Try again</button>
        </div>
      )}
      {detail.spaceStatus === 'succeeded' && detail.space && (
        <>
          <section className="detail-hero" aria-labelledby="space-title">
            <p className="eyebrow">Event space</p>
            <h1 id="space-title">{detail.space.name}</h1>
            <p className="hero-copy">Review the published capacity and check whether a time window appears available.</p>
          </section>

          <section className="detail-grid" aria-label="Space information and availability">
            <article className="detail-card">
              <p className="eyebrow">Capacity</p>
              <h2>Plan for your guests</h2>
              <dl className="capacity-list">
                <div><dt>Seated</dt><dd>{detail.space.capacitySeated.toLocaleString()}</dd></div>
                <div><dt>Standing</dt><dd>{detail.space.capacityStanding.toLocaleString()}</dd></div>
              </dl>
            </article>

            <article className="detail-card availability-card">
              <p className="eyebrow">Date check</p>
              <h2>Check availability</h2>
              <p className="muted-copy">This is an advisory check only. It does not hold or reserve the space.</p>
              <form onSubmit={submitAvailability} noValidate>
                <label htmlFor="availability-start">Starts</label>
                <input id="availability-start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required />
                <label htmlFor="availability-end">Ends</label>
                <input id="availability-end" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} required />
                {formError && <p className="form-error" role="alert">{formError}</p>}
                <button className="btn" type="submit" disabled={detail.availabilityStatus === 'loading'}>
                  {detail.availabilityStatus === 'loading' ? 'Checking…' : 'Check date'}
                </button>
              </form>
              {detail.availabilityStatus === 'failed' && <p className="form-error" role="alert">{detail.availabilityError}</p>}
              {detail.availabilityStatus === 'succeeded' && detail.availability && (
                <div className={detail.availability.available ? 'availability-result available' : 'availability-result unavailable'} role="status">
                  <strong>{detail.availability.available ? 'No conflict found' : 'This time may not be available'}</strong>
                  <p>{detail.availability.available
                    ? 'The requested time did not overlap an active allocation in this check.'
                    : 'The time overlaps an existing allocation or configured turnaround period. Booking details are not disclosed.'}</p>
                  <p className="policy-note">An availability result can change before a reservation is approved and confirmed.</p>
                </div>
              )}
            </article>
          </section>
        </>
      )}
    </main>
  );
}
`],
  ['apps/web/src/app/spaces/[slug]/page.tsx', String.raw`import { SpaceDetails } from '@/features/spaces/SpaceDetails';

export default function SpacePage({ params }: { params: { slug: string } }) {
  return <SpaceDetails slug={params.slug} />;
}
`],
  ['apps/web/src/features/spaces/space-detail.slice.test.ts', String.raw`import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchSpaceAvailability,
  fetchSpaceDetail,
  spaceDetailReducer,
  type SpaceDetailState
} from './space-detail.slice';

const initialState: SpaceDetailState = {
  slug: null,
  space: null,
  spaceStatus: 'idle',
  spaceError: null,
  availability: null,
  availabilityStatus: 'idle',
  availabilityError: null
};

const sampleSpace = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Grand Hall',
  slug: 'grand-hall',
  capacitySeated: 120,
  capacityStanding: 180,
  basePriceCents: 250000,
  isActive: true
};

test('space detail reducer tracks loading and a successful space response', () => {
  const loading = spaceDetailReducer(initialState, fetchSpaceDetail.pending('r1', 'grand-hall'));
  assert.equal(loading.spaceStatus, 'loading');
  assert.equal(loading.slug, 'grand-hall');
  const loaded = spaceDetailReducer(loading, fetchSpaceDetail.fulfilled(sampleSpace, 'r1', 'grand-hall'));
  assert.equal(loaded.spaceStatus, 'succeeded');
  assert.equal(loaded.space?.name, 'Grand Hall');
});

test('space detail reducer stores a safe load failure', () => {
  const action = fetchSpaceDetail.rejected(null, 'r2', 'missing', 'Space not found');
  const state = spaceDetailReducer(initialState, action);
  assert.equal(state.spaceStatus, 'failed');
  assert.equal(state.spaceError, 'Space not found');
});

test('availability reducer stores advisory result without confirmation state', () => {
  const request = { slug: 'grand-hall', start: '2026-06-01T10:00:00.000Z', end: '2026-06-01T12:00:00.000Z' };
  const pending = spaceDetailReducer(initialState, fetchSpaceAvailability.pending('r3', request));
  assert.equal(pending.availabilityStatus, 'loading');
  const result = {
    available: false,
    reason: 'overlap' as const,
    turnaroundPolicy: 'unset' as const,
    turnaroundMinutes: 0
  };
  const complete = spaceDetailReducer(pending, fetchSpaceAvailability.fulfilled(result, 'r3', request));
  assert.equal(complete.availabilityStatus, 'succeeded');
  assert.equal(complete.availability?.available, false);
  assert.equal('confirmed' in complete, false);
});
`]
]);

const patches = new Map();
patches.set('apps/web/src/lib/store/index.ts', (text) => {
  if (text.includes('spaceDetailReducer')) return text;
  const importAnchor = "import { spacesReducer } from '@/features/spaces/spaces.slice';";
  if (!text.includes(importAnchor)) throw new Error('Cannot patch store: expected spacesReducer import was not found.');
  text = text.replace(importAnchor, importAnchor + "\nimport { spaceDetailReducer } from '@/features/spaces/space-detail.slice';");
  const reducerAnchor = 'return configureStore({ reducer: { spaces: spacesReducer } });';
  if (!text.includes(reducerAnchor)) throw new Error('Cannot patch store: expected configureStore reducer line was not found.');
  return text.replace(reducerAnchor, 'return configureStore({ reducer: { spaces: spacesReducer, spaceDetail: spaceDetailReducer } });');
});

patches.set('apps/web/src/features/spaces/SpacesCatalog.tsx', (text) => {
  if (!text.includes("import Link from 'next/link';")) {
    const anchor = "import { useEffect } from 'react';";
    if (!text.includes(anchor)) throw new Error('Cannot patch SpacesCatalog: useEffect import was not found.');
    text = text.replace(anchor, "import Link from 'next/link';\n" + anchor);
  }
  const titleAnchor = '<h3>{space.name}</h3>';
  if (text.includes('space-link')) return text;
  if (!text.includes(titleAnchor)) throw new Error('Cannot patch SpacesCatalog: space title markup was not found.');
  return text.replace(titleAnchor, '<h3><Link className="space-link" href={\'/spaces/\' + encodeURIComponent(space.slug)}>{space.name}</Link></h3>');
});

patches.set('apps/web/src/app/globals.css', (text) => {
  if (text.includes('.space-link')) return text;
  const anchor = '.space-card h3 {';
  if (!text.includes(anchor)) throw new Error('Cannot patch globals.css: .space-card h3 rule was not found.');
  return text.replace(anchor, '.space-link { color: inherit; text-decoration: none; }\n.space-link:hover { color: var(--accent); }\n' + anchor);
});

patches.set('apps/web/package.json', (text) => {
  const pkg = JSON.parse(text);
  if (!pkg.scripts || typeof pkg.scripts.test !== 'string') throw new Error('apps/web/package.json has no test script.');
  const testFile = 'src/features/spaces/space-detail.slice.test.ts';
  if (!pkg.scripts.test.includes(testFile)) pkg.scripts.test += ' ' + testFile;
  return JSON.stringify(pkg, null, 2) + '\n';
});

function insideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function targetFor(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) throw new Error('Invalid or absolute path: ' + relativePath);
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Unsafe path: ' + relativePath);
  const target = path.resolve(root, ...parts);
  if (!insideRoot(target)) throw new Error('Target escapes project root: ' + relativePath);
  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Cannot resolve parent for ' + relativePath);
    ancestor = parent;
  }
  if (!insideRoot(fs.realpathSync(ancestor))) throw new Error('Parent symlink escapes project root: ' + relativePath);
  return target;
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  let i = 1;
  while (fs.existsSync(candidate)) candidate = target + '.bak-' + stamp + '-' + i++;
  return candidate;
}

function main() {
  const writeTargets = [...manifest.entries()].map(([relativePath, content]) => ({ relativePath, content, target: targetFor(relativePath), patch: false }));
  const patchTargets = [...patches.entries()].map(([relativePath, patch]) => {
    const target = targetFor(relativePath);
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()) {
      throw new Error('Required patch target is missing or not a regular file: ' + relativePath);
    }
    const original = fs.readFileSync(target, 'utf8');
    return { relativePath, target, content: patch(original), patch: true };
  });
  const targets = [...writeTargets, ...patchTargets];

  console.log('EventHall Batch 9 targets (' + targets.length + ') from ' + root + ':');
  for (const item of targets) console.log('  ' + item.relativePath + ' — ' + (fs.existsSync(item.target) ? 'exists' : 'new') + (item.patch ? ' / patch' : ''));

  const unsafe = targets.filter((item) => {
    if (!fs.existsSync(item.target)) return false;
    const stat = fs.lstatSync(item.target);
    return !stat.isFile() || stat.isSymbolicLink();
  });
  if (unsafe.length) throw new Error('Refusing to replace directory or symbolic link: ' + unsafe.map((item) => item.relativePath).join(', '));

  const existing = targets.filter((item) => fs.existsSync(item.target));
  if (existing.length && !force) {
    console.error('Existing targets found; no files written. Re-run with --force to back them up first:');
    for (const item of existing) console.error('  ' + item.relativePath);
    process.exitCode = 1;
    return;
  }
  const backups = existing.map((item) => ({ ...item, backup: backupName(item.target) }));
  if (dryRun) {
    if (backups.length) {
      console.log('Backups that --force would create:');
      for (const item of backups) console.log('  ' + item.relativePath + ' -> ' + path.relative(root, item.backup));
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  for (const item of backups) fs.copyFileSync(item.target, item.backup, fs.constants.COPYFILE_EXCL);
  try {
    for (const item of targets) {
      fs.mkdirSync(path.dirname(item.target), { recursive: true });
      fs.writeFileSync(item.target, item.content, { encoding: 'utf8', flag: item.patch || force ? 'w' : 'wx' });
      console.log((item.patch ? 'Patched: ' : 'Wrote: ') + item.relativePath);
    }
    console.log('Batch 9 files written.');
  } catch (error) {
    console.error('Write failed. Existing files were not deleted; backups are retained.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}