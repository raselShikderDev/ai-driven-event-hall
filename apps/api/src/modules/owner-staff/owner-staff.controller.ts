import type { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '@eventhall/database';
import {
  ProvisionStaffRequestSchema,
  ProvisionStaffResponseSchema,
  StaffListResponseSchema
} from '@eventhall/shared-types';

export async function provisionStaffHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = ProvisionStaffRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')
        }
      });
      return;
    }

    const { email, fullName, role, temporaryPassword, phoneNumber } = parsed.data;

    const existing = await prisma.user.findUnique({
      where: { email: email.toLowerCase() }
    });

    if (existing) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'A user with this email address already exists.'
        }
      });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(temporaryPassword, salt);

    const createdStaff = await prisma.$transaction(async (tx) => {
      const staff = await tx.user.create({
        data: {
          email: email.toLowerCase(),
          fullName,
          role,
          passwordHash,
          phoneNumber: phoneNumber || null,
          createdByUserId: req.user!.sub
        }
      });

      await tx.auditLog.create({
        data: {
          userId: req.user!.sub,
          action: 'STAFF_PROVISIONED',
          entityType: 'User',
          entityId: staff.id,
          newData: {
            email: staff.email,
            role: staff.role,
            fullName: staff.fullName
          },
          reason: 'Initial staff provisioning by Super Admin',
          ipAddress: req.ip || null
        }
      });

      return staff;
    });

    const body = ProvisionStaffResponseSchema.parse({
      message: 'Staff account provisioned successfully.',
      staff: {
        id: createdStaff.id,
        email: createdStaff.email,
        fullName: createdStaff.fullName,
        role: createdStaff.role as any,
        phoneNumber: createdStaff.phoneNumber,
        createdAt: createdStaff.createdAt.toISOString()
      }
    });

    res.status(201).json(body);
  } catch (error) {
    next(error);
  }
}

export async function listStaffHandler(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const staffMembers = await prisma.user.findMany({
      where: {
        role: {
          notIn: ['CUSTOMER', 'SUPER_ADMIN']
        }
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        phoneNumber: true,
        createdAt: true
      }
    });

    const body = StaffListResponseSchema.parse({
      staff: staffMembers.map((m) => ({
        id: m.id,
        email: m.email,
        fullName: m.fullName,
        role: m.role as any,
        phoneNumber: m.phoneNumber,
        createdAt: m.createdAt.toISOString()
      }))
    });

    res.status(200).json(body);
  } catch (error) {
    next(error);
  }
}
