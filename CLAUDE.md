# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

The project uses `turbo` for task orchestration across the monorepo. Root-level scripts:

- `build` — Build all packages and apps (`turbo run build`)
- `dev` — Start development mode (`turbo run dev`)
- `lint` — Run linter across the monorepo (`turbo run lint`)

Package-specific scripts (run via `npm run <script>` from the package directory):

- `apps/api`:
  - `npm run build` — Compile the Express + TypeScript API
  - `npm run lint` — Run ESLint/TypeScript checks
  - `npm test` — Run the test suite
  - `npm prisma:generate` — Generate Prisma client
  - `npm prisma:migrate` — Run pending Prisma migrations
  - `npm seed:admin` — Seed the admin user

- `apps/web`:
  - `npm run build` — Build the Next.js app
  - `npm run dev` — Start Next.js dev server
  - `npm test` — Run web tests

- `packages/database`:
  - `npm run generate` — Generate Prisma client
  - `npm run migrate` — Run Prisma migrations
  - `npm db:up` — Start Docker PostgreSQL + Redis
  - `npm db:down` — Stop Docker services
  - `npm db:logs` — Follow Docker logs

- `packages/shared-types`:
  - `npm run build` — Compile TypeScript declarations

- Root-level (from project root `e:\programme\EventHall`):
  - `npm run build` — Build entire monorepo with turbo
  - `npm run lint` — Lint entire monorepo
  - `npm test` — Run all test suites
  - `npm db:up` / `npm db:down` — Docker compose management

To run a single test file: `npm test -- --testPathPattern="<pattern>"`
To run a specific test: `npm test -- --run "<test name>"`

## High-Level Architecture

This is a **web-only monorepo** with the following structure:

### Package Structure

| Package | Purpose |
|---------|---------|
| `apps/api` | Express REST API with strict TypeScript, Zod validation, Axios, Redux Toolkit with `createAsyncThunk`, PostgreSQL via Prisma |
| `apps/web` | Next.js App Router frontend (React) |
| `packages/database` | Prisma ORM, migrations, database configuration |
| `packages/shared-types` | Shared Zod contracts and TypeScript types used across all packages |

### Key Conventions

- **Feature-based structure** in `apps/api/src/modules/`. Each module is self-contained with its own routes, services, and repositories.
- **Shared Zod contracts** live in `packages/shared-types/src/`. Always import types/schemas from here, never duplicate them.
- **Prisma models** live in `packages/database/prisma/`. Do not modify migrations that have already been applied; add new migrations for database changes.
- **Repository pattern** for data access — see `apps/api/src/modules/<module>/<module>-prisma.repository.ts` for examples.
- **Route naming**: Follow existing conventions. Do not silently create alternative endpoints for existing workflows.
- **Error handling**: Use Zod error mapping (see `mapCheckoutError` pattern in routes) with standardized error codes.
- **Authentication**: `requireAuth` middleware attaches `req.user` with `sub` and `role`. Role-based access control enforced on every protected operation.
- **Stripe safety**: The live Stripe confirmation path has an interlock. Never bypass it just to make a test pass. Verify Stripe signatures against the **raw request body**. Verify the paid outcome, amount, currency, session identity, and associated payment before changing financial state.

### Module Organization (apps/api/src/modules/)

| Module | Purpose |
|--------|---------|
| `auth` | Authentication middleware and routes |
| `health` | Health check endpoints |
| `inquiries` | Customer inquiry management |
| `operations` | Operational workflows |
| `owner-staff` | Owner/staff management routes |
| `payments` | Payment processing, Stripe integration, webhooks |
| `quotes` | Quote generation and management |
| `spaces` | Venue space management |

## Non-Negotiable Booking and Payment Rules

These rules are enforced in the API, not just the UI. They represent critical business logic that must never be bypassed:

1. **Backend owns availability, prices, booking status, payment status, and confirmation decisions.** An inquiry, accepted quote, checkout session, webhook receipt, or payment return page is **not** proof of a confirmed reservation.

2. **Pre-confirmation revalidation**: Before confirming any booking, revalidate:
   - Staff approval
   - The accepted quote and terms
   - Applicable hold validity
   - Required deposit
   - Conflict-free allocations
   - All within a safe database transaction

3. **PostgreSQL constraints and transactions are the final double-booking protection.** Redis locks alone are insufficient. Always use database transactions for critical state changes.

4. **Webhook idempotency**: Handle webhook delivery retries and concurrent delivery idempotently. A late payment that cannot confirm a booking must remain recorded as an **unconfirmed payment exception** for staff resolution.

5. **Stripe signature verification**: Verify Stripe signatures against the **raw request body**. Verify the paid outcome, amount, currency, session identity, and associated payment before changing financial state.

6. **Keep the existing Stripe safety interlock enabled** until live-database confirmation and replay tests prove it is safe to remove. Never bypass it just to make a test pass.

7. **Do not hard-code** deposit percentages, hold or quote durations, taxes, turnaround buffers, cancellation rules, or late-payment policy. Flag decisions that require venue approval.

## Security and Access

1. **Role provisioning**: Only `SUPER_ADMIN` may provision `VENUE_MANAGER`, `COORDINATOR`, `FINANCE`, or `ADMIN`. Enforce this in the API, not only the UI.

2. **Never create another `SUPER_ADMIN`** through the web UI. Do not delete or demote the only owner.

3. **Check authentication, role, and record ownership** on every protected operation. Never expose another customer's booking details through availability results.

4. **Protect cookie-authenticated state changes against CSRF**. Keep sensitive tokens out of local storage.

5. **Never print, commit, or request** `.env` contents, passwords, Stripe keys, webhook secrets, or private customer data.

## Code Review Guidelines

When reviewing changes:

- Verify Zod schemas are imported from `packages/shared-types`, not duplicated.
- Ensure Prisma migrations are additive (new files only, never rewrite applied migrations).
- Confirm role-based access checks exist on all protected routes.
- Validate that payment state changes occur within database transactions.
- Check that Stripe webhook handlers are idempotent.
- Ensure no hard-coded business logic values that should be configurable.

## Current Verification Baseline

The latest user-supplied results show:
- API build passed
- Next.js web build passed with a CSS warning
- Worker typecheck passed
- API **91**, web **16**, and worker **7** tests passed

These are the regular test suites — not proof of production readiness. Always rerun relevant checks before relying on this baseline.

## Cursor Rules (if applicable)

If `.cursor/rules/` or `.cursorrules` exists in the repository, important parts have been considered above. This file takes precedence for project-specific guidance.

## Vercel Configuration

This project may have Vercel-specific configuration. Check `vercel.json` at the root or within `apps/web/` for deployment settings, environment variable configuration, and edge function settings.

## Importing External Configurations

If you find an OpenAI Codex config (~/.codex/config.toml or ./.codex/) or a Gemini CLI config (~/.gemini/settings.json or ./.gemini/), I can offer to import it. Reply `/import` to scan and list what's importable (MCP servers, slash commands, subagents, skills, instructions), then `/import --yes=<digest>` to apply the user-level items safely.