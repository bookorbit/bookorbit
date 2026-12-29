export enum AuditAction {
  AuthRegister = "auth.register",
  AuthLogin = "auth.login",
  AuthLoginFailed = "auth.login.failed",
  AuthLogout = "auth.logout",
  AuthPasswordChange = "auth.password.change",
  AuthPasswordResetRequest = "auth.password.reset_request",
  AuthPasswordReset = "auth.password.reset",
  AuthPasswordAdminReset = "auth.password.admin_reset",
  AuthSessionRevoke = "auth.session.revoke",
  ApiKeyCreate = "auth.api_key.create",
  ApiKeyRename = "auth.api_key.rename",
  ApiKeyRegenerate = "auth.api_key.regenerate",
  ApiKeyRevoke = "auth.api_key.revoke",
  ApiKeyRevokeAll = "auth.api_key.revoke_all",

  MagicLinkCreate = "magic_link.create",
  MagicLinkLogin = "magic_link.login",
  MagicLinkRevoke = "magic_link.revoke",
  MagicLinkActivate = "magic_link.activate",
  MagicLinkDeactivate = "magic_link.deactivate",

  OidcLogin = "auth.oidc.login",
  OidcUserProvisioned = "auth.oidc.user_provisioned",
  OidcIdentityLinked = "auth.oidc.identity_linked",
  OidcIdentityUnlinked = "auth.oidc.identity_unlinked",

  UserCreate = "user.create",
  UserUpdate = "user.update",
  UserSelfUpdate = "user.self_update",
  UserDelete = "user.delete",
  UserPermissionSet = "user.permission.set",
  UserSuperuserEnable = "user.superuser.enable",
  UserSuperuserDisable = "user.superuser.disable",
  UserContentFiltersSet = "user.content_filters.set",
  UserUnlock = "user.unlock",
  ReadingInsightsSharingUpdate = "reading_insights.sharing.update",
  ReadingInsightsProfileView = "reading_insights.profile.view",

  LibraryCreate = "library.create",
  LibraryUpdate = "library.update",
  LibraryDelete = "library.delete",
  LibraryFolderAdd = "library.folder.add",
  LibraryFolderRemove = "library.folder.remove",
  LibraryAccessGrant = "library.access.grant",
  LibraryAccessUpdate = "library.access.update",
  LibraryAccessRevoke = "library.access.revoke",
  LibraryWriteMetadataToFiles = "library.write_metadata_to_files",
  LibraryBulkRename = "library.bulk_rename",
  LibraryRecomputeAddedAt = "library.recompute_added_at",
  LibraryReapplyRegexMetadata = "library.reapply_regex_metadata",

  BookUpload = "book.upload",
  BookMetadataUpdate = "book.metadata.update",
  BookMetadataLocksUpdate = "book.metadata.locks.update",
  BookDelete = "book.delete",
  BookBulkMetadataRefresh = "book.bulk.metadata_refresh",
  BookBulkDelete = "book.bulk.delete",
  BookBulkCoverReextract = "book.bulk.cover_reextract",
  BookBulkEmbedAudioCover = "book.bulk.embed_audio_cover",
  BookBulkSetStatus = "book.bulk.set_status",
  BookBulkSetRating = "book.bulk.set_rating",
  BookBulkSetMetadata = "book.bulk.set_metadata",
  BookBulkUpdateTags = "book.bulk.update_tags",
  BookBulkSetMetadataLock = "book.bulk.set_metadata_lock",
  BookBulkEditMetadata = "book.bulk.edit_metadata",
  BookBulkMoveLibrary = "book.bulk.move_library",
  BookBulkReadAloud = "book.bulk.read_aloud",
  BookBulkStoryGuide = "book.bulk.story_guide",
  BookBulkResetSortTitle = "book.bulk.reset_sort_title",
  BulkRunCancel = "book.bulk.run_cancel",
  BookMerge = "book.merge",
  BookLink = "book.link",
  BookUnlink = "book.unlink",
  BookDuplicatesResolve = "book.duplicates.resolve",
  BookReadingStateReset = "book.reading_state.reset",

  BookWriteAndRename = "book.write_and_rename",
  BookEmbedAudioCover = "book.embed_audio_cover",

  CollectionCreate = "collection.create",
  CollectionUpdate = "collection.update",
  CollectionDelete = "collection.delete",
  CollectionBooksAdd = "collection.books.add",
  CollectionBooksRemove = "collection.books.remove",

  SmartScopeCreate = "smart_scope.create",
  SmartScopeUpdate = "smart_scope.update",
  SmartScopeDelete = "smart_scope.delete",

  BookDockFinalize = "book_dock.finalize",
  LibraryDockUpdate = "library_dock.update",
  LibraryDockFolderRename = "library_dock.folder.rename",
  LibraryDockFolderAdopt = "library_dock.folder.adopt",
  LibraryDockFolderMove = "library_dock.folder.move_to_unsorted",
  LibraryDockFolderRemove = "library_dock.folder.remove",

  AiJobBuild = "ai_job.build",
  AiJobUpdate = "ai_job.update",
  AiJobRebuild = "ai_job.rebuild",
  AiJobRetry = "ai_job.retry",
  AiJobCancel = "ai_job.cancel",
  AiJobPause = "ai_job.pause",
  AiJobPrioritize = "ai_job.prioritize",
  AiJobOutputDelete = "ai_job.output.delete",

  StoryGuideExport = "story_guide.export",
  StoryGuideImport = "story_guide.import",
  StoryGuideRestore = "story_guide.restore",

  BookRequestCreate = "book_request.create",
  BookRequestApprove = "book_request.approve",
  BookRequestReject = "book_request.reject",
  BookRequestCancel = "book_request.cancel",
  BookRequestFulfill = "book_request.fulfill",
  BookRequestGrab = "book_request.grab",
  BookRequestImport = "book_request.import",
  BookRequestRemoveDownload = "book_request.remove_download",
  BookRequestDelete = "book_request.delete",

  DownloadClientCreate = "download_client.create",
  DownloadClientUpdate = "download_client.update",
  DownloadClientDelete = "download_client.delete",

  RequestIndexerCreate = "request_indexer.create",
  RequestIndexerUpdate = "request_indexer.update",
  RequestIndexerDelete = "request_indexer.delete",
  RequestIndexerPluginInspect = "request_indexer.plugin.inspect",
  RequestIndexerPluginInstall = "request_indexer.plugin.install",
  RequestIndexerPluginRemove = "request_indexer.plugin.remove",

  MetadataHttpProviderCreate = "metadata_http_provider.create",
  MetadataHttpProviderUpdate = "metadata_http_provider.update",
  MetadataHttpProviderDelete = "metadata_http_provider.delete",

  AiConnectionCreate = "ai.connection.create",
  AiConnectionUpdate = "ai.connection.update",
  AiConnectionDelete = "ai.connection.delete",
  AiConnectionKeyReplace = "ai.connection.key_replace",
  AiConnectionKeyRemove = "ai.connection.key_remove",
  AiSlotsUpdate = "ai.slots.update",
  AiFeatureUpdate = "ai.feature.update",
  AiBudgetUpdate = "ai.budget.update",
  AiSpeedsReset = "ai.speeds.reset",
  AiPrivacyConfirm = "ai.privacy.confirm",

  AuthorUpdate = "author.update",
  AuthorDelete = "author.delete",
  AuthorMerge = "author.merge",
  AuthorEnrichmentConfigUpdate = "author.enrichment.config_update",
  AuthorEnrichmentPause = "author.enrichment.pause",
  AuthorEnrichmentResume = "author.enrichment.resume",
  AuthorEnrichmentCancel = "author.enrichment.cancel",
  AuthorBulkMetadataRefresh = "author.bulk.metadata_refresh",

  EntityManagerMerge = "entity_manager.merge",
  EntityManagerRename = "entity_manager.rename",
  EntityManagerDelete = "entity_manager.delete",
  EntityManagerSplit = "entity_manager.split",
  EntityManagerDismiss = "entity_manager.dismiss",
  EntityManagerUndismiss = "entity_manager.undismiss",
  EntityManagerUndo = "entity_manager.undo",
  EntityManagerSortName = "entity_manager.sort_name",
  EntityManagerRuleChange = "entity_manager.rule_change",
  EntityManagerGenreBlock = "entity_manager.genre_block",

  AppSettingsUpdate = "app_settings.update",

  NotificationChannelCreate = "notification_channel.create",
  NotificationChannelUpdate = "notification_channel.update",
  NotificationChannelDelete = "notification_channel.delete",
  NotificationChannelOpenToReaders = "notification_channel.open_to_readers",
  NotificationChannelCloseToReaders = "notification_channel.close_to_readers",

  KoboDeviceRegister = "kobo.device.register",
  KoboDeviceRename = "kobo.device.rename",
  KoboDeviceRemove = "kobo.device.remove",

  EmailProviderCreate = "email.provider.create",
  EmailProviderUpdate = "email.provider.update",
  EmailProviderDelete = "email.provider.delete",
  EmailProviderSetDefault = "email.provider.set_default",
  EmailProviderSetSystem = "email.provider.set_system",
  EmailProviderClearSystem = "email.provider.clear_system",

  EmailTemplateCreate = "email.template.create",
  EmailTemplateUpdate = "email.template.update",
  EmailTemplateDelete = "email.template.delete",
  EmailTemplateSetDefault = "email.template.set_default",

  EmailRecipientCreate = "email.recipient.create",
  EmailRecipientUpdate = "email.recipient.update",
  EmailRecipientDelete = "email.recipient.delete",

  EmailRecipientGroupCreate = "email.recipient_group.create",
  EmailRecipientGroupUpdate = "email.recipient_group.update",
  EmailRecipientGroupDelete = "email.recipient_group.delete",
  EmailRecipientGroupMemberAdd = "email.recipient_group.member_add",
  EmailRecipientGroupMemberRemove = "email.recipient_group.member_remove",

  MaintenanceMissingBooksClean = "maintenance.missing_books.clean",
  MaintenanceBrokenCoversClean = "maintenance.broken_covers.clean",
  MaintenanceOrphanedCoversClean = "maintenance.orphaned_covers.clean",
}

export enum AuditResource {
  User = "user",
  Library = "library",
  Book = "book",
  Collection = "collection",
  SmartScope = "smart_scope",
  BookDockFile = "book_dock_file",
  LibraryDock = "library_dock",
  BookRequest = "book_request",
  DownloadClient = "download_client",
  RequestIndexer = "request_indexer",
  MetadataHttpProvider = "metadata_http_provider",
  AiConnection = "ai_connection",
  AiSettings = "ai_settings",
  Author = "author",
  AppSettings = "app_settings",
  NotificationChannel = "notification_channel",
  Genre = "genre",
  Tag = "tag",
  KoboDevice = "kobo_device",
  EmailProvider = "email_provider",
  EmailTemplate = "email_template",
  EmailRecipient = "email_recipient",
  EmailRecipientGroup = "email_recipient_group",
  Narrator = "narrator",
  Publisher = "publisher",
  Language = "language",
  Series = "series",
  OidcIdentity = "oidc_identity",
  MagicLinkToken = "magic_link_token",
  ApiKey = "api_key",
  ReadingInsightsProfile = "reading_insights_profile",
}

export interface AuditLogEntry {
  id: number;
  userId: number | null;
  actorUsername: string;
  action: string;
  resource: string | null;
  resourceId: number | null;
  description: string;
  ip: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
  /** The person's display name while their account exists. */
  actorName?: string | null;
  /** Name of the target: its current name, or the last one the log saw if it is gone. Null when unknown. */
  targetLabel?: string | null;
  /** Whether the target still exists. Null when the target type has nothing to look up. */
  targetExists?: boolean | null;
}

export interface BookDeletionAuditBook {
  id: number;
  title: string | null;
}

export interface BookDeletionAuditMeta {
  total: number;
  books: BookDeletionAuditBook[];
  omitted: number;
}

export interface AuditActorOption {
  userId: number | null;
  username: string;
  /** Display name while the account exists. */
  name?: string | null;
}

export interface AuditLogPage {
  data: AuditLogEntry[];
  total: number;
}

/**
 * Display groups for audit events. `other` catches actions this build does not know yet, so an
 * older client or a newer server never fails to place a row.
 */
export const AUDIT_CATEGORIES = ["access", "users", "libraries", "books", "requests", "collections", "devices", "settings", "other"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** Action prefixes per category. The server filters with these and the client labels with them. */
export const AUDIT_CATEGORY_PREFIXES: Record<Exclude<AuditCategory, "other">, readonly string[]> = {
  access: ["auth.", "magic_link."],
  users: ["user.", "reading_insights."],
  libraries: ["library."],
  books: ["book.", "book_dock.", "ai_job.", "story_guide."],
  requests: ["book_request.", "download_client.", "request_indexer."],
  collections: ["collection.", "smart_scope."],
  devices: ["kobo.", "email."],
  settings: [
    "app_settings.",
    "entity_manager.",
    "author.",
    "maintenance.",
    "metadata_http_provider.",
    "ai.",
    "library_dock.",
    "notification_channel.",
  ],
};

export function getAuditCategory(action: string): AuditCategory {
  for (const [category, prefixes] of Object.entries(AUDIT_CATEGORY_PREFIXES)) {
    if (prefixes.some((prefix) => action.startsWith(prefix))) return category as AuditCategory;
  }
  return "other";
}

/** Routine sign-in traffic: left out of the Changes view and folded in the Sign-ins view. */
export const AUDIT_SIGN_IN_ACTIONS: readonly AuditAction[] = [
  AuditAction.AuthLogin,
  AuditAction.AuthLogout,
  AuditAction.AuthLoginFailed,
  AuditAction.OidcLogin,
  AuditAction.MagicLinkLogin,
];

/** Security groups shown as chips in the Security view. Their union is the Security view. */
export const AUDIT_SECURITY_GROUPS = {
  failed: [AuditAction.AuthLoginFailed],
  accounts: [
    AuditAction.AuthRegister,
    AuditAction.UserCreate,
    AuditAction.UserUpdate,
    AuditAction.UserDelete,
    AuditAction.UserUnlock,
    AuditAction.OidcUserProvisioned,
  ],
  passwords: [
    AuditAction.AuthPasswordChange,
    AuditAction.AuthPasswordResetRequest,
    AuditAction.AuthPasswordReset,
    AuditAction.AuthPasswordAdminReset,
  ],
  permissions: [AuditAction.UserPermissionSet, AuditAction.UserSuperuserEnable, AuditAction.UserSuperuserDisable],
  access: [
    AuditAction.UserContentFiltersSet,
    AuditAction.LibraryAccessGrant,
    AuditAction.LibraryAccessUpdate,
    AuditAction.LibraryAccessRevoke,
    AuditAction.ReadingInsightsSharingUpdate,
  ],
  links: [
    AuditAction.AuthSessionRevoke,
    AuditAction.ApiKeyCreate,
    AuditAction.ApiKeyRegenerate,
    AuditAction.ApiKeyRevoke,
    AuditAction.ApiKeyRevokeAll,
    AuditAction.MagicLinkCreate,
    AuditAction.MagicLinkRevoke,
    AuditAction.MagicLinkActivate,
    AuditAction.MagicLinkDeactivate,
    AuditAction.OidcIdentityLinked,
    AuditAction.OidcIdentityUnlinked,
  ],
} as const satisfies Record<string, readonly AuditAction[]>;
export type AuditSecurityGroup = keyof typeof AUDIT_SECURITY_GROUPS;
export const AUDIT_SECURITY_GROUP_KEYS = Object.keys(AUDIT_SECURITY_GROUPS) as AuditSecurityGroup[];
export const AUDIT_SECURITY_ACTIONS: readonly AuditAction[] = Object.values(AUDIT_SECURITY_GROUPS).flat();

/** `changes` is everything except sign-in traffic. Omitting the kind keeps the original unfiltered list. */
export const AUDIT_LOG_KINDS = ["changes", "signins", "security"] as const;
export type AuditLogKind = (typeof AUDIT_LOG_KINDS)[number];

export interface AuditLogSummary {
  /** Events matching the filters, per view. `all` ignores the view. */
  kinds: Record<AuditLogKind | "all", number>;
  /** Per category, within the requested view. */
  categories: Partial<Record<AuditCategory, number>>;
  /** Per security group, within the filters. */
  securityGroups: Record<AuditSecurityGroup, number>;
  retentionDays: number;
  oldestAt: string | null;
}

/** Sign-in traffic folded per person, local day and address. */
export interface AuditSignInGroup {
  day: string;
  actorUsername: string;
  actorName: string | null;
  userId: number | null;
  ip: string | null;
  signIns: number;
  signOuts: number;
  failed: number;
  failedUsernames: string[];
  firstAt: string;
  lastAt: string;
}

export interface AuditSignInPage {
  data: AuditSignInGroup[];
  total: number;
}
