# EventHall — Production Web App Architecture & Build Plan (JavaScript/TypeScript Ecosystem)

> **Document Type:** Production Architecture, System Design & Implementation Blueprint  
> **Target Audience:** Lead Full-Stack JavaScript/TypeScript Engineers  
> **Scope:** Web Application Only (Public Website, Customer Portal, Staff Operations Engine, Real-Time Shared Services)

---

## 1. System Overview & Technology Stack

The blueprint requires that the presentation clients share a single authoritative backend with strict transactional boundaries, server-calculated totals, database-level overlap prevention, and an event-driven outbox pattern [1, 2]. To unify this entirely within the modern TypeScript/JavaScript ecosystem, the architecture uses a **Next.js (App Router) + Express Monorepo with PostgreSQL, Prisma ORM, Redis, BullMQ, Redux Toolkit, and Axios**.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Inter, system-ui, sans-serif','fontSize':'14px','primaryColor':'#1a1d2e','primaryTextColor':'#e2e8f0','primaryBorderColor':'#334155','lineColor':'#64748b','secondaryColor':'#1e293b','tertiaryColor':'#0f1117'}}}%%
flowchart TD
  classDef user fill:#6366f1,stroke:#4338ca,color:#ffffff,stroke-width:2px
  classDef service fill:#0ea5e9,stroke:#0369a1,color:#ffffff,stroke-width:2px
  classDef datastore fill:#f59e0b,stroke:#b45309,color:#ffffff,stroke-width:2px
  classDef external fill:#10b981,stroke:#047857,color:#ffffff,stroke-width:2px
  classDef ai fill:#a855f7,stroke:#7e22ce,color:#ffffff,stroke-width:2px
  classDef queue fill:#ec4899,stroke:#be185d,color:#ffffff,stroke-width:2px
  classDef gateway fill:#14b8a6,stroke:#0f766e,color:#ffffff,stroke-width:2px

  subgraph Presentation["PRESENTATION TIER"]
    Web["Next.js App Router<br/>Public Portal, Customer Portal, Staff Operations<br/>React Server Components, Redux Toolkit Store, Axios Client, TailwindCSS, Radix UI / Shadcn UI"]
  end

  subgraph Application["APPLICATION TIER"]
    API["Express.js Modular API (TypeScript)<br/>Auth / Guards: Jose / Passport + Multi-Role RBAC<br/>Availability, Quotes, Reservations, Payments, Staff Provisioning<br/>OpenAPI 3.1 via Zod"]
  end

  subgraph Data["DATA TIER"]
    Postgres[(PostgreSQL 16+<br/>Exclusion Range Constraints<br/>Transactional Outbox<br/>Prisma Migrations)]
  end

  subgraph PubSub["PUB/SUB & CACHE"]
    Redis[(Redis 7+<br/>Distributed Locks (Redlock)<br/>Response Caching<br/>SSE Event Bus)]
  end

  subgraph Workers["BACKGROUND WORKERS"]
    BullMQ[/BullMQ Worker Fleet<br/>Hold Expiry Cron<br/>Outbox Relayer<br/>Webhook Ingestion<br/>Email Notifications/]
  end

  Web -->|"HTTPS / REST (Axios) + SSE"| API
  API -->|"Prisma Client"| Postgres
  API -->|"Publish Events"| Redis
  API -->|"Enqueue Jobs"| BullMQ
  Redis --> BullMQ

  class Web user
  class API service
  class Postgres,Redis datastore
  class BullMQ queue
```

### 1.1 Stack Selection Rationale

| Layer | Selection | Justification |
| :--- | :--- | :--- |
| **Frontend Framework** | **Next.js 14+ (App Router)** | Provides high-performance Server-Side Rendering (SSR) for public SEO-critical spaces/packages, plus optimized client components for the dynamic staff booking calendar and customer dashboards [3]. |
| **Client State Management** | **Redux Toolkit (RTK)** | Global client-side store for session state, staff calendar filters, multi-step booking drafts, notifications, and centralized async state orchestration. |
| **HTTP Client** | **Axios (with Interceptors)** | Configured with centralized request/response interceptors for automatic JWT refresh, CSRF token attachment, standardized error normalization, and request cancellation. |
| **API Backend** | **Express.js (TypeScript)** | Clean, modular monolith architecture. Decoupled from Next.js serverless runtimes to support persistent connection pooling, stateful SSE/streaming connections, and resilient long-running transactions [2, 3]. |
| **Database & ORM** | **PostgreSQL 16 + Prisma** | PostgreSQL provides strict ACID transactions and table-level exclusion constraints (`EXCLUDE USING gist`) to physically prevent room double-bookings [2, 7]. Prisma guarantees compile-time type safety across all queries. |
| **Task Queue & Broker** | **Redis + BullMQ** | Enterprise-grade job scheduler replacing Celery [7]. Handles hold expirations, outbox dispatching, email generation, and idempotent retry loops. |
| **Storage & Media** | **AWS S3 / Cloudflare R2 + CDN** | Private buckets with short-lived presigned download URLs for contracts/invoices; public CDN distribution for optimized web gallery imagery [1, 7]. |
| **Validation & Typing** | **Zod** | Single source of truth for runtime API request validation, database schemas, and shared client-server contracts. |

---

## 2. PostgreSQL Schema & Exclusion Constraints

To eliminate race conditions and avoid double-bookings across overlapping rooms (e.g., individual salons vs. a combined grand ballroom), PostgreSQL's `btree_gist` extension and range-exclusion constraints enforce schedule exclusivity at the database engine level [7].

```sql
-- Required extension for mixing scalar IDs with time ranges in GiST indexes
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Enum Types (Including SUPER_ADMIN Venue Owner Role)
CREATE TYPE user_role AS ENUM (
  'SUPER_ADMIN',    -- Venue Owner: Exclusive power to create/revoke Staff (Manager, Coordinator, Finance, Admin)
  'ADMIN',          -- System configurations, integrations, published content
  'VENUE_MANAGER',  -- Confirmations, overrides, cancellations, blackout dates
  'COORDINATOR',    -- Assigned leads, tours, quote drafts, customer comms
  'FINANCE',        -- Payment reconciliation, dispute handling, refund execution
  'OPERATIONS',     -- Turnaround checklists, day-of-event tasks, setup buffers
  'CONTENT_EDITOR', -- Public gallery, room photography, landing copy
  'CUSTOMER'        -- Inquiries, accepted quotes, own reservations & payments
);

CREATE TYPE inquiry_status AS ENUM (
  'NEW', 'REVIEWING', 'QUOTED', 'CONVERTED', 'CLOSED'
);

CREATE TYPE quote_status AS ENUM (
  'DRAFT', 'SENT', 'ACCEPTED', 'EXPIRED', 'SUPERSEDED'
);

CREATE TYPE reservation_status AS ENUM (
  'HELD', 'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELED', 'COMPLETED', 'EXPIRED'
);

CREATE TYPE payment_status AS ENUM (
  'PENDING', 'SUCCEEDED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'
);

CREATE TYPE outbox_status AS ENUM (
  'PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED'
);

-- Core Users Table
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255),
  full_name VARCHAR(150) NOT NULL,
  phone_number VARCHAR(50),
  role user_role NOT NULL DEFAULT 'CUSTOMER',
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL, -- Audits creator (e.g. Super Admin created Manager)
  mfa_secret VARCHAR(255),
  is_mfa_enabled BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Core Entity: Resource / Space
CREATE TABLE spaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL,
  slug VARCHAR(100) UNIQUE NOT NULL,
  parent_space_id UUID REFERENCES spaces(id) ON DELETE SET NULL, -- For partitioned halls
  capacity_seated INT NOT NULL,
  capacity_standing INT NOT NULL,
  base_price_cents INT NOT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Resource Partition Hierarchy (e.g., Grand Ballroom contains Salon A & Salon B)
CREATE TABLE space_intersections (
  space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  conflicts_with_space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  PRIMARY KEY (space_id, conflicts_with_space_id)
);

-- Physical Occupancy Allocation with Exclusion Constraint
CREATE TABLE allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL,
  space_id UUID NOT NULL REFERENCES spaces(id) ON DELETE RESTRICT,
  time_range TSTZRANGE NOT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  -- Prevents overlapping time ranges on the exact same physical space
  CONSTRAINT no_space_time_overlap EXCLUDE USING gist (
    space_id WITH =,
    time_range WITH &&
  ) WHERE (is_active = TRUE)
);

-- Reservations Table
CREATE TABLE reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number VARCHAR(16) UNIQUE NOT NULL,
  customer_id UUID NOT NULL REFERENCES users(id),
  status reservation_status NOT NULL DEFAULT 'HELD',
  hold_expires_at TIMESTAMPTZ,
  total_amount_cents INT NOT NULL,
  deposit_required_cents INT NOT NULL,
  deposit_paid_cents INT NOT NULL DEFAULT 0,
  balance_due_cents INT NOT NULL,
  cancellation_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  confirmed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Transactional Outbox Table
CREATE TABLE outbox_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type VARCHAR(50) NOT NULL,
  aggregate_id VARCHAR(50) NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  status outbox_status DEFAULT 'PENDING',
  retry_count INT DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX idx_outbox_pending ON outbox_events(created_at) WHERE status = 'PENDING';
```

---

## 3. Prisma Schema Definition (`schema.prisma`)

```prisma
datasource db {
  provider   = "postgresql"
  url        = env("DATABASE_URL")
  extensions = [btree_gist]
}

generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["postgresqlExtensions"]
}

enum UserRole {
  SUPER_ADMIN    // Venue Owner: Sole authority to create/manage Manager, Coordinator, Finance, Admin
  ADMIN          // Technical settings, integrations, global configs
  VENUE_MANAGER  // Booking approvals, price overrides, blackout dates
  COORDINATOR    // Assigned leads, client tours, quotes
  FINANCE        // Payment reconciliation, ledger access, refund approvals
  OPERATIONS     // Setup/teardown logistics, turnover tasks
  CONTENT_EDITOR // Gallery, website copy, package assets
  CUSTOMER       // Self-service portal user
}

enum ReservationStatus {
  HELD
  AWAITING_PAYMENT
  CONFIRMED
  CANCELED
  COMPLETED
  EXPIRED
}

enum QuoteStatus {
  DRAFT
  SENT
  ACCEPTED
  EXPIRED
  SUPERSEDED
}

enum PaymentStatus {
  PENDING
  SUCCEEDED
  FAILED
  PARTIALLY_REFUNDED
  REFUNDED
}

model User {
  id              String        @id @default(uuid()) @db.Uuid
  email           String        @unique
  passwordHash    String?       @map("password_hash")
  fullName        String        @map("full_name")
  phoneNumber     String?       @map("phone_number")
  role            UserRole      @default(CUSTOMER)
  createdByUserId String?       @map("created_by_user_id") @db.Uuid
  createdByUser   User?         @relation("StaffHierarchy", fields: [createdByUserId], references: [id])
  createdStaff    User[]        @relation("StaffHierarchy")
  mfaSecret       String?       @map("mfa_secret")
  isMfaEnabled    Boolean       @default(false) @map("is_mfa_enabled")
  createdAt       DateTime      @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime      @updatedAt @map("updated_at") @db.Timestamptz
  reservations    Reservation[] @relation("CustomerReservations")
  confirmedEvents Reservation[] @relation("ManagerConfirmations")
  auditLogs       AuditLog[]

  @@map("users")
}

model Space {
  id               String        @id @default(uuid()) @db.Uuid
  name             String        @db.VarChar(100)
  slug             String        @unique @db.VarChar(100)
  capacitySeated   Int           @map("capacity_seated")
  capacityStanding Int           @map("capacity_standing")
  basePriceCents   Int           @map("base_price_cents")
  isActive         Boolean       @default(true) @map("is_active")
  allocations      Allocation[]

  @@map("spaces")
}

model Reservation {
  id                   String            @id @default(uuid()) @db.Uuid
  referenceNumber      String            @unique @map("reference_number") @db.VarChar(16)
  customerId           String            @map("customer_id") @db.Uuid
  customer             User              @relation("CustomerReservations", fields: [customerId], references: [id])
  status               ReservationStatus @default(HELD)
  holdExpiresAt        DateTime?         @map("hold_expires_at") @db.Timestamptz
  totalAmountCents     Int               @map("total_amount_cents")
  depositRequiredCents Int               @map("deposit_required_cents")
  depositPaidCents     Int               @default(0) @map("deposit_paid_cents")
  balanceDueCents      Int               @map("balance_due_cents")
  confirmedById        String?           @map("confirmed_by_id") @db.Uuid
  confirmedBy          User?             @relation("ManagerConfirmations", fields: [confirmedById], references: [id])
  allocations          Allocation[]
  quotes               Quote[]
  payments             Payment[]
  createdAt            DateTime          @default(now()) @map("created_at") @db.Timestamptz
  updatedAt            DateTime          @updatedAt @map("updated_at") @db.Timestamptz

  @@map("reservations")
}

model Allocation {
  id            String       @id @default(uuid()) @db.Uuid
  reservationId String       @map("reservation_id") @db.Uuid
  reservation   Reservation  @relation(fields: [reservationId], references: [id], onDelete: Cascade)
  spaceId       String       @map("space_id") @db.Uuid
  space         Space        @relation(fields: [spaceId], references: [id])
  startTime     DateTime     @map("start_time") @db.Timestamptz
  endTime       DateTime     @map("end_time") @db.Timestamptz
  isActive      Boolean      @default(true) @map("is_active")

  @@map("allocations")
}

model Quote {
  id               String       @id @default(uuid()) @db.Uuid
  reservationId    String       @map("reservation_id") @db.Uuid
  reservation      Reservation  @relation(fields: [reservationId], references: [id])
  version          Int          @default(1)
  status           QuoteStatus  @default(DRAFT)
  totalCents       Int          @map("total_cents")
  depositCents     Int          @map("deposit_cents")
  lineItemsJson    Json         @map("line_items_json")
  termsContent     String       @map("terms_content")
  expiresAt        DateTime     @map("expires_at") @db.Timestamptz
  acceptedAt       DateTime?    @map("accepted_at") @db.Timestamptz
  createdAt        DateTime     @default(now()) @map("created_at") @db.Timestamptz

  @@unique([reservationId, version])
  @@map("quotes")
}

model Payment {
  id                      String        @id @default(uuid()) @db.Uuid
  reservationId           String        @map("reservation_id") @db.Uuid
  reservation             Reservation   @relation(fields: [reservationId], references: [id])
  amountCents             Int           @map("amount_cents")
  status                  PaymentStatus @default(PENDING)
  providerSessionId       String        @unique @map("provider_session_id")
  providerPaymentIntentId String?       @unique @map("provider_payment_intent_id")
  idempotencyKey          String        @unique @map("idempotency_key")
  createdAt               DateTime      @default(now()) @map("created_at") @db.Timestamptz

  @@map("payments")
}

model OutboxEvent {
  id            String       @id @default(uuid()) @db.Uuid
  aggregateType String       @map("aggregate_type") @db.VarChar(50)
  aggregateId   String       @map("aggregate_id") @db.VarChar(50)
  eventType     String       @map("event_type") @db.VarChar(100)
  payload       Json
  status        String       @default("PENDING") @db.VarChar(20)
  retryCount    Int          @default(0) @map("retry_count")
  lastError     String?      @map("last_error")
  createdAt     DateTime     @default(now()) @map("created_at") @db.Timestamptz
  processedAt   DateTime?    @map("processed_at") @db.Timestamptz

  @@index([status, createdAt])
  @@map("outbox_events")
}

model AuditLog {
  id           String    @id @default(uuid()) @db.Uuid
  userId       String?   @map("user_id") @db.Uuid
  user         User?     @relation(fields: [userId], references: [id])
  action       String    @db.VarChar(100)
  entityType   String    @map("entity_type") @db.VarChar(50)
  entityId     String    @map("entity_id") @db.VarChar(50)
  previousData Json?     @map("previous_data")
  newData      Json?     @map("new_data")
  reason       String?
  ipAddress    String?   @map("ip_address")
  createdAt    DateTime  @default(now()) @map("created_at") @db.Timestamptz

  @@map("audit_logs")
}
```

---

## 4. API Endpoints & Staff Provisioning Rules

All business logic, role provisioning checks, and calculations reside strictly within backend service layers [8].

### 4.1 REST API Route Manifest

#### Super Admin (Owner Only — Absolute Authority)
- `POST /api/v1/owner/staff` — **Sole endpoint to create Manager, Coordinator, Finance, Admin accounts.**
- `PATCH /api/v1/owner/staff/:id/role` — Promote, demote, or reassign staff privileges.
- `DELETE /api/v1/owner/staff/:id` — Revoke staff credentials and invalidate active sessions.
- `GET /api/v1/owner/staff` — List all administrative and operational staff with audit trail of who created them.
- `GET /api/v1/owner/audit-trail` — Global immutable ledger of all operations, financial refunds, and pricing overrides.

#### Public & Guest (Unauthenticated / Rate-Limited)
- `GET /api/v1/spaces` — Retrieve all active spaces, capacities, layouts, amenities.
- `GET /api/v1/spaces/:slug` — Space specifications, high-res gallery images, floor specs.
- `GET /api/v1/packages` — Available packages, itemized inclusions, pricing matrices.
- `POST /api/v1/availability/query` — Check date/time conflicts, returning alternatives on collision without leaking private event data [4].
- `POST /api/v1/inquiries` — Submit an event inquiry (returns public reference code).
- `POST /api/v1/tours` — Request a physical walkthrough date.

#### Customer Portal (Authenticated / JWT or Secure Cookie)
- `GET /api/v1/portal/me/inquiries` — List user's active inquiries and historic requests.
- `GET /api/v1/portal/me/reservations/:id` — View reservation status, payment state, deadlines.
- `GET /api/v1/portal/me/quotes/:id` — Fetch immutable quote details, itemized breakdown, legal terms.
- `POST /api/v1/portal/me/quotes/:id/accept` — Submit legal terms acceptance for an exact quote version.
- `POST /api/v1/portal/me/checkout/session` — Generate hosted checkout session for deposit/balance.
- `GET /api/v1/portal/me/documents/:id/download-url` — Obtain short-lived presigned S3 download URL [1, 7].
- `POST /api/v1/portal/me/reservations/:id/change-requests` — Request date/guest modifications.

#### Staff Operations Engine (Role-Guarded + MFA Required)
- `GET /api/v1/staff/calendar` — Fetch bookings, setup/teardown buffers, and blackout windows across day/week views.
- `GET /api/v1/staff/leads` — Lead inbox, assignment pipeline, and inquiry prioritization.
- `POST /api/v1/staff/holds` — Place or release administrative holds with automated TTL.
- `POST /api/v1/staff/quotes` — Draft new quote version; calculate tax/addons on the server.
- `POST /api/v1/staff/quotes/:id/send` — Finalize quote, snapshot pricing terms, and trigger dispatch.
- `POST /api/v1/staff/reservations/:id/confirm` — Manager or Super Admin sign-off confirming reservation.
- `POST /api/v1/staff/reservations/:id/cancel` — Cancel event (demands recorded audit reason).
- `POST /api/v1/staff/blackouts` — Block out dates for maintenance, holidays, or private holds.

#### Finance Operations
- `POST /api/v1/finance/refunds` — Issue refund via payment provider (restricted to `FINANCE` or `SUPER_ADMIN`).
- `GET /api/v1/finance/reconciliation` — Export accounting journals, ledger settlements, and fees.
- `POST /api/v1/webhooks/payment-provider` — Signature-verified webhook handler for payment events [3].

---

## 5. Super Admin Staff Provisioning & RBAC Middleware

The Express backend strictly enforces that **ONLY the Super Admin (Venue Owner)** can create and assign roles for `VENUE_MANAGER`, `COORDINATOR`, `FINANCE`, and `ADMIN`. Admins cannot create other Admins or Managers [2].

```typescript
// src/middleware/rbac.ts
import { Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';

export const requireRole = (allowedRoles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;

    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!allowedRoles.includes(user.role)) {
      return res.status(403).json({ 
        error: 'Forbidden: Insufficient privileges for this operational endpoint' 
      });
    }

    next();
  };
};

// Strict Super Admin Owner-Only Guard
export const requireSuperAdmin = requireRole([UserRole.SUPER_ADMIN]);
```

### 5.1 Staff Creation Controller (`staff-provisioning.controller.ts`)

```typescript
// src/controllers/staff-provisioning.controller.ts
import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { UserRole } from '@prisma/client';

const CreateStaffSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2),
  phoneNumber: z.string().optional(),
  temporaryPassword: z.string().min(12),
  role: z.enum([
    UserRole.VENUE_MANAGER,
    UserRole.COORDINATOR,
    UserRole.FINANCE,
    UserRole.ADMIN,
    UserRole.OPERATIONS,
    UserRole.CONTENT_EDITOR
  ])
});

export async function createStaffMember(req: Request, res: Response) {
  // 1. Verify caller is SUPER_ADMIN (Owner)
  if (req.user?.role !== UserRole.SUPER_ADMIN) {
    return res.status(403).json({
      error: 'Restricted Action: Only the Venue Super Admin (Owner) can provision staff accounts.'
    });
  }

  const parseResult = CreateStaffSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(422).json({ error: parseResult.error.flatten() });
  }

  const { email, fullName, phoneNumber, temporaryPassword, role } = parseResult.data;

  // 2. Prevent duplicate user registrations
  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser) {
    return res.status(409).json({ error: 'A user with this email address already exists.' });
  }

  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  // 3. Create staff user and link creator ID (Super Admin)
  const newStaff = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email,
        fullName,
        phoneNumber,
        passwordHash,
        role,
        createdByUserId: req.user!.id
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        createdAt: true
      }
    });

    // Record Immutable Audit Log
    await tx.auditLog.create({
      data: {
        userId: req.user!.id,
        action: 'STAFF_ACCOUNT_CREATED',
        entityType: 'USER',
        entityId: created.id,
        newData: { role, email, createdBy: req.user!.id },
        reason: `Super Admin provisioned new ${role}`
      }
    });

    return created;
  });

  return res.status(201).json({
    message: `Staff member provisioned successfully with role ${role}.`,
    staff: newStaff
  });
}
```

---

## 6. Frontend State Architecture: Redux Toolkit + Axios Client

Instead of TanStack/React Query, all client-side data fetching, caching, and state management are orchestrated via **Redux Toolkit (`@reduxjs/toolkit`)** paired with a typed **Axios** client instance featuring global interceptors and cancellation tokens.

### 6.1 Centralized Axios Client (`apps/web/lib/axios-client.ts`)

```typescript
// apps/web/lib/axios-client.ts
import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';

export const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1',
  withCredentials: true, // Sends secure HttpOnly session cookies
  headers: {
    'Content-Type': 'application/json'
  },
  timeout: 10000
});

// Request Interceptor: Attach CSRF tokens and client tracking headers
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    if (typeof document !== 'undefined') {
      const match = document.cookie.match(new RegExp('(^| )XSRF-TOKEN=([^;]+)'));
      if (match) {
        config.headers['X-CSRF-Token'] = match[2];
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response Interceptor: Standardized error normalization & session expiration redirection
apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError<{ error: string | object }>) => {
    if (error.response?.status === 401 && typeof window !== 'undefined') {
      // Avoid infinite redirects on public pages
      if (!window.location.pathname.startsWith('/inquire') && !window.location.pathname.startsWith('/spaces')) {
        window.location.href = '/login?expired=true';
      }
    }
    const message = error.response?.data?.error || error.message || 'An unexpected error occurred';
    return Promise.reject(new Error(typeof message === 'string' ? message : JSON.stringify(message)));
  }
);
```

### 6.2 Redux Store Configuration (`apps/web/lib/store/index.ts`)

```typescript
// apps/web/lib/store/index.ts
import { configureStore } from '@reduxjs/toolkit';
import authReducer from './slices/authSlice';
import staffCalendarReducer from './slices/staffCalendarSlice';
import bookingDraftReducer from './slices/bookingDraftSlice';
import staffManagementReducer from './slices/staffManagementSlice';

export const makeStore = () => {
  return configureStore({
    reducer: {
      auth: authReducer,
      staffCalendar: staffCalendarReducer,
      bookingDraft: bookingDraftReducer,
      staffManagement: staffManagementReducer
    },
    devTools: process.env.NODE_ENV !== 'production'
  });
};

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
```

### 6.3 Super Admin Staff Management Slice (`apps/web/lib/store/slices/staffManagementSlice.ts`)

```typescript
// apps/web/lib/store/slices/staffManagementSlice.ts
import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { apiClient } from '../../axios-client';

export interface StaffMember {
  id: string;
  email: string;
  fullName: string;
  role: 'VENUE_MANAGER' | 'COORDINATOR' | 'FINANCE' | 'ADMIN' | 'OPERATIONS';
  createdAt: string;
}

interface StaffManagementState {
  members: StaffMember[];
  isLoading: boolean;
  error: string | null;
  actionSuccessMessage: string | null;
}

const initialState: StaffManagementState = {
  members: [],
  isLoading: false,
  error: null,
  actionSuccessMessage: null
};

// Async Thunk: Fetch Staff (Super Admin Only)
export const fetchStaffMembers = createAsyncThunk(
  'staffManagement/fetchAll',
  async (_, { rejectWithValue }) => {
    try {
      const response = await apiClient.get<StaffMember[]>('/owner/staff');
      return response.data;
    } catch (err: any) {
      return rejectWithValue(err.message);
    }
  }
);

// Async Thunk: Provision New Staff (Super Admin Only)
export const createStaffMember = createAsyncThunk(
  'staffManagement/createMember',
  async (
    payload: { email: string; fullName: string; role: string; temporaryPassword: string },
    { rejectWithValue }
  ) => {
    try {
      const response = await apiClient.post<{ message: string; staff: StaffMember }>(
        '/owner/staff',
        payload
      );
      return response.data;
    } catch (err: any) {
      return rejectWithValue(err.message);
    }
  }
);

const staffManagementSlice = createSlice({
  name: 'staffManagement',
  initialState,
  reducers: {
    clearMessages: (state) => {
      state.error = null;
      state.actionSuccessMessage = null;
    }
  },
  extraReducers: (builder) => {
    builder
      // Fetch Staff
      .addCase(fetchStaffMembers.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchStaffMembers.fulfilled, (state, action: PayloadAction<StaffMember[]>) => {
        state.isLoading = false;
        state.members = action.payload;
      })
      .addCase(fetchStaffMembers.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload as string;
      })
      // Create Staff
      .addCase(createStaffMember.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(createStaffMember.fulfilled, (state, action) => {
        state.isLoading = false;
        state.members.push(action.payload.staff);
        state.actionSuccessMessage = action.payload.message;
      })
      .addCase(createStaffMember.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload as string;
      });
  }
});

export const { clearMessages } = staffManagementSlice.actions;
export default staffManagementSlice.reducer;
```

---

## 7. Next.js Frontend Architecture & Directory Structure

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Inter, system-ui, sans-serif','fontSize':'14px','primaryColor':'#1a1d2e','primaryTextColor':'#e2e8f0','primaryBorderColor':'#334155','lineColor':'#64748b','secondaryColor':'#1e293b','tertiaryColor':'#0f1117'}}}%%
flowchart TD
  classDef user fill:#6366f1,stroke:#4338ca,color:#ffffff,stroke-width:2px
  classDef service fill:#0ea5e9,stroke:#0369a1,color:#ffffff,stroke-width:2px
  classDef datastore fill:#f59e0b,stroke:#b45309,color:#ffffff,stroke-width:2px
  classDef external fill:#10b981,stroke:#047857,color:#ffffff,stroke-width:2px
  classDef ai fill:#a855f7,stroke:#7e22ce,color:#ffffff,stroke-width:2px
  classDef queue fill:#ec4899,stroke:#be185d,color:#ffffff,stroke-width:2px
  classDef gateway fill:#14b8a6,stroke:#0f766e,color:#ffffff,stroke-width:2px

  Root["eventhall-web/"]
  Apps["apps/"]
  Web["apps/web/<br/>Next.js 14 App Router"]
  AppDir["apps/web/app/"]
  Public["(public)/<br/>Public Marketing & Spaces"]
  Customer["(customer)/<br/>Customer Self-Service Hub"]
  Staff["(staff)/<br/>Staff Operations Dashboard"]
  Owner["owner/<br/>Super Admin Provisioning Cockpit"]
  Components["components/"]
  Lib["lib/"]
  AxiosClient["axios-client.ts<br/>Configured with Interceptors"]
  Store["store/<br/>Redux Toolkit slices & store"]
  API["apps/api/<br/>Express.js Backend Service"]
  Src["src/"]
  Controllers["controllers/<br/>Staff, Inquiries, Quotes, Payments"]
  Middleware["middleware/<br/>Auth, SuperAdmin & Role Guards"]
  Services["services/<br/>Availability & Pricing Engine"]
  Workers["workers/<br/>BullMQ worker instances"]
  Packages["packages/"]
  Database["database/<br/>Prisma schema, migrations, seed data"]
  SharedTypes["shared-types/<br/>Common TypeScript types & Zod schemas"]

  Root --> Apps
  Apps --> Web
  Web --> AppDir
  AppDir --> Public
  AppDir --> Customer
  AppDir --> Staff
  Staff --> Owner
  Web --> Components
  Web --> Lib
  Lib --> AxiosClient
  Lib --> Store
  Apps --> API
  API --> Src
  Src --> Controllers
  Src --> Middleware
  Src --> Services
  Src --> Workers
  Root --> Packages
  Packages --> Database
  Packages --> SharedTypes

  class Root,Apps,AppDir,Public,Customer,Staff,Owner,Components,Lib,Src,Controllers,Middleware,Packages,SharedTypes service
  class Web,API,Database,AxiosClient,Store,Services,Workers user
```

### 7.1 Key Screen Manifest
* **Public Discovery (`/spaces`, `/gallery`, `/packages`):** Next.js Server Components fetching data from Express API via Axios at build/request time with automated ISR.
* **Lead Inquire Form (`/inquire`):** Interactive React Client Component backed by `bookingDraftSlice` in Redux, with live Axios availability queries.
* **Customer Hub (`/portal/quotes/[id]`):** Terms acceptance and hosted checkout initiation.
* **Staff Operations (`/operations/calendar`, `/operations/leads`):** Shared calendar, pipeline queues, and hold controls.
* **Owner Provisioning Console (`/operations/owner/staff`):** Accessible exclusively by `SUPER_ADMIN`. Displays staff accounts, allows generating temporary invite credentials, and setting roles for Manager, Coordinator, Finance, and Admin.

---

## 8. Roles & Permissions (RBAC Implementation)

The Express backend verifies permissions on every request using middleware guards. Client-side hiding of buttons is treated purely as UX, never as security [2].

```mermaid
stateDiagram-v2
  [*] --> SUPER_ADMIN: Venue Owner
  SUPER_ADMIN --> MANAGER: Provisions & Sets Overrides
  SUPER_ADMIN --> COORDINATOR: Provisions
  SUPER_ADMIN --> FINANCE: Provisions
  SUPER_ADMIN --> ADMIN: Provisions
  MANAGER --> COORDINATOR: Assigns Leads & Tours
  COORDINATOR --> CUSTOMER: Issues Quotes & Follows up
  CUSTOMER --> CUSTOMER: Accepts Quote & Pays Deposit
  FINANCE --> [*]: Reconciles Ledger & Refunds
```

### Comprehensive Permission Matrix

| Feature / Action | Visitor | Customer | Coordinator | Manager | Finance | Admin | Super Admin (Owner) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Browse Spaces / Packages** | Yes | Yes | Yes | Yes | Yes | Yes | **Yes** |
| **Submit Event Inquiry** | Yes | Yes | Yes | Yes | — | Yes | **Yes** |
| **View Assigned Quotes** | — | Own Only | Yes | Yes | Yes | Yes | **Yes** |
| **Accept Quote & Pay Deposit** | — | Own Only | — | — | — | — | — |
| **Create / Release Space Holds** | — | — | Yes | Yes | — | Yes | **Yes** |
| **Edit Pricing & Blackout Dates**| — | — | — | Yes | — | Yes | **Yes** |
| **Approve / Confirm Reservation**| — | — | — | Yes | — | — | **Yes** |
| **Issue Payment Refunds** | — | — | — | — | Yes | — | **Yes** |
| **Configure System Integrations**| — | — | — | — | — | Yes | **Yes** |
| **Provision Manager / Staff** | — | — | — | — | — | **NO** | **YES (SOLE AUTHORITY)** |
| **Revoke Staff / Ownership Transfer**| — | — | — | — | — | **NO** | **YES (SOLE AUTHORITY)** |

---

## 9. Phased Implementation Roadmap

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Inter, system-ui, sans-serif','fontSize':'14px','primaryColor':'#1a1d2e','primaryTextColor':'#e2e8f0','primaryBorderColor':'#334155','lineColor':'#64748b','secondaryColor':'#1e293b','tertiaryColor':'#0f1117'}}}%%
flowchart TD
  classDef user fill:#6366f1,stroke:#4338ca,color:#ffffff,stroke-width:2px
  classDef service fill:#0ea5e9,stroke:#0369a1,color:#ffffff,stroke-width:2px
  classDef datastore fill:#f59e0b,stroke:#b45309,color:#ffffff,stroke-width:2px
  classDef external fill:#10b981,stroke:#047857,color:#ffffff,stroke-width:2px
  classDef ai fill:#a855f7,stroke:#7e22ce,color:#ffffff,stroke-width:2px
  classDef queue fill:#ec4899,stroke:#be185d,color:#ffffff,stroke-width:2px
  classDef gateway fill:#14b8a6,stroke:#0f766e,color:#ffffff,stroke-width:2px

  Phase1["PHASE 1: Foundation & Core Modeling (Weeks 1-2)"]
  P1A["Setup Monorepo (Turbo, Next.js 14, Express, Prisma)"]
  P1B["PostgreSQL Schema with GiST Constraints & UserRole Enums"]
  P1C["Redux Toolkit Store Architecture + Axios Interceptor Layer"]
  P1D["Super Admin Seed Script (Owner account generation)"]

  Phase2["PHASE 2: Availability Engine & Public UI (Weeks 3-4)"]
  P2A["Availability Service with Turnaround Buffers & Redis Locks"]
  P2B["Public Next.js Pages (SSR Spaces, Gallery, Inquire Form)"]
  P2C["Lead Intake & Outbox Pattern Relayer (BullMQ)"]
  P2D["Super Admin Staff Provisioning Endpoints & Redux Slice"]

  Phase3["PHASE 3: Sales Workflow & Customer Hub (Weeks 5-6)"]
  P3A["Staff Calendar Visualizer with Redux filter state"]
  P3B["Versioned Quote Builder with server-authoritative line items"]
  P3C["Customer Portal (Quote Acceptance & Legal Sign-off)"]
  P3D["Payment Provider Webhook Ingestion & Idempotent Recording"]

  Phase4["PHASE 4: Finance, Auditing & Launch (Weeks 7-8)"]
  P4A["Finance Dashboard & Refund Workflows (Super Admin & Finance)"]
  P4B["Immutable Audit Logging with Actor Tracking & IP Headers"]
  P4C["Concurrency Load Testing for Double-Booking Prevention"]
  P4D["Production Deployment (Fly.io / ECS for API, Vercel for Web)"]

  Phase1 --> P1A
  Phase1 --> P1B
  Phase1 --> P1C
  Phase1 --> P1D
  Phase2 --> P2A
  Phase2 --> P2B
  Phase2 --> P2C
  Phase2 --> P2D
  Phase3 --> P3A
  Phase3 --> P3B
  Phase3 --> P3C
  Phase3 --> P3D
  Phase4 --> P4A
  Phase4 --> P4B
  Phase4 --> P4C
  Phase4 --> P4D

  Phase1 --> Phase2 --> Phase3 --> Phase4

  class Phase1,Phase2,Phase3,Phase4,P1A,P1B,P1C,P1D,P2A,P2B,P2C,P2D,P3A,P3B,P3C,P3D,P4A,P4B,P4C,P4D service
```

---

## 10. Production Quality & Verification Checklist

- [ ] **Super Admin Exclusivity:** Verifying that calling `POST /api/v1/owner/staff` with an `ADMIN` or `VENUE_MANAGER` token returns a strict `403 Forbidden`. Only the `SUPER_ADMIN` token can provision staff.
- [ ] **Redux & Axios Integration:** Verifying that network calls dispatch predictable pending, fulfilled, and rejected actions, with Axios interceptors catching 401s to initiate token refresh without state corruption.
- [ ] **No Double-Bookings:** Concurrently firing 50 simultaneous hold requests for the same space and time window results in exactly 1 acquisition and 49 conflict errors.
- [ ] **Timezone Integrity:** All timestamps are converted to and stored as UTC in PostgreSQL (`TIMESTAMPTZ`) and rendered in the venue's local timezone on all customer and staff screens.
- [ ] **Idempotent Webhooks:** Payment provider webhooks check the `payments` table by transaction ID. Replaying the exact same webhook payload returns an immediate HTTP 200 without creating duplicate payments or re-triggering confirmation side effects.
- [ ] **Data Safety:** The Next.js frontend contains zero database credentials; all customer actions flow through authenticated Express API endpoints protected by CSRF tokens and secure, HttpOnly session cookies.
- [ ] **Accessibility:** All screens meet WCAG 2.2 AA standards, with fully keyboard-navigable dialogs, explicit form labels, and no calendar information conveyed through color alone.
