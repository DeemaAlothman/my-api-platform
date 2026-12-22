import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import { finalize, tap } from 'rxjs/operators';
import { PrismaService } from '../../prisma/prisma.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();

    if (req.method === 'GET') return next.handle();

    let body: any;
    return next.handle().pipe(
      tap((b) => { body = b; }),
      finalize(() => {
        const user = req.user;
        const parts = req.path.replace('/api/v1/', '').split('/');
        const resource = parts[0] || null;
        let resourceId = parts[1] && !parts[1].includes('?') ? parts[1] : null;
        // الإنشاء لا معرّف في مساره، فيُؤخذ معرّف السجل المنشأ من الرد كي يُفتح من السجل
        if (!resourceId && req.method === 'POST') {
          const created = body?.data?.id ?? body?.id;
          if (typeof created === 'string' && UUID.test(created)) resourceId = created;
        }
        const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || null;

        this.prisma.$executeRaw`
          INSERT INTO public.audit_logs ("userId", username, action, resource, "resourceId", method, path, ip, "createdAt")
          VALUES (${user?.userId ?? null}, ${user?.username ?? null}, ${req.method + ':' + req.path}, ${resource}, ${resourceId}, ${req.method}, ${req.path}, ${ip}, NOW())
        `.catch(() => {});
      }),
    );
  }
}
