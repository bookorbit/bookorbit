import { Body, Controller, Get, Param, ParseIntPipe, Put, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { FindNextSeriesBookDto } from './dto/find-next-series-book.dto';
import { ListIssueDatesDto, SeriesYearsDto, UpdateIssueDatesDto } from './dto/issue-dates.dto';
import { ListSeriesBooksDto } from './dto/list-series-books.dto';
import { ListSeriesDto } from './dto/list-series.dto';
import { UpdateSeriesSortNameDto } from './dto/update-series-sort-name.dto';
import { MagazineService } from './magazine.service';
import { SeriesService } from './series.service';

@Controller('series')
export class SeriesController {
  constructor(
    private readonly seriesService: SeriesService,
    private readonly magazineService: MagazineService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: RequestUser, @Query() dto: ListSeriesDto) {
    return this.seriesService.findAll(user, dto);
  }

  /** Before the `:seriesId` routes, which would read `counts` as an id. */
  @Get('counts')
  countByKind(@CurrentUser() user: RequestUser) {
    return this.seriesService.countByKind(user);
  }

  @Get(':seriesId/years')
  findYears(@CurrentUser() user: RequestUser, @Param('seriesId', ParseIntPipe) seriesId: number, @Query() dto: SeriesYearsDto) {
    return this.magazineService.findYears(user, seriesId, dto);
  }

  @Get(':seriesId/issue-dates')
  @RequirePermission(Permission.LibraryEditMetadata)
  findIssueDates(@CurrentUser() user: RequestUser, @Param('seriesId', ParseIntPipe) seriesId: number, @Query() dto: ListIssueDatesDto) {
    return this.magazineService.findIssueDates(user, seriesId, dto);
  }

  @Put(':seriesId/issue-dates')
  @RequirePermission(Permission.LibraryEditMetadata)
  updateIssueDates(@CurrentUser() user: RequestUser, @Param('seriesId', ParseIntPipe) seriesId: number, @Body() dto: UpdateIssueDatesDto) {
    return this.magazineService.updateIssueDates(user, seriesId, dto);
  }

  @Put(':seriesId/sort-name')
  @RequirePermission(Permission.LibraryEditMetadata)
  updateSortName(@CurrentUser() user: RequestUser, @Param('seriesId', ParseIntPipe) seriesId: number, @Body() dto: UpdateSeriesSortNameDto) {
    return this.seriesService.updateSortName(user, seriesId, dto);
  }

  @Get(':seriesId/books')
  findBooks(@CurrentUser() user: RequestUser, @Param('seriesId', ParseIntPipe) seriesId: number, @Query() dto: ListSeriesBooksDto) {
    return this.seriesService.findBooks(user, seriesId, dto);
  }

  @Get(':seriesId/books/:bookId/next')
  findNextBook(
    @CurrentUser() user: RequestUser,
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Param('bookId', ParseIntPipe) bookId: number,
    @Query() dto: FindNextSeriesBookDto,
  ) {
    return this.seriesService.findNextBook(user, seriesId, bookId, dto);
  }
}
