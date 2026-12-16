import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Permission } from '@bookorbit/types';

import { APP_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../common/types/request-user';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { LibraryService } from '../library/library.service';
import { BookRequestRepository } from './book-request.repository';

@Injectable()
export class RequesterFilterService {
  private readonly logger = new Logger(RequesterFilterService.name);
  constructor(
    private readonly settings: AppSettingsService,
    private readonly libraries: LibraryService,
    private readonly requests: BookRequestRepository,
    private readonly bookChanges: BookChangesService,
  ) {}

  async options(user: RequestUser, search: string | null) {
    const enabled = (await this.settings.getValue(APP_SETTING_KEYS.ALLOW_FILTER_OTHER_REQUESTERS)) === 'true';
    const maySeeOthers = enabled || user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings);
    const libraryIds = maySeeOthers ? await this.libraries.findAccessibleLibraryIds(user) : [];
    const requesters = await this.requests.findBookRequesterOptions(search, libraryIds, user.isSuperuser ? undefined : user.contentFilters);
    return { enabled, maySeeOthers, requesters };
  }

  async update(enabled: boolean) {
    await this.settings.setValue(APP_SETTING_KEYS.ALLOW_FILTER_OTHER_REQUESTERS, String(enabled));
    return { enabled };
  }

  assignable(search: string | null) {
    return this.requests.findAssignableRequesterOptions(search);
  }

  async assign(bookIds: number[], requesterId: number, actor: RequestUser) {
    const startedAt = Date.now();
    this.logger.log(
      `[book_request.assign_requester] [start] userId=${actor.id} requesterId=${requesterId} bookCount=${bookIds.length} - assigning requester`,
    );
    try {
      const [books, requesterExists] = await Promise.all([
        this.requests.findBooksForRequesterAssignment(bookIds, actor.isSuperuser ? undefined : actor.contentFilters),
        this.requests.requesterExists(requesterId),
      ]);
      if (!requesterExists || books.length !== bookIds.length) throw new NotFoundException('Requester or books not found');
      await mapWithConcurrency([...new Set(books.map((book) => book.libraryId))], 8, (id) => this.libraries.verifyAccessLevel(actor, id, 'editor'));
      const added = await this.requests.addBookRequester(bookIds, requesterId);
      if (added > 0) this.bookChanges.notify({ bookIds });
      this.logger.log(
        `[book_request.assign_requester] [end] userId=${actor.id} requesterId=${requesterId} bookCount=${bookIds.length} durationMs=${Date.now() - startedAt} added=${added} - requester assigned`,
      );
      return { added };
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.error(
        `[book_request.assign_requester] [fail] userId=${actor.id} requesterId=${requesterId} bookCount=${bookIds.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - requester assignment failed`,
      );
      throw error;
    }
  }
}
