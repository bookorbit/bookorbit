import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AppSettingsController } from './app-settings.controller';
import { AppSettingsService } from './app-settings.service';
import { OidcProviderService } from './oidc-provider.service';
import type { RequestUser } from '../../common/types/request-user';

function makeService(): jest.Mocked<AppSettingsService> {
  return {
    listSettings: vi.fn().mockResolvedValue([]),
    getValue: vi.fn(),
    update: vi.fn(),
    isBookDockAutoFetchEnabled: vi.fn(),
    isUpdateCheckEnabled: vi.fn(),
    isAuthorsProviderAudnexusEnabled: vi.fn(),
    getUploadPattern: vi.fn(),
    setUploadPattern: vi.fn(),
    getUploadPatternBookPerFolder: vi.fn(),
    setUploadPatternBookPerFolder: vi.fn(),
    getDownloadPattern: vi.fn(),
    setDownloadPattern: vi.fn(),
    isCrossPlatformPathSanitizationEnabled: vi.fn(),
    setCrossPlatformPathSanitizationEnabled: vi.fn(),
    getDefaultLibraryAccess: vi.fn(),
    setDefaultLibraryAccess: vi.fn(),
    getAutoFinalizeSettings: vi.fn(),
    getMetadataScoreWeights: vi.fn(),
    setMetadataScoreWeights: vi.fn(),
  } as unknown as jest.Mocked<AppSettingsService>;
}

function makeOidcProviderService(): jest.Mocked<OidcProviderService> {
  return {
    findAll: vi.fn().mockResolvedValue([]),
    findEnabled: vi.fn().mockResolvedValue([]),
    findBySlugOrFail: vi.fn(),
    findByIdOrFail: vi.fn(),
    findByIssuerUri: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    reorder: vi.fn(),
    testConnection: vi.fn(),
    listGroupMappings: vi.fn().mockResolvedValue([]),
    createGroupMapping: vi.fn(),
    updateGroupMapping: vi.fn(),
    deleteGroupMapping: vi.fn(),
  } as unknown as jest.Mocked<OidcProviderService>;
}

const superuser = { id: 1, isSuperuser: true } as RequestUser;
const delegatedAdmin = { id: 2, isSuperuser: false } as RequestUser;

describe('AppSettingsController', () => {
  let controller: AppSettingsController;
  let service: ReturnType<typeof makeService>;
  let oidcProviderService: ReturnType<typeof makeOidcProviderService>;

  beforeEach(async () => {
    service = makeService();
    oidcProviderService = makeOidcProviderService();
    const module = await Test.createTestingModule({
      controllers: [AppSettingsController],
      providers: [
        { provide: AppSettingsService, useValue: service },
        { provide: OidcProviderService, useValue: oidcProviderService },
      ],
    }).compile();
    controller = module.get(AppSettingsController);
  });

  describe('listSettings', () => {
    it('returns rows from service without oidc_config', async () => {
      const rows = [{ key: 'allow_registration', value: 'true' }];
      service.listSettings.mockResolvedValue(rows as never);
      expect(await controller.listSettings()).toEqual(rows);
    });
  });

  describe('update', () => {
    it('delegates to service.update', async () => {
      const setting = { key: 'allow_registration', value: 'true' };
      service.update.mockResolvedValue(setting as never);
      const result = await controller.update('allow_registration', { value: 'true' });
      expect(service.update).toHaveBeenCalledWith('allow_registration', 'true');
      expect(result).toEqual(setting);
    });
  });

  describe('getUploadPattern / setUploadPattern', () => {
    it('getUploadPattern returns pattern from service', async () => {
      service.getUploadPattern.mockResolvedValue('{title}');
      expect(await controller.getUploadPattern()).toEqual({ pattern: '{title}' });
    });

    it('setUploadPattern calls service and returns pattern', async () => {
      service.setUploadPattern.mockResolvedValue(undefined);
      const result = await controller.setUploadPattern({ pattern: '{title}' });
      expect(service.setUploadPattern).toHaveBeenCalledWith('{title}');
      expect(result).toEqual({ pattern: '{title}' });
    });
  });

  describe('getUploadPatternBookPerFolder / setUploadPatternBookPerFolder', () => {
    it('getUploadPatternBookPerFolder returns pattern from service', async () => {
      service.getUploadPatternBookPerFolder.mockResolvedValue('{title}/');
      expect(await controller.getUploadPatternBookPerFolder()).toEqual({ pattern: '{title}/' });
    });

    it('setUploadPatternBookPerFolder calls service and returns pattern', async () => {
      service.setUploadPatternBookPerFolder.mockResolvedValue(undefined);
      const result = await controller.setUploadPatternBookPerFolder({ pattern: '{title}/' });
      expect(service.setUploadPatternBookPerFolder).toHaveBeenCalledWith('{title}/');
      expect(result).toEqual({ pattern: '{title}/' });
    });
  });

  describe('getDownloadPattern / setDownloadPattern', () => {
    it('getDownloadPattern returns pattern from service', async () => {
      service.getDownloadPattern.mockResolvedValue('{originalFilename}');
      expect(await controller.getDownloadPattern()).toEqual({ pattern: '{originalFilename}' });
    });

    it('setDownloadPattern calls service and returns pattern', async () => {
      service.setDownloadPattern.mockResolvedValue(undefined);
      const result = await controller.setDownloadPattern({ pattern: '{originalFilename}' });
      expect(service.setDownloadPattern).toHaveBeenCalledWith('{originalFilename}');
      expect(result).toEqual({ pattern: '{originalFilename}' });
    });
  });

  describe('getCrossPlatformPathSanitization / setCrossPlatformPathSanitization', () => {
    it('getCrossPlatformPathSanitization returns enabled flag from service', async () => {
      service.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
      expect(await controller.getCrossPlatformPathSanitization()).toEqual({ enabled: true });
    });

    it('setCrossPlatformPathSanitization calls service and returns enabled flag', async () => {
      service.setCrossPlatformPathSanitizationEnabled.mockResolvedValue(undefined);
      const result = await controller.setCrossPlatformPathSanitization({ enabled: true });
      expect(service.setCrossPlatformPathSanitizationEnabled).toHaveBeenCalledWith(true);
      expect(result).toEqual({ enabled: true });
    });
  });

  describe('getDefaultLibraryAccess / setDefaultLibraryAccess', () => {
    it('getDefaultLibraryAccess returns configured IDs from service', async () => {
      service.getDefaultLibraryAccess.mockResolvedValue({ libraryIds: [1, 2] });
      expect(await controller.getDefaultLibraryAccess()).toEqual({ libraryIds: [1, 2] });
    });

    it('setDefaultLibraryAccess delegates to service', async () => {
      service.setDefaultLibraryAccess.mockResolvedValue({ libraryIds: [3] });
      const result = await controller.setDefaultLibraryAccess({ libraryIds: [3] });
      expect(service.setDefaultLibraryAccess).toHaveBeenCalledWith({ libraryIds: [3] });
      expect(result).toEqual({ libraryIds: [3] });
    });
  });

  describe('OIDC provider CRUD', () => {
    it('getOidcProvidersPublic returns enabled providers without secrets', async () => {
      oidcProviderService.findEnabled.mockResolvedValue([
        {
          id: 1,
          slug: 'keycloak',
          displayName: 'Keycloak',
          enabled: true,
          issuerUri: 'https://kc.example.com',
          clientId: 'bookorbit',
          clientSecret: 'secret',
          scopes: 'openid',
          iconUrl: null,
        },
      ] as never);
      const result = await controller.getOidcProvidersPublic();
      expect(result).toHaveLength(1);
      expect(result[0]).not.toHaveProperty('clientSecret');
      expect(result[0].clientId).toBe('bookorbit');
    });

    it('getOidcProvider masks clientSecret', async () => {
      oidcProviderService.findBySlugOrFail.mockResolvedValue({ id: 1, slug: 'keycloak', clientSecret: 'secret123' } as never);
      const result = await controller.getOidcProvider(superuser, 'keycloak');
      expect(result.clientSecret).toBe('***');
    });

    it('getOidcProvider returns empty clientSecret when not set', async () => {
      oidcProviderService.findBySlugOrFail.mockResolvedValue({ id: 1, slug: 'keycloak', clientSecret: '' } as never);
      const result = await controller.getOidcProvider(superuser, 'keycloak');
      expect(result.clientSecret).toBe('');
    });

    it('testOidcProviderConnection delegates to service', async () => {
      oidcProviderService.testConnection.mockResolvedValue({ success: true, issuer: 'https://kc.example.com' } as never);
      const result = await controller.testOidcProviderConnection(superuser, 'keycloak', 'https://kc.example.com');
      expect(oidcProviderService.testConnection).toHaveBeenCalledWith('https://kc.example.com');
      expect(result.success).toBe(true);
    });

    it('testOidcProviderConnection falls back to saved issuerUri', async () => {
      oidcProviderService.findBySlugOrFail.mockResolvedValue({ issuerUri: 'https://saved.example.com' } as never);
      oidcProviderService.testConnection.mockResolvedValue({ success: true } as never);
      await controller.testOidcProviderConnection(superuser, 'keycloak');
      expect(oidcProviderService.testConnection).toHaveBeenCalledWith('https://saved.example.com');
    });

    it('listOidcProviders masks every clientSecret', async () => {
      oidcProviderService.findAll.mockResolvedValue([
        { id: 1, slug: 'keycloak', clientSecret: 'secret123' },
        { id: 2, slug: 'other', clientSecret: '' },
      ] as never);
      const result = await controller.listOidcProviders(superuser);
      expect(result.map((provider) => provider.clientSecret)).toEqual(['***', '']);
    });

    it('lets a superuser write providers and group mappings', async () => {
      oidcProviderService.create.mockResolvedValue({ id: 1 } as never);
      await controller.createOidcProvider(superuser, { slug: 'keycloak' } as never);
      await controller.updateOidcProvider(superuser, 'keycloak', { enabled: true } as never);
      await controller.deleteOidcProvider(superuser, 'keycloak');
      await controller.reorderOidcProviders(superuser, { slugs: ['keycloak'] });
      await controller.createProviderGroupMapping(superuser, 'keycloak', { oidcGroupClaim: 'staff', permissionName: 'upload' } as never);
      await controller.updateProviderGroupMapping(superuser, 'keycloak', 3, { permissionName: 'upload' } as never);
      await controller.deleteProviderGroupMapping(superuser, 'keycloak', 3);

      expect(oidcProviderService.create).toHaveBeenCalledOnce();
      expect(oidcProviderService.update).toHaveBeenCalledOnce();
      expect(oidcProviderService.remove).toHaveBeenCalledWith('keycloak');
      expect(oidcProviderService.reorder).toHaveBeenCalledWith(['keycloak']);
      expect(oidcProviderService.createGroupMapping).toHaveBeenCalledOnce();
      expect(oidcProviderService.updateGroupMapping).toHaveBeenCalledOnce();
      expect(oidcProviderService.deleteGroupMapping).toHaveBeenCalledWith('keycloak', 3);
    });

    describe('without superuser status', () => {
      const calls: Array<[string, (c: AppSettingsController) => unknown]> = [
        ['listOidcProviders', (c) => c.listOidcProviders(delegatedAdmin)],
        ['getOidcProvider', (c) => c.getOidcProvider(delegatedAdmin, 'keycloak')],
        ['createOidcProvider', (c) => c.createOidcProvider(delegatedAdmin, { slug: 'x', allowLocalLinking: true } as never)],
        ['updateOidcProvider', (c) => c.updateOidcProvider(delegatedAdmin, 'keycloak', { allowLocalLinking: true } as never)],
        ['deleteOidcProvider', (c) => c.deleteOidcProvider(delegatedAdmin, 'keycloak')],
        ['testOidcProviderConnection', (c) => c.testOidcProviderConnection(delegatedAdmin, 'keycloak', 'https://kc.example.com')],
        ['reorderOidcProviders', (c) => c.reorderOidcProviders(delegatedAdmin, { slugs: ['keycloak'] })],
        ['listProviderGroupMappings', (c) => c.listProviderGroupMappings(delegatedAdmin, 'keycloak')],
        ['createProviderGroupMapping', (c) => c.createProviderGroupMapping(delegatedAdmin, 'keycloak', {} as never)],
        ['updateProviderGroupMapping', (c) => c.updateProviderGroupMapping(delegatedAdmin, 'keycloak', 3, {} as never)],
        ['deleteProviderGroupMapping', (c) => c.deleteProviderGroupMapping(delegatedAdmin, 'keycloak', 3)],
      ];

      it.each(calls)('%s is refused with 403 and touches nothing', async (_name, call) => {
        await expect(Promise.resolve().then(() => call(controller))).rejects.toBeInstanceOf(ForbiddenException);
        for (const fn of Object.values(oidcProviderService)) expect(fn).not.toHaveBeenCalled();
      });

      it('still serves the public provider list to anyone', async () => {
        await expect(controller.getOidcProvidersPublic()).resolves.toEqual([]);
      });
    });
  });
});
