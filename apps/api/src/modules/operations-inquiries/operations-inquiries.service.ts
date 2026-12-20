import { prisma } from '@eventhall/database';
import type { StaffInquiryStatus, StaffInquiryStatusBody } from '@eventhall/shared-types';

// Staff review only. This module must not create a hold, reservation, quote, or payment.

export interface InquiryRow {
  id: string;
  reference: string;
  status: StaffInquiryStatus;
  eventType: string;
  preferredStart: Date;
  preferredEnd: Date;
  guestCount: number;
  spaceSlug: string | null;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  eventDescription: string;
  termsAccepted: boolean;
  marketingConsent: boolean;
  availability: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface InquiryListFilter {
  status?: StaffInquiryStatus;
  limit: number;
}

export interface OperationsInquiryRepository {
  list(filter: InquiryListFilter): Promise<InquiryRow[]>;
  findById(id: string): Promise<InquiryRow | null>;
  updateStatus(id: string, status: StaffInquiryStatus): Promise<InquiryRow | null>;
}

export type StatusDecision = 'noop' | 'apply' | 'reject';

export function nextInquiryStatus(
  current: StaffInquiryStatus,
  requested: StaffInquiryStatusBody['status']
): StatusDecision {
  if (current === requested) return 'noop';
  if (current === 'new' && (requested === 'reviewing' || requested === 'closed')) return 'apply';
  if (current === 'reviewing' && requested === 'closed') return 'apply';
  return 'reject';
}

export async function listStaffInquiries(
  repository: OperationsInquiryRepository,
  filter: InquiryListFilter
): Promise<InquiryRow[]> {
  return repository.list(filter);
}

export async function getStaffInquiry(
  repository: OperationsInquiryRepository,
  id: string
): Promise<InquiryRow | null> {
  return repository.findById(id);
}

export async function changeStaffInquiryStatus(
  repository: OperationsInquiryRepository,
  id: string,
  requested: StaffInquiryStatusBody['status']
): Promise<
  | { kind: 'not_found' }
  | { kind: 'conflict' }
  | { kind: 'ok'; inquiry: InquiryRow }
> {
  const current = await repository.findById(id);
  if (!current) return { kind: 'not_found' };
  const decision = nextInquiryStatus(current.status, requested);
  if (decision === 'reject') return { kind: 'conflict' };
  if (decision === 'noop') return { kind: 'ok', inquiry: current };
  const updated = await repository.updateStatus(id, requested);
  if (!updated) return { kind: 'not_found' };
  return { kind: 'ok', inquiry: updated };
}

type InquiryDelegate = {
  findMany(args: unknown): Promise<InquiryRow[]>;
  findUnique(args: unknown): Promise<InquiryRow | null>;
  update(args: unknown): Promise<InquiryRow>;
};

type DatabaseClient = { inquiry: InquiryDelegate };
const db = prisma as unknown as DatabaseClient;

const INQUIRY_SELECT = {
  id: true,
  reference: true,
  status: true,
  eventType: true,
  preferredStart: true,
  preferredEnd: true,
  guestCount: true,
  spaceSlug: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  eventDescription: true,
  termsAccepted: true,
  marketingConsent: true,
  availability: true,
  createdAt: true,
  updatedAt: true
} as const;

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function mapRow(row: InquiryRow): InquiryRow {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    eventType: row.eventType,
    preferredStart: asDate(row.preferredStart),
    preferredEnd: asDate(row.preferredEnd),
    guestCount: row.guestCount,
    spaceSlug: row.spaceSlug,
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    eventDescription: row.eventDescription,
    termsAccepted: row.termsAccepted,
    marketingConsent: row.marketingConsent,
    availability: row.availability,
    createdAt: asDate(row.createdAt),
    updatedAt: asDate(row.updatedAt)
  };
}

export const prismaOperationsInquiryRepository: OperationsInquiryRepository = {
  async list(filter) {
    const rows = await db.inquiry.findMany({
      where: filter.status ? { status: filter.status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: filter.limit,
      select: INQUIRY_SELECT
    });
    return rows.map(mapRow);
  },
  async findById(id) {
    const row = await db.inquiry.findUnique({ where: { id }, select: INQUIRY_SELECT });
    return row ? mapRow(row) : null;
  },
  async updateStatus(id, status) {
    try {
      const row = await db.inquiry.update({
        where: { id },
        data: { status },
        select: INQUIRY_SELECT
      });
      return mapRow(row);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'P2025') return null;
      throw error;
    }
  }
};
