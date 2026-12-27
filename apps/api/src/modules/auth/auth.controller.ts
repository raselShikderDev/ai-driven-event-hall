import type { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '@eventhall/database';
import { LoginRequestSchema, LoginResponseSchema } from '@eventhall/shared-types';
import { apiConfig } from '../../config';
import { signToken } from './auth.service';

export async function loginHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')
        }
      });
      return;
    }

    const { email, password } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });

    if (!user || !user.passwordHash) {
      res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
      return;
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.'
        }
      });
      return;
    }

    const tokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName
    };

    const token = signToken(tokenPayload);

    res.cookie(apiConfig.cookieName, token, {
      httpOnly: true,
      secure: apiConfig.isProduction,
      // Cross-origin (Vercel → Railway) requires sameSite=none so the browser sends
      // the cookie on cross-site requests. Local (same-origin) keeps 'lax' for CSRF protection.
      sameSite: apiConfig.corsOrigin ? 'none' : 'lax',
      path: '/'
    });

    const responseBody = LoginResponseSchema.parse({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role
      }
    });

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
}

export async function meHandler(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' }
    });
    return;
  }

  res.status(200).json({
    user: {
      id: req.user.sub,
      email: req.user.email,
      fullName: req.user.fullName,
      role: req.user.role
    }
  });
}

export async function logoutHandler(_req: Request, res: Response): Promise<void> {
  res.clearCookie(apiConfig.cookieName, {
    httpOnly: true,
    path: '/',
    sameSite: apiConfig.corsOrigin ? 'none' : 'lax'
  });
  res.status(200).json({ message: 'Logged out successfully.' });
}
