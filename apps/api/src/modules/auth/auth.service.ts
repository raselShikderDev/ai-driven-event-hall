import jwt from 'jsonwebtoken';
import { AuthTokenPayload, AuthTokenPayloadSchema } from '@eventhall/shared-types';
import { apiConfig } from '../../config';

export function signToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, apiConfig.jwtSecret, {
    expiresIn: apiConfig.jwtExpiresIn as jwt.SignOptions['expiresIn']
  });
}

export function verifyToken(rawToken: string): AuthTokenPayload {
  const decoded = jwt.verify(rawToken, apiConfig.jwtSecret);
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new Error('JWT payload must be an object.');
  }

  // Validate only EventHall application claims. jsonwebtoken adds registered
  // claims such as iat and exp; strict shared Zod schemas should not reject them.
  const applicationClaims = {
    sub: decoded.sub,
    email: decoded.email,
    role: decoded.role,
    fullName: decoded.fullName
  };

  return AuthTokenPayloadSchema.parse(applicationClaims);
}
