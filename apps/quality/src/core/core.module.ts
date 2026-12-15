import { Global, Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { JwtStrategy, PRISMA_FOR_JWT } from '@shared/auth';
import { PrismaService } from './prisma.service';
import { DirectoryService } from './directory.service';

// عالمية كي تتشارك الخدمة كلها اتصال قاعدة واحداً
@Global()
@Module({
  imports: [
    PassportModule,
    JwtModule.register({ secret: process.env.JWT_ACCESS_SECRET!, signOptions: { expiresIn: '15m' } }),
  ],
  providers: [PrismaService, DirectoryService, JwtStrategy, { provide: PRISMA_FOR_JWT, useExisting: PrismaService }],
  exports: [PrismaService, DirectoryService],
})
export class CoreModule {}
