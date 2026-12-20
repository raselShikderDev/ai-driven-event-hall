import { Router } from 'express';
import { loginHandler, meHandler, logoutHandler } from './auth.controller';
import { requireAuth } from './auth.middleware';

export const authRouter = Router();

authRouter.post('/login', loginHandler);
authRouter.get('/me', requireAuth, meHandler);
authRouter.post('/logout', requireAuth, logoutHandler);
