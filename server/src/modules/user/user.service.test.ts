vi.mock('bcryptjs', () => ({ hash: vi.fn() }));
vi.mock('crypto', () => ({ randomBytes: vi.fn() }));

import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { hash } from 'bcryptjs';
import { randomBytes } from 'crypto';
import { Permission } from '@bookorbit/types';

import { USER_DELETING, UserEventsService, type UserDeletingEvent } from './user-events.service';
import { UserService } from './user.service';

const mockHash = hash as MockedFunction<typeof hash>;
const mockRandomBytes = randomBytes as MockedFunction<typeof randomBytes>;

function reqUser(overrides: Partial<{ id: number; isSuperuser: boolean; permissions: Permission[] }> = {}) {
  return {
    id: 1,
    isSuperuser: false,
    permissions: [],
    ...overrides,
  } as any;
}

describe('UserService', () => {
  const userRepo = {
    findByUsernameExact: vi.fn(),
    findByUsernameIgnoreCase: vi.fn(),
    findByEmail: vi.fn(),
    findByOidcSubject: vi.fn(),
    linkOidcIdentity: vi.fn(),
    createOidcUser: vi.fn(),
    setPermissions: vi.fn(),
    generateResetToken: vi.fn(),
    incrementTokenVersion: vi.fn(),
    findByIdWithPermissions: vi.fn(),
    create: vi.fn(),
    createManagedAccount: vi.fn(),
    findAll: vi.fn(),
    findAssignable: vi.fn(),
    update: vi.fn(),
    updateManagedUser: vi.fn(),
    countOtherSuperusers: vi.fn(),
    delete: vi.fn(),
    deleteManagedUser: vi.fn(),
    setSuperuser: vi.fn(),
    assignViewerLibraries: vi.fn(),
    findLibraryIdsByUserId: vi.fn(),
    findLibraryGrantsByUserId: vi.fn(),
    replaceLibraries: vi.fn(),
    findExistingLibraryIds: vi.fn(),
    findSettingsById: vi.fn(),
  };
  const contentFilterRepo = {
    findByUserIdWithNames: vi.fn(),
    replaceFilters: vi.fn(),
  };

  const issuedToken = { rawToken: 'reset-token', expiresAt: new Date('2026-07-01T12:00:00Z') };
  const appConfiguration = { appUrl: '' };
  const appSettingsService = {
    getInvitationLifetimeMinutes: vi.fn(),
    getDefaultLibraryAccessLibraryIds: vi.fn(),
  };
  const userStatistics = {
    rebuildDailyStatsForUser: vi.fn(),
  };

  let service: UserService;
  let events: UserEventsService;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    events = new UserEventsService();
    service = new UserService(
      userRepo as any,
      appConfiguration as any,
      contentFilterRepo as any,
      appSettingsService as any,
      userStatistics as any,
      events,
      {
        assertPasswordLoginEnabled: vi.fn(),
      } as any,
    );

    mockHash.mockResolvedValue('hashed-secret');
    mockRandomBytes.mockReturnValue(Buffer.from('abcd', 'hex'));
    appConfiguration.appUrl = 'https://app.example.com';
    appSettingsService.getInvitationLifetimeMinutes.mockResolvedValue(1440);
    appSettingsService.getDefaultLibraryAccessLibraryIds.mockResolvedValue([]);

    userRepo.createManagedAccount.mockResolvedValue({ id: 10, username: 'newuser', name: 'New User', resetToken: issuedToken });
    userRepo.create.mockResolvedValue({ id: 10, username: 'newuser', name: 'New User' });
    userRepo.createOidcUser.mockResolvedValue({ id: 11, username: 'oidcuser', name: 'OIDC User' });
    userRepo.findByEmail.mockResolvedValue(null);
    userRepo.generateResetToken.mockResolvedValue(issuedToken);
    userRepo.findExistingLibraryIds.mockImplementation((ids: number[]) => Promise.resolve(ids));
    userRepo.updateManagedUser.mockResolvedValue({ status: 'updated', user: { id: 2 } });
    userRepo.deleteManagedUser.mockResolvedValue('updated');
    userRepo.setSuperuser.mockResolvedValue('updated');
  });

  it('createUser rejects duplicate usernames', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue({ id: 2 });

    await expect(service.createUser({ username: 'taken', name: 'Name', email: 'taken@example.com' } as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('delegates basic repository passthrough methods', async () => {
    await service.findByUsernameExact('Alice');
    await service.findByUsernameIgnoreCase('alice');
    await service.findByEmail('alice@example.com');
    await service.findByOidcSubject('subject', 'issuer');
    await service.linkOidcIdentity(7, 'subject', 'issuer', 'https://img.example/a.jpg');
    await service.createOidcUser({ username: 'oidc', name: 'OIDC', email: 'oidc@example.com', oidcSubject: 'sub', oidcIssuer: 'iss' });
    await expect(service.generatePasswordResetToken(7)).resolves.toBe(issuedToken.rawToken);
    await service.incrementTokenVersion(7);
    await service.findByIdWithPermissions(7);
    await service.create({ username: 'new' } as any);
    await service.findAll({ page: 1, pageSize: 20, sortBy: 'username', sortDir: 'asc' });
    await service.findAssignable();
    await service.setPermissionsDirectly(7, [Permission.LibraryDownload]);

    expect(userRepo.findByUsernameExact).toHaveBeenCalledWith('Alice');
    expect(userRepo.findByUsernameIgnoreCase).toHaveBeenCalledWith('alice');
    expect(userRepo.findByEmail).toHaveBeenCalledWith('alice@example.com');
    expect(userRepo.findByOidcSubject).toHaveBeenCalledWith('subject', 'issuer');
    expect(userRepo.linkOidcIdentity).toHaveBeenCalledWith(7, 'subject', 'issuer', 'https://img.example/a.jpg');
    expect(userRepo.createOidcUser).toHaveBeenCalled();
    expect(userRepo.generateResetToken).toHaveBeenCalledWith(7);
    expect(userRepo.incrementTokenVersion).toHaveBeenCalledWith(7);
    expect(userRepo.findByIdWithPermissions).toHaveBeenCalledWith(7);
    expect(userRepo.create).toHaveBeenCalledWith({ username: 'new' });
    expect(userRepo.findAll).toHaveBeenCalledWith({ page: 1, pageSize: 20, sortBy: 'username', sortDir: 'asc' });
    expect(userRepo.findAssignable).toHaveBeenCalled();
    expect(userRepo.setPermissions).toHaveBeenCalledWith(7, [Permission.LibraryDownload]);
  });

  it('createUser rejects duplicate emails', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue(null);
    userRepo.findByEmail.mockResolvedValue({ id: 3 });

    await expect(service.createUser({ username: 'newuser', name: 'Name', email: 'taken@example.com' } as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('createUser creates user, deduplicates permission/library lists, and returns reset URL', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue(null);

    const result = await service.createUser({
      username: 'newuser',
      name: 'New User',
      email: 'x@y.com',
      permissionNames: [Permission.LibraryDownload, Permission.KoboSync, Permission.LibraryDownload],
      libraryIds: [3, 5, 3],
    } as any);

    expect(userRepo.createManagedAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'newuser',
        name: 'New User',
        email: 'x@y.com',
        passwordHash: 'hashed-secret',
        isDefaultPassword: true,
      }),
      [Permission.LibraryDownload, Permission.KoboSync],
      [3, 5],
      undefined,
      1440,
    );
    expect(result).toEqual({
      id: 10,
      username: 'newuser',
      name: 'New User',
      resetUrl: 'https://app.example.com/reset-password?token=reset-token',
      resetLinkExpiresAt: issuedToken.expiresAt.toISOString(),
    });
  });

  it('createUser applies default library access when libraries are omitted', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue(null);
    appSettingsService.getDefaultLibraryAccessLibraryIds.mockResolvedValue([2, 4]);

    await service.createUser({
      username: 'newuser',
      name: 'New User',
      email: 'x@y.com',
      permissionNames: [],
    } as any);

    expect(userRepo.createManagedAccount).toHaveBeenCalledWith(expect.anything(), [], [2, 4], undefined, 1440);
  });

  it('createOidcUser applies default library access', async () => {
    appSettingsService.getDefaultLibraryAccessLibraryIds.mockResolvedValue([6, 8]);

    await service.createOidcUser({ username: 'oidc', name: 'OIDC', email: 'oidc@example.com', oidcSubject: 'sub', oidcIssuer: 'iss' });

    expect(userRepo.createOidcUser).toHaveBeenCalled();
    expect(userRepo.assignViewerLibraries).toHaveBeenCalledWith(11, [6, 8]);
  });

  it('createUser rejects unknown library IDs', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue(null);
    userRepo.findExistingLibraryIds.mockResolvedValue([7]);

    await expect(
      service.createUser({
        username: 'newuser',
        name: 'New User',
        email: 'x@y.com',
        libraryIds: [7, 9],
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('createUser skips permission/library writes when lists are empty', async () => {
    userRepo.findByUsernameIgnoreCase.mockResolvedValue(null);

    const result = await service.createUser({
      username: 'newuser',
      name: 'New User',
      email: 'new@example.com',
      permissionNames: [],
      libraryIds: [],
    } as any);

    expect(userRepo.createManagedAccount).toHaveBeenCalledWith(expect.anything(), [], [], undefined, 1440);
    expect(result.resetUrl).toBe('https://app.example.com/reset-password?token=reset-token');
  });

  it('findById returns user and throws when missing', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValueOnce({ id: 4 }).mockResolvedValueOnce(null);

    await expect(service.findById(4)).resolves.toEqual({ id: 4 });
    await expect(service.findById(99)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateUser blocks self-deactivation', async () => {
    await expect(service.updateUser(1, { active: false }, reqUser({ id: 1 }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('updateUser blocks non-superuser editing a superuser account', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: true });

    await expect(service.updateUser(2, { name: 'x' }, reqUser())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('updateUser throws when target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.updateUser(2, { name: 'x' }, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateUser prevents deactivating the last administrator', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: true });
    userRepo.updateManagedUser.mockResolvedValue({ status: 'last_superuser' });

    await expect(service.updateUser(2, { active: false }, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('updateUser rejects duplicate email conflicts explicitly', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: false });
    userRepo.findByEmail.mockResolvedValue({ id: 9 });

    await expect(service.updateUser(2, { email: 'dup@example.com' }, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('updateUser throws if repository update returns null after checks', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: false });
    userRepo.updateManagedUser.mockResolvedValue({ status: 'updated' });

    await expect(service.updateUser(2, { name: 'x' }, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('SEC-030: updateMe ignores email field (email changes not permitted via self-service)', async () => {
    userRepo.update.mockResolvedValue({ id: 2, name: 'Alice', email: 'alice@example.com' });

    await service.updateMe(2, {} as never);
    expect(userRepo.findByEmail).not.toHaveBeenCalled();
  });

  it('updateMe throws when repository update returns null', async () => {
    userRepo.findByEmail.mockResolvedValue(null);
    userRepo.update.mockResolvedValue(null);

    await expect(service.updateMe(2, { name: 'x' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateMySettings delegates settings to repository update', async () => {
    const updated = { id: 2, settings: { dashboardConfig: { readingGoal: 12 } } };
    userRepo.update.mockResolvedValue(updated);

    const result = await service.updateMySettings(reqUser({ id: 2 }), { settings: { dashboardConfig: { readingGoal: 12 } } });

    expect(userRepo.update).toHaveBeenCalledWith(2, { settings: { dashboardConfig: { readingGoal: 12 } } });
    expect(result).toEqual(updated);
  });

  it.each([false, true])('rejects shelf sync settings from demo-restricted accounts with isSuperuser=%s', async (isSuperuser) => {
    const user = reqUser({ isSuperuser, permissions: [Permission.DemoRestricted] });
    for (const dashboardShelfConfig of [{ syncAcrossSessions: true }, { syncAcrossSessions: false }, null]) {
      await expect(service.updateMySettings(user, { settings: { dashboardShelfConfig } })).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('allows demo-restricted accounts to save existing dashboard widget settings', async () => {
    const user = reqUser({ permissions: [Permission.DemoRestricted] });
    const settings = { dashboardConfig: { readingGoal: 12 } };
    userRepo.update.mockResolvedValue({ id: user.id, settings });

    await expect(service.updateMySettings(user, { settings })).resolves.toEqual({ id: user.id, settings });
    expect(userRepo.update).toHaveBeenCalledWith(user.id, { settings });
  });

  it('updateMySettings throws NotFoundException when user does not exist', async () => {
    userRepo.update.mockResolvedValue(null);

    await expect(service.updateMySettings(reqUser({ id: 99 }), { settings: { theme: 'dark' } })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateMySettings passes arbitrary nested settings without modification', async () => {
    const settings = { nested: { deeply: { value: true } }, arr: [1, 2, 3] };
    userRepo.update.mockResolvedValue({ id: 5, settings });

    await service.updateMySettings(reqUser({ id: 5 }), { settings });

    expect(userRepo.update).toHaveBeenCalledWith(5, { settings });
  });

  it.each(['12h', '24h', null])('stores the clock choice %s as sent and leaves the reading stats alone', async (clockFormat) => {
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax', clockFormat } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { clockFormat } });

    expect(userRepo.update).toHaveBeenCalledWith(5, { settings: { clockFormat } });
    expect(userStatistics.rebuildDailyStatsForUser).not.toHaveBeenCalled();
  });

  it('rebuilds daily reading stats when the timezone actually changes', async () => {
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'UTC' });
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax' } });
    userStatistics.rebuildDailyStatsForUser.mockResolvedValue({ deleted: 12, inserted: 9, libraries: 1 });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } });

    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledWith(5, 'America/Halifax');
  });

  it('rebuilds again when the same timezone is submitted, which is the only retry a user has', async () => {
    // The setting saves even when the rebuild fails, so a retry looks like no change at all.
    userStatistics.rebuildDailyStatsForUser.mockResolvedValue({ deleted: 0, inserted: 0, libraries: 0 });
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'America/Halifax' });
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax' } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } });

    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledWith(5, 'America/Halifax');
  });

  it('recovers from a failed rebuild when the user saves the timezone a second time', async () => {
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'UTC' });
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax' } });
    userStatistics.rebuildDailyStatsForUser.mockRejectedValueOnce(new Error('deadlock detected'));

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } });

    userStatistics.rebuildDailyStatsForUser.mockResolvedValue({ deleted: 4, inserted: 3, libraries: 1 });
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'America/Halifax' });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } });

    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledTimes(2);
  });

  it('answers the settings write without waiting for the rebuild to finish', async () => {
    // The rebuild walks the reader's whole history and its result is never returned, so holding
    // the response open for it only costs a long library its settings save.
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'UTC' });
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax' } });

    let finishRebuild!: () => void;
    userStatistics.rebuildDailyStatsForUser.mockReturnValue(
      new Promise((resolve) => {
        finishRebuild = () => resolve({ deleted: 0, inserted: 0, libraries: 0 });
      }),
    );

    await expect(service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } })).resolves.toEqual({
      id: 5,
      settings: { timezone: 'America/Halifax' },
    });

    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledWith(5, 'America/Halifax');
    finishRebuild();
  });

  it('leaves stats alone for a settings write that does not touch the timezone', async () => {
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'America/Halifax', theme: 'dark' } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { theme: 'dark' } });

    // Reading the stored settings is only worth a query when this write can replace the zone.
    expect(userRepo.findSettingsById).not.toHaveBeenCalled();
    expect(userStatistics.rebuildDailyStatsForUser).not.toHaveBeenCalled();
  });

  it('treats first-time and unusable timezones as a move away from the UTC default', async () => {
    userStatistics.rebuildDailyStatsForUser.mockResolvedValue({ deleted: 0, inserted: 0, libraries: 0 });
    userRepo.findSettingsById.mockResolvedValue({});
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'Europe/Berlin' } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'Europe/Berlin' } });
    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledWith(5, 'Europe/Berlin');

    userStatistics.rebuildDailyStatsForUser.mockClear();
    userStatistics.rebuildDailyStatsForUser.mockResolvedValue({ deleted: 0, inserted: 0, libraries: 0 });
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'Europe/Berlin' });
    userRepo.update.mockResolvedValue({ id: 5, settings: { timezone: 'Not/AZone' } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'Not/AZone' } });
    expect(userStatistics.rebuildDailyStatsForUser).toHaveBeenCalledWith(5, 'UTC');
  });

  it('still saves the setting when the stats rebuild fails', async () => {
    userRepo.findSettingsById.mockResolvedValue({ timezone: 'UTC' });
    const updated = { id: 5, settings: { timezone: 'America/Halifax' } };
    userRepo.update.mockResolvedValue(updated);
    userStatistics.rebuildDailyStatsForUser.mockRejectedValue(new Error('deadlock detected'));

    await expect(service.updateMySettings(reqUser({ id: 5 }), { settings: { timezone: 'America/Halifax' } })).resolves.toEqual(updated);
  });

  it('caches an explicit achievement preference when settings are updated', async () => {
    userRepo.update.mockResolvedValue({ id: 5, settings: { achievementPreferences: { enabled: false } } });

    await service.updateMySettings(reqUser({ id: 5 }), { settings: { achievementPreferences: { enabled: false } } });

    await expect(service.isAchievementEnabled(5)).resolves.toBe(false);
    expect(userRepo.findSettingsById).not.toHaveBeenCalled();
  });

  it('defaults achievements to enabled and caches the targeted settings lookup', async () => {
    userRepo.findSettingsById.mockResolvedValue({});

    await expect(service.isAchievementEnabled(5)).resolves.toBe(true);
    await expect(service.isAchievementEnabled(5)).resolves.toBe(true);

    expect(userRepo.findSettingsById).toHaveBeenCalledTimes(1);
  });

  it('updateReaderStorageMode updates syncReaderPreferences setting', async () => {
    userRepo.update.mockResolvedValue({ id: 3, settings: { syncReaderPreferences: true } });

    const result = await service.updateReaderStorageMode(3, true);

    expect(userRepo.update).toHaveBeenCalledWith(3, { settings: { syncReaderPreferences: true } });
    expect(result).toMatchObject({ id: 3 });
  });

  it('updateReaderStorageMode works for disabling sync', async () => {
    userRepo.update.mockResolvedValue({ id: 3, settings: { syncReaderPreferences: false } });

    await service.updateReaderStorageMode(3, false);

    expect(userRepo.update).toHaveBeenCalledWith(3, { settings: { syncReaderPreferences: false } });
  });

  it('updateReaderStorageMode throws NotFoundException when user does not exist', async () => {
    userRepo.update.mockResolvedValue(null);

    await expect(service.updateReaderStorageMode(99, true)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateThemeStorageMode updates syncThemePreferences when enabling sync', async () => {
    userRepo.update.mockResolvedValue({ id: 3, settings: { syncThemePreferences: true } });

    const result = await service.updateThemeStorageMode(3, true);

    expect(userRepo.update).toHaveBeenCalledWith(3, { settings: { syncThemePreferences: true } });
    expect(result).toMatchObject({ id: 3 });
  });

  it('updateThemeStorageMode updates syncThemePreferences when disabling sync', async () => {
    userRepo.update.mockResolvedValue({ id: 3, settings: { syncThemePreferences: false } });

    await service.updateThemeStorageMode(3, false);

    expect(userRepo.update).toHaveBeenCalledWith(3, { settings: { syncThemePreferences: false } });
  });

  it('deleteUser blocks deleting your own account', async () => {
    await expect(service.deleteUser(1, reqUser({ id: 1, isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('deleteUser throws when target user does not exist', async () => {
    userRepo.deleteManagedUser.mockResolvedValue('target_not_found');

    await expect(service.deleteUser(88, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('deleteUser blocks non-superusers from deleting superuser accounts', async () => {
    userRepo.deleteManagedUser.mockResolvedValue('requester_not_superuser');

    await expect(service.deleteUser(2, reqUser({ isSuperuser: false }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('deleteUser blocks deleting the last superuser', async () => {
    userRepo.deleteManagedUser.mockResolvedValue('last_superuser');

    await expect(service.deleteUser(2, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('deleteUser deletes non-superuser targets', async () => {
    await expect(service.deleteUser(2, reqUser({ isSuperuser: false }))).resolves.toBeUndefined();
    expect(userRepo.deleteManagedUser).toHaveBeenCalledWith(1, 2, expect.any(Function));
  });

  /**
   * The cascade removes the only rows saying a torrent or a staged file belonged to this account,
   * so anything holding work on their behalf has to be able to stop it while it is still findable.
   */
  it("deleteUser lets listeners stop the account's work before the row goes", async () => {
    const order: string[] = [];
    userRepo.deleteManagedUser.mockImplementation(async (_requestingUserId: number, _targetUserId: number, beforeDelete: () => Promise<void>) => {
      await beforeDelete();
      order.push('delete');
      return 'updated';
    });
    events.on(USER_DELETING, (event: UserDeletingEvent) => {
      event.waitFor(Promise.resolve().then(() => void order.push('detach')));
    });

    await service.deleteUser(2, reqUser({ isSuperuser: false }));

    expect(order).toEqual(['detach', 'delete']);
  });

  /** An account the operator asked to remove has to go, whatever a listener makes of it. */
  it('deleteUser deletes anyway when stopping that work fails', async () => {
    userRepo.deleteManagedUser.mockImplementation(async (_requestingUserId: number, _targetUserId: number, beforeDelete: () => Promise<void>) => {
      await beforeDelete();
      return 'updated';
    });
    events.on(USER_DELETING, (event: UserDeletingEvent) => event.waitFor(Promise.reject(new Error('the client is unreachable'))));

    await expect(service.deleteUser(2, reqUser({ isSuperuser: false }))).resolves.toBeUndefined();
    expect(userRepo.deleteManagedUser).toHaveBeenCalledWith(1, 2, expect.any(Function));
  });

  /** A listener throwing before it registers anything reaches the emit call itself. */
  it('deleteUser deletes anyway when a listener throws outright', async () => {
    userRepo.deleteManagedUser.mockImplementation(async (_requestingUserId: number, _targetUserId: number, beforeDelete: () => Promise<void>) => {
      await beforeDelete();
      return 'updated';
    });
    events.on(USER_DELETING, () => {
      throw new Error('the listener is broken');
    });

    await expect(service.deleteUser(2, reqUser({ isSuperuser: false }))).resolves.toBeUndefined();
    expect(userRepo.deleteManagedUser).toHaveBeenCalledWith(1, 2, expect.any(Function));
  });

  it('setPermissions blocks modifying own permissions', async () => {
    await expect(service.setPermissions(1, { permissionNames: [] }, reqUser({ id: 1 }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('setPermissions blocks non-superuser modifying a superuser account', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: true });

    await expect(service.setPermissions(2, { permissionNames: [Permission.LibraryDownload] }, reqUser())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('setPermissions throws when target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.setPermissions(2, { permissionNames: [Permission.LibraryDownload] }, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('setPermissions deduplicates permission names', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: false });

    await service.setPermissions(
      2,
      { permissionNames: [Permission.LibraryDownload, Permission.KoboSync, Permission.LibraryDownload] },
      reqUser({ isSuperuser: true }),
    );

    expect(userRepo.setPermissions).toHaveBeenCalledWith(2, [Permission.LibraryDownload, Permission.KoboSync]);
  });

  it('setSuperuser blocks non-superuser from changing superuser status', async () => {
    await expect(service.setSuperuser(2, true, reqUser())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('setSuperuser blocks changing own superuser status', async () => {
    await expect(service.setSuperuser(1, false, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('setSuperuser throws when target user does not exist', async () => {
    userRepo.setSuperuser.mockResolvedValue('target_not_found');

    await expect(service.setSuperuser(22, false, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('setSuperuser prevents removing the last administrator', async () => {
    userRepo.setSuperuser.mockResolvedValue('last_superuser');

    await expect(service.setSuperuser(2, false, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ConflictException);
  });

  it('setSuperuser rejects promotion without an enabled OIDC identity in SSO-only mode', async () => {
    userRepo.setSuperuser.mockResolvedValue('target_no_oidc');

    await expect(service.setSuperuser(2, true, reqUser({ isSuperuser: true }))).rejects.toThrow(
      'An administrator must link an enabled OIDC provider while password authentication is disabled',
    );
  });

  it('setSuperuser writes the target superuser flag when allowed', async () => {
    await expect(service.setSuperuser(2, true, reqUser({ isSuperuser: true }))).resolves.toBeUndefined();
    expect(userRepo.setSuperuser).toHaveBeenCalledWith(1, 2, true);
  });

  it('setSuperuser accepts an idempotent transition', async () => {
    userRepo.setSuperuser.mockResolvedValue('unchanged');

    await service.setSuperuser(2, false, reqUser({ isSuperuser: true }));

    expect(userRepo.setSuperuser).toHaveBeenCalledWith(1, 2, false);
  });

  it('setSuperuser blocks promoting a shared account', async () => {
    userRepo.setSuperuser.mockResolvedValue('shared_target');

    await expect(service.setSuperuser(2, true, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('setSuperuser rejects an actor demoted after request authentication', async () => {
    userRepo.setSuperuser.mockResolvedValue('requester_not_superuser');

    await expect(service.setSuperuser(2, true, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('getLibraryIds throws when target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.getLibraryIds(4)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getLibraryIds delegates to repository when user exists', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 4, isSuperuser: false });
    userRepo.findLibraryIdsByUserId.mockResolvedValue([11, 12]);

    await expect(service.getLibraryIds(4)).resolves.toEqual([11, 12]);
  });

  it('getLibraryGrants throws when target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.getLibraryGrants(4)).rejects.toBeInstanceOf(NotFoundException);
    expect(userRepo.findLibraryGrantsByUserId).not.toHaveBeenCalled();
  });

  it('getLibraryGrants returns each library with its access level', async () => {
    const grants = [
      { libraryId: 11, accessLevel: 'viewer' },
      { libraryId: 12, accessLevel: 'editor' },
    ];
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 4, isSuperuser: false });
    userRepo.findLibraryGrantsByUserId.mockResolvedValue(grants);

    await expect(service.getLibraryGrants(4)).resolves.toEqual(grants);
    expect(userRepo.findLibraryGrantsByUserId).toHaveBeenCalledWith(4);
  });

  it('setLibraries rejects unknown libraries', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: false });
    userRepo.findExistingLibraryIds.mockResolvedValue([3]);

    await expect(service.setLibraries(2, [3, 7], reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('setLibraries blocks non-superuser updates to superuser targets', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: true });

    await expect(service.setLibraries(2, [3], reqUser({ isSuperuser: false }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('setLibraries deduplicates IDs before replacing access rows', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 2, isSuperuser: false });
    userRepo.findExistingLibraryIds.mockResolvedValue([3, 7]);

    await service.setLibraries(2, [3, 7, 3], reqUser({ isSuperuser: true }));

    expect(userRepo.replaceLibraries).toHaveBeenCalledWith(2, [3, 7]);
  });

  it('getContentFilters throws when the target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.getContentFilters(5, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getContentFilters allows reading your own filters', async () => {
    const filters = {
      includeTags: [{ id: 1, name: 'Sci-Fi' }],
      excludeTags: [],
      includeGenres: [],
      excludeGenres: [{ id: 2, name: 'Horror' }],
    };
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: false });
    contentFilterRepo.findByUserIdWithNames.mockResolvedValue(filters);

    await expect(service.getContentFilters(5, reqUser({ id: 5 }))).resolves.toEqual(filters);
    expect(contentFilterRepo.findByUserIdWithNames).toHaveBeenCalledWith(5);
  });

  it('getContentFilters allows manage_users to read another user filters', async () => {
    const filters = {
      includeTags: [{ id: 1, name: 'Sci-Fi' }],
      excludeTags: [],
      includeGenres: [],
      excludeGenres: [],
    };
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: false });
    contentFilterRepo.findByUserIdWithNames.mockResolvedValue(filters);

    await expect(service.getContentFilters(5, reqUser({ id: 1, isSuperuser: false, permissions: [Permission.ManageUsers] }))).resolves.toEqual(
      filters,
    );
    expect(contentFilterRepo.findByUserIdWithNames).toHaveBeenCalledWith(5);
  });

  it('getContentFilters blocks callers without manage_users from reading another user filters', async () => {
    await expect(
      service.getContentFilters(5, reqUser({ id: 1, isSuperuser: false, permissions: [Permission.LibraryDownload] })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(userRepo.findByIdWithPermissions).not.toHaveBeenCalled();
    expect(contentFilterRepo.findByUserIdWithNames).not.toHaveBeenCalled();
  });

  it('getContentFilters allows superusers to read another user filters', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: false });
    contentFilterRepo.findByUserIdWithNames.mockResolvedValue({
      includeTags: [],
      excludeTags: [],
      includeGenres: [],
      excludeGenres: [],
    });

    await expect(service.getContentFilters(5, reqUser({ id: 1, isSuperuser: true }))).resolves.toEqual({
      includeTags: [],
      excludeTags: [],
      includeGenres: [],
      excludeGenres: [],
    });
  });

  it('setContentFilters throws when the target user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.setContentFilters(5, {} as any, reqUser({ isSuperuser: true }))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('setContentFilters allows manage_users to update filters', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: false });

    await expect(
      service.setContentFilters(
        5,
        { includeTagIds: [1], excludeGenreIds: [3], seeOwnRequestedBooks: true } as any,
        reqUser({ isSuperuser: false, permissions: [Permission.ManageUsers] }),
      ),
    ).resolves.toBeUndefined();

    expect(contentFilterRepo.replaceFilters).toHaveBeenCalledWith(5, {
      includeTagIds: [1],
      excludeTagIds: [],
      includeGenreIds: [],
      excludeGenreIds: [3],
    });
    expect(userRepo.update).toHaveBeenCalledWith(5, { seeOwnRequestedBooks: true });
  });

  it('setContentFilters blocks callers without manage_users from updating filters', async () => {
    await expect(
      service.setContentFilters(5, {} as any, reqUser({ isSuperuser: false, permissions: [Permission.LibraryDownload] })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(userRepo.findByIdWithPermissions).not.toHaveBeenCalled();
    expect(contentFilterRepo.replaceFilters).not.toHaveBeenCalled();
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('setContentFilters rejects superuser targets even for manage_users callers', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: true });

    await expect(
      service.setContentFilters(5, {} as any, reqUser({ isSuperuser: false, permissions: [Permission.ManageUsers] })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(contentFilterRepo.replaceFilters).not.toHaveBeenCalled();
  });

  it('setContentFilters fills missing arrays before replacing filters', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 5, isSuperuser: false });

    await expect(
      service.setContentFilters(5, { includeTagIds: [1], excludeGenreIds: [3] } as any, reqUser({ isSuperuser: true })),
    ).resolves.toBeUndefined();

    expect(contentFilterRepo.replaceFilters).toHaveBeenCalledWith(5, {
      includeTagIds: [1],
      excludeTagIds: [],
      includeGenreIds: [],
      excludeGenreIds: [3],
    });
  });

  it('adminResetPassword forbids non-superuser reset of superuser account', async () => {
    userRepo.generateResetToken.mockImplementation((_id, lifetimeFor) => lifetimeFor({ isSuperuser: true, provisioningMethod: 'local' }));
    await expect(service.adminResetPassword(2, reqUser())).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['oidc', 'shared'])('adminResetPassword rejects %s users', async (provisioningMethod) => {
    userRepo.generateResetToken.mockImplementation((_id, lifetimeFor) => lifetimeFor({ provisioningMethod }));
    await expect(service.adminResetPassword(2, reqUser())).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    [true, 1440],
    [false, 15],
  ] as const)('adminResetPassword chooses the lifetime for isDefaultPassword=%s', async (isDefaultPassword, expected) => {
    userRepo.generateResetToken.mockImplementation((_id, lifetimeFor) => {
      expect(lifetimeFor({ provisioningMethod: 'local', isDefaultPassword })).toBe(expected);
      return issuedToken;
    });
    await expect(service.adminResetPassword(2, reqUser())).resolves.toEqual({
      resetUrl: 'https://app.example.com/reset-password?token=reset-token',
      resetLinkExpiresAt: issuedToken.expiresAt.toISOString(),
    });
  });
});

describe('UserService.updateSeriesCollapsePreferences', () => {
  let service: UserService;
  const userRepo = {
    findByUsernameIgnoreCase: vi.fn(),
    findByEmail: vi.fn(),
    findByOidcSubject: vi.fn(),
    linkOidcIdentity: vi.fn(),
    createOidcUser: vi.fn(),
    setPermissions: vi.fn(),
    generateResetToken: vi.fn(),
    incrementTokenVersion: vi.fn(),
    findByIdWithPermissions: vi.fn(),
    create: vi.fn(),
    findAll: vi.fn(),
    findAssignable: vi.fn(),
    update: vi.fn(),
    countOtherSuperusers: vi.fn(),
    delete: vi.fn(),
    setSuperuser: vi.fn(),
    assignViewerLibraries: vi.fn(),
    findLibraryIdsByUserId: vi.fn(),
    findLibraryGrantsByUserId: vi.fn(),
    replaceLibraries: vi.fn(),
    findExistingLibraryIds: vi.fn(),
  };
  const contentFilterRepo = {
    findByUserIdWithNames: vi.fn(),
    replaceFilters: vi.fn(),
  };
  const appConfiguration = { appUrl: '' };
  const appSettingsService = {
    getDefaultLibraryAccessLibraryIds: vi.fn(),
  };
  const userStatistics = {
    rebuildDailyStatsForUser: vi.fn(),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    appConfiguration.appUrl = 'http://localhost:6263';
    appSettingsService.getDefaultLibraryAccessLibraryIds.mockResolvedValue([]);
    service = new UserService(
      userRepo as any,
      appConfiguration as any,
      contentFilterRepo as any,
      appSettingsService as any,
      userStatistics as any,
      new UserEventsService(),
      { assertPasswordLoginEnabled: vi.fn() } as any,
    );
  });

  it('throws NotFoundException when user does not exist', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue(null);

    await expect(service.updateSeriesCollapsePreferences(99, {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it('initialises preferences when none exist and sets global flag', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({ id: 1, settings: {} });

    await service.updateSeriesCollapsePreferences(1, { global: true });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: true,
          libraries: {},
          collections: {},
          smartScopes: {},
          authorPages: false,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('merges global preference with existing prefs', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: { '3': true }, collections: { '7': false } },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { global: true });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: true,
          libraries: { '3': true },
          collections: { '7': false },
          smartScopes: {},
          authorPages: false,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('merges a library override without disturbing others', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: { '1': true }, collections: {} },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { libraries: { '2': false } });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: false,
          libraries: { '1': true, '2': false },
          collections: {},
          smartScopes: {},
          authorPages: false,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('merges a collection override without disturbing library overrides', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: true, libraries: {}, collections: { '5': false } },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { collections: { '9': true } });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: true,
          libraries: {},
          collections: { '5': false, '9': true },
          smartScopes: {},
          authorPages: false,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('overwrites an existing override when the same key is provided again', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: { '3': true }, collections: {} },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { libraries: { '3': false } });

    expect(userRepo.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        settings: expect.objectContaining({
          seriesCollapsePreferences: expect.objectContaining({ libraries: { '3': false } }),
        }),
      }),
    );
  });

  it('merges smart scope overrides and removes null entries', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: {}, collections: {}, smartScopes: { '3': false, '8': true } },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { smartScopes: { '3': true, '8': null } });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: false,
          libraries: {},
          collections: {},
          smartScopes: { '3': true },
          authorPages: false,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('sets the author pages flag on its own', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: { '3': true }, collections: {} },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { authorPages: true });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: false,
          libraries: { '3': true },
          collections: {},
          smartScopes: {},
          authorPages: true,
          taxonomyPages: false,
          statisticsPages: false,
        },
      },
    });
  });

  it('sets the genre and tag pages flag on its own', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: true, libraries: {}, collections: {}, authorPages: true },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { taxonomyPages: true });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: true,
          libraries: {},
          collections: {},
          smartScopes: {},
          authorPages: true,
          taxonomyPages: true,
          statisticsPages: false,
        },
      },
    });
  });

  it('sets the Library Stats books flag on its own and keeps it when another scope is written', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: {}, collections: {}, taxonomyPages: true },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { statisticsPages: true });

    expect(userRepo.update).toHaveBeenCalledWith(1, {
      settings: {
        seriesCollapsePreferences: {
          global: false,
          libraries: {},
          collections: {},
          smartScopes: {},
          authorPages: false,
          taxonomyPages: true,
          statisticsPages: true,
        },
      },
    });

    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: { seriesCollapsePreferences: { global: false, libraries: {}, collections: {}, statisticsPages: true } },
    });

    await service.updateSeriesCollapsePreferences(1, { global: true });

    expect(userRepo.update).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({
        settings: expect.objectContaining({ seriesCollapsePreferences: expect.objectContaining({ statisticsPages: true }) }),
      }),
    );
  });

  it('leaves the author pages flag alone when another scope is written', async () => {
    userRepo.findByIdWithPermissions.mockResolvedValue({
      id: 1,
      settings: {
        seriesCollapsePreferences: { global: false, libraries: {}, collections: {}, authorPages: true },
      },
    });

    await service.updateSeriesCollapsePreferences(1, { global: true });

    expect(userRepo.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        settings: expect.objectContaining({
          seriesCollapsePreferences: expect.objectContaining({ authorPages: true }),
        }),
      }),
    );
  });
});
