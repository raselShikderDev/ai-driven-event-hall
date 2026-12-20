-- Public inquiry intake only. This does not create a hold, allocation, or reservation.
-- CHECK constraints below are intentional custom SQL. Prisma schema does not represent them.
CREATE TYPE "InquiryStatus" AS ENUM ('new', 'reviewing', 'quoted', 'converted', 'closed');

CREATE TABLE "Inquiry" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reference" TEXT NOT NULL,
    "idempotencyScope" TEXT,
    "idempotencyKey" TEXT,
    "requestFingerprint" TEXT NOT NULL,
    "status" "InquiryStatus" NOT NULL DEFAULT 'new',
    "eventType" TEXT NOT NULL,
    "preferredStart" TIMESTAMPTZ(6) NOT NULL,
    "preferredEnd" TIMESTAMPTZ(6) NOT NULL,
    "guestCount" INTEGER NOT NULL,
    "spaceSlug" TEXT,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT,
    "eventDescription" TEXT NOT NULL,
    "termsAccepted" BOOLEAN NOT NULL,
    "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
    "availability" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Inquiry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Inquiry_termsAccepted_check" CHECK ("termsAccepted" = true),
    CONSTRAINT "Inquiry_guestCount_check" CHECK ("guestCount" > 0),
    CONSTRAINT "Inquiry_time_check" CHECK ("preferredEnd" > "preferredStart"),
    CONSTRAINT "Inquiry_availability_check" CHECK ("availability" IN ('unchecked', 'open', 'overlap'))
);

CREATE UNIQUE INDEX "Inquiry_reference_key" ON "Inquiry"("reference");
CREATE UNIQUE INDEX "Inquiry_idempotencyScope_idempotencyKey_key" ON "Inquiry"("idempotencyScope", "idempotencyKey");
CREATE INDEX "Inquiry_status_createdAt_idx" ON "Inquiry"("status", "createdAt");

CREATE TABLE "InquiryOutbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "inquiryId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMPTZ(6),
    CONSTRAINT "InquiryOutbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InquiryOutbox_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "Inquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "InquiryOutbox_publishedAt_createdAt_idx" ON "InquiryOutbox"("publishedAt", "createdAt");
