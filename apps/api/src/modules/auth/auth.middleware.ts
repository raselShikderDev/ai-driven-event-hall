import type { Request, Response, NextFunction } from 'express';
import { UserRole, AuthTokenPayload } from '@eventhall/shared-types';
import { apiConfig } from '../../config';
import { verifyToken } from './auth.service';

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

export function extractAuthToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (req.cookies && req.cookies[apiConfig.cookieName]) {
    return req.cookies[apiConfig.cookieName];
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractAuthToken(req);
  if (!token) {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication is required to access this resource.'
      }
    });
    return;
  }

  try {
    const payload = verifyToken(token);
    req.user = payload;
    next();
  } catch (_err) {
    res.status(401).json({
      error: {
        code: 'INVALID_TOKEN',
        message: 'The authentication token is invalid or has expired.'
      }
    });
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication is required.'
        }
      });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Insufficient privileges for this operation.'
        }
      });
      return;
    }

    next();
  };
}

export const requireSuperAdmin = requireRole(['SUPER_ADMIN']);
