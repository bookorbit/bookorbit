import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { hash } from 'bcryptjs';

import { Permission, withRequiredPermissions } from '@bookorbit/types';
import type {
  InvitationLifetimeMinutes,
  UserAttentionReason,
  UserLibraryGrant,
  UserListSortDirection,
  UserListSortField,
  UserListState,
  UserListSummary,
} from '@bookorbit/types';
import { RequestUser } from '../../common/types/request-user';
import { isUniqueViolation } from '../../common/utils/db-error.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { AuthenticationPolicyService } from '../../common/services/authentication-policy.service';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const PASSWORD_RESET_LIFETIME_MINUTES = 15;
type ResetTokenTarget = Pick<typeof schema.users.$inferSelect, 'isDefaultPassword' | 'provisioningMethod' | 'isSuperuser'>;
export type IssuedResetToken = { rawToken: string; expiresAt: Date };

export type ManagedUserMutationStatus = 'updated' | 'target_not_found' | 'requester_not_superuser' | 'last_superuser';
export type SuperuserTransitionStatus = ManagedUserMutationStatus | 'unchanged' | 'self_target' | 'shared_target' | 'target_no_oidc';

/**
 * An account needs an administrator's attention when it is locked out, is still on the
 * password it was created with, or was provisioned and never arrived. Disabled accounts are
 * excluded: there is nothing to repair on an account nobody can sign in to.
 */
function attentionCondition(): SQL {
  return and(
    eq(schema.users.active, true),
    or(
      sql`${schema.users.lockedUntil} is not null and ${schema.users.lockedUntil} > now()`,
      eq(schema.users.isDefaultPassword, true),
      isNull(schema.users.lastAuthenticatedAt),
    ),
  )!;
}

/**
 * One reason per account, most urgent first. `neverSignedIn` outranks `defaultPassword`
 * because every freshly created account carries the default-password flag until its reset
 * link is used - reporting that instead would hide every invite that never landed.
 */
function attentionReason(row: { lockedUntil: Date | null; lastAuthenticatedAt: Date | null }): UserAttentionReason {
  if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) return 'locked';
  if (row.lastAuthenticatedAt === null) return 'neverSignedIn';
  return 'defaultPassword';
}

/** Same ranking as `attentionReason`, expressed for the ORDER BY. */
const attentionRank = sql`case
  when ${schema.users.lockedUntil} is not null and ${schema.users.lockedUntil} > now() then 0
  when ${schema.users.lastAuthenticatedAt} is null then 1
  else 2 end`;

export interface UserListQuery {
  page: number;
  pageSize: number;
  search?: string;
  state?: UserListState;
  provisioningMethod?: string;
  sortBy: UserListSortField;
  sortDir: UserListSortDirection;
}

@Injectable()
export class UserRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authenticationPolicy: AuthenticationPolicyService,
  ) {}

  async findAll(query: UserListQuery) {
    const { page, pageSize } = query;
    const offset = page * pageSize;

    const filters = this.buildListFilters(query);
    const conditions = filters.length > 0 ? and(...filters) : undefined;
    const sortColumn = {
      username: schema.users.username,
      name: schema.users.name,
      email: schema.users.email,
      createdAt: schema.users.createdAt,
      lastActive: schema.users.lastAuthenticatedAt,
    }[query.sortBy];
    const direction = query.sortDir === 'desc' ? sql.raw('desc') : sql.raw('asc');

    const [userPage, [{ total }]] = await Promise.all([
      this.db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(conditions)
        .orderBy(sql`${sortColumn} ${direction} nulls last`, asc(schema.users.username))
        .limit(pageSize)
        .offset(offset),
      this.db.select({ total: count() }).from(schema.users).where(conditions),
    ]);
    const normalizedTotal = Number(total);

    const userIds = userPage.map((u) => u.id);
    if (userIds.length === 0) return { users: [], total: normalizedTotal };

    const rows = await this.db
      .select({
        id: schema.users.id,
        username: schema.users.username,
        name: schema.users.name,
        email: schema.users.email,
        active: schema.users.active,
        isSuperuser: schema.users.isSuperuser,
        isDefaultPassword: schema.users.isDefaultPassword,
        lockedUntil: schema.users.lockedUntil,
        failedLoginAttempts: schema.users.failedLoginAttempts,
        provisioningMethod: schema.users.provisioningMethod,
        avatarUrl: schema.users.avatarUrl,
        createdAt: schema.users.createdAt,
        lastAuthenticatedAt: schema.users.lastAuthenticatedAt,
        permissionName: schema.userPermissions.permissionName,
      })
      .from(schema.users)
      .leftJoin(schema.userPermissions, eq(schema.userPermissions.userId, schema.users.id))
      .where(inArray(schema.users.id, userIds))
      .orderBy(schema.users.username);

    type UserListItem = {
      id: number;
      username: string;
      name: string;
      email: string | null;
      active: boolean;
      isSuperuser: boolean;
      isDefaultPassword: boolean;
      lockedUntil: Date | null;
      failedLoginAttempts: number;
      provisioningMethod: string;
      avatarUrl: string | null;
      createdAt: Date;
      lastAuthenticatedAt: Date | null;
      permissions: Permission[];
      hasContentFilters: boolean;
      libraryAccessCount: number;
    };

    const usersMap = new Map<number, UserListItem>();
    for (const row of rows) {
      if (!usersMap.has(row.id)) {
        usersMap.set(row.id, {
          id: row.id,
          username: row.username,
          name: row.name,
          email: row.email,
          active: row.active,
          isSuperuser: row.isSuperuser,
          isDefaultPassword: row.isDefaultPassword,
          lockedUntil: row.lockedUntil,
          failedLoginAttempts: row.failedLoginAttempts,
          provisioningMethod: row.provisioningMethod,
          avatarUrl: row.avatarUrl,
          createdAt: row.createdAt,
          lastAuthenticatedAt: row.lastAuthenticatedAt,
          permissions: [],
          hasContentFilters: false,
          libraryAccessCount: 0,
        });
      }
      if (row.permissionName) {
        usersMap.get(row.id)!.permissions.push(row.permissionName as Permission);
      }
    }

    if (userIds.length > 0) {
      const [tagFilterUsers, genreFilterUsers, libraryAccessCounts] = await Promise.all([
        this.db
          .select({ userId: schema.userContentFilterTags.userId })
          .from(schema.userContentFilterTags)
          .where(inArray(schema.userContentFilterTags.userId, userIds)),
        this.db
          .select({ userId: schema.userContentFilterGenres.userId })
          .from(schema.userContentFilterGenres)
          .where(inArray(schema.userContentFilterGenres.userId, userIds)),
        this.db
          .select({ userId: schema.userLibraryAccess.userId, granted: count() })
          .from(schema.userLibraryAccess)
          .where(inArray(schema.userLibraryAccess.userId, userIds))
          .groupBy(schema.userLibraryAccess.userId),
      ]);
      const usersWithFilters = new Set<number>();
      for (const r of tagFilterUsers) usersWithFilters.add(r.userId);
      for (const r of genreFilterUsers) usersWithFilters.add(r.userId);
      for (const [id, user] of usersMap) {
        if (usersWithFilters.has(id)) user.hasContentFilters = true;
      }
      for (const row of libraryAccessCounts) {
        const user = usersMap.get(row.userId);
        if (user) user.libraryAccessCount = Number(row.granted);
      }
    }

    const users = userIds.map((id) => usersMap.get(id)).filter((user): user is UserListItem => user !== undefined);
    return { users, total: normalizedTotal };
  }

  /** Counts across every account, deliberately ignoring the caller's current filter. */
  async summary(): Promise<UserListSummary> {
    const [row] = await this.db
      .select({
        total: sql<number>`count(*)::int`,
        admins: sql<number>`count(*) filter (where ${schema.users.isSuperuser} = true)::int`,
        active: sql<number>`count(*) filter (where ${schema.users.active} = true)::int`,
        inactive: sql<number>`count(*) filter (where ${schema.users.active} = false)::int`,
        attention: sql<number>`count(*) filter (where ${attentionCondition()})::int`,
      })
      .from(schema.users);
    return row ?? { total: 0, admins: 0, active: 0, inactive: 0, attention: 0 };
  }

  async findNeedingAttention(limit: number) {
    const rows = await this.db
      .select({
        id: schema.users.id,
        username: schema.users.username,
        name: schema.users.name,
        avatarUrl: schema.users.avatarUrl,
        provisioningMethod: schema.users.provisioningMethod,
        createdAt: schema.users.createdAt,
        lockedUntil: schema.users.lockedUntil,
        isDefaultPassword: schema.users.isDefaultPassword,
        lastAuthenticatedAt: schema.users.lastAuthenticatedAt,
      })
      .from(schema.users)
      .where(attentionCondition())
      .orderBy(attentionRank, asc(schema.users.createdAt))
      .limit(limit);

    if (rows.length === 0) return [];

    // Only the newest unused link per account matters; the set is bounded by `limit`.
    const tokens = await this.db
      .select({
        userId: schema.passwordResetTokens.userId,
        expiresAt: schema.passwordResetTokens.expiresAt,
      })
      .from(schema.passwordResetTokens)
      .where(
        and(
          inArray(
            schema.passwordResetTokens.userId,
            rows.map((r) => r.id),
          ),
          isNull(schema.passwordResetTokens.usedAt),
        ),
      )
      .orderBy(desc(schema.passwordResetTokens.createdAt));

    const latestLink = new Map<number, Date>();
    for (const token of tokens) {
      if (!latestLink.has(token.userId)) latestLink.set(token.userId, token.expiresAt);
    }

    return rows.map((row) => ({
      id: row.id,
      username: row.username,
      name: row.name,
      avatarUrl: row.avatarUrl,
      provisioningMethod: row.provisioningMethod,
      createdAt: row.createdAt,
      lockedUntil: row.lockedUntil,
      reason: attentionReason(row),
      resetLinkExpiresAt: latestLink.get(row.id) ?? null,
    }));
  }

  private buildListFilters(query: UserListQuery): SQL[] {
    const filters: SQL[] = [];

    const search = query.search?.trim();
    if (search) {
      const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      filters.push(or(ilike(schema.users.name, pattern), ilike(schema.users.username, pattern), ilike(schema.users.email, pattern))!);
    }
    if (query.provisioningMethod) {
      filters.push(eq(schema.users.provisioningMethod, query.provisioningMethod));
    }
    if (query.state === 'admins') {
      filters.push(eq(schema.users.isSuperuser, true));
    } else if (query.state === 'active') {
      filters.push(eq(schema.users.active, true));
    } else if (query.state === 'inactive') {
      filters.push(eq(schema.users.active, false));
    } else if (query.state === 'attention') {
      filters.push(attentionCondition());
    }

    return filters;
  }

  async findAssignable() {
    return this.db
      .select({ id: schema.users.id, username: schema.users.username, name: schema.users.name })
      .from(schema.users)
      .where(and(eq(schema.users.active, true), eq(schema.users.isSuperuser, false)))
      .orderBy(schema.users.name);
  }

  async findByUsernameExact(username: string) {
    return this.db.query.users.findFirst({ where: eq(schema.users.username, username) });
  }

  async findByUsernameIgnoreCase(username: string) {
    return this.db.query.users.findFirst({ where: sql`lower(${schema.users.username}) = lower(${username})` });
  }

  async findByIdWithPermissions(id: number): Promise<RequestUser | null> {
    const [rows, tagFilterRows, genreFilterRows] = await Promise.all([
      this.db
        .select({
          id: schema.users.id,
          username: schema.users.username,
          name: schema.users.name,
          email: schema.users.email,
          active: schema.users.active,
          isSuperuser: schema.users.isSuperuser,
          isDefaultPassword: schema.users.isDefaultPassword,
          tokenVersion: schema.users.tokenVersion,
          settings: schema.users.settings,
          avatarUrl: schema.users.avatarUrl,
          avatarSource: schema.users.avatarSource,
          avatarVersion: schema.users.avatarVersion,
          provisioningMethod: schema.users.provisioningMethod,
          seeOwnRequestedBooks: schema.users.seeOwnRequestedBooks,
          permissionName: schema.userPermissions.permissionName,
        })
        .from(schema.users)
        .leftJoin(schema.userPermissions, eq(schema.userPermissions.userId, schema.users.id))
        .where(eq(schema.users.id, id)),
      this.db
        .select({ filterType: schema.userContentFilterTags.filterType, tagId: schema.userContentFilterTags.tagId })
        .from(schema.userContentFilterTags)
        .where(eq(schema.userContentFilterTags.userId, id)),
      this.db
        .select({ filterType: schema.userContentFilterGenres.filterType, genreId: schema.userContentFilterGenres.genreId })
        .from(schema.userContentFilterGenres)
        .where(eq(schema.userContentFilterGenres.userId, id)),
    ]);

    if (rows.length === 0) return null;

    const first = rows[0];
    const permissions: Permission[] = [];

    for (const row of rows) {
      if (row.permissionName && !permissions.includes(row.permissionName as Permission)) {
        permissions.push(row.permissionName as Permission);
      }
    }

    return {
      id: first.id,
      username: first.username,
      name: first.name,
      email: first.email,
      active: first.active,
      isSuperuser: first.isSuperuser,
      isDefaultPassword: first.isDefaultPassword,
      tokenVersion: first.tokenVersion,
      settings: first.settings as Record<string, unknown>,
      avatarUrl: first.avatarUrl,
      avatarSource: first.avatarSource,
      avatarVersion: first.avatarVersion,
      provisioningMethod: first.provisioningMethod,
      permissions,
      contentFilters: {
        includeTagIds: tagFilterRows.filter((r) => r.filterType === 'include').map((r) => r.tagId),
        excludeTagIds: tagFilterRows.filter((r) => r.filterType === 'exclude').map((r) => r.tagId),
        includeGenreIds: genreFilterRows.filter((r) => r.filterType === 'include').map((r) => r.genreId),
        excludeGenreIds: genreFilterRows.filter((r) => r.filterType === 'exclude').map((r) => r.genreId),
        ...(first.seeOwnRequestedBooks ? { exemptRequestsFromUserId: first.id } : {}),
      },
    };
  }

  async findSettingsById(id: number): Promise<Record<string, unknown> | null> {
    const [user] = await this.db.select({ settings: schema.users.settings }).from(schema.users).where(eq(schema.users.id, id)).limit(1);
    return user ? ((user.settings ?? {}) as Record<string, unknown>) : null;
  }

  async create(data: typeof schema.users.$inferInsert) {
    const [user] = await this.db.insert(schema.users).values(data).returning();
    return user;
  }

  async createManagedAccount(
    data: typeof schema.users.$inferInsert,
    permissionNames: Permission[],
    libraryIds: number[],
    kindleEmail: string | undefined,
    invitationLifetimeMinutes: InvitationLifetimeMinutes | null,
  ) {
    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(schema.users)
        .values(data)
        .returning({ id: schema.users.id, username: schema.users.username, name: schema.users.name })
        .catch((error: unknown) => {
          if (isUniqueViolation(error, ['users_username_unique', 'users_username_lower_uidx'])) {
            throw new ConflictException('Username already taken');
          }
          if (isUniqueViolation(error, ['users_email_unique', 'users_email_lower_uidx'])) {
            throw new ConflictException('Email already in use');
          }
          throw error;
        });
      await this.insertPermissions(tx, user.id, permissionNames);
      await this.assignViewerLibraries(user.id, libraryIds, tx);
      if (kindleEmail) await this.addKindleRecipient(tx, user.id, kindleEmail);
      const resetToken = invitationLifetimeMinutes === null ? null : await this.issueResetToken(tx, user.id, invitationLifetimeMinutes);
      return { ...user, resetToken };
    });
  }

  private async addKindleRecipient(tx: Tx, userId: number, email: string) {
    const table = schema.emailRecipients;
    const inserted = await tx
      .insert(table)
      .values({ userId, name: 'Kindle', email, deviceType: 'kindle' })
      .onConflictDoNothing()
      .returning({ id: table.id });
    if (inserted.length) return;
    const [existing] = await tx
      .select({ deviceType: table.deviceType })
      .from(table)
      .where(and(eq(table.userId, userId), sql`lower(${table.email}) = lower(${email})`))
      .limit(1);
    if (existing?.deviceType !== 'kindle') throw new ConflictException({ errorCode: 'KINDLE_RECIPIENT_CONFLICT' });
  }

  async recentKindleRecipients(targetUserId: number, requesterIsSuperuser: boolean) {
    const recipients = schema.emailRecipients;
    return this.db
      .select({ isSuperuser: schema.users.isSuperuser, email: recipients.email })
      .from(schema.users)
      .leftJoin(
        recipients,
        and(
          eq(recipients.userId, schema.users.id),
          eq(recipients.deviceType, 'kindle'),
          requesterIsSuperuser ? undefined : eq(schema.users.isSuperuser, false),
        ),
      )
      .where(eq(schema.users.id, targetUserId))
      .orderBy(desc(recipients.id))
      .limit(5);
  }

  async update(id: number, data: Partial<Pick<typeof schema.users.$inferInsert, 'name' | 'email' | 'active' | 'settings' | 'seeOwnRequestedBooks'>>) {
    const { settings, ...rest } = data;
    const setData: Record<string, unknown> = { ...rest, updatedAt: new Date() };
    if (settings !== undefined) {
      setData.settings = sql`${schema.users.settings} || ${JSON.stringify(settings)}::jsonb`;
    }
    const [user] = await this.db.update(schema.users).set(setData).where(eq(schema.users.id, id)).returning({
      id: schema.users.id,
      username: schema.users.username,
      name: schema.users.name,
      email: schema.users.email,
      active: schema.users.active,
      isDefaultPassword: schema.users.isDefaultPassword,
      settings: schema.users.settings,
      createdAt: schema.users.createdAt,
      updatedAt: schema.users.updatedAt,
    });
    return user;
  }

  async updateManagedUser(
    requestingUserId: number,
    targetUserId: number,
    data: Partial<Pick<typeof schema.users.$inferInsert, 'name' | 'email' | 'active'>> & { kindleEmail?: string },
  ): Promise<{ status: ManagedUserMutationStatus; user?: Awaited<ReturnType<UserRepository['update']>> }> {
    return this.db.transaction(async (tx) => {
      await this.authenticationPolicy.lockAdministratorAvailability(tx);
      const { requester, target } = await this.findLifecycleUsers(tx, requestingUserId, targetUserId);
      if (!target) return { status: 'target_not_found' };
      if (target.isSuperuser && !this.isActiveSuperuser(requester)) return { status: 'requester_not_superuser' };
      if (data.active === false && target.isSuperuser && (await this.countOtherActiveSuperusers(tx, targetUserId)) === 0) {
        return { status: 'last_superuser' };
      }

      const { kindleEmail, ...profile } = data;
      if (kindleEmail) await this.addKindleRecipient(tx, targetUserId, kindleEmail);
      const [user] = await tx
        .update(schema.users)
        .set({ ...profile, updatedAt: new Date() })
        .where(eq(schema.users.id, targetUserId))
        .returning({
          id: schema.users.id,
          username: schema.users.username,
          name: schema.users.name,
          email: schema.users.email,
          active: schema.users.active,
          isDefaultPassword: schema.users.isDefaultPassword,
          settings: schema.users.settings,
          createdAt: schema.users.createdAt,
          updatedAt: schema.users.updatedAt,
        });
      await this.authenticationPolicy.assertUsableOidcSuperuser(tx);
      return user ? { status: 'updated', user } : { status: 'target_not_found' };
    });
  }

  async delete(id: number) {
    await this.db.delete(schema.users).where(eq(schema.users.id, id));
  }

  async deleteManagedUser(requestingUserId: number, targetUserId: number, beforeDelete?: () => Promise<void>): Promise<ManagedUserMutationStatus> {
    return this.db.transaction(async (tx) => {
      await this.authenticationPolicy.lockAdministratorAvailability(tx);
      const { requester, target } = await this.findLifecycleUsers(tx, requestingUserId, targetUserId);
      if (!target) return 'target_not_found';
      if (target.isSuperuser && !this.isActiveSuperuser(requester)) return 'requester_not_superuser';
      if (target.isSuperuser && (await this.countOtherActiveSuperusers(tx, targetUserId)) === 0) return 'last_superuser';

      if (beforeDelete) await beforeDelete();
      await tx.delete(schema.users).where(eq(schema.users.id, targetUserId));
      await this.authenticationPolicy.assertUsableOidcSuperuser(tx);
      return 'updated';
    });
  }

  private async insertPermissions(tx: Tx, userId: number, permissionNames: Permission[]) {
    const resolved = withRequiredPermissions(permissionNames);
    if (resolved.length) await tx.insert(schema.userPermissions).values(resolved.map((permissionName) => ({ userId, permissionName })));
  }

  async setPermissions(userId: number, permissionNames: Permission[]) {
    await this.db.transaction(async (tx) => {
      await tx.delete(schema.userPermissions).where(eq(schema.userPermissions.userId, userId));
      await this.insertPermissions(tx, userId, permissionNames);
    });
  }

  async setSuperuser(requestingUserId: number, targetUserId: number, isSuperuser: boolean): Promise<SuperuserTransitionStatus> {
    return this.db.transaction(async (tx) => {
      await this.authenticationPolicy.lockAdministratorAvailability(tx);
      const { requester, target } = await this.findLifecycleUsers(tx, requestingUserId, targetUserId);
      if (requestingUserId === targetUserId) return 'self_target';
      if (!this.isActiveSuperuser(requester)) return 'requester_not_superuser';
      if (!target) return 'target_not_found';
      if (isSuperuser && target.provisioningMethod === 'shared') return 'shared_target';
      if (target.isSuperuser === isSuperuser) return 'unchanged';
      if (
        isSuperuser &&
        !this.authenticationPolicy.isPasswordLoginEnabled() &&
        !(await this.authenticationPolicy.hasEnabledOidcIdentityForUser(tx, targetUserId))
      ) {
        return 'target_no_oidc';
      }
      if (!isSuperuser && (await this.countOtherActiveSuperusers(tx, targetUserId)) === 0) return 'last_superuser';

      const now = new Date();
      await tx
        .update(schema.users)
        .set({
          isSuperuser,
          tokenVersion: sql`${schema.users.tokenVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(schema.users.id, targetUserId));
      await tx
        .update(schema.refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(schema.refreshTokens.userId, targetUserId), isNull(schema.refreshTokens.revokedAt)));
      await tx
        .update(schema.passwordResetTokens)
        .set({ usedAt: now })
        .where(and(eq(schema.passwordResetTokens.userId, targetUserId), isNull(schema.passwordResetTokens.usedAt)));
      await this.authenticationPolicy.assertUsableOidcSuperuser(tx);
      return 'updated';
    });
  }

  async countOtherSuperusers(excludeUserId: number): Promise<number> {
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(schema.users)
      .where(and(eq(schema.users.isSuperuser, true), ne(schema.users.id, excludeUserId)));
    return Number(total);
  }

  private async findLifecycleUsers(tx: Tx, requestingUserId: number, targetUserId: number) {
    const rows = await tx
      .select({
        id: schema.users.id,
        active: schema.users.active,
        isSuperuser: schema.users.isSuperuser,
        provisioningMethod: schema.users.provisioningMethod,
      })
      .from(schema.users)
      .where(inArray(schema.users.id, [requestingUserId, targetUserId]));
    return {
      requester: rows.find((row) => row.id === requestingUserId),
      target: rows.find((row) => row.id === targetUserId),
    };
  }

  private isActiveSuperuser(user: { active: boolean; isSuperuser: boolean } | undefined): boolean {
    return user?.active === true && user.isSuperuser;
  }

  private async countOtherActiveSuperusers(tx: Tx, excludeUserId: number): Promise<number> {
    const [{ total }] = await tx
      .select({ total: count() })
      .from(schema.users)
      .where(and(eq(schema.users.active, true), eq(schema.users.isSuperuser, true), ne(schema.users.id, excludeUserId)));
    return Number(total);
  }

  async incrementTokenVersion(userId: number) {
    await this.db
      .update(schema.users)
      .set({ tokenVersion: sql`${schema.users.tokenVersion} + 1` })
      .where(eq(schema.users.id, userId));
  }

  async findByEmail(email: string) {
    return this.db.query.users.findFirst({ where: eq(schema.users.email, email) });
  }

  async generateResetToken(userId: number, lifetimeFor?: (target: ResetTokenTarget) => number) {
    return this.db.transaction(async (tx) => {
      // Serialize reissues with password setup and role changes before choosing the link lifetime.
      const [target] = await tx
        .select({
          isDefaultPassword: schema.users.isDefaultPassword,
          provisioningMethod: schema.users.provisioningMethod,
          isSuperuser: schema.users.isSuperuser,
        })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .for('update');
      if (!target) throw new NotFoundException('User not found');
      return this.issueResetToken(tx, userId, lifetimeFor?.(target) ?? PASSWORD_RESET_LIFETIME_MINUTES);
    });
  }

  private async issueResetToken(tx: Tx, userId: number, lifetimeMinutes: number): Promise<IssuedResetToken> {
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + lifetimeMinutes * 60_000);

    await tx
      .update(schema.passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(schema.passwordResetTokens.userId, userId), isNull(schema.passwordResetTokens.usedAt)));
    await tx.insert(schema.passwordResetTokens).values({ userId, tokenHash, expiresAt });

    return { rawToken, expiresAt };
  }

  async clearLockout(userId: number): Promise<void> {
    await this.db.update(schema.users).set({ failedLoginAttempts: 0, lockedUntil: null }).where(eq(schema.users.id, userId));
  }

  async findByOidcSubject(subject: string, issuer: string) {
    return this.db.query.users.findFirst({
      where: and(eq(schema.users.oidcSubject, subject), eq(schema.users.oidcIssuer, issuer)),
    });
  }

  async linkOidcIdentity(userId: number, oidcSubject: string, oidcIssuer: string, avatarUrl?: string) {
    await this.db
      .update(schema.users)
      .set({ oidcSubject, oidcIssuer, ...(avatarUrl ? { avatarUrl } : {}) })
      .where(eq(schema.users.id, userId));
  }

  async unlinkOidcIdentity(userId: number) {
    await this.db.update(schema.users).set({ oidcSubject: null, oidcIssuer: null, provisioningMethod: 'local' }).where(eq(schema.users.id, userId));
  }

  async getUserOidcIdentity(userId: number): Promise<{ oidcSubject: string | null; oidcIssuer: string | null } | null> {
    const row = await this.db.query.users.findFirst({
      where: eq(schema.users.id, userId),
      columns: { oidcSubject: true, oidcIssuer: true },
    });
    return row ?? null;
  }

  async findPasswordHashById(userId: number): Promise<string | null> {
    const row = await this.db.query.users.findFirst({
      where: eq(schema.users.id, userId),
      columns: { passwordHash: true },
    });
    return row?.passwordHash ?? null;
  }

  async createOidcUser(data: { username: string; name: string; email?: string; oidcSubject: string; oidcIssuer: string; avatarUrl?: string }) {
    const passwordHash = await hash(`OIDC_USER_${randomUUID()}`, 12);
    const [user] = await this.db
      .insert(schema.users)
      .values({
        username: data.username,
        name: data.name,
        email: data.email,
        passwordHash,
        isDefaultPassword: false,
        oidcSubject: data.oidcSubject,
        oidcIssuer: data.oidcIssuer,
        avatarUrl: data.avatarUrl,
        avatarSource: data.avatarUrl ? 'external' : 'none',
        provisioningMethod: 'oidc',
      })
      .returning();
    return user;
  }

  async findAvatarStateById(id: number) {
    return this.db.query.users.findFirst({
      where: eq(schema.users.id, id),
      columns: {
        id: true,
        avatarUrl: true,
        avatarSource: true,
        avatarVersion: true,
      },
    });
  }

  async setAvatarSourceAndBumpVersion(userId: number, avatarSource: 'none' | 'external' | 'uploaded') {
    await this.db
      .update(schema.users)
      .set({
        avatarSource,
        avatarVersion: sql`${schema.users.avatarVersion} + 1`,
      })
      .where(eq(schema.users.id, userId));
  }

  async assignViewerLibraries(userId: number, libraryIds: number[], executor: Db | Tx = this.db) {
    if (libraryIds.length === 0) return;
    await executor
      .insert(schema.userLibraryAccess)
      .values(libraryIds.map((libraryId) => ({ userId, libraryId, accessLevel: 'viewer' as const })))
      .onConflictDoNothing();
  }

  async findLibraryIdsByUserId(userId: number): Promise<number[]> {
    const rows = await this.db
      .select({ libraryId: schema.userLibraryAccess.libraryId })
      .from(schema.userLibraryAccess)
      .where(eq(schema.userLibraryAccess.userId, userId));
    return rows.map((r) => r.libraryId);
  }

  findLibraryGrantsByUserId(userId: number): Promise<UserLibraryGrant[]> {
    return this.db
      .select({ libraryId: schema.userLibraryAccess.libraryId, accessLevel: schema.userLibraryAccess.accessLevel })
      .from(schema.userLibraryAccess)
      .where(eq(schema.userLibraryAccess.userId, userId));
  }

  async findExistingLibraryIds(libraryIds: number[]): Promise<number[]> {
    if (libraryIds.length === 0) return [];
    const rows = await this.db.select({ id: schema.libraries.id }).from(schema.libraries).where(inArray(schema.libraries.id, libraryIds));
    return rows.map((r) => r.id);
  }

  /**
   * Libraries that stay assigned keep their access level: it is set per library from the library's
   * access settings, and resetting it here would silently revoke editing on every user save.
   */
  async replaceLibraries(userId: number, libraryIds: number[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const ownedByUser = eq(schema.userLibraryAccess.userId, userId);
      await tx
        .delete(schema.userLibraryAccess)
        .where(libraryIds.length > 0 ? and(ownedByUser, notInArray(schema.userLibraryAccess.libraryId, libraryIds)) : ownedByUser);
      if (libraryIds.length > 0) {
        await tx
          .insert(schema.userLibraryAccess)
          .values(libraryIds.map((libraryId) => ({ userId, libraryId, accessLevel: 'viewer' as const })))
          .onConflictDoNothing();
      }
    });
  }
}
