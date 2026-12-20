import { Router } from 'express';
import { requireAuth, requireSuperAdmin } from '../auth/auth.middleware';
import { provisionStaffHandler, listStaffHandler } from './owner-staff.controller';

export const ownerRouter = Router();

// Strictly enforce Super Admin only for all owner endpoints
ownerRouter.use(requireAuth);
ownerRouter.use(requireSuperAdmin);

ownerRouter.post('/staff', provisionStaffHandler);
ownerRouter.get('/staff', listStaffHandler);
