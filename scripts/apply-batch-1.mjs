#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const isForce = args.includes("--force");

const rootDir = process.cwd();

// Verify execution from project root
const manifest = {
  "package.json":
    JSON.stringify(
      {
        name: "eventhall-monorepo",
        private: true,
        workspaces: ["apps/*", "packages/*"],
        scripts: {
          build: "turbo run build",
          dev: "turbo run dev",
          lint: "turbo run lint",
          "db:up": "docker compose up -d",
          "db:down": "docker compose down",
          "db:logs": "docker compose logs -f",
          "prisma:generate": "npm --workspace=@eventhall/database run generate",
          "prisma:migrate": "npm --workspace=@eventhall/database run migrate",
          "seed:admin": "npm --workspace=@eventhall/database run seed:admin",
        },
        devDependencies: {
          turbo: "^2.4.2",
          typescript: "^5.7.3",
        },
        packageManager: "npm@10.8.2",
        engines: {
          node: ">=18.18.0",
          npm: ">=10.0.0",
        },
      },
      null,
      2,
    ) + "\n",

  "turbo.json":
    JSON.stringify(
      {
        $schema: "https://turbo.build/schema.json",
        tasks: {
          build: {
            dependsOn: ["^build"],
            outputs: [".next/**", "!.next/cache/**", "dist/**"],
          },
          lint: {
            dependsOn: ["^lint"],
          },
          dev: {
            cache: false,
            persistent: true,
          },
        },
      },
      null,
      2,
    ) + "\n",

  "tsconfig.json":
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          declaration: true,
          declarationMap: true,
          sourceMap: true,
          strict: true,
          noImplicitAny: true,
          strictNullChecks: true,
          noImplicitReturns: true,
          noFallthroughCasesInSwitch: true,
          skipLibCheck: true,
          esModuleInterop: true,
        },
      },
      null,
      2,
    ) + "\n",

  ".gitignore": `# Dependencies
node_modules/
.pnp
.pnp.js

# Environment variables
.env
.env.local
.env.development.local
.env.test.local
.env.production.local

# Turborepo & Build outputs
.turbo/
dist/
out/
.next/

# Database / Local storage
postgres_data/
redis_data/

# Logs
npm-debug.log*
yarn-debug.log*
pnpm-debug.log*
*.log

# Backups from apply scripts
*.bak_*

# OS / Editor
.DS_Store
*.pem
.vscode/
.idea/
`,

  ".env.example": `# ==============================================================================
# EventHall System Configuration
# ==============================================================================

# Core Ports
PORT=4000
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1

# PostgreSQL Configuration
POSTGRES_USER=eventhall_admin
POSTGRES_PASSWORD=replace_with_secure_dev_password
POSTGRES_DB=eventhall_dev
POSTGRES_PORT=5432
DATABASE_URL="postgresql://eventhall_admin:replace_with_secure_dev_password@localhost:5432/eventhall_dev?schema=public"

# Redis Configuration
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_URL="redis://localhost:6379"

# Super Admin Provisioning (Required for seed script - no hardcoded defaults)
SUPER_ADMIN_EMAIL=owner@eventhall.local
SUPER_ADMIN_PASSWORD=change_this_master_password_now!
SUPER_ADMIN_FULL_NAME="Venue Owner"

# Operational Defaults (All venue policies remain fully configurable)
# Hold duration before a tentative reservation slot expires (in hours)
VENUE_HOLD_EXPIRY_HOURS=72

# Default required deposit as a decimal percentage of total (e.g., 0.50 = 50%)
VENUE_DEPOSIT_RATIO=0.50

# Default turnaround buffer between events for teardown & prep (in minutes)
VENUE_TURNAROUND_MINUTES=120

# Applicable sales tax rate (e.g., 0.0825 = 8.25%)
VENUE_TAX_RATE=0.0825
`,

  "docker-compose.yml": `services:
  postgres:
    image: postgres:16-alpine
    container_name: eventhall_postgres
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-eventhall_admin}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-replace_with_secure_dev_password}
      POSTGRES_DB: \${POSTGRES_DB:-eventhall_dev}
    ports:
      - "\${POSTGRES_PORT:-5432}:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-eventhall_admin} -d \${POSTGRES_DB:-eventhall_dev}"]
      interval: 5s
      timeout: 5s
      retries: 5
    restart: unless-stopped

  redis:
    image: redis:7-alpine
    container_name: eventhall_redis
    ports:
      - "\${REDIS_PORT:-6379}:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 5
    restart: unless-stopped

volumes:
  postgres_data:
    driver: local
  redis_data:
    driver: local
`,

  "packages/database/package.json":
    JSON.stringify(
      {
        name: "@eventhall/database",
        version: "0.1.0",
        private: true,
        main: "./dist/client.js",
        types: "./dist/client.d.ts",
        scripts: {
          generate: "prisma generate",
          migrate: "prisma migrate deploy",
          "migrate:dev": "prisma migrate dev",
          studio: "prisma studio",
          "seed:admin": "tsx src/seed-admin.ts",
          build: "tsc",
        },
        dependencies: {
          "@prisma/client": "^6.4.1",
          bcryptjs: "^2.4.3",
          dotenv: "^16.4.7",
        },
        devDependencies: {
          "@types/bcryptjs": "^2.4.6",
          "@types/node": "^22.13.4",
          prisma: "^6.4.1",
          tsx: "^4.19.3",
          typescript: "^5.7.3",
        },
      },
      null,
      2,
    ) + "\n",

  "packages/database/tsconfig.json":
    JSON.stringify(
      {
        extends: "../../tsconfig.json",
        compilerOptions: {
          outDir: "./dist",
          rootDir: "./src",
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ) + "\n",

  "packages/database/prisma/schema.prisma": `datasource db {
  provider   = "postgresql"
  url        = env("DATABASE_URL")
  extensions = [btree_gist]
}

generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["postgresqlExtensions"]
}

enum UserRole {
  SUPER_ADMIN    // Venue Owner: Sole authority to provision & manage internal staff
  ADMIN          // Technical operations and integrations
  VENUE_MANAGER  // Booking approvals, price adjustments, calendar blackouts
  COORDINATOR    // Tour scheduling, client intake, quote authoring
  FINANCE        // Payment reconciliations, ledger tracking, refund execution
  OPERATIONS     // Setup, teardown, equipment logistics
  CONTENT_EDITOR // Space showcase, web photography, marketing copy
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
  id            String      @id @default(uuid()) @db.Uuid
  reservationId String      @map("reservation_id") @db.Uuid
  reservation   Reservation @relation(fields: [reservationId], references: [id])
  version       Int         @default(1)
  status        QuoteStatus @default(DRAFT)
  totalCents    Int         @map("total_cents")
  depositCents  Int         @map("deposit_cents")
  lineItemsJson Json        @map("line_items_json")
  termsContent  String      @map("terms_content")
  expiresAt     DateTime    @map("expires_at") @db.Timestamptz
  acceptedAt    DateTime?   @map("accepted_at") @db.Timestamptz
  createdAt     DateTime    @default(now()) @map("created_at") @db.Timestamptz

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
  id            String    @id @default(uuid()) @db.Uuid
  aggregateType String    @map("aggregate_type") @db.VarChar(50)
  aggregateId   String    @map("aggregate_id") @db.VarChar(50)
  eventType     String    @map("event_type") @db.VarChar(100)
  payload       Json
  status        String    @default("PENDING") @db.VarChar(20)
  retryCount    Int       @default(0) @map("retry_count")
  lastError     String?   @map("last_error")
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz
  processedAt   DateTime? @map("processed_at") @db.Timestamptz

  @@index([status, createdAt])
  @@map("outbox_events")
}

model AuditLog {
  id           String   @id @default(uuid()) @db.Uuid
  userId       String?  @map("user_id") @db.Uuid
  user         User?    @relation(fields: [userId], references: [id])
  action       String   @db.VarChar(100)
  entityType   String   @map("entity_type") @db.VarChar(50)
  entityId     String   @map("entity_id") @db.VarChar(50)
  previousData Json?    @map("previous_data")
  newData      Json?    @map("new_data")
  reason       String?
  ipAddress    String?  @map("ip_address")
  createdAt    DateTime @default(now()) @map("created_at") @db.Timestamptz

  @@map("audit_logs")
}
`,

  "packages/database/prisma/migrations/0_init/migration.sql": `-- Enable btree_gist extension for PostgreSQL exclusion constraints
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Create Enums
CREATE TYPE "UserRole" AS ENUM (
  'SUPER_ADMIN',
  'ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'FINANCE',
  'OPERATIONS',
  'CONTENT_EDITOR',
  'CUSTOMER'
);

CREATE TYPE "ReservationStatus" AS ENUM (
  'HELD',
  'AWAITING_PAYMENT',
  'CONFIRMED',
  'CANCELED',
  'COMPLETED',
  'EXPIRED'
);

CREATE TYPE "QuoteStatus" AS ENUM (
  'DRAFT',
  'SENT',
  'ACCEPTED',
  'EXPIRED',
  'SUPERSEDED'
);

CREATE TYPE "PaymentStatus" AS ENUM (
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'PARTIALLY_REFUNDED',
  'REFUNDED'
);

-- Create Tables
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "password_hash" TEXT,
    "full_name" TEXT NOT NULL,
    "phone_number" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "created_by_user_id" UUID,
    "mfa_secret" TEXT,
    "is_mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "spaces" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "capacity_seated" INTEGER NOT NULL,
    "capacity_standing" INTEGER NOT NULL,
    "base_price_cents" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "spaces_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reference_number" VARCHAR(16) NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'HELD',
    "hold_expires_at" TIMESTAMPTZ,
    "total_amount_cents" INTEGER NOT NULL,
    "deposit_required_cents" INTEGER NOT NULL,
    "deposit_paid_cents" INTEGER NOT NULL DEFAULT 0,
    "balance_due_cents" INTEGER NOT NULL,
    "confirmed_by_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "start_time" TIMESTAMPTZ NOT NULL,
    "end_time" TIMESTAMPTZ NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "allocations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "QuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "total_cents" INTEGER NOT NULL,
    "deposit_cents" INTEGER NOT NULL,
    "line_items_json" JSONB NOT NULL,
    "terms_content" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "accepted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "provider_session_id" TEXT NOT NULL,
    "provider_payment_intent_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "aggregate_type" VARCHAR(50) NOT NULL,
    "aggregate_id" VARCHAR(50) NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "entity_type" VARCHAR(50) NOT NULL,
    "entity_id" VARCHAR(50) NOT NULL,
    "previous_data" JSONB,
    "new_data" JSONB,
    "reason" TEXT,
    "ip_address" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- Constraints and Indexes
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "spaces_slug_key" ON "spaces"("slug");
CREATE UNIQUE INDEX "reservations_reference_number_key" ON "reservations"("reference_number");
CREATE UNIQUE INDEX "quotes_reservation_id_version_key" ON "quotes"("reservation_id", "version");
CREATE UNIQUE INDEX "payments_provider_session_id_key" ON "payments"("provider_session_id");
CREATE UNIQUE INDEX "payments_provider_payment_intent_id_key" ON "payments"("provider_payment_intent_id");
CREATE UNIQUE INDEX "payments_idempotency_key_key" ON "payments"("idempotency_key");
CREATE INDEX "outbox_events_status_created_at_idx" ON "outbox_events"("status", "created_at");

-- Foreign Keys
ALTER TABLE "users" ADD CONSTRAINT "users_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CRITICAL: PostgreSQL GiST Exclusion Constraint to prevent double-booking at DB level
ALTER TABLE "allocations" ADD CONSTRAINT "no_overlapping_active_allocations"
EXCLUDE USING gist (
  space_id WITH =,
  tstzrange(start_time, end_time) WITH &&
) WHERE (is_active = true);
`,

  "packages/database/src/client.ts": `import { PrismaClient } from '@prisma/client';

declare global {
  var prismaGlobal: PrismaClient | undefined;
}

export const prisma =
  global.prismaGlobal ||
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error']
  });

if (process.env.NODE_ENV !== 'production') {
  global.prismaGlobal = prisma;
}

export * from '@prisma/client';
`,

  "packages/database/src/config.ts": `import dotenv from 'dotenv';
import path from 'node:path';

// Load root .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export interface VenueOperationalConfig {
  holdExpiryHours: number;
  depositRatio: number;
  turnaroundMinutes: number;
  taxRate: number;
}

export function getVenueConfig(): VenueOperationalConfig {
  const holdExpiryHours = parseInt(process.env.VENUE_HOLD_EXPIRY_HOURS || '72', 10);
  const depositRatio = parseFloat(process.env.VENUE_DEPOSIT_RATIO || '0.50');
  const turnaroundMinutes = parseInt(process.env.VENUE_TURNAROUND_MINUTES || '120', 10);
  const taxRate = parseFloat(process.env.VENUE_TAX_RATE || '0.0825');

  if (isNaN(holdExpiryHours) || holdExpiryHours <= 0) {
    throw new Error('Invalid VENUE_HOLD_EXPIRY_HOURS configuration.');
  }
  if (isNaN(depositRatio) || depositRatio < 0 || depositRatio > 1) {
    throw new Error('Invalid VENUE_DEPOSIT_RATIO: Must be between 0.0 and 1.0.');
  }
  if (isNaN(turnaroundMinutes) || turnaroundMinutes < 0) {
    throw new Error('Invalid VENUE_TURNAROUND_MINUTES configuration.');
  }
  if (isNaN(taxRate) || taxRate < 0) {
    throw new Error('Invalid VENUE_TAX_RATE configuration.');
  }

  return {
    holdExpiryHours,
    depositRatio,
    turnaroundMinutes,
    taxRate
  };
}
`,

  "packages/database/src/seed-admin.ts": `import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'node:path';
import { prisma, UserRole } from './client';

// Load root .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function main() {
  const email = process.env.SUPER_ADMIN_EMAIL;
  const password = process.env.SUPER_ADMIN_PASSWORD;
  const fullName = process.env.SUPER_ADMIN_FULL_NAME || 'Venue Owner';

  if (!email || !password) {
    console.error('❌ Missing required environment variables: SUPER_ADMIN_EMAIL or SUPER_ADMIN_PASSWORD');
    console.error('   Please define them in your .env file before bootstrapping.');
    process.exit(1);
  }

  if (password.length < 12) {
    console.error('❌ Password security policy: SUPER_ADMIN_PASSWORD must be at least 12 characters.');
    process.exit(1);
  }

  console.log(\`🌱 Bootstrapping Super Admin account (\${email})...\`);

  const existingSuperAdmin = await prisma.user.findFirst({
    where: { role: UserRole.SUPER_ADMIN }
  });

  if (existingSuperAdmin) {
    console.log(\`⚠️  Super Admin already exists with ID: \${existingSuperAdmin.id} (\${existingSuperAdmin.email}).\`);
    console.log('   Preserving existing account. No changes made.');
    return;
  }

  const existingEmail = await prisma.user.findUnique({
    where: { email }
  });

  if (existingEmail) {
    console.error(\`❌ A user already exists with email \${email} but does not hold the SUPER_ADMIN role.\`);
    process.exit(1);
  }

  const saltRounds = 12;
  const passwordHash = await bcrypt.hash(password, saltRounds);

  const superAdmin = await prisma.user.create({
    data: {
      email,
      fullName,
      passwordHash,
      role: UserRole.SUPER_ADMIN,
      isMfaEnabled: false
    }
  });

  console.log('✅ Super Admin bootstrapped successfully!');
  console.log(\`   ID: \${superAdmin.id}\`);
  console.log(\`   Role: \${superAdmin.role}\`);
  console.log(\`   Email: \${superAdmin.email}\`);
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed with error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
`,
};

function main() {
  console.log("====================================================");
  console.log("EventHall — Batch 1 Manifest Apply Script");
  console.log("====================================================");

  const filesToWrite = Object.keys(manifest);
  console.log(`Planned targets (${filesToWrite.length} files):`);
  filesToWrite.forEach((f) => console.log(`  - ${f}`));

  // Check for path traversal and existing files
  const existingFiles = [];
  for (const relativePath of filesToWrite) {
    if (relativePath.includes("..") || path.isAbsolute(relativePath)) {
      console.error(
        `❌ Security rejection: path "${relativePath}" traverses root.`,
      );
      process.exit(1);
    }
    const fullPath = path.resolve(rootDir, relativePath);
    if (fs.existsSync(fullPath)) {
      existingFiles.push(relativePath);
    }
  }

  if (existingFiles.length > 0 && !isForce && !isDryRun) {
    console.error("\n❌ The following target files already exist:");
    existingFiles.forEach((f) => console.error(`  ! ${f}`));
    console.error("\nAborting write to prevent data loss.");
    console.error(
      'Re-run with "--force" to overwrite (creates .bak_<timestamp> backups) or delete them first.',
    );
    process.exit(1);
  }

  if (isDryRun) {
    console.log("\n[DRY RUN] No files were written. Validation passed.");
    process.exit(0);
  }

  const timestamp = Date.now();

  for (const [relativePath, content] of Object.entries(manifest)) {
    const fullPath = path.resolve(rootDir, relativePath);
    const parentDir = path.dirname(fullPath);

    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    if (fs.existsSync(fullPath) && isForce) {
      const backupPath = `${fullPath}.bak_${timestamp}`;
      fs.copyFileSync(fullPath, backupPath);
      console.log(
        `📦 Backed up existing: ${relativePath} -> ${path.basename(backupPath)}`,
      );
    }

    fs.writeFileSync(fullPath, content, { encoding: "utf8" });
    console.log(`✅ Wrote: ${relativePath}`);
  }

  console.log("\n✨ Batch 1 applied successfully.");
}

main();
