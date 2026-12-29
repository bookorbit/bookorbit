import { SetMetadata } from '@nestjs/common';
import type { AccessLevel } from '@bookorbit/types';

export const LIBRARY_ACCESS_KEY = 'libraryAccess';
export type LibraryAccessLevel = AccessLevel;
export const RequireLibraryAccess = (level: LibraryAccessLevel) => SetMetadata(LIBRARY_ACCESS_KEY, level);

export const KEY_LIBRARY_SCOPE_KEY = 'keyLibraryScope';
/**
 * For a library route that is gated by a global permission rather than by the caller's own grant on
 * that library. It changes nothing for a signed-in user; an API key limited to some libraries is
 * refused for any other, so a limit means the same thing on every route that names a library.
 */
export const KeyLibraryScoped = () => SetMetadata(KEY_LIBRARY_SCOPE_KEY, true);
