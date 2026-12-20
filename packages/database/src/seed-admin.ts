import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'node:path';
import { prisma, UserRole } from './client';

// Load root .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function main() {
  const email = process.env.SUPER_ADMIN_EMAIL;
  const password = process.env.SUPER_ADMIN_PASSWORD;
  const fullName = process.env.SUPER_ADMIN_FULL_NAME || 'Venue Owner';

  if (!email || !password) {
    console.error('❌ Missing required environment variables: SUPER_ADMIN_EMAIL or SUPER_ADMIN_PASSWORD');
    console.error('   Please define them in your .env file before bootstrapping.');
    process.exit(1);
  }

  if (password.length < 12) {
    console.error('❌ Password security policy: SUPER_ADMIN_PASSWORD must be at least 12 characters.');
    process.exit(1);
  }

  console.log(`🌱 Bootstrapping Super Admin account (${email})...`);

  const existingSuperAdmin = await prisma.user.findFirst({
    where: { role: UserRole.SUPER_ADMIN }
  });

  if (existingSuperAdmin) {
    console.log(`⚠️  Super Admin already exists with ID: ${existingSuperAdmin.id} (${existingSuperAdmin.email}).`);
    console.log('   Preserving existing account. No changes made.');
    return;
  }

  const existingEmail = await prisma.user.findUnique({
    where: { email }
  });

  if (existingEmail) {
    console.error(`❌ A user already exists with email ${email} but does not hold the SUPER_ADMIN role.`);
    process.exit(1);
  }

  const saltRounds = 12;
  const passwordHash = await bcrypt.hash(password, saltRounds);

  const superAdmin = await prisma.user.create({
    data: {
      email,
      fullName,
      passwordHash,
      role: UserRole.SUPER_ADMIN,
      isMfaEnabled: false
    }
  });

  console.log('✅ Super Admin bootstrapped successfully!');
  console.log(`   ID: ${superAdmin.id}`);
  console.log(`   Role: ${superAdmin.role}`);
  console.log(`   Email: ${superAdmin.email}`);
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed with error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
