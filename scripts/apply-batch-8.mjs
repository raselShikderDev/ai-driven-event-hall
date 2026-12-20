#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const allowedArgs = new Set(['--dry-run', '--force']);
const args = process.argv.slice(2);
const unknownArgs = args.filter((arg) => !allowedArgs.has(arg));
if (unknownArgs.length) {
  console.error(`Unknown argument(s): ${unknownArgs.join(', ')}`);
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const root = fs.realpathSync(process.cwd());

const files = new Map([
  ['apps/web/package.json', String.raw`{
  "name": "@eventhall/web",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "npm run build --workspace=@eventhall/shared-types && next dev",
    "build": "npm run build --workspace=@eventhall/shared-types && next build",
    "start": "next start",
    "typecheck": "npm run build --workspace=@eventhall/shared-types && tsc --noEmit -p tsconfig.json",
    "test": "npm run build --workspace=@eventhall/shared-types && tsx --test src/features/spaces/spaces.slice.test.ts"
  },
  "dependencies": {
    "@eventhall/shared-types": "*",
    "@reduxjs/toolkit": "^2.6.1",
    "axios": "^1.8.4",
    "next": "^14.2.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-redux": "^9.2.0"
  },
  "devDependencies": {
    "@types/node": "^22.13.10",
    "@types/react": "^18.3.18",
    "@types/react-dom": "^18.3.5",
    "tsx": "^4.19.3",
    "typescript": "^5.8.0"
  }
}
`],
  ['apps/web/tsconfig.json', String.raw`{
  "extends": "../../tsconfig.json",
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": false,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "baseUrl": ".",
    "paths": { "@/*": ["src/*"] }
  },
  "include": ["next-env.d.ts", ".next/types/**/*.ts", ".next/dev/types/**/*.ts", "src/**/*.ts", "src/**/*.tsx"],
  "exclude": ["node_modules"]
}
`],
  ['apps/web/next.config.mjs', String.raw`const apiOrigin = process.env.EVENTHALL_API_ORIGIN || 'http://127.0.0.1:4000';

/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: apiOrigin + '/api/v1/:path*',
      }
    ];
  }
};

export default nextConfig;
`],
  ['apps/web/.env.example', String.raw`# Copy to apps/web/.env.local if you need to change the local API origin.
# This value is read by the Next.js server rewrite and is not exposed to browsers.
EVENTHALL_API_ORIGIN=http://127.0.0.1:4000
`],
  ['apps/web/src/app/layout.tsx', String.raw`import type { Metadata } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'EventHall | Find your event space',
  description: 'Browse event spaces and check venue details.'
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
`],
  ['apps/web/src/app/providers.tsx', String.raw`'use client';

import { useRef } from 'react';
import { Provider } from 'react-redux';
import { makeStore, type AppStore } from '@/lib/store';

export function Providers({ children }: Readonly<{ children: React.ReactNode }>) {
  const storeRef = useRef<AppStore | null>(null);
  if (storeRef.current === null) storeRef.current = makeStore();

  return <Provider store={storeRef.current}>{children}</Provider>;
}
`],
  ['apps/web/src/app/page.tsx', String.raw`import { SpacesCatalog } from '@/features/spaces/SpacesCatalog';

export default function HomePage() {
  return (
    <main className="page-shell">
      <header className="site-header">
        <a className="brand" href="/" aria-label="EventHall home">
          <span className="brand-mark" aria-hidden="true">E</span>
          <span>EventHall</span>
        </a>
        <span className="header-note">Spaces for meaningful gatherings</span>
      </header>
      <section className="hero" aria-labelledby="page-title">
        <p className="eyebrow">Find your place</p>
        <h1 id="page-title">A room for the moments that matter.</h1>
        <p className="hero-copy">Explore our event spaces. Availability and booking decisions are checked by the EventHall API.</p>
      </section>
      <SpacesCatalog />
      <footer className="site-footer">EventHall · Venue details are subject to confirmation.</footer>
    </main>
  );
}
`],
  ['apps/web/src/app/globals.css', String.raw`* { box-sizing: border-box; }
:root { color-scheme: light; --ink: #17232d; --muted: #62717d; --line: #dce5e8; --accent: #087e83; --accent-soft: #e4f4f2; --surface: #ffffff; --canvas: #f4f7f6; }
html, body { min-height: 100%; margin: 0; }
body { background: var(--canvas); color: var(--ink); font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
a { color: inherit; }
button { font: inherit; }
.page-shell { width: min(1120px, 100%); margin: 0 auto; padding: 24px 32px 36px; }
.site-header { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 4px 0 26px; border-bottom: 1px solid var(--line); }
.brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; font-size: 18px; font-weight: 750; letter-spacing: -.03em; }
.brand-mark { display: grid; width: 34px; height: 34px; place-items: center; border-radius: 12px; background: var(--accent); color: white; font-family: Georgia, serif; font-size: 20px; }
.header-note, .site-footer { color: var(--muted); font-size: 13px; }
.hero { max-width: 760px; padding: 76px 0 42px; }
.eyebrow { margin: 0 0 14px; color: var(--accent); font-size: 12px; font-weight: 800; letter-spacing: .13em; text-transform: uppercase; }
h1 { max-width: 700px; margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: clamp(42px, 7vw, 72px); font-weight: 500; letter-spacing: -.055em; line-height: 1.02; }
.hero-copy { max-width: 600px; margin: 22px 0 0; color: var(--muted); font-size: 17px; line-height: 1.7; }
.catalog-heading { display: flex; align-items: end; justify-content: space-between; gap: 20px; margin: 10px 0 18px; }
.catalog-heading h2 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: 30px; font-weight: 500; letter-spacing: -.03em; }
.catalog-heading p { margin: 5px 0 0; color: var(--muted); font-size: 14px; }
.space-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.space-card, .state-card { border: 1px solid var(--line); border-radius: 18px; background: var(--surface); box-shadow: 0 10px 28px rgba(23, 35, 45, .045); }
.space-card { min-height: 186px; padding: 22px; }
.card-symbol { display: grid; width: 38px; height: 38px; place-items: center; border-radius: 13px; background: var(--accent-soft); color: var(--accent); font-size: 18px; }
.space-card h3 { margin: 18px 0 8px; font-family: Georgia, "Times New Roman", serif; font-size: 22px; font-weight: 500; }
.capacity { margin: 0; color: var(--muted); font-size: 14px; }
.state-card { padding: 28px; color: var(--muted); }
.state-card h3 { margin: 0 0 8px; color: var(--ink); font-size: 17px; }
.state-card p { margin: 0; line-height: 1.6; }
.error-card { border-color: #efc6bd; background: #fffaf9; }
.btn { display: inline-flex; min-height: 42px; align-items: center; justify-content: center; margin-top: 18px; padding: 0 16px; border: 0; border-radius: 11px; background: var(--accent); color: white; cursor: pointer; font-weight: 700; }
.btn:hover { background: #06696d; }
.btn:focus-visible, a:focus-visible { outline: 3px solid #6bbfc0; outline-offset: 3px; }
.skeleton { min-height: 186px; border: 1px solid var(--line); border-radius: 18px; background: linear-gradient(100deg, #e7eeec 25%, #f7faf9 45%, #e7eeec 65%); background-size: 220% 100%; animation: shimmer 1.5s ease-in-out infinite; }
@keyframes shimmer { to { background-position-x: -220%; } }
.site-footer { margin-top: 54px; padding-top: 20px; border-top: 1px solid var(--line); }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; } }
@media (max-width: 768px) { .page-shell { padding: 20px 20px 28px; } .site-header { align-items: flex-start; } .header-note { max-width: 130px; text-align: right; } .hero { padding: 56px 0 34px; } .space-grid { grid-template-columns: 1fr; } .space-card { min-height: 0; } .catalog-heading { align-items: flex-start; flex-direction: column; } h1 { font-size: clamp(40px, 12vw, 56px); } }
`],
  ['apps/web/src/lib/api/client.ts', String.raw`import axios from 'axios';

// Relative URLs are routed by Next.js to the private API origin. This avoids browser CORS
// configuration and keeps the API origin out of client bundles in the default local setup.
export const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_BASE_URL || '',
  timeout: 10000,
  headers: { Accept: 'application/json' }
});
`],
  ['apps/web/src/lib/store/index.ts', String.raw`import { configureStore } from '@reduxjs/toolkit';
import { spacesReducer } from '@/features/spaces/spaces.slice';

export function makeStore() {
  return configureStore({ reducer: { spaces: spacesReducer } });
}

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
`],
  ['apps/web/src/lib/store/hooks.ts', String.raw`import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import type { AppDispatch, RootState } from './index';

export const useAppDispatch = () => useDispatch<AppDispatch>();
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
`],
  ['apps/web/src/features/spaces/spaces.slice.ts', String.raw`import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import axios from 'axios';
import { SpaceListResponseSchema, type Space } from '@eventhall/shared-types';
import { apiClient } from '@/lib/api/client';
import type { RootState } from '@/lib/store';

export type SpacesStatus = 'idle' | 'loading' | 'succeeded' | 'failed';
export interface SpacesState {
  items: Space[];
  status: SpacesStatus;
  error: string | null;
}

const initialState: SpacesState = { items: [], status: 'idle', error: null };

export const fetchSpaces = createAsyncThunk<Space[], void, { state: RootState; rejectValue: string }>(
  'spaces/fetchSpaces',
  async (_arg, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<unknown>('/api/v1/spaces');
      const parsed = SpaceListResponseSchema.safeParse(response.data);
      if (!parsed.success) return rejectWithValue('The spaces response did not match the API contract.');
      return parsed.data.spaces;
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const data = error.response?.data as { error?: { message?: unknown } } | undefined;
        const message = data?.error?.message;
        return rejectWithValue(typeof message === 'string' ? message : 'Could not load spaces. Check that the API is running, then retry.');
      }
      return rejectWithValue('Could not load spaces. Please retry.');
    }
  },
  { condition: (_arg, { getState }) => getState().spaces.status !== 'loading' }
);

export const spacesSlice = createSlice({
  name: 'spaces',
  initialState,
  reducers: {},
  extraReducers(builder) {
    builder
      .addCase(fetchSpaces.pending, (state) => {
        state.status = 'loading';
        state.error = null;
      })
      .addCase(fetchSpaces.fulfilled, (state, action) => {
        state.status = 'succeeded';
        state.items = action.payload;
        state.error = null;
      })
      .addCase(fetchSpaces.rejected, (state, action) => {
        state.status = 'failed';
        state.error = action.payload ?? 'Could not load spaces. Please retry.';
      });
  }
});

export const spacesReducer = spacesSlice.reducer;
`],
  ['apps/web/src/features/spaces/SpacesCatalog.tsx', String.raw`'use client';

import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '@/lib/store/hooks';
import { fetchSpaces } from './spaces.slice';

export function SpacesCatalog() {
  const dispatch = useAppDispatch();
  const { items, status, error } = useAppSelector((state) => state.spaces);

  useEffect(() => {
    if (status === 'idle') void dispatch(fetchSpaces());
  }, [dispatch, status]);

  return (
    <section aria-labelledby="spaces-title" aria-live="polite">
      <div className="catalog-heading">
        <div>
          <h2 id="spaces-title">Explore the spaces</h2>
          <p>Public venue information from the EventHall API.</p>
        </div>
        {status === 'succeeded' && <p>{items.length} {items.length === 1 ? 'space' : 'spaces'}</p>}
      </div>

      {status === 'loading' && (
        <div className="space-grid" aria-label="Loading spaces">
          <div className="skeleton" aria-hidden="true" />
          <div className="skeleton" aria-hidden="true" />
          <div className="skeleton" aria-hidden="true" />
        </div>
      )}

      {status === 'failed' && (
        <div className="state-card error-card" role="alert">
          <h3>Spaces didn’t load</h3>
          <p>{error}</p>
          <button className="btn" type="button" onClick={() => void dispatch(fetchSpaces())}>Try again</button>
        </div>
      )}

      {status === 'succeeded' && items.length === 0 && (
        <div className="state-card">
          <h3>No published spaces yet</h3>
          <p>Please check back later for venue information.</p>
        </div>
      )}

      {status === 'succeeded' && items.length > 0 && (
        <div className="space-grid">
          {items.map((space) => (
            <article className="space-card" key={space.id}>
              <span className="card-symbol" aria-hidden="true">✦</span>
              <h3>{space.name}</h3>
              <p className="capacity">
                Seated capacity: {space.capacitySeated.toLocaleString()}
                {space.capacityStanding > 0 ? ' · Standing capacity: ' + space.capacityStanding.toLocaleString() : ''}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
`],
  ['apps/web/src/features/spaces/spaces.slice.test.ts', String.raw`import assert from 'node:assert/strict';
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
`]
]);

function isInsideRoot(target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function resolveSafeTarget(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error(`Absolute or empty path rejected: ${relativePath}`);
  }
  const parts = relativePath.split(/[\\/]+/);
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Traversal or ambiguous path rejected: ${relativePath}`);
  }
  const target = path.resolve(root, ...parts);
  if (!isInsideRoot(target)) throw new Error(`Target escapes project root: ${relativePath}`);

  let parent = path.dirname(target);
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error(`Cannot resolve parent for ${relativePath}`);
    parent = next;
  }
  if (!isInsideRoot(fs.realpathSync(parent))) {
    throw new Error(`Parent symlink escapes project root: ${relativePath}`);
  }
  return target;
}

function backupPath(target) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = `${target}.bak-${stamp}`;
  let index = 1;
  while (fs.existsSync(candidate)) candidate = `${target}.bak-${stamp}-${index++}`;
  return candidate;
}

function main() {
  const rootPackagePath = path.join(root, 'package.json');
  if (!fs.existsSync(rootPackagePath)) throw new Error('Run from the project root; package.json is missing.');
  const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf8'));
  const workspaces = Array.isArray(rootPackage.workspaces) ? rootPackage.workspaces : rootPackage.workspaces?.packages;
  if (!Array.isArray(workspaces) || !(workspaces.includes('apps/*') || workspaces.includes('apps/web'))) {
    throw new Error('Root package.json must include apps/* or apps/web in npm workspaces. No files written.');
  }

  const targets = [...files.entries()].map(([relativePath, content]) => ({
    relativePath,
    content,
    target: resolveSafeTarget(relativePath)
  }));

  console.log(`EventHall Batch 8 targets (${targets.length}) from ${root}:`);
  for (const item of targets) console.log(`  ${item.relativePath} — ${fs.existsSync(item.target) ? 'exists' : 'new'}`);

  const invalid = targets.filter(({ target }) => {
    if (!fs.existsSync(target)) return false;
    const stat = fs.lstatSync(target);
    return !stat.isFile() || stat.isSymbolicLink();
  });
  if (invalid.length) {
    console.error('Refusing to replace directories or symbolic links. No files written:');
    for (const item of invalid) console.error(`  ${item.relativePath}`);
    process.exitCode = 1;
    return;
  }

  const existing = targets.filter(({ target }) => fs.existsSync(target));
  if (existing.length && !force) {
    console.error('Existing files found; stopped without writing. Use --force to back them up first:');
    for (const item of existing) console.error(`  ${item.relativePath}`);
    process.exitCode = 1;
    return;
  }

  const backups = existing.map((item) => ({ ...item, backup: backupPath(item.target) }));
  if (dryRun) {
    if (backups.length) {
      console.log('Backups that --force would create:');
      for (const item of backups) console.log(`  ${item.relativePath} -> ${path.relative(root, item.backup)}`);
    }
    console.log('[DRY RUN] No files written.');
    return;
  }

  try {
    for (const item of backups) {
      fs.copyFileSync(item.target, item.backup, fs.constants.COPYFILE_EXCL);
      console.log(`Backup: ${item.relativePath} -> ${path.relative(root, item.backup)}`);
    }
    for (const item of targets) {
      fs.mkdirSync(path.dirname(item.target), { recursive: true });
      fs.writeFileSync(item.target, item.content, { encoding: 'utf8', flag: force ? 'w' : 'wx' });
      console.log(`Wrote: ${item.relativePath}`);
    }
    console.log('Batch 8 files written.');
  } catch (error) {
    console.error('Write failed. Existing files were not deleted; backups are retained if created.');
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