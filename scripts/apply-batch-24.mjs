#!/usr/bin/env node
// Save as scripts/apply-batch-24.mjs; run from the EventHall project root.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
if (args.some((arg) => !['--dry-run', '--force'].includes(arg))) {
  console.error('Supported flags: --dry-run, --force');
  process.exit(2);
}

const root = fs.realpathSync(process.cwd());
const newFiles = new Map([
  ['apps/web/src/modules/portal-quotes/portal-quotes.api.ts', String.raw`import axios from 'axios';
import { z } from 'zod';
import { QuoteResponseSchema, type QuoteResponse } from '@eventhall/shared-types';

const QuoteIdSchema = z.string().uuid();
const api = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
  withCredentials: true,
  headers: { 'Cache-Control': 'no-store' }
});

export async function fetchCustomerQuote(quoteId: string): Promise<QuoteResponse> {
  const id = QuoteIdSchema.parse(quoteId);
  const response = await api.get('/portal/me/quotes/' + encodeURIComponent(id));
  return QuoteResponseSchema.parse(response.data?.quote);
}

export function quoteRequestError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    switch (error.response?.status) {
      case 401: return 'Sign in to review this quote.';
      case 403: return 'This quote is not available to your account.';
      case 404: return 'This quote could not be found.';
      default: return error.response
        ? 'Quote could not be loaded. Try again.'
        : 'Cannot reach the API. Check your connection and try again.';
    }
  }
  if (error instanceof z.ZodError) return 'The quote response was invalid. Contact venue staff.';
  return 'Quote could not be loaded. Try again.';
}
`],
  ['apps/web/src/modules/portal-quotes/portal-quotes.slice.ts', String.raw`import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { QuoteResponse } from '@eventhall/shared-types';
import { fetchCustomerQuote, quoteRequestError } from './portal-quotes.api';

export interface PortalQuoteState {
  quote: QuoteResponse | null;
  requestedId: string | null;
  requestId: string | null;
  loading: boolean;
  error: string | null;
}

export const initialPortalQuoteState: PortalQuoteState = {
  quote: null,
  requestedId: null,
  requestId: null,
  loading: false,
  error: null
};

export const loadPortalQuote = createAsyncThunk<QuoteResponse, string, { rejectValue: string }>(
  'portalQuote/load',
  async (quoteId, { rejectWithValue }) => {
    try { return await fetchCustomerQuote(quoteId); }
    catch (error) { return rejectWithValue(quoteRequestError(error)); }
  }
);

const slice = createSlice({
  name: 'portalQuote',
  initialState: initialPortalQuoteState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(loadPortalQuote.pending, (state, action) => {
        state.quote = null;
        state.loading = true;
        state.error = null;
        state.requestedId = action.meta.arg;
        state.requestId = action.meta.requestId;
      })
      .addCase(loadPortalQuote.fulfilled, (state, action) => {
        if (state.requestId !== action.meta.requestId || state.requestedId !== action.meta.arg) return;
        state.loading = false;
        state.requestId = null;
        state.quote = action.payload;
      })
      .addCase(loadPortalQuote.rejected, (state, action) => {
        if (state.requestId !== action.meta.requestId || state.requestedId !== action.meta.arg) return;
        state.loading = false;
        state.requestId = null;
        state.error = action.payload || 'Quote could not be loaded. Try again.';
      });
  }
});

export const portalQuoteReducer = slice.reducer;
`],
  ['apps/web/src/modules/portal-quotes/quote-view.ts', String.raw`import type { QuoteResponse } from '@eventhall/shared-types';

export function describeQuoteState(quote: QuoteResponse, now: number = Date.now()): string {
  if (quote.status === 'SENT') {
    if (quote.expiresAt === null) return 'Expiry has not been set. Contact venue staff before making a decision.';
    if (Date.parse(quote.expiresAt) <= now) return 'This quote has expired. Ask staff for a new quote.';
    return 'This quote is awaiting your decision. Viewing it does not reserve the date.';
  }
  if (quote.status === 'ACCEPTED') return 'Terms accepted. Your reservation is not confirmed by this status alone.';
  if (quote.status === 'SUPERSEDED') return 'A newer version replaces this quote. Ask staff for the current version.';
  if (quote.status === 'EXPIRED') return 'This quote has expired. Ask staff for a new quote.';
  return 'Draft quote. Staff has not sent this version for acceptance.';
}

export function formatMinorAmount(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits;
  return format.format(minor / Math.pow(10, digits));
}

export function formatUtc(value: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC'
  }).format(new Date(value)) + ' UTC';
}
`],
  ['apps/web/src/modules/portal-quotes/QuoteReview.tsx', String.raw`'use client';

import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/lib/store';
import { loadPortalQuote } from './portal-quotes.slice';
import { describeQuoteState, formatMinorAmount, formatUtc } from './quote-view';
import styles from './QuoteReview.module.css';

export function QuoteReview({ quoteId }: { quoteId: string }) {
  const dispatch = useDispatch<AppDispatch>();
  const state = useSelector((root: RootState) => root.portalQuote);
  useEffect(() => { void dispatch(loadPortalQuote(quoteId)); }, [dispatch, quoteId]);
  const quote = state.requestedId === quoteId ? state.quote : null;
  const loading = state.requestedId !== quoteId || state.loading;
  const error = state.requestedId === quoteId ? state.error : null;

  return <main className={styles.page}>
    <div className={styles.eyebrow}>EVENTHALL / CUSTOMER PORTAL</div>
    <header className={styles.header}>
      <h1>Review your quote</h1>
      <p>Check the quoted services and terms. A quote is not a confirmed reservation.</p>
    </header>
    {loading && <div className={styles.card} role="status" aria-live="polite">Loading your quote…</div>}
    {!loading && error && <div className={styles.error} role="alert">
      <p>{error}</p>
      <button type="button" onClick={() => { void dispatch(loadPortalQuote(quoteId)); }}>Try again</button>
    </div>}
    {!loading && !error && quote && <>
      <section className={styles.card} aria-label="Quote status">
        <div className={styles.top}>
          <div><span className={styles.label}>VERSION</span><h2>Quote {quote.version}</h2></div>
          <span className={styles.badge}>{quote.status.replaceAll('_', ' ')}</span>
        </div>
        <p className={styles.notice} role="status">{describeQuoteState(quote)}</p>
        <div className={styles.dates}>
          <div><span className={styles.label}>ISSUED</span><strong>{formatUtc(quote.createdAt)}</strong></div>
          <div><span className={styles.label}>EXPIRES</span><strong>{quote.expiresAt ? formatUtc(quote.expiresAt) : 'Not set'}</strong></div>
        </div>
      </section>
      <section className={styles.card} aria-labelledby="line-items-title">
        <h2 id="line-items-title">Quoted items</h2>
        <ul className={styles.items}>
          {quote.lines.map((line) => <li key={line.code} className={styles.item}>
            <div><strong>{line.description}</strong><span>{line.quantity} × {formatMinorAmount(line.unitPriceMinor, quote.currency)}</span></div>
            <strong>{formatMinorAmount(line.amountMinor, quote.currency)}</strong>
          </li>)}
        </ul>
        <dl className={styles.totals}>
          <div><dt>Quoted subtotal</dt><dd>{formatMinorAmount(quote.subtotalMinor, quote.currency)}</dd></div>
          <div><dt>Deposit required as quoted</dt><dd>{formatMinorAmount(quote.depositRequiredMinor, quote.currency)}</dd></div>
        </dl>
        <p className={styles.small}>Amounts are read from the server. This screen does not initiate payment.</p>
      </section>
      <section className={styles.card} aria-labelledby="terms-title">
        <h2 id="terms-title">Terms for this quote version</h2>
        <div className={styles.terms}>{quote.termsContent}</div>
      </section>
    </>}
  </main>;
}
`],
  ['apps/web/src/modules/portal-quotes/QuoteReview.module.css', String.raw`.page{max-width:900px;margin:0 auto;padding:3rem 1.5rem 5rem;color:#172e39;font-family:inherit}
.eyebrow{font-size:.72rem;letter-spacing:.17em;font-weight:800;color:#167b79;margin-bottom:1rem}
.header{margin-bottom:2rem}.header h1{font-size:clamp(2rem,4vw,3.1rem);letter-spacing:-.04em;margin:0 0 .5rem}.header p{color:#546674;line-height:1.55;margin:0}
.card{background:#fff;border:1px solid #dfebed;border-radius:1rem;padding:1.5rem;margin:1rem 0;box-shadow:0 9px 26px rgba(16,56,69,.06)}
.top,.dates,.item,.totals>div{display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap}.top h2{font-size:1.6rem;margin:.3rem 0}.label{display:block;font-size:.72rem;font-weight:800;letter-spacing:.12em;color:#607681}.badge{padding:.4rem .8rem;border-radius:999px;background:#e8f6f3;color:#146a67;font-size:.75rem;font-weight:800}
.notice{background:#f0f8f8;border-left:3px solid #18837c;border-radius:.25rem;padding:.8rem 1rem;line-height:1.5}.dates{border-top:1px solid #e6eeee;padding-top:1rem}.dates>div{display:grid;gap:.3rem}
.items{list-style:none;margin:0;padding:0}.item{padding:1rem 0;border-bottom:1px solid #e6eeee}.item div{display:grid;gap:.3rem}.item span,.small{font-size:.88rem;color:#607681}.totals{margin:1.2rem 0 0}.totals>div{padding:.45rem 0}.totals dt{font-weight:600}.totals dd{font-weight:800;margin:0}.terms{line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.error{padding:1rem 1.25rem;border-radius:.8rem;border:1px solid #e5beb8;background:#fff3f1;color:#723d35}.error button{border:0;border-radius:.5rem;padding:.65rem 1rem;background:#155f62;color:#fff;font:inherit;cursor:pointer;transition:background .16s}.error button:hover{background:#0d4649}.error button:focus-visible{outline:3px solid #13837d;outline-offset:3px}
@media(max-width:768px){.page{max-width:100%;padding:1.5rem 1rem 3rem}.card{padding:1rem}.top,.dates,.item,.totals>div{flex-direction:column;gap:.5rem}.item{gap:.8rem}}
@media(prefers-reduced-motion:reduce){.error button{transition:none}}
`],
  ['apps/web/src/app/portal/quotes/[id]/page.tsx', String.raw`import type { Metadata } from 'next';
import { QuoteReview } from '@/modules/portal-quotes/QuoteReview';

export const metadata: Metadata = { title: 'Review quote | EventHall', robots: { index: false, follow: false } };

export default function PortalQuotePage({ params }: { params: { id: string } }) {
  return <QuoteReview quoteId={params.id} />;
}
`],
  ['apps/web/test/portal-quote-review.test.ts', String.raw`import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuoteResponse } from '@eventhall/shared-types';
import { loadPortalQuote, portalQuoteReducer, initialPortalQuoteState } from '../src/modules/portal-quotes/portal-quotes.slice';
import { describeQuoteState, formatMinorAmount } from '../src/modules/portal-quotes/quote-view';
import { quoteRequestError } from '../src/modules/portal-quotes/portal-quotes.api';

const id = '11111111-1111-4111-8111-111111111111';
const quote: QuoteResponse = {
  id, reservationId: '22222222-2222-4222-8222-222222222222', version: 2,
  status: 'SENT', currency: 'USD', lines: [{ code: 'HALL', description: 'Hall', quantity: 1, unitPriceMinor: 20000, amountMinor: 20000 }],
  subtotalMinor: 20000, depositRequiredMinor: 5000, termsContent: 'Example terms for tests only.',
  expiresAt: '2030-06-01T12:00:00.000Z', acceptedAt: null, createdAt: '2030-05-01T12:00:00.000Z'
};

test('quote status never claims acceptance or payment confirms booking', () => {
  assert.match(describeQuoteState(quote, Date.parse('2030-05-02T00:00:00Z')), /not a confirmed reservation|does not reserve/i);
  assert.match(describeQuoteState({ ...quote, status: 'ACCEPTED' }), /not confirmed/i);
  assert.match(describeQuoteState(quote, Date.parse('2030-06-02T00:00:00Z')), /expired/i);
  assert.match(describeQuoteState({ ...quote, status: 'SUPERSEDED' }), /newer version/i);
});

test('money formatting respects minor-unit conventions', () => {
  assert.match(formatMinorAmount(1234, 'USD'), /12.34/);
  assert.match(formatMinorAmount(1234, 'JPY'), /1,234/);
});

test('loading a different quote clears private prior quote data and ignores stale replies', () => {
  const otherId = '33333333-3333-4333-8333-333333333333';
  const pendingA = portalQuoteReducer(initialPortalQuoteState, loadPortalQuote.pending('request-a', id));
  const loadedA = portalQuoteReducer(pendingA, loadPortalQuote.fulfilled(quote, 'request-a', id));
  assert.equal(loadedA.quote?.id, id);
  const pendingB = portalQuoteReducer(loadedA, loadPortalQuote.pending('request-b', otherId));
  assert.equal(pendingB.quote, null);
  assert.equal(pendingB.loading, true);
  const staleA = portalQuoteReducer(pendingB, loadPortalQuote.fulfilled(quote, 'request-a', id));
  assert.equal(staleA.quote, null);
  assert.equal(staleA.requestedId, otherId);
});

test('API failures expose no private response body and allow retry', () => {
  assert.equal(quoteRequestError(new Error('secret from network')), 'Quote could not be loaded. Try again.');
  const pending = portalQuoteReducer(initialPortalQuoteState, loadPortalQuote.pending('request-c', id));
  const rejected = portalQuoteReducer(pending, loadPortalQuote.rejected(null, 'request-c', id, 'Cannot reach the API.'));
  assert.equal(rejected.loading, false);
  assert.equal(rejected.quote, null);
  assert.equal(rejected.error, 'Cannot reach the API.');
});
`]
]);

const storeRel = 'apps/web/src/lib/store/index.ts';
const pkgRel = 'apps/web/package.json';

function safeTarget(relative) {
  if (!relative || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw new Error('Invalid absolute or empty path: ' + relative);
  const parts = relative.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Unsafe path: ' + relative);
  const target = path.resolve(root, ...parts);
  const rel = path.relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Path escapes project root: ' + relative);
  let ancestor = path.dirname(target);
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const resolved = fs.realpathSync(ancestor);
  const ancestorRel = path.relative(root, resolved);
  if (ancestorRel === '..' || ancestorRel.startsWith('..' + path.sep) || path.isAbsolute(ancestorRel)) throw new Error('Parent symlink escapes root: ' + relative);
  return target;
}
function requireRegularFile(relative) {
  const target = safeTarget(relative);
  if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink()) throw new Error('Required regular file missing: ' + relative);
  return target;
}
function patchStore(source) {
  if (source.includes('portalQuoteReducer') || source.includes('portalQuote:')) throw new Error('Portal quote reducer already registered. Refusing to duplicate.');
  const anchor = /reducer:\s*\{/;
  if (!anchor.test(source) || !source.includes('export function makeStore()')) throw new Error('Store structure changed; no files written.');
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  return "import { portalQuoteReducer } from '@/modules/portal-quotes/portal-quotes.slice';" + nl + source.replace(anchor, 'reducer: {' + nl + '    portalQuote: portalQuoteReducer,');
}
function patchPackage(source) {
  const pkg = JSON.parse(source);
  if (typeof pkg.scripts?.test !== 'string') throw new Error('Web package test script missing.');
  if (pkg.scripts.test.includes('test/portal-quote-review.test.ts')) throw new Error('Portal quote test already registered.');
  pkg.scripts.test += ' test/portal-quote-review.test.ts';
  return JSON.stringify(pkg, null, 2) + '\n';
}
function backup(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = target + '.bak-' + stamp;
  for (let n = 1; fs.existsSync(candidate); n += 1) candidate = target + '.bak-' + stamp + '-' + n;
  fs.copyFileSync(target, candidate, fs.constants.COPYFILE_EXCL);
  console.log('Backup: ' + path.relative(root, candidate));
}

try {
  requireRegularFile('package.json');
  requireRegularFile('packages/shared-types/src/quote-lifecycle.ts');
  const store = requireRegularFile(storeRel);
  const pkg = requireRegularFile(pkgRel);
  const targets = [...newFiles].map(([rel, content]) => [rel, safeTarget(rel), content]);
  const existing = targets.filter(([, target]) => fs.existsSync(target));
  if (existing.length) throw new Error('New file(s) already exist; no changes made: ' + existing.map(([rel]) => rel).join(', '));
  const updatedStore = patchStore(fs.readFileSync(store, 'utf8'));
  const updatedPkg = patchPackage(fs.readFileSync(pkg, 'utf8'));
  console.log('Batch 24 targets:');
  for (const [rel] of targets) console.log('  create ' + rel);
  console.log('  modify ' + storeRel);
  console.log('  modify ' + pkgRel);
  if (!force) throw new Error('Existing store/package modifications require --force and backups; no changes made.');
  if (dryRun) { console.log('[DRY RUN] No files written.'); process.exit(0); }
  backup(store);
  backup(pkg);
  for (const [rel, target, content] of targets) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
    console.log('Created: ' + rel);
  }
  fs.writeFileSync(store, updatedStore, 'utf8');
  fs.writeFileSync(pkg, updatedPkg, 'utf8');
  console.log('Batch 24 applied. Quote review only; no acceptance or checkout mutation added.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}