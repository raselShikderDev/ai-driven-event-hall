# EventHall — Architecture & Verification Runbook

**Status:** Local builds and automated checks passed. Production readiness is not verified. Keep live Stripe checkout and webhook confirmation paused.

## 1. Verification snapshot

| Workspace | Evidence from the supplied logs |
| --- | --- |
| `@eventhall/shared-types` | TypeScript build passed. |
| `@eventhall/api` | TypeScript build passed after the corrective patches; **91 tests passed**. |
| `@eventhall/web` | Next.js production build completed with a non-blocking calendar CSS warning; **16 tests passed**. |
| `@eventhall/worker` | TypeScript check passed; **7 tests passed**. A separate production build was not shown. |

**Total: 114 passing tests** across the three regular test suites. The opt-in Batch 21 PostgreSQL test was reported as cleared and is not included in this total. That check tests the allocation constraint directly; it does not verify the entire Stripe-to-reservation transaction.

## 2. Architecture and guardrails

EventHall is a web-only monorepo: a Next.js public site and portals, an Express API organised by feature, PostgreSQL through Prisma, and a BullMQ worker backed by Redis. Shared TypeScript and Zod contracts live in `packages/shared-types`; the web app uses Axios and Redux Toolkit with `createAsyncThunk`. [1][4][8]

- **Availability:** PostgreSQL’s `no_overlapping_active_allocations` GiST exclusion constraint is the final protection against overlapping active allocations for the same space. Redis can coordinate background work but is not a substitute for the database constraint.
- **Booking confirmation:** An inquiry, accepted quote, checkout session, or return page is not a confirmed reservation. Before confirming, the backend must recheck staff approval, accepted terms for the relevant quote version, availability and hold validity where applicable, and any required deposit. [5][10]
- **Stripe:** The designated webhook route is `POST /api/v1/webhooks/payment-provider`. The supplied test output confirms that checkout and the default webhook remain blocked by the safety interlock. Passing webhook tests with fake repositories does not verify the live PostgreSQL transaction.
- **Staff provisioning:** The owner routes require `SUPER_ADMIN` in the API. The staff-provisioning form is not an authorisation boundary, and ordinary provisioning must never create another `SUPER_ADMIN`. Bootstrap the initial owner through the environment-driven seed. [1][4]
- **Outbox:** The worker tests show that an unconfigured notification provider does not advance either outbox, and console dispatch is blocked in production. These tests do not establish that emails are delivered.

## 3. Local setup and smoke check

Run these commands from the EventHall project root in PowerShell. Use local credentials in the root `.env` and keep them out of source control and logs. Confirm `DATABASE_URL` and `REDIS_URL` use the ports published by Docker Compose.

```powershell
docker compose up -d
docker compose ps
```

Once PostgreSQL and Redis are healthy:

```powershell
npm run prisma:generate
npm run prisma:migrate
npm run seed:admin
```

Run the seed only when bootstrapping the local owner account, with the required owner credentials configured. Do not reset a database volume to troubleshoot a connection or migration error.

Start the API and web app in separate terminals:

```powershell
npm run dev --workspace=@eventhall/api
```

```powershell
npm run dev --workspace=@eventhall/web
```

With the default local ports, check `http://127.0.0.1:4000/api/v1/health` and open `http://localhost:3000`. The most recent Next.js build listed `/`, `/inquire`, `/operations/calendar`, `/operations/owner/staff`, and `/portal/quotes/[id]` as application pages. Route generation is not evidence that every signed-in journey works end to end.

## 4. Repeatable verification

```powershell
npm run build --workspace=@eventhall/api
npm run build --workspace=@eventhall/web
npm run typecheck --workspace=@eventhall/worker
npm test --workspace=@eventhall/api
npm test --workspace=@eventhall/web
npm test --workspace=@eventhall/worker
```

To rerun Batch 21’s allocation check, use a disposable local EventHall `_test` database with migrations applied. The test writes temporary rows and is not part of the regular API suite. Do not run it against production.

```powershell
$env:RUN_EVENTHALL_DB_TESTS = '1'
try {
  npx tsx --test apps/api/test/postgres-allocation-concurrency.test.ts
} finally {
  Remove-Item Env:RUN_EVENTHALL_DB_TESTS -ErrorAction SilentlyContinue
}
```

Expected result: one of 50 overlapping active allocations succeeds and 49 are rejected; adjacent intervals, another space, and an inactive allocation are allowed.

## 5. Implementation log

| Batches | Scope delivered or tested |
| --- | --- |
| 1–4 | Monorepo, database schema and migrations, authentication, and owner-only staff provisioning. |
| 5–7 | Spaces catalog, read-only availability, inquiry intake, and staff inquiry review. |
| 8–10 | Public web foundation and inquiry form. |
| 11–14 | Backend quote pricing, staff drafting, customer acceptance, and quote persistence work. |
| 15–20 | Checkout, Stripe webhook work, calendar API, and a safety interlock that leaves live Stripe processing paused. |
| 21–24 | Local allocation-concurrency check, owner staff UI, staff calendar UI, and customer quote review UI. |
| 25–27 | Read-only finance payments API, worker/outbox and hold-expiry tasks, and notification policy checks. |

## 6. Next release gate

**Recommended next step: Batch 28 — verify and fix payment confirmation against PostgreSQL.** Keep live Stripe paused while testing. Prove that:

1. Duplicate or concurrent deliveries do not credit the same deposit twice or emit duplicate confirmation events.
2. Unpaid or mismatched events never confirm a reservation. A paid event confirms only if the backend rechecks approval, accepted terms, availability, hold validity where applicable, and the required deposit.
3. A verified settlement that cannot confirm the booking remains unconfirmed and reaches staff for resolution without losing the settlement record.

After that, verify the full browser journey in staging and reconcile remaining scope with the build plan: public discovery pages, staff lead and hold controls, the no-deposit approval path, finance/refunds, notification delivery, and deployment readiness. Review dependency advisories and resolve release blockers before launch. Leave deposit rules, expiry, buffers, taxes, cancellation, and late-payment policy configurable or awaiting venue approval rather than introducing defaults. [1][4][5][10]

## Sources

- [1] `EventHall_JavaScript_Full-Stack_Web_App_Build_Plan.md` — phased implementation roadmap.
- [4] `EventHall_JavaScript_Full-Stack_Web_App_Build_Plan.md` — frontend architecture and key screen manifest.
- [5] `EventHall_Development_Blueprint.pdf` — planning assumptions, staff approval, and venue policy decisions.
- [8] `EventHall_JavaScript_Full-Stack_Web_App_Build_Plan.md` — web-only scope and backend authority.
- [10] `EventHall_Development_Blueprint.pdf` — inquiry, quote, deposit, and booking-exception workflows.
- Verification results and implementation status: the PowerShell logs and batch updates supplied in this conversation.
