vi.mock('fs/promises', () => ({
  stat: vi.fn(),
}));

vi.mock('fs', () => ({
  createReadStream: vi.fn(),
}));

import { AuditAction, Permission } from '@bookorbit/types';
import { BadRequestException } from '@nestjs/common';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';

import { INTERACTIVE_ONLY_KEY } from '../../common/decorators/api-key-policy.decorator';
import { AUDITABLE_KEY } from '../../common/decorators/auditable.decorator';
import { FORBIDDEN_PERMISSION_KEY } from '../../common/decorators/forbid-permission.decorator';
import { UserController } from './user.controller';
import { MAX_USER_AVATAR_BYTES } from './user-avatar.service';

const statMock = vi.mocked(stat);
const createReadStreamMock = vi.mocked(createReadStream);

describe('UserController', () => {
  const userService = {
    findAll: vi.fn(),
    findAssignable: vi.fn(),
    updateMe: vi.fn(),
    updateMySettings: vi.fn(),
    updateReaderStorageMode: vi.fn(),
    updateThemeStorageMode: vi.fn(),
    findById: vi.fn(),
    createUser: vi.fn(),
    updateUser: vi.fn(),
    deleteUser: vi.fn(),
    setPermissions: vi.fn(),
    setSuperuser: vi.fn(),
    getLibraryIds: vi.fn(),
    getLibraryGrants: vi.fn(),
    setLibraries: vi.fn(),
    adminResetPassword: vi.fn(),
    unlockUser: vi.fn(),
    getContentFilters: vi.fn(),
    setContentFilters: vi.fn(),
  };
  const userAvatarService = {
    uploadOwnAvatar: vi.fn(),
    removeOwnAvatar: vi.fn(),
    getAvatarPath: vi.fn(),
  };

  const controller = new UserController(userService as any, userAvatarService as any);

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('delegates list and profile update operations', async () => {
    const query = { page: 0, pageSize: 25, sortBy: 'username', sortDir: 'asc' } as any;
    await controller.findAll(query);
    await controller.findAssignable();
    await controller.updateMe({ id: 7 } as any, { name: 'Updated' } as any);

    expect(userService.findAll).toHaveBeenCalledWith(query);
    expect(userService.findAssignable).toHaveBeenCalled();
    expect(userService.updateMe).toHaveBeenCalledWith(7, { name: 'Updated' });
  });

  it('delegates settings update to updateMySettings service method', async () => {
    const settings = { dashboardConfig: { readingGoal: 12 } };
    userService.updateMySettings.mockResolvedValue({ id: 7, settings });

    const user = { id: 7, permissions: [] } as any;
    const result = await controller.updateMySettings(user, { settings } as any);

    expect(userService.updateMySettings).toHaveBeenCalledWith(user, { settings });
    expect(result).toEqual({ id: 7, settings });
  });

  it('uploads avatar bytes with multipart file limits', async () => {
    const user = { id: 7 } as any;
    const buffer = Buffer.from('img');
    const req = {
      file: vi.fn().mockResolvedValue({
        mimetype: 'image/png',
        toBuffer: vi.fn().mockResolvedValue(buffer),
      }),
    } as any;

    await controller.uploadMyAvatar(user, req);

    expect(req.file).toHaveBeenCalledWith({ limits: { fileSize: MAX_USER_AVATAR_BYTES } });
    expect(userAvatarService.uploadOwnAvatar).toHaveBeenCalledWith(user, buffer, 'image/png');
  });

  it('maps req.file size-limit errors to bad request', async () => {
    const tooLargeError = Object.assign(new Error('request file too large'), {
      code: 'FST_REQ_FILE_TOO_LARGE',
      statusCode: 413,
    });
    const req = {
      file: vi.fn().mockRejectedValue(tooLargeError),
    } as any;

    await expect(controller.uploadMyAvatar({ id: 7 } as any, req)).rejects.toThrow(BadRequestException);
    await expect(controller.uploadMyAvatar({ id: 7 } as any, req)).rejects.toThrow('Image exceeds 5 MB limit');
  });

  it('maps multipart toBuffer size-limit errors to bad request', async () => {
    const tooLargeError = Object.assign(new Error('request file too large'), {
      code: 'FST_REQ_FILE_TOO_LARGE',
      statusCode: 413,
    });
    const req = {
      file: vi.fn().mockResolvedValue({
        mimetype: 'image/jpeg',
        toBuffer: vi.fn().mockRejectedValue(tooLargeError),
      }),
    } as any;

    await expect(controller.uploadMyAvatar({ id: 7 } as any, req)).rejects.toThrow(BadRequestException);
    await expect(controller.uploadMyAvatar({ id: 7 } as any, req)).rejects.toThrow('Image exceeds 5 MB limit');
    expect(userAvatarService.uploadOwnAvatar).not.toHaveBeenCalled();
  });

  it('rethrows unknown multipart errors and validates missing file', async () => {
    const reqFileError = new Error('unexpected req.file failure');
    const req = { file: vi.fn().mockRejectedValue(reqFileError) } as any;
    await expect(controller.uploadMyAvatar({ id: 7 } as any, req)).rejects.toBe(reqFileError);

    const reqWithoutFile = { file: vi.fn().mockResolvedValue(null) } as any;
    await expect(controller.uploadMyAvatar({ id: 7 } as any, reqWithoutFile)).rejects.toThrow('No file provided');
  });

  it('delegates avatar delete and returns avatar content with cache handling', async () => {
    const reply = {
      status: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
      header: vi.fn().mockReturnThis(),
      type: vi.fn().mockReturnThis(),
    };

    await controller.deleteMyAvatar({ id: 7 } as any);
    expect(userAvatarService.removeOwnAvatar).toHaveBeenCalledWith({ id: 7 });

    userAvatarService.getAvatarPath.mockResolvedValueOnce(null);
    await controller.getAvatar({ id: 7 } as any, 2, reply as any);
    expect(reply.status).toHaveBeenCalledWith(404);
    expect(reply.send).toHaveBeenCalledWith({ message: 'No avatar for user 2' });

    userAvatarService.getAvatarPath.mockResolvedValueOnce('/avatars/u2.jpg');
    statMock.mockResolvedValueOnce({ mtimeMs: 1234.56 } as any);
    await controller.getAvatar({ id: 7 } as any, 2, reply as any, '"1234"');
    expect(reply.status).toHaveBeenCalledWith(304);

    const stream = {} as any;
    createReadStreamMock.mockReturnValue(stream);
    userAvatarService.getAvatarPath.mockResolvedValueOnce('/avatars/u2.jpg');
    statMock.mockResolvedValueOnce({ mtimeMs: 5678.9 } as any);
    await controller.getAvatar({ id: 7 } as any, 2, reply as any);

    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-cache');
    expect(reply.header).toHaveBeenCalledWith('ETag', '"5678"');
    expect(reply.type).toHaveBeenCalledWith('image/jpeg');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  it('delegates user management operations', async () => {
    const requester = { id: 1 } as any;
    const dto = { permissionNames: [Permission.LibraryDownload] };
    const setLibrariesDto = { libraryIds: [1, 2] };

    await controller.findById(8);
    await controller.createUser({ username: 'new' } as any);
    await controller.updateUser(8, { name: 'updated' } as any, requester);
    await controller.deleteUser(8, requester);
    await controller.setPermissions(8, dto as any, requester);
    await controller.setSuperuser(8, { isSuperuser: true }, requester);
    await controller.getLibraries(8);
    await controller.getLibraryGrants(8);
    await controller.setLibraries(8, setLibrariesDto as any, requester);
    await controller.adminResetPassword(8, requester);
    await controller.unlockUser(8, requester);

    expect(userService.findById).toHaveBeenCalledWith(8);
    expect(userService.createUser).toHaveBeenCalledWith({ username: 'new' });
    expect(userService.updateUser).toHaveBeenCalledWith(8, { name: 'updated' }, requester);
    expect(userService.deleteUser).toHaveBeenCalledWith(8, requester);
    expect(userService.setPermissions).toHaveBeenCalledWith(8, dto, requester);
    expect(userService.setSuperuser).toHaveBeenCalledWith(8, true, requester);
    expect(userService.getLibraryIds).toHaveBeenCalledWith(8);
    expect(userService.getLibraryGrants).toHaveBeenCalledWith(8);
    expect(userService.setLibraries).toHaveBeenCalledWith(8, [1, 2], requester);
    expect(userService.adminResetPassword).toHaveBeenCalledWith(8, requester);
    expect(userService.unlockUser).toHaveBeenCalledWith(8, requester);
  });

  describe('content filter endpoints', () => {
    it('delegates content filter reads and writes to the service', async () => {
      const requester = { id: 1, isSuperuser: true } as any;
      const currentUser = { id: 7 } as any;
      const filters = {
        includeTags: [{ id: 1, name: 'Sci-Fi' }],
        excludeTags: [],
        includeGenres: [{ id: 2, name: 'Fantasy' }],
        excludeGenres: [],
      };
      const dto = { includeTagIds: [1], excludeGenreIds: [2] };

      userService.getContentFilters.mockResolvedValueOnce(filters).mockResolvedValueOnce(filters);
      userService.setContentFilters.mockResolvedValue(undefined);

      await expect(controller.getMyContentFilters(currentUser)).resolves.toEqual(filters);
      await expect(controller.getContentFilters(9, requester)).resolves.toEqual(filters);
      await expect(controller.setContentFilters(9, dto as any, requester)).resolves.toBeUndefined();

      expect(userService.getContentFilters).toHaveBeenNthCalledWith(1, 7, currentUser);
      expect(userService.getContentFilters).toHaveBeenNthCalledWith(2, 9, requester);
      expect(userService.setContentFilters).toHaveBeenCalledWith(9, dto, requester);
    });
  });

  it.each(['createUser', 'setPermissions', 'setSuperuser', 'adminResetPassword'] as const)(
    'keeps %s out of reach of API keys, which may not mint or empower accounts',
    (handler) => {
      expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, UserController.prototype[handler])).toBe(true);
    },
  );

  it('defines auditable metadata for create/update/delete/superuser operations', () => {
    const createAudit = Reflect.getMetadata(AUDITABLE_KEY, UserController.prototype.createUser) as {
      action: AuditAction;
      getResourceId: (req: unknown, responseBody: { id?: number }) => number | undefined;
      description: (req: unknown, responseBody: { username?: string }) => string;
    };
    expect(createAudit.action).toBe(AuditAction.UserCreate);
    expect(createAudit.getResourceId({} as never, { id: 9 })).toBe(9);
    expect(createAudit.description({} as never, { username: 'alice' })).toBe("Created user 'alice'");

    const updateAudit = Reflect.getMetadata(AUDITABLE_KEY, UserController.prototype.updateUser) as {
      getResourceId: (req: { params: Record<string, string> }) => number;
      description: (req: { params: Record<string, string> }, responseBody: unknown) => string;
    };
    expect(updateAudit.getResourceId({ params: { id: '15' } })).toBe(15);
    expect(updateAudit.description({ params: { id: '15' } }, null)).toBe('Updated user #15');

    const deleteAudit = Reflect.getMetadata(AUDITABLE_KEY, UserController.prototype.deleteUser) as {
      getResourceId: (req: { params: Record<string, string> }) => number;
      description: (req: { params: Record<string, string> }, responseBody: unknown) => string;
    };
    expect(deleteAudit.getResourceId({ params: { id: '16' } })).toBe(16);
    expect(deleteAudit.description({ params: { id: '16' } }, null)).toBe('Deleted user #16');

    const superuserAudit = Reflect.getMetadata(AUDITABLE_KEY, UserController.prototype.setSuperuser) as {
      action: (req: { body: { isSuperuser: boolean } }, responseBody: unknown) => AuditAction;
      getResourceId: (req: { params: Record<string, string> }) => number;
      description: (req: { params: Record<string, string>; body: { isSuperuser?: boolean } }, responseBody: unknown) => string;
    };
    expect(superuserAudit.getResourceId({ params: { id: '17' } })).toBe(17);
    expect(superuserAudit.action({ body: { isSuperuser: true } }, null)).toBe(AuditAction.UserSuperuserEnable);
    expect(superuserAudit.action({ body: { isSuperuser: false } }, null)).toBe(AuditAction.UserSuperuserDisable);
    expect(superuserAudit.description({ params: { id: '17' }, body: { isSuperuser: true } }, null)).toBe('Enabled superuser for user #17');
    expect(superuserAudit.description({ params: { id: '17' }, body: { isSuperuser: false } }, null)).toBe('Disabled superuser for user #17');
  });

  it('defines forbidden-permission metadata for self account edit endpoints', () => {
    const updateProfileForbidden = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.updateMe) as {
      permission: Permission;
      message?: string;
    };
    const uploadAvatarForbidden = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.uploadMyAvatar) as {
      permission: Permission;
      message?: string;
    };
    const deleteAvatarForbidden = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.deleteMyAvatar) as {
      permission: Permission;
      message?: string;
    };

    expect(updateProfileForbidden).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot edit account settings',
    });
    expect(uploadAvatarForbidden).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot edit account settings',
    });
    expect(deleteAvatarForbidden).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot edit account settings',
    });
  });

  it('updateMySettings has no demo-restriction metadata - demo users may update UI settings', () => {
    const settingsForbidden = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.updateMySettings);
    expect(settingsForbidden).toBeUndefined();
  });

  it('delegates reader storage mode update to updateReaderStorageMode service method', async () => {
    userService.updateReaderStorageMode.mockResolvedValue({ id: 7, settings: { syncReaderPreferences: true } });

    await controller.updateReaderStorageMode({ id: 7 } as any, { sync: true } as any);

    expect(userService.updateReaderStorageMode).toHaveBeenCalledWith(7, true);
  });

  it('updateReaderStorageMode has ForbidPermission DemoRestricted metadata', () => {
    const meta = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.updateReaderStorageMode) as {
      permission: Permission;
      message?: string;
    };
    expect(meta).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot change reader storage mode',
    });
  });

  it('delegates theme storage mode update to updateThemeStorageMode service method', async () => {
    userService.updateThemeStorageMode.mockResolvedValue({ id: 7, settings: { syncThemePreferences: true } });

    await controller.updateThemeStorageMode({ id: 7 } as any, { sync: true } as any);

    expect(userService.updateThemeStorageMode).toHaveBeenCalledWith(7, true);
  });

  it('updateThemeStorageMode has ForbidPermission DemoRestricted metadata', () => {
    const meta = Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, UserController.prototype.updateThemeStorageMode) as {
      permission: Permission;
      message?: string;
    };
    expect(meta).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot change theme storage mode',
    });
  });
});
