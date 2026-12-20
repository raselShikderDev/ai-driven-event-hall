import { z } from 'zod';

export const UserRoleSchema = z.enum([
  'SUPER_ADMIN',
  'ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'FINANCE',
  'OPERATIONS',
  'CONTENT_EDITOR',
  'CUSTOMER'
]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const StaffRoleSchema = z.enum([
  'ADMIN',
  'VENUE_MANAGER',
  'COORDINATOR',
  'FINANCE',
  'OPERATIONS',
  'CONTENT_EDITOR'
]);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
}).strict();
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthenticatedUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  role: UserRoleSchema
}).strict();
export type AuthenticatedUser = z.infer<typeof AuthenticatedUserSchema>;

export const AuthTokenPayloadSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  role: UserRoleSchema,
  fullName: z.string().min(1)
}).strict();
export type AuthTokenPayload = z.infer<typeof AuthTokenPayloadSchema>;

export const LoginResponseSchema = z.object({
  user: AuthenticatedUserSchema
}).strict();
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const ProvisionStaffRequestSchema = z.object({
  email: z.string().email(),
  fullName: z.string().trim().min(2),
  role: StaffRoleSchema,
  temporaryPassword: z.string().min(12),
  phoneNumber: z.string().trim().min(7).max(20).optional()
}).strict();
export type ProvisionStaffRequest = z.infer<typeof ProvisionStaffRequestSchema>;

export const StaffSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  role: StaffRoleSchema,
  phoneNumber: z.string().nullable().optional(),
  createdAt: z.string().datetime()
}).strict();
export type StaffSummary = z.infer<typeof StaffSummarySchema>;

export const ProvisionStaffResponseSchema = z.object({
  message: z.string().min(1),
  staff: StaffSummarySchema
}).strict();
export type ProvisionStaffResponse = z.infer<typeof ProvisionStaffResponseSchema>;

export const StaffListResponseSchema = z.object({
  staff: z.array(StaffSummarySchema)
}).strict();
export type StaffListResponse = z.infer<typeof StaffListResponseSchema>;
