import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { UPLOAD_TIMEOUT_MS } from './exercises/exercise-media.config';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());

  await app.listen(4017);
  // مهلة Node الافتراضية لاستلام الطلب كاملاً 5 دقائق، وتقطع رفع فيديو التمرين على إنترنت بطيء
  app.getHttpServer().requestTimeout = UPLOAD_TIMEOUT_MS;
  console.log('Patient App Service running on port 4017');
}
bootstrap();
