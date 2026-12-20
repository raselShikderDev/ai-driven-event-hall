import { z } from 'zod';

export const StaffInquiryStatusSchema = z.enum(['new', 'reviewing', 'quoted', 'converted', 'closed']);

export const StaffInquirySummarySchema = z.object({
  id: z.string().uuid(),
  reference: z.string().min(1),
  status: StaffInquiryStatusSchema,
  eventType: z.string().min(1),
  preferredStart: z.string().datetime({ offset: true }),
  preferredEnd: z.string().datetime({ offset: true }),
  guestCount: z.number().int().positive(),
  spaceSlug: z.string().min(1).nullable(),
  contactName: z.string().min(1),
  availability: z.string().min(1),
  createdAt: z.string().datetime({ offset: true })
}).strict();

export const StaffInquiryListResponseSchema = z.object({
  inquiries: z.array(StaffInquirySummarySchema)
}).strict();

export const StaffInquiryDetailSchema = StaffInquirySummarySchema.extend({
  contactEmail: z.string().email(),
  contactPhone: z.string().min(1).nullable(),
  eventDescription: z.string().min(1),
  termsAccepted: z.boolean(),
  marketingConsent: z.boolean(),
  updatedAt: z.string().datetime({ offset: true })
}).strict();

export const StaffInquiryStatusBodySchema = z.object({
  status: z.enum(['reviewing', 'closed'])
}).strict();

export type StaffInquiryStatus = z.infer<typeof StaffInquiryStatusSchema>;
export type StaffInquirySummary = z.infer<typeof StaffInquirySummarySchema>;
export type StaffInquiryDetail = z.infer<typeof StaffInquiryDetailSchema>;
export type StaffInquiryStatusBody = z.infer<typeof StaffInquiryStatusBodySchema>;
