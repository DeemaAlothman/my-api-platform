import { Module } from '@nestjs/common';
import { PatientsController, PatientsInternalController } from './patients.controller';
import { PatientsService } from './patients.service';
import { SurveysService } from '../surveys/surveys.service';
import { SurveyReminderService } from '../surveys/survey-reminder.service';
import { SurveySentimentService } from '../surveys/survey-sentiment.service';
import { SurveyFollowUpService } from '../surveys/survey-follow-up.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [PatientsController, PatientsInternalController],
  providers: [PatientsService, SurveysService, SurveyReminderService, SurveySentimentService, SurveyFollowUpService, PrismaService],
  exports: [PatientsService],
})
export class PatientsModule {}
