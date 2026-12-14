import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response, Request } from 'express';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('GlobalExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred';
    let details: any[] = [];

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        code = (exceptionResponse as any).code || code;
        message = (exceptionResponse as any).message || message;
        details = (exceptionResponse as any).details || [];
      } else if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      }
    }

    // كل خطأ 5xx يُكتب بالسجل مع مساره ومن طلبه وتتبّعه الكامل. كان المعالج يبدّله
    // بـ«An unexpected error occurred» دون أن يُسجِّل شيئاً، فلا يبقى أثر للسبب.
    // الردّ للمستخدم لا يتغيّر: التفاصيل الداخلية لا تُكشف خارج السجل.
    if (status >= 500) {
      const user = (request as any).user;
      const err = exception as any;
      this.logger.error(
        `${request.method} ${request.url} → ${status} (user=${user?.userId ?? '-'}) ${err?.name ?? ''}: ${err?.message ?? String(exception)}`,
        err?.stack,
      );
    }

    response.status(status).json({
      success: false,
      error: { code, message, details },
      meta: {
        timestamp: new Date().toISOString(),
        path: request.url,
      },
    });
  }
}
