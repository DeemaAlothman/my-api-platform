import { Prisma } from '@prisma/client';

/** رقم متسلسل سنوي مثل QO-2026-0001 — السنة بتوقيت دمشق، والزيادة ذرّية داخل المعاملة. */
export async function nextNumber(tx: Prisma.TransactionClient, prefix: string): Promise<string> {
  const year = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Damascus', year: 'numeric' }).format(new Date());
  const key = `${prefix}-${year}`;
  const rows = await tx.$queryRaw<Array<{ last: number }>>`
    INSERT INTO quality.counters (key, last) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET last = counters.last + 1
    RETURNING last
  `;
  return `${key}-${String(rows[0].last).padStart(4, '0')}`;
}

/** يصفّ كتابات نفس المستخدم واحدة تلو الأخرى، فيرى الضغط المزدوج ما كتبته الضغطة الأولى. */
export async function lockUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'quality:' + userId}))`;
}

export const oneMinuteAgo = () => new Date(Date.now() - 60_000);
