import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MaterialRequestsModule } from '../material-requests/material-requests.module';
import { CatalogModule } from '../catalog/catalog.module';
import { UnidentifiedPartsController, UnidentifiedPartsInternalController } from './unidentified-parts.controller';
import { UnidentifiedPartsService } from './unidentified-parts.service';

@Module({
  imports: [MaterialRequestsModule, CatalogModule],
  controllers: [UnidentifiedPartsInternalController, UnidentifiedPartsController],
  providers: [UnidentifiedPartsService, PrismaService],
})
export class UnidentifiedPartsModule {}
