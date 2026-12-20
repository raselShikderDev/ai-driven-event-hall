import { z } from 'zod';

export const InquiryStatusSchema = z.enum(['new', 'reviewing', 'quoted', 'converted', 'closed']);

export const CreateInquiryRequestSchema = z.object({
  eventType: z.string().trim().min(1).max(80),
  preferredStart: z.string().datetime({ offset: true }),
  preferredEnd: z.string().datetime({ offset: true }),
  guestCount: z.number().int().positive().max(100000),
  spaceSlug: z.string().trim().min(1).max(120).optional(),
  contactName: z.string().trim().min(1).max(120),
  contactEmail: z.string().trim().email().max(254),
  contactPhone: z.string().trim().min(7).max(30).optional(),
  eventDescription: z.string().trim().min(1).max(2000),
  termsAccepted: z.literal(true),
  marketingConsent: z.boolean().optional(),
  companyWebsite: z.string().trim().max(200).optional()
}).strict();

export const InquiryAcknowledgementSchema = z.object({
  reference: z.string().min(1),
  status: InquiryStatusSchema,
  dateReserved: z.literal(false),
  availability: z.enum(['unchecked', 'open', 'overlap']),
  replayed: z.boolean(),
  message: z.string().min(1)
}).strict();

export type CreateInquiryRequest = z.infer<typeof CreateInquiryRequestSchema>;
export type InquiryAcknowledgement = z.infer<typeof InquiryAcknowledgementSchema>;
