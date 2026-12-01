# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Step 1: Copy ONLY package.json files (enables Docker layer caching)
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY apps/auth/package*.json       ./apps/auth/
COPY apps/users/package*.json      ./apps/users/
COPY apps/leave/package*.json      ./apps/leave/
COPY apps/attendance/package*.json ./apps/attendance/
COPY apps/evaluation/package*.json ./apps/evaluation/
COPY apps/requests/package*.json   ./apps/requests/
COPY apps/gateway/package*.json    ./apps/gateway/

# Step 2: Install all workspace deps (CACHED if no package.json changed)
RUN npm install --legacy-peer-deps

# Step 3: Copy source code (won't bust npm cache above)
COPY packages ./packages
COPY apps/attendance ./apps/attendance
COPY tsconfig*.json ./

WORKDIR /app/apps/attendance

# يُولَّد عميلُ Prisma **قبل** البناء لا بعدَه.
#
# كان بعدَه، فيَبني TypeScript على `PrismaClient` غيرِ مولَّد: تُقرَأ
# `$queryRawUnsafe` دالةً بلا أنواع، فيَرفض وسائطَ الأنواع عليها بـTS2347
# «Untyped function calls may not accept type arguments». ولا يَظهر ذلك محلياً
# لأن العميلَ مولَّدٌ في مساحة العمل، فيُفاجئ عند بناء الصورة وحدَه.
#
# وهو عينُ ترتيب `clinic-inventory` وغيرِها من الخدمات التي تَبني بلا هذا الفخّ.
RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate
RUN npm run build

# Production stage
FROM node:20-alpine AS production

WORKDIR /app

COPY --from=builder /app/apps/attendance/package*.json ./
RUN npm install --omit=dev
COPY --from=builder /app/apps/attendance/dist   ./dist
COPY --from=builder /app/apps/attendance/prisma ./prisma
RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

COPY apps/attendance/entrypoint.sh ./entrypoint.sh
RUN chmod +x ./entrypoint.sh

EXPOSE 4004
CMD ["./entrypoint.sh"]
