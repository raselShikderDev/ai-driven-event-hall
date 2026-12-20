# EventHall — Full-Stack Web Application

> **Beautiful occasions. Effortless bookings.**  
> A high-integrity, web-only monorepo platform for glamorous venue discovery, public booking inquiries, customer quote acceptance, staff operations management, and Super Admin owner governance.

---

## 1. System Overview

EventHall is engineered around an **authoritative backend architecture** where availability, pricing, payment state, and reservation confirmation decisions reside exclusively on the server. Client submissions, checkout redirects, and payment return URLs are never treated as confirmation of a booking.

### Core Stack
- **Web Client (`apps/web`)**: Next.js 14 App Router, React 18, Redux Toolkit (`createAsyncThunk`), Axios with interceptors, CSS Modules. *(No TanStack Query, no RTK Query).*
- **API Server (`apps/api`)**: Node.js, Express.js (v5), TypeScript, Zod runtime validation, modular feature architecture.
- **Background Worker (`apps/worker`)**: BullMQ, Redis (ioredis), Transactional Outbox pattern, automated hold-expiry sweeper.
- **Database & Persistence (`packages/database`)**: PostgreSQL 16 with `btree_gist` extension, Prisma ORM, custom GiST exclusion constraints for double-booking prevention.
- **Shared Contracts (`packages/shared-types`)**: Strict Zod schemas and TypeScript types shared across API, Web, and Worker tiers.

---

## 2. Monorepo Architecture

The workspace is managed with **npm workspaces** and **Turborepo**:

```text
EventHall/
├── apps/
│   ├── api/                     # Express.js REST API
│   │   ├── src/
│   │   │   ├── config.ts        # Zod-validated environment config
│   │   │   ├── app.ts           # Route registration & middleware pipeline
│   │   │   ├── server.ts        # Server entrypoint with graceful shutdown
│   │   │   ├── shared/          # Shared error handlers and utilities
│   │   │   └── modules/         # Modular feature domain packages:
│   │   │       ├── auth/                 # JWT issuance, verification, cookies
│   │   │       ├── owner-staff/          # SUPER_ADMIN exclusive staff provisioning
│   │   │       ├── spaces/               # Public spaces showcase & availability engine
│   │   │       ├── inquiries/            # Public inquiry intake & outbox relayer
│   │   │       ├── operations-inquiries/ # Staff lead queue & status updates
│   │   │       ├── quotes/               # Pricing engine, lifecycle & portal acceptance
│   │   │       ├── payments/             # Hosted checkout, Stripe adapter & webhooks
│   │   │       ├── operations/           # Staff visual calendar engine
│   │   │       └── health/               # Service liveness check
│   │   └── test/                # 91 passing automated unit & integration tests
│   ├── web/                     # Next.js 14 Web Application
│   │   ├── src/
│   │   │   ├── app/             # App Router pages (/inquire, /portal, /operations)
│   │   │   ├── lib/             # Axios client, Redux store configuration
│   │   │   └── modules/         # Client feature modules, Redux slices & components
│   │   └── test/                # 16 passing client-side tests
│   └── worker/                  # BullMQ Background Worker
│       ├── src/
│       │   ├── outbox-relayer.service.ts # Transactional outbox polling & dispatch
│       │   ├── hold-expiry.service.ts    # Stale hold expiration & allocation release
│       │   └── index.ts                  # BullMQ scheduler and job processors
│       └── test/                # 7 passing worker tests
├── packages/
│   ├── database/                # Database layer
│   │   ├── prisma/
│   │   │   ├── schema.prisma    # Authoritative models, enums & relations
│   │   │   └── migrations/      # Versioned PostgreSQL DDL migrations
│   │   └── src/
│   │       ├── client.ts        # Shared Prisma client singleton
│   │       ├── config.ts        # Venue policy environment loader
│   │       └── seed-admin.ts    # Secure Super Admin bootstrap script
│   └── shared-types/            # Canonical Zod schemas & TypeScript definitions
├── scripts/                     # Applied batch delivery scripts & verification tools
├── docker-compose.yml           # PostgreSQL 16 (port 5433) & Redis 7 (port 6380)
├── turbo.json                   # Build and pipeline caching orchestration
└── package.json                 # Monorepo workspace root
```

---

## 3. Key Architectural Invariants & Guardrails

### 1. Database-Enforced Double-Booking Prevention
While Redis locks coordinate distributed jobs, the **PostgreSQL GiST exclusion constraint** (`no_overlapping_active_allocations`) on the `allocations` table acts as the final, immutable barrier against overlapping room bookings:
```sql
ALTER TABLE "allocations" ADD CONSTRAINT "no_overlapping_active_allocations"
EXCLUDE USING gist (
  space_id WITH =,
  tstzrange(start_time, end_time) WITH &&
) WHERE (is_active = true);
```

### 2. Owner-Only Staff Provisioning
The `SUPER_ADMIN` role is reserved exclusively for the venue owner and is bootstrapped via environment variables without hardcoded defaults.
- Only `SUPER_ADMIN` can provision staff accounts (`ADMIN`, `VENUE_MANAGER`, `COORDINATOR`, `FINANCE`, `OPERATIONS`, `CONTENT_EDITOR`).
- This rule is enforced directly in the Express middleware (`requireSuperAdmin`); client-side control hiding is treated strictly as UX, never security.
- The web UI prevents creating another `SUPER_ADMIN`, deleting the owner account, or demoting the owner.

### 3. Decoupled Booking & Payment State Machines
- **Quote Acceptance $\neq$ Confirmation**: A customer accepting quote terms transitions the quote to `ACCEPTED`, but leaves the reservation in `AWAITING_PAYMENT` or `HELD`.
- **Checkout Return $\neq$ Proof of Payment**: Redirects or return query params do not alter reservation status.
- **Confirmation Gate**: Confirmation occurs strictly on verified server-to-server webhook ingestion (`checkout.session.completed` with `payment_status === 'paid'`) inside an atomic database transaction that revalidates availability, quote terms, hold expiry, and deposit sufficiency.

### 4. Configurable Venue Policies
To avoid hardcoding business decisions that require venue ownership approval, operational policies default to environment overrides or require explicit parameters:
- `VENUE_HOLD_EXPIRY_HOURS`: Hold duration before unconfirmed reservations expire (no synthetic 72h default).
- `VENUE_DEPOSIT_RATIO`: Required deposit percentage (e.g. `0.50` for 50%).
- `VENUE_TURNAROUND_MINUTES`: Buffer time required between bookings for setup/cleanup.
- `VENUE_TAX_RATE`: Local tax calculation rate.

---

## 4. Getting Started

### Prerequisites
- **Node.js**: v20+ (tested on Node v24 LTS)
- **Docker & Docker Compose**: For local PostgreSQL 16 and Redis 7
- **npm**: v10+

### Environment Configuration
Copy the template to `.env` in the root directory:
```powershell
cp .env.example .env
```
Ensure the following ports and credentials match your local container settings:
```env
POSTGRES_USER=eventhall_admin
POSTGRES_PASSWORD=your_secure_password
POSTGRES_DB=eventhall_dev
POSTGRES_PORT=5433
DATABASE_URL=postgresql://eventhall_admin:your_secure_password@localhost:5433/eventhall_dev?schema=public

REDIS_PORT=6380
REDIS_URL=redis://localhost:6380

API_PORT=4000
API_HOST=127.0.0.1
WEB_APP_ORIGIN=http://localhost:3000

# Required for Owner Bootstrap
SUPER_ADMIN_EMAIL=owner@eventhall.local
SUPER_ADMIN_PASSWORD=YourStrongPassword123!
SUPER_ADMIN_FULL_NAME=Venue Owner

# Payment Provider Configuration
PAYMENT_PROVIDER=sandbox
STRIPE_WEBHOOK_SECRET=whsec_test_secret
STRIPE_SECRET_KEY=sk_test_mock_key
```

### Initial Setup & Database Provisioning
From the repository root:
```powershell
# 1. Start PostgreSQL 16 and Redis 7
docker compose up -d
docker compose ps

# 2. Install workspace dependencies
npm install

# 3. Generate Prisma client & apply migrations
npm run prisma:generate
npm run prisma:migrate

# 4. Bootstrap the Super Admin account
npm run seed:admin
```

---

## 5. Running the Application

Start all services simultaneously or in separate terminal windows:

### Development Mode
```powershell
# Run API server (Express + tsx watch on http://127.0.0.1:4000)
npm run dev --workspace=@eventhall/api

# Run Web client (Next.js 14 App Router on http://localhost:3000)
npm run dev --workspace=@eventhall/web

# Run Background Worker (BullMQ + Redis processor)
npm run dev --workspace=@eventhall/worker
```

### Production Build
```powershell
# Build shared types
npm run build --workspace=@eventhall/shared-types

# Build Express API (emits to apps/api/dist)
npm run build --workspace=@eventhall/api

# Build Next.js Web App
npm run build --workspace=@eventhall/web
```

---

## 6. Testing & Quality Assurance

EventHall maintains strict automated testing across all workspaces (**114 passing tests**):

```powershell
# Run API test suite (91 tests covering RBAC, availability, quotes, payments, webhooks, calendar)
npm test --workspace=@eventhall/api

# Run Web client test suite (16 tests covering Redux slices, forms, validation)
npm test --workspace=@eventhall/web

# Run Worker test suite (7 tests covering outbox relay, retries, hold-expiry sweeps)
npm test --workspace=@eventhall/worker
```

### Live PostgreSQL Concurrency Test (Batch 21)
To verify the GiST exclusion constraint against 50 simultaneous overlapping hold attempts on your local database:
```powershell
$env:RUN_EVENTHALL_DB_TESTS="1"
npx tsx --test apps/api/test/postgres-allocation-concurrency.test.ts
Remove-Item Env:RUN_EVENTHALL_DB_TESTS
```
*Expected: Exactly 1 allocation succeeds; 49 conflicting requests are rejected by the database.*

---

## 7. Implementation Roadmap & Current Status

| Batches | Milestone & Components | Status |
| :--- | :--- | :---: |
| **Batches 1–4** | Workspace scaffolding, Docker, Prisma schema, Auth & Super Admin RBAC | **Verified** |
| **Batches 5–7** | Spaces catalog, turnaround buffer engine, inquiry intake & staff review | **Verified** |
| **Batches 8–10** | Public website, ISR space showcase, customer inquiry intake UI | **Verified** |
| **Batches 11–14** | Versioned quote builder, pricing engine, portal quote acceptance | **Verified** |
| **Batches 15–20** | Hosted deposit checkout, Stripe webhook handler, operations calendar API | **Verified** |
| **Batches 21–24** | GiST stress test, owner console UI, staff calendar UI, quote review UI | **Verified** |
| **Batches 25–27** | Finance payments ledger API, BullMQ worker, hold sweeper, outbox relayer | **Verified** |
| **Batch 28** | *Next Priority*: Live database Stripe confirmation verification & exception handling | **Pending** |

---

## 8. Role-Based Access Control (RBAC) Matrix

| Feature / Action | Visitor | Customer | Coordinator | Manager | Finance | Admin | Super Admin (Owner) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Browse Spaces & Check Availability** | Yes | Yes | Yes | Yes | Yes | Yes | **Yes** |
| **Submit Public Booking Inquiry** | Yes | Yes | Yes | Yes | — | Yes | **Yes** |
| **View Inquiry Queue & Update Status** | — | — | Yes | Yes | — | Yes | **Yes** |
| **Draft & Send Versioned Quotes** | — | — | Yes | Yes | — | Yes | **Yes** |
| **Accept Quote Terms & Pay Deposit** | — | **Own Only** | — | — | — | — | — |
| **View Operational Calendar** | — | — | Yes | Yes | Yes | Yes | **Yes** |
| **View Financial Ledger & Transactions**| — | — | — | Yes | **Yes** | Yes | **Yes** |
| **Provision & Revoke Staff Accounts** | — | — | — | — | — | **NO** | **YES (SOLE AUTHORITY)** |

---

## 9. License & Security

Proprietary software for EventHall venue management. Keep all `.env` files and deployment credentials confidential. Never commit live Stripe keys, JWT secrets, or production database passwords to version control.
