#!/usr/bin/env node
// Save as scripts/apply-batch-23.mjs. Run from the EventHall project root.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
if (args.some((arg) => arg !== '--dry-run' && arg !== '--force')) {
  console.error('Only --dry-run and --force are supported.');
  process.exit(2);
}
const root = fs.realpathSync(process.cwd());
const files = new Map([
  ['apps/web/src/modules/calendar/calendar.api.ts', String.raw`import axios from 'axios';
import {
  CalendarQuerySchema,
  CalendarResponseSchema,
  SpaceListResponseSchema,
  type CalendarQuery,
  type CalendarResponse,
  type Space
} from '@eventhall/shared-types';

// A read-only staff API client. Do not cache private calendar responses.
const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
  withCredentials: true,
  headers: { 'Cache-Control': 'no-store' }
});

export function buildCalendarQuery(fromDay: string, throughDay: string, spaceId?: string): CalendarQuery {
  function day(value: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Choose valid UTC dates.');
    const epoch = Date.parse(value + 'T00:00:00.000Z');
    if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== value) {
      throw new Error('Choose valid UTC dates.');
    }
    return epoch;
  }
  const startMs = day(fromDay);
  const endMs = day(throughDay) + 86_400_000;
  if (endMs <= startMs) throw new Error('The end date must be on or after the start date.');
  return CalendarQuerySchema.parse({
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    ...(spaceId ? { spaceId } : {})
  });
}

export function calendarRequestError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 401) return 'Sign in to view the staff calendar.';
    if (error.response?.status === 403) return 'Your account does not have staff calendar access.';
    if (!error.response) return 'Cannot reach the API. Check your connection and try again.';
    return 'Unable to load the calendar. Please try again.';
  }
  return error instanceof Error ? error.message : 'Unable to load the calendar.';
}

export async function loadCalendar(query: CalendarQuery): Promise<CalendarResponse> {
  const response = await api.get('/operations/calendar', { params: CalendarQuerySchema.parse(query) });
  return CalendarResponseSchema.parse(response.data);
}

export async function loadActiveSpaces(): Promise<Space[]> {
  const response = await api.get('/spaces');
  return SpaceListResponseSchema.parse(response.data).spaces;
}
`],
  ['apps/web/src/modules/calendar/calendar.slice.ts', String.raw`import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { CalendarEvent, CalendarQuery, Space } from '@eventhall/shared-types';
import { calendarRequestError, loadActiveSpaces, loadCalendar } from './calendar.api';

export interface StaffCalendarState {
  events: CalendarEvent[];
  spaces: Space[];
  turnaroundMinutes: number | null;
  loading: boolean;
  spacesLoading: boolean;
  error: string | null;
  spaceError: string | null;
  lastQuery: CalendarQuery | null;
}

export const initialCalendarState: StaffCalendarState = {
  events: [], spaces: [], turnaroundMinutes: null,
  loading: false, spacesLoading: false, error: null, spaceError: null, lastQuery: null
};

export const fetchStaffCalendar = createAsyncThunk(
  'staffCalendar/fetch',
  async (query: CalendarQuery, { rejectWithValue }) => {
    try { return await loadCalendar(query); }
    catch (error) { return rejectWithValue(calendarRequestError(error)); }
  }
);

export const fetchCalendarSpaces = createAsyncThunk(
  'staffCalendar/spaces',
  async (_, { rejectWithValue }) => {
    try { return await loadActiveSpaces(); }
    catch (error) { return rejectWithValue(calendarRequestError(error)); }
  }
);

const slice = createSlice({
  name: 'staffCalendar',
  initialState: initialCalendarState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchStaffCalendar.pending, (state, action) => {
        state.loading = true;
        state.error = null;
        state.lastQuery = action.meta.arg;
      })
      .addCase(fetchStaffCalendar.fulfilled, (state, action) => {
        state.loading = false;
        state.events = action.payload.events;
        state.turnaroundMinutes = action.payload.turnaroundMinutes;
      })
      .addCase(fetchStaffCalendar.rejected, (state, action) => {
        state.loading = false;
        // Keep the previous successful view, but label it stale in the UI.
        state.error = typeof action.payload === 'string' ? action.payload : 'Unable to load the calendar.';
      })
      .addCase(fetchCalendarSpaces.pending, (state) => { state.spacesLoading = true; state.spaceError = null; })
      .addCase(fetchCalendarSpaces.fulfilled, (state, action) => {
        state.spacesLoading = false;
        state.spaces = action.payload;
      })
      .addCase(fetchCalendarSpaces.rejected, (state) => {
        state.spacesLoading = false;
        state.spaceError = 'Space filters are unavailable. You can still load all spaces.';
      });
  }
});

export const staffCalendarReducer = slice.reducer;
`],
  ['apps/web/src/modules/calendar/StaffCalendarView.tsx', String.raw`'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { CalendarEvent } from '@eventhall/shared-types';
import type { AppDispatch, RootState } from '@/lib/store';
import { buildCalendarQuery } from './calendar.api';
import { fetchCalendarSpaces, fetchStaffCalendar } from './calendar.slice';
import styles from './StaffCalendarView.module.css';

const STATUS_LABELS: Record<CalendarEvent['status'], string> = {
  HELD: 'Held', AWAITING_PAYMENT: 'Awaiting payment', CONFIRMED: 'Confirmed',
  CANCELED: 'Canceled', COMPLETED: 'Completed', EXPIRED: 'Expired'
};

function todayUtc(): string { return new Date().toISOString().slice(0, 10); }

function displayZone(): string {
  const configured = process.env.NEXT_PUBLIC_VENUE_TIME_ZONE?.trim();
  if (!configured) return 'UTC';
  try { new Intl.DateTimeFormat('en', { timeZone: configured }); return configured; }
  catch { return 'UTC'; }
}

export function StaffCalendarView() {
  const dispatch = useDispatch<AppDispatch>();
  const calendar = useSelector((state: RootState) => state.staffCalendar);
  const [fromDay, setFromDay] = useState(todayUtc);
  const [throughDay, setThroughDay] = useState(todayUtc);
  const [spaceId, setSpaceId] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const zone = useMemo(displayZone, []);
  const formatted = useMemo(() => new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: zone
  }), [zone]);
  const sortedEvents = useMemo(() => [...calendar.events].sort((a, b) =>
    new Date(a.start).getTime() - new Date(b.start).getTime()), [calendar.events]);

  function refresh(start: string, end: string, space: string): void {
    try {
      const query = buildCalendarQuery(start, end, space || undefined);
      setInputError(null);
      void dispatch(fetchStaffCalendar(query));
    } catch (error) {
      setInputError(error instanceof Error ? error.message : 'Choose valid dates.');
    }
  }

  useEffect(() => {
    void dispatch(fetchCalendarSpaces());
    refresh(fromDay, throughDay, '');
    // Initial load only; filters require an explicit Apply action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    refresh(fromDay, throughDay, spaceId);
  }

  return <main className={styles.page}>
    <div className={styles.eyebrow}>EVENTHALL / OPERATIONS</div>
    <header className={styles.header}>
      <div>
        <h1>Staff calendar</h1>
        <p>Review room allocations and setup windows. Only the API determines availability.</p>
      </div>
      <span className={styles.zone}>Displayed in {zone}</span>
    </header>
    <form className={styles.filters} onSubmit={submit} aria-label="Calendar filters">
      <div className={styles.field}>
        <label htmlFor="calendar-from">From (UTC date)</label>
        <input id="calendar-from" type="date" required value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
      </div>
      <div className={styles.field}>
        <label htmlFor="calendar-through">Through (UTC date)</label>
        <input id="calendar-through" type="date" required min={fromDay} value={throughDay} onChange={(event) => setThroughDay(event.target.value)} />
      </div>
      <div className={styles.field}>
        <label htmlFor="calendar-space">Space</label>
        <select id="calendar-space" value={spaceId} onChange={(event) => setSpaceId(event.target.value)}>
          <option value="">All spaces</option>
          {calendar.spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
        </select>
      </div>
      <button type="submit" disabled={calendar.loading}>{calendar.loading ? 'Loading…' : 'Apply filters'}</button>
    </form>
    {inputError && <p className={styles.error} role="alert">{inputError}</p>}
    {calendar.spaceError && <p className={styles.notice} role="status">{calendar.spaceError}</p>}
    {calendar.error && <div className={styles.error} role="alert">
      <strong>{calendar.error}</strong>
      {calendar.events.length > 0 && <p>Previously loaded events are shown below; they may be out of date.</p>}
      <button type="button" onClick={() => refresh(fromDay, throughDay, spaceId)}>Retry</button>
    </div>}
    <section className={styles.summary} aria-live="polite" aria-label="Calendar summary">
      <div><span className={styles.number}>{sortedEvents.length}</span><span>Events in range</span></div>
      <div><span className={styles.number}>{sortedEvents.filter((event) => event.status === 'CONFIRMED').length}</span><span>Confirmed</span></div>
      <div><span className={styles.number}>{calendar.turnaroundMinutes === null ? '—' : calendar.turnaroundMinutes}</span><span>Buffer minutes reported by API</span></div>
    </section>
    <section aria-label="Scheduled events">
      <div className={styles.sectionHead}><h2>Allocations</h2><span>{calendar.loading ? 'Refreshing…' : 'Read-only view'}</span></div>
      {calendar.loading && calendar.lastQuery && <p role="status">Loading calendar…</p>}
      {!calendar.loading && !calendar.error && sortedEvents.length === 0 &&
        <p className={styles.empty}>No allocations were returned for this range. This is not a booking availability guarantee.</p>}
      <div className={styles.list}>
        {sortedEvents.map((event) => <article className={styles.event} key={event.id}>
          <div className={styles.eventTop}>
            <div><span className={styles.space}>{event.spaceName}</span><h3>{event.referenceNumber}</h3></div>
            <span className={styles.badge} data-status={event.status}>{STATUS_LABELS[event.status]}</span>
          </div>
          <dl className={styles.details}>
            <div><dt>Event window</dt><dd>{formatted.format(new Date(event.start))} – {formatted.format(new Date(event.end))}</dd></div>
            <div><dt>Setup / turnover window</dt><dd>{formatted.format(new Date(event.bufferStart))} – {formatted.format(new Date(event.bufferEnd))}</dd></div>
            <div><dt>Customer</dt><dd>{event.customerName} · {event.customerEmail}</dd></div>
            <div><dt>Guests</dt><dd>{event.guestCount}</dd></div>
          </dl>
        </article>)}
      </div>
    </section>
  </main>;
}
`],
  ['apps/web/src/modules/calendar/StaffCalendarView.module.css', String.raw`.page{max-width:1100px;margin:0 auto;padding:3rem 1.5rem 5rem;color:#152b39;font-family:inherit}
.eyebrow{font-size:.72rem;font-weight:800;letter-spacing:.18em;color:#157c7b;margin-bottom:1rem}
.header{display:flex;align-items:flex-end;justify-content:space-between;gap:1.5rem;margin-bottom:2rem;flex-wrap:wrap}
.header h1{font-size:clamp(2rem,4vw,3.25rem);letter-spacing:-.04em;margin:0 0 .5rem}
.header p{margin:0;color:#526575;max-width:45rem;line-height:1.55}
.zone{padding:.55rem .85rem;border:1px solid #c9e4e0;border-radius:999px;color:#116867;background:#effaf8;font-size:.85rem}
.filters{display:flex;align-items:end;flex-wrap:wrap;gap:1rem;background:#f4f8f9;padding:1.25rem;border:1px solid #dfebef;border-radius:1.1rem;margin-bottom:1.25rem}
.field{display:flex;flex:1 1 180px;flex-direction:column;gap:.4rem;min-width:0}
.field label{font-size:.84rem;font-weight:700}
.field input,.field select{width:100%;min-height:2.75rem;padding:.55rem .7rem;background:white;color:#152b39;border:1px solid #b7cbd2;border-radius:.6rem;font:inherit}
.field input:focus-visible,.field select:focus-visible,.filters button:focus-visible,.error button:focus-visible{outline:3px solid #178f88;outline-offset:2px}
.filters button,.error button{min-height:2.75rem;padding:.65rem 1rem;border:0;border-radius:.6rem;background:#146e70;color:#fff;font:inherit;font-weight:700;cursor:pointer;transition:background .15s ease,transform .15s ease}
.filters button:hover,.error button:hover{background:#0e5556;transform:translateY(-1px)}
.filters button:disabled{opacity:.6;cursor:wait;transform:none}
.error{border:1px solid #e6bcb7;background:#fff3f1;color:#74332d;padding:1rem 1.2rem;border-radius:.75rem;margin:1rem 0}
.error p{margin:.35rem 0}.error button{margin-top:.55rem}.notice{padding:.8rem;color:#526575}
.summary{display:flex;flex-wrap:wrap;gap:1rem;margin:1.5rem 0 2.25rem}
.summary>div{display:flex;flex:1 1 190px;flex-direction:column;gap:.3rem;border:1px solid #e0eaed;border-radius:1rem;background:white;padding:1.25rem;box-shadow:0 9px 24px rgba(15,57,69,.05);color:#526575;font-size:.86rem}
.number{font-size:1.8rem;color:#102f3a;font-weight:800;line-height:1.1}
.sectionHead{display:flex;align-items:center;justify-content:space-between;gap:1rem;color:#526575}.sectionHead h2{color:#152b39;font-size:1.35rem}
.list{display:flex;flex-direction:column;gap:.85rem}.event{border:1px solid #dfe9eb;background:#fff;border-radius:1rem;padding:1.25rem;box-shadow:0 8px 22px rgba(15,57,69,.04)}
.eventTop{display:flex;justify-content:space-between;align-items:start;gap:1rem;flex-wrap:wrap}.event h3{margin:.3rem 0 0;font-size:1.18rem;overflow-wrap:anywhere}.space{font-size:.78rem;text-transform:uppercase;letter-spacing:.1em;font-weight:800;color:#167673}
.badge{border-radius:999px;background:#e5f5f2;color:#13645f;padding:.36rem .7rem;font-size:.75rem;font-weight:700}.badge[data-status="HELD"],.badge[data-status="AWAITING_PAYMENT"]{background:#fff3df;color:#8a5908}.badge[data-status="EXPIRED"],.badge[data-status="CANCELED"]{background:#fbe9e7;color:#95392d}
.details{display:flex;flex-wrap:wrap;gap:1rem 2rem;margin:1rem 0 0}.details>div{flex:1 1 210px;min-width:0}.details dt{font-size:.77rem;color:#617482;margin-bottom:.3rem}.details dd{margin:0;overflow-wrap:anywhere;line-height:1.45}.empty{padding:2rem;border:1px dashed #b7cbd2;border-radius:1rem;color:#526575}
@media(max-width:768px){.page{padding:1.5rem 1rem 3rem}.filters{flex-direction:column;align-items:stretch}.field{width:100%;flex:auto}.summary{flex-direction:column}.event{padding:1rem}.details{flex-direction:column;gap:.8rem}.header{align-items:start}}
@media(prefers-reduced-motion:reduce){.filters button,.error button{transition:none}}
`],
  ['apps/web/src/app/operations/calendar/page.tsx', String.raw`import type { Metadata } from 'next';
import { StaffCalendarView } from '@/modules/calendar/StaffCalendarView';

export const metadata: Metadata = { title: 'Staff calendar | EventHall' };

export default function OperationsCalendarPage() {
  return <StaffCalendarView />;
}
`],
  ['apps/web/test/calendar-module.test.ts', String.raw`import assert from 'node:assert/strict';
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
`]
]);

function safeTarget(rel) {
  if (!rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel)) throw new Error('Absolute or empty target: ' + rel);
  const parts = rel.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Unsafe path: ' + rel);
  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Path escapes root: ' + rel);
  let parent = path.dirname(target);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const realParent = fs.realpathSync(parent);
  const parentRel = path.relative(root, realParent);
  if (parentRel === '..' || parentRel.startsWith('..' + path.sep) || path.isAbsolute(parentRel)) throw new Error('Symlink escapes root: ' + rel);
  return target;
}

function patchStore(current) {
  if (current.includes('staffCalendarReducer')) throw new Error('Calendar already registered; refusing to apply twice.');
  if (!current.includes('export function makeStore()')) throw new Error('Unexpected store structure. No files written.');
  const anchor = /reducer:\s*\{/;
  if (!anchor.test(current)) throw new Error('Store reducer anchor not found. No files written.');
  const nl = current.includes('\r\n') ? '\r\n' : '\n';
  const next = "import { staffCalendarReducer } from '@/modules/calendar/calendar.slice';" + nl + current;
  return next.replace(anchor, 'reducer: {' + nl + '    staffCalendar: staffCalendarReducer,');
}

function main() {
  const rootPkg = safeTarget('package.json');
  const storePath = safeTarget('apps/web/src/lib/store/index.ts');
  if (!fs.existsSync(rootPkg) || !fs.existsSync(storePath)) throw new Error('Run from the EventHall root; required workspace/store files are missing.');
  const targets = [...files].map(([rel, content]) => [rel, safeTarget(rel), content]);
  const conflicts = targets.filter(([, target]) => fs.existsSync(target));
  for (const [rel, target] of targets) {
    if (fs.existsSync(target) && (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink())) throw new Error('Unsafe existing target: ' + rel);
  }
  if (!fs.lstatSync(storePath).isFile() || fs.lstatSync(storePath).isSymbolicLink()) throw new Error('Store must be a regular file.');
  const patched = patchStore(fs.readFileSync(storePath, 'utf8'));
  console.log('Batch 23 targets (all new except store):');
  for (const [rel] of targets) console.log('  create ' + rel);
  console.log('  modify apps/web/src/lib/store/index.ts');
  if (conflicts.length) throw new Error('New file target already exists: ' + conflicts.map(([rel]) => rel).join(', ') + '. Nothing written.');
  if (!force) throw new Error('Store modification requires --force (timestamped backup). Nothing written.');
  if (dryRun) { console.log('[DRY RUN] No files written.'); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backup = storePath + '.bak-' + stamp;
  for (let n = 1; fs.existsSync(backup); n += 1) backup = storePath + '.bak-' + stamp + '-' + n;
  fs.copyFileSync(storePath, backup, fs.constants.COPYFILE_EXCL);
  console.log('Backup: ' + path.relative(root, backup));
  try {
    for (const [rel, target, content] of targets) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { flag: 'wx', encoding: 'utf8' });
      console.log('Created: ' + rel);
    }
    fs.writeFileSync(storePath, patched, { encoding: 'utf8' });
    console.log('Updated: apps/web/src/lib/store/index.ts');
  } catch (error) {
    console.error('Write failed; the store backup remains. Inspect any newly created files before retrying.');
    throw error;
  }
}
try { main(); } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }