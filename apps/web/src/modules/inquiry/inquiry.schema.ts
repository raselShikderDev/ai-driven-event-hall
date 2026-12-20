import { z } from 'zod';

export const EVENT_TYPE_OPTIONS = [
  'Wedding / Reception',
  'Corporate Conference',
  'Gala / Fundraiser',
  'Private Celebration',
  'Workshop / Seminar',
  'Other'
] as const;

export const InquiryFormSchema = z
  .object({
    spaceSlug: z.string().trim().max(120).optional().default(''),
    eventType: z
      .string()
      .trim()
      .min(2, 'Please select or specify an event type.')
      .max(80, 'Event type must be 80 characters or fewer.'),
    eventDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Please select a valid event date.'),
    startTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'Please enter a valid start time.'),
    endTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'Please enter a valid end time.'),
    guestCount: z.coerce
      .number({ invalid_type_error: 'Please enter a valid guest count.' })
      .int('Guest count must be a whole number.')
      .min(1, 'Guest count must be at least 1.')
      .max(50000, 'Guest count cannot exceed 50,000.'),
    contactName: z
      .string()
      .trim()
      .min(2, 'Please enter your full name.')
      .max(120, 'Name must be 120 characters or fewer.'),
    contactEmail: z
      .string()
      .trim()
      .email('Please enter a valid email address.')
      .max(200, 'Email must be 200 characters or fewer.'),
    contactPhone: z.string().trim().max(40, 'Phone number is too long.').optional().default(''),
    eventDescription: z
      .string()
      .trim()
      .min(10, 'Please share at least 10 characters about your event.')
      .max(2000, 'Description must be 2,000 characters or fewer.'),
    termsAccepted: z
      .boolean()
      .refine((value) => value === true, {
        message: 'You must acknowledge the inquiry terms before submitting.'
      }),
    marketingConsent: z.boolean().default(false),
    companyWebsite: z.string().max(200).optional().default('')
  })
  .superRefine((values, ctx) => {
    const start = parseLocalDateTime(values.eventDate, values.startTime);
    const end = parseLocalDateTime(values.eventDate, values.endTime);
    if (!start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['startTime'],
        message: 'Start date and time are invalid.'
      });
      return;
    }
    if (!end) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endTime'],
        message: 'End date and time are invalid.'
      });
      return;
    }
    if (end.getTime() <= start.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endTime'],
        message: 'End time must be after start time.'
      });
    }
  });

export type InquiryFormValues = z.infer<typeof InquiryFormSchema>;

export interface InquiryApiPayload {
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
  marketingConsent: boolean;
  companyWebsite: string;
}

export interface InquirySpaceOption {
  id: string;
  name: string;
  slug: string;
  capacitySeated: number;
  capacityStanding: number;
  isActive: boolean;
}

export interface InquirySubmissionResult {
  id?: string;
  reference: string;
  status: string;
  availability: string;
  reserved: false;
}

export function parseLocalDateTime(dateStr: string, timeStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return null;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  const dt = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

export function formatLocalOffsetIso(dateStr: string, timeStr: string): string {
  const dt = parseLocalDateTime(dateStr, timeStr);
  if (!dt) {
    throw new Error('Cannot format invalid date or time.');
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMinutes = -dt.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMinutes);
  const offsetHours = pad(Math.floor(absOffset / 60));
  const offsetMins = pad(absOffset % 60);
  return (
    dt.getFullYear() +
    '-' +
    pad(dt.getMonth() + 1) +
    '-' +
    pad(dt.getDate()) +
    'T' +
    pad(dt.getHours()) +
    ':' +
    pad(dt.getMinutes()) +
    ':00' +
    sign +
    offsetHours +
    ':' +
    offsetMins
  );
}

export function buildInquiryPayload(values: InquiryFormValues): InquiryApiPayload {
  const payload: InquiryApiPayload = {
    eventType: values.eventType.trim(),
    preferredStart: formatLocalOffsetIso(values.eventDate, values.startTime),
    preferredEnd: formatLocalOffsetIso(values.eventDate, values.endTime),
    guestCount: values.guestCount,
    contactName: values.contactName.trim(),
    contactEmail: values.contactEmail.trim(),
    eventDescription: values.eventDescription.trim(),
    termsAccepted: true,
    marketingConsent: Boolean(values.marketingConsent),
    companyWebsite: values.companyWebsite ? values.companyWebsite : ''
  };
  const cleanSpace = values.spaceSlug?.trim();
  if (cleanSpace) {
    payload.spaceSlug = cleanSpace;
  }
  const cleanPhone = values.contactPhone?.trim();
  if (cleanPhone) {
    payload.contactPhone = cleanPhone;
  }
  return payload;
}

export function computePayloadFingerprint(payload: InquiryApiPayload): string {
  return JSON.stringify([
    payload.eventType,
    payload.preferredStart,
    payload.preferredEnd,
    payload.guestCount,
    payload.spaceSlug ?? '',
    payload.contactName,
    payload.contactEmail,
    payload.contactPhone ?? '',
    payload.eventDescription,
    payload.termsAccepted,
    payload.marketingConsent
  ]);
}

const RawInquiryRecordSchema = z
  .object({
    id: z.string().optional(),
    reference: z.string().min(1),
    status: z.string().min(1).default('new'),
    availability: z.string().min(1).default('pending_review')
  })
  .passthrough();

export function normalizeInquiryResponse(data: unknown): InquirySubmissionResult {
  const wrapped = z.object({ inquiry: RawInquiryRecordSchema }).passthrough().safeParse(data);
  const record = wrapped.success ? wrapped.data.inquiry : RawInquiryRecordSchema.parse(data);
  return {
    id: record.id,
    reference: record.reference,
    status: record.status,
    availability: record.availability,
    reserved: false
  };
}
