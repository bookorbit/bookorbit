import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Put, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  DISCOVERY_HIDE_REASONS,
  DISCOVERY_MAX_PICKED,
  DISCOVERY_MUTE_KINDS,
  DISCOVERY_SOURCES,
  Permission,
  type DiscoverLink,
  type DiscoveryDismissal,
  type DiscoveryHideReason,
  type DiscoveryMuteChange,
  type DiscoveryLikeQuery,
  type DiscoveryMuteKind,
  type DiscoverySave,
  type DiscoverySeedExclusion,
  type DiscoverySource,
  type DiscoveryWork,
} from '@bookorbit/types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { CoverService } from '../cover/cover.service';
import { DiscoverService } from './discover.service';

class DiscoverLinkDto implements DiscoverLink {
  @IsIn(DISCOVERY_SOURCES)
  source!: DiscoverySource;

  @IsString()
  @Length(1, 64)
  id!: string;

  /** Accepted so a suggestion can be sent back as received; the server rebuilds it from the id. */
  @IsString()
  @MaxLength(2048)
  url!: string;
}

class DiscoveryWorkDto implements DiscoveryWork {
  @IsString()
  @Length(1, 4096)
  workKey!: string;

  @IsString()
  @Length(1, 1000)
  title!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  authors!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(512)
  coverUrl!: string | null;

  @IsIn(['square', 'portrait'])
  coverShape!: DiscoveryWork['coverShape'];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DISCOVERY_SOURCES.length)
  @ValidateNested({ each: true })
  @Type(() => DiscoverLinkDto)
  links!: DiscoverLinkDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  seriesName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  seriesIndex?: string;
}

class DiscoveryDismissalDto implements DiscoveryDismissal {
  @IsString()
  @Length(1, 4096)
  workKey!: string;

  @IsBoolean()
  dismissed!: boolean;

  @IsOptional()
  @IsIn(DISCOVERY_HIDE_REASONS)
  reason?: DiscoveryHideReason;

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscoveryWorkDto)
  work?: DiscoveryWorkDto;
}

class DiscoveryMuteDto implements DiscoveryMuteChange {
  @IsIn(DISCOVERY_MUTE_KINDS)
  kind!: DiscoveryMuteKind;

  @IsString()
  @Length(1, 500)
  name!: string;

  @IsBoolean()
  muted!: boolean;
}

class DiscoverySeedExclusionDto implements DiscoverySeedExclusion {
  @IsInt()
  @Min(1)
  bookId!: number;

  @IsBoolean()
  excluded!: boolean;
}

class PickedBooks {
  /** Comma-separated library book ids, at most `DISCOVERY_MAX_PICKED`. */
  @Matches(new RegExp(`^\\d{1,10}(,\\d{1,10}){0,${DISCOVERY_MAX_PICKED - 1}}$`))
  ids!: string;
}

class DiscoverySaveDto implements DiscoverySave {
  @IsString()
  @Length(1, 4096)
  workKey!: string;

  @IsBoolean()
  saved!: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscoveryWorkDto)
  work?: DiscoveryWorkDto;
}

/** The site's own id must look like one, so the lookup can never be steered at another address. */
const SITE_IDS: Record<DiscoverySource, RegExp> = { audible: /^[A-Z0-9]{10}$/, goodreads: /^\d{1,12}$/ };

class LikeParams {
  @IsIn(DISCOVERY_SOURCES)
  source!: DiscoverySource;

  @IsString()
  @Length(1, 12)
  id!: string;
}

class LikeQuery implements DiscoveryLikeQuery {
  @IsString()
  @Length(1, 500)
  title!: string;

  @IsOptional()
  @IsString()
  @Length(1, 255)
  author?: string;
}

/** One live lookup per request, so a reader can follow a trail but not sweep a catalog. */
const LIKE_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

class ListPage {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  offset?: number;
}

class DiscoveryPage {
  /** Up to 12 seeds, each asked of up to two sites. */
  @IsOptional()
  @Matches(/^[a-f0-9]{16}\.[a-f0-9]{1,6}$/)
  cursor?: string;

  /** Answer from saved site answers only and never contact a site: a shelf opening without a click. */
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  cached?: boolean;
}

class DiscoveryCoverParams {
  @IsIn(DISCOVERY_SOURCES)
  source!: DiscoverySource;

  @IsString()
  image!: string;
}

@Controller('discover')
@RequirePermission(Permission.DiscoverExternal)
export class DiscoverController {
  constructor(
    private readonly discover: DiscoverService,
    private readonly covers: CoverService,
  ) {}

  @Get('status')
  status(@CurrentUser() user: RequestUser) {
    return this.discover.status(user);
  }

  @Put('dismissal')
  @HttpCode(204)
  setDismissal(@CurrentUser() user: RequestUser, @Body() body: DiscoveryDismissalDto) {
    return this.discover.setDismissal(user, body);
  }

  @Get('hidden')
  hidden(@CurrentUser() user: RequestUser, @Query() { offset }: ListPage) {
    return this.discover.hidden(user, offset);
  }

  @Delete('hidden')
  @HttpCode(204)
  clearHidden(@CurrentUser() user: RequestUser) {
    return this.discover.clearHidden(user);
  }

  @Get('mutes')
  mutes(@CurrentUser() user: RequestUser) {
    return this.discover.mutes(user);
  }

  @Put('mute')
  @HttpCode(204)
  setMute(@CurrentUser() user: RequestUser, @Body() body: DiscoveryMuteDto) {
    return this.discover.setMute(user, body);
  }

  @Get('saved')
  saved(@CurrentUser() user: RequestUser, @Query() { offset }: ListPage) {
    return this.discover.saved(user, offset);
  }

  @Get('saved/count')
  savedCount(@CurrentUser() user: RequestUser) {
    return this.discover.savedCount(user);
  }

  @Put('saved')
  @HttpCode(204)
  setSaved(@CurrentUser() user: RequestUser, @Body() body: DiscoverySaveDto) {
    return this.discover.setSaved(user, body);
  }

  @Get('like/:source/:id')
  @Throttle(LIKE_THROTTLE)
  like(@CurrentUser() user: RequestUser, @Param() { source, id }: LikeParams, @Query() { title, author }: LikeQuery) {
    if (!SITE_IDS[source].test(id)) throw new BadRequestException();
    return this.discover.forSuggestion(user, source, id, title, author);
  }

  @Get('releases')
  releases(@CurrentUser() user: RequestUser, @Query() query: DiscoveryPage) {
    return this.discover.releases(user, query.cursor, query.cached === true);
  }

  @Put('seed-exclusion')
  @HttpCode(204)
  setSeedExclusion(@CurrentUser() user: RequestUser, @Body() body: DiscoverySeedExclusionDto) {
    return this.discover.setSeedExclusion(user, body);
  }

  @Get('seed-exclusions')
  excludedSeeds(@CurrentUser() user: RequestUser) {
    return this.discover.excludedSeeds(user);
  }

  @Get('collections/:id')
  collection(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Query() query: DiscoveryPage) {
    return this.discover.forCollection(id, user, query.cursor, query.cached === true);
  }

  @Get('scopes/:id')
  scope(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Query() query: DiscoveryPage) {
    return this.discover.forScope(id, user, query.cursor, query.cached === true);
  }

  @Get('picked/:ids')
  picked(@CurrentUser() user: RequestUser, @Param() { ids }: PickedBooks, @Query() query: DiscoveryPage) {
    return this.discover.forPicked(ids.split(',').map(Number), user, query.cursor, query.cached === true);
  }

  @Get('books/:id')
  book(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.discover.forBook(id, user);
  }

  @Get('library')
  dashboard(@CurrentUser() user: RequestUser, @Query() query: DiscoveryPage) {
    return this.discover.forDashboard(user, query.cursor, query.cached === true);
  }

  @Get('covers/:source/:image')
  async cover(@CurrentUser() user: RequestUser, @Param() { source, image }: DiscoveryCoverParams, @Res() reply: FastifyReply) {
    const url = await this.discover.coverUrl(user, source, image);
    const { buffer, contentType } = await this.covers.proxyImage(url);
    reply.header('Cache-Control', 'private, max-age=86400').type(contentType).send(buffer);
  }
}
