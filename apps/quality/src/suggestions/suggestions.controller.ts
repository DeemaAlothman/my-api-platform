import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { CreateSuggestionDto, SuggestionsQueryDto, UpdateSuggestionDto } from './suggestions.dto';
import { STATUS_NAMES, SuggestionsService } from './suggestions.service';

const Q = PERMISSIONS.QUALITY;
const ANY = [Q.SUGGESTIONS_CREATE, Q.SUGGESTIONS_READ, Q.SUGGESTIONS_MANAGE];

@Controller('quality/suggestions')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SuggestionsController {
  constructor(private readonly service: SuggestionsService) {}

  // statuses قبل :id
  @Get('statuses')
  @Permission(...ANY)
  statuses() {
    return Object.entries(STATUS_NAMES).map(([code, nameAr]) => ({ code, nameAr }));
  }

  @Get()
  @Permission(...ANY)
  list(@Query() q: SuggestionsQueryDto, @User() user: any) {
    return this.service.list(q, user);
  }

  @Post()
  @Permission(Q.SUGGESTIONS_CREATE, Q.SUGGESTIONS_MANAGE)
  create(@Body() dto: CreateSuggestionDto, @User() user: any) {
    return this.service.create(dto, user);
  }

  @Get(':id')
  @Permission(...ANY)
  findOne(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.service.findOne(id, user);
  }

  @Patch(':id')
  @Permission(Q.SUGGESTIONS_MANAGE)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSuggestionDto, @User() user: any) {
    return this.service.update(id, dto, user);
  }
}
