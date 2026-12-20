import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@eventhall/database';
import { checkAvailability, type SpacesRepository } from '../spaces/spaces.service';

export const INQUIRY_IDEMPOTENCY_SCOPE = 'inquiry.create';
export type InquiryAvailability = 'unchecked' | 'open' | 'overlap';
export type InquiryStatus = 'new' | 'reviewing' | 'quoted' | 'converted' | 'closed';

export interface InquiryRecord {
  id: string;
  reference: string;
  status: InquiryStatus;
  availability: InquiryAvailability;
  requestFingerprint: string;
  idempotencyKey: string | null;
}

export interface CreateInquiryInput {
  eventType: string;
  preferredStart: string;
  preferredEnd: string;
  guestCount: number;
  spaceSlug?: string;
  contactName: string;
  contactEmail: string;
  contactPhone?: string;
  eventDescription: string;
  termsAccepted: true;
  marketingConsent?: boolean;
}

export interface InquiryWrite {
  reference: string;
  idempotencyKey: string | null;
  requestFingerprint: string;
  eventType: string;
  preferredStart: Date;
  preferredEnd: Date;
  guestCount: number;
  spaceSlug: string | null;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  eventDescription: string;
  termsAccepted: true;
  marketingConsent: boolean;
  availability: InquiryAvailability;
  outboxType: 'inquiry.received';
  outboxPayload: Record<string, unknown>;
}

export interface InquiryRepository {
  findByIdempotencyKey(key: string): Promise<InquiryRecord | null>;
  createInquiry(input: InquiryWrite): Promise<InquiryRecord>;
}

function isWholeNumber(value: string): boolean {
  if (value.length === 0) return false;
  for (const char of value) {
    if (char < '0' || char > '9') return false;
  }
  return true;
}

function isIdempotencyKey(value: string): boolean {
  if (value.length < 8 || value.length > 80) return false;
  for (const char of value) {
    const ok = (char >= 'a' && char <= 'z')
      || (char >= 'A' && char <= 'Z')
      || (char >= '0' && char <= '9')
      || char === '.'
      || char === '_'
      || char === ':'
      || char === '-';
    if (!ok) return false;
  }
  return true;
}

export function readIdempotencyKey(raw: string | undefined): { ok: true; key: string | null } | { ok: false } {
  if (raw === undefined || raw.trim() === '') return { ok: true, key: null };
  const key = raw.trim();
  if (!isIdempotencyKey(key)) return { ok: false };
  return { ok: true, key };
}

export function fingerprintInquiry(input: CreateInquiryInput): string {
  return createHash('sha256').update(JSON.stringify({
    contactEmail: input.contactEmail,
    contactName: input.contactName,
    contactPhone: input.contactPhone ?? null,
    eventDescription: input.eventDescription,
    eventType: input.eventType,
    guestCount: input.guestCount,
    marketingConsent: input.marketingConsent ?? false,
    preferredEnd: input.preferredEnd,
    preferredStart: input.preferredStart,
    spaceSlug: input.spaceSlug ?? null,
    termsAccepted: true
  })).digest('hex');
}

export function createInquiryReference(bytes: () => Buffer = () => randomBytes(4)): string {
  return 'INQ-' + bytes().toString('hex').toUpperCase();
}

export function readInquiryResponseTargetHours(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.VENUE_INQUIRY_RESPONSE_TARGET_HOURS;
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!isWholeNumber(trimmed)) {
    throw new Error('VENUE_INQUIRY_RESPONSE_TARGET_HOURS must be a whole number of hours when set.');
  }
  const hours = Number(trimmed);
  if (hours < 1 || hours > 720) {
    throw new Error('VENUE_INQUIRY_RESPONSE_TARGET_HOURS must be from 1 to 720 when set.');
  }
  return hours;
}

export function acknowledgementMessage(availability: InquiryAvailability, targetHours: number | undefined): string {
  const base = 'Your request was received. This inquiry does not reserve the date.';
  const fit = availability === 'open'
    ? ' The requested time is currently open, but it is not held.'
    : availability === 'overlap'
      ? ' The requested time is not currently open. Staff can suggest another time or space.'
      : ' No space was selected, so availability was not checked.';
  const target = targetHours === undefined ? '' : ' Configured review target: ' + String(targetHours) + ' hours.';
  return base + fit + target;
}

export async function submitInquiry(
  inquiries: InquiryRepository,
  spaces: SpacesRepository,
  input: CreateInquiryInput,
  idempotencyHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): Promise<
  | { status: 'invalid_idempotency_key' }
  | { status: 'invalid_range' }
  | { status: 'not_found' }
  | { status: 'capacity' }
  | { status: 'idempotency_conflict' }
  | { status: 'ok'; replayed: boolean; inquiry: InquiryRecord; message: string }
> {
  const keyResult = readIdempotencyKey(idempotencyHeader);
  if (!keyResult.ok) return { status: 'invalid_idempotency_key' };

  const fingerprint = fingerprintInquiry(input);
  if (keyResult.key) {
    const existing = await inquiries.findByIdempotencyKey(keyResult.key);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) return { status: 'idempotency_conflict' };
      return {
        status: 'ok',
        replayed: true,
        inquiry: existing,
        message: acknowledgementMessage(existing.availability, readInquiryResponseTargetHours(env))
      };
    }
  }

  const start = new Date(input.preferredStart);
  const end = new Date(input.preferredEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return { status: 'invalid_range' };
  }

  let availability: InquiryAvailability = 'unchecked';
  if (input.spaceSlug) {
    const space = await spaces.findActiveSpaceBySlug(input.spaceSlug);
    if (!space) return { status: 'not_found' };
    if (input.guestCount > Math.max(space.capacitySeated, space.capacityStanding)) return { status: 'capacity' };
    const fit = await checkAvailability(spaces, input.spaceSlug, start, end, env);
    if (fit.status === 'not_found') return { status: 'not_found' };
    if (fit.status === 'invalid_range') return { status: 'invalid_range' };
    availability = fit.available ? 'open' : 'overlap';
  }

  const reference = createInquiryReference();
  const created = await inquiries.createInquiry({
    reference,
    idempotencyKey: keyResult.key,
    requestFingerprint: fingerprint,
    eventType: input.eventType,
    preferredStart: start,
    preferredEnd: end,
    guestCount: input.guestCount,
    spaceSlug: input.spaceSlug ?? null,
    contactName: input.contactName,
    contactEmail: input.contactEmail,
    contactPhone: input.contactPhone ?? null,
    eventDescription: input.eventDescription,
    termsAccepted: true,
    marketingConsent: input.marketingConsent ?? false,
    availability,
    outboxType: 'inquiry.received',
    outboxPayload: {
      reference,
      type: 'inquiry.received',
      dateReserved: false,
      availability
    }
  });

  return {
    status: 'ok',
    replayed: false,
    inquiry: created,
    message: acknowledgementMessage(availability, readInquiryResponseTargetHours(env))
  };
}

type CreatedRow = {
  id: string;
  reference: string;
  status: InquiryStatus;
  availability: string;
  requestFingerprint: string;
  idempotencyKey: string | null;
};

type InquiryDelegate = {
  findUnique(args: unknown): Promise<CreatedRow | null>;
  create(args: unknown): Promise<CreatedRow>;
};

type DatabaseClient = {
  inquiry: InquiryDelegate;
  $transaction<T>(fn: (tx: { inquiry: InquiryDelegate; inquiryOutbox: { create(args: unknown): Promise<unknown> } }) => Promise<T>): Promise<T>;
};

const db = prisma as unknown as DatabaseClient;

function asAvailability(value: string): InquiryAvailability {
  if (value === 'unchecked' || value === 'open' || value === 'overlap') return value;
  throw new Error('Stored inquiry availability is invalid.');
}

function toRecord(row: CreatedRow): InquiryRecord {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    availability: asAvailability(row.availability),
    requestFingerprint: row.requestFingerprint,
    idempotencyKey: row.idempotencyKey
  };
}

function idempotencyWhere(key: string) {
  return {
    idempotencyScope_idempotencyKey: {
      idempotencyScope: INQUIRY_IDEMPOTENCY_SCOPE,
      idempotencyKey: key
    }
  };
}

export const prismaInquiryRepository: InquiryRepository = {
  async findByIdempotencyKey(key) {
    const row = await db.inquiry.findUnique({ where: idempotencyWhere(key) });
    return row ? toRecord(row) : null;
  },
  async createInquiry(input) {
    try {
      const row = await db.$transaction(async (tx) => {
        const created = await tx.inquiry.create({
          data: {
            reference: input.reference,
            idempotencyScope: input.idempotencyKey ? INQUIRY_IDEMPOTENCY_SCOPE : null,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: input.requestFingerprint,
            status: 'new',
            eventType: input.eventType,
            preferredStart: input.preferredStart,
            preferredEnd: input.preferredEnd,
            guestCount: input.guestCount,
            spaceSlug: input.spaceSlug,
            contactName: input.contactName,
            contactEmail: input.contactEmail,
            contactPhone: input.contactPhone,
            eventDescription: input.eventDescription,
            termsAccepted: true,
            marketingConsent: input.marketingConsent,
            availability: input.availability
          }
        });
        await tx.inquiryOutbox.create({
          data: {
            inquiryId: created.id,
            type: input.outboxType,
            payload: input.outboxPayload
          }
        });
        return created;
      });
      return toRecord(row);
    } catch (error) {
      const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
      if (code === 'P2002' && input.idempotencyKey) {
        const existing = await db.inquiry.findUnique({ where: idempotencyWhere(input.idempotencyKey) });
        if (existing && existing.requestFingerprint === input.requestFingerprint) return toRecord(existing);
      }
      throw error;
    }
  }
};
