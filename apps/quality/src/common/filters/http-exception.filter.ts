import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Quality');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: any = 'Internal server error';
    let code = 'INTERNAL_SERVER_ERROR';
    let details: any = null;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as any;
      if (typeof body === 'object' && body !== null) {
        message = body.message || exception.message;
        code = body.code || exception.name;
        details = body.details || null;
      } else {
        message = body;
      }
    } else {
      // رسالة القاعدة تُكتب في السجل ولا تُرسَل للمتصفح
      this.logger.error(`${request.method} ${request.url}`, (exception as Error)?.stack ?? String(exception));
    }

    if (response.headersSent) return;
    response.status(status).json({
      success: false, code, message, details, timestamp: new Date().toISOString(), path: request.url,
    });
  }
}
