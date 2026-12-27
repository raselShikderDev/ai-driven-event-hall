# syntax=docker/dockerfile:1
# EventHall BullMQ worker — Railway service
FROM node:20-alpine AS base
WORKDIR /app

# 1. Install dependencies
COPY package.json package-lock.json ./
RUN npm ci

# 2. Copy source
COPY . .

# 3. Build shared packages then the worker
RUN npm run build --workspace=@eventhall/shared-types
RUN npm run build --workspace=@eventhall/database
RUN npm run build --workspace=@eventhall/worker

# 4. Generate Prisma client (worker accesses the DB directly)
RUN npx prisma generate --schema=packages/database/prisma/schema.prisma

ENV NODE_ENV=production

# Worker connects to Railway PostgreSQL (DATABASE_URL) and Redis (REDIS_URL),
# both injected automatically when the services are linked.
CMD ["node", "apps/worker/dist/src/index.js"]
