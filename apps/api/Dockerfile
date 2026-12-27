# syntax=docker/dockerfile:1
# EventHall API — Railway service
FROM node:20-alpine AS base
WORKDIR /app

# 1. Install dependencies (workspace root + lockfile)
COPY package.json package-lock.json ./
RUN npm ci

# 2. Copy source
COPY . .

# 3. Build shared packages (shared-types, database) then the API
RUN npm run build --workspace=@eventhall/shared-types
RUN npm run build --workspace=@eventhall/database
RUN npm run build --workspace=@eventhall/api

# 4. Generate Prisma client (needs the schema at build time)
RUN npx prisma generate --schema=packages/database/prisma/schema.prisma

ENV NODE_ENV=production
ENV PORT=4000
EXPOSE 4000

# Run pending migrations, then start the API server.
# NOTE: DATABASE_URL must be provided at runtime (Railway injects it when linked to PostgreSQL).
CMD ["sh", "-c", "npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma && node dist/src/server.js"]
