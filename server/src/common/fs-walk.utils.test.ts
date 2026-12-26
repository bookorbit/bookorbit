import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildPathExcludeMatcher, walkDirectoryTree, type WalkedDirectory } from './fs-walk.utils';

describe('buildPathExcludeMatcher', () => {
  const root = join(tmpdir(), '#SyncVersion', 'library');
  const match = (pattern: string, path: string) => buildPathExcludeMatcher(root, [pattern])(join(root, path));

  it.each(['#SyncVersion', '#Sync*', '**/#SyncVersion', '**/#SyncVersion/**'])(
    'matches %s at every depth and prunes the folder itself',
    (pattern) => {
      expect(match(pattern, '#SyncVersion')).toBe(true);
      expect(match(pattern, 'A/B/#SyncVersion')).toBe(true);
      expect(match(pattern, 'A/B/#SyncVersion/Old/book.epub')).toBe(true);
      expect(match(pattern, 'A/B/Other#SyncVersion/book.epub')).toBe(false);
      expect(match(pattern, 'A/B/book.epub')).toBe(false);
      expect(match(pattern, '')).toBe(false);
    },
  );

  it('anchors slash patterns to the library and keeps a single star inside a segment', () => {
    expect(match('#SyncVersion/**', '#SyncVersion/old.epub')).toBe(true);
    expect(match('#SyncVersion/**', 'Author/#SyncVersion/old.epub')).toBe(false);
    expect(match('*/samples/*.epub', 'A/samples/old.epub')).toBe(true);
    expect(match('*/samples/*.epub', 'A/B/samples/old.epub')).toBe(false);
    expect(match('*/samples/*.epub', 'A/samples/B/old.epub')).toBe(false);
    expect(match('**/a/**/b/*.epub', 'a/a/b/more/b/book.epub')).toBe(true);
    expect(match('**/a/**/b/*.epub', 'a/b/book.epub')).toBe(true);
    expect(match('**/a/**/b/*.epub', 'a/b/book.pdf')).toBe(false);
  });

  it('keeps bare name wildcards and literal punctuation, including # and regex characters', () => {
    const excluded = buildPathExcludeMatcher(root, ['@eaDir', '*.part', 'a.b*', '#[x]?*end', 'ab*bc']);
    expect(excluded(join(root, '@eaDir', 'a'))).toBe(true);
    expect(excluded(join(root, '@eaDirectory', 'a'))).toBe(false);
    expect(excluded(join(root, 'A', 'episode.mp3.part'))).toBe(true);
    expect(excluded(join(root, 'a.bc'))).toBe(true);
    expect(excluded(join(root, 'axbc'))).toBe(false);
    expect(excluded(join(root, '#[x]?end'))).toBe(true);
    expect(excluded(join(root, 'abc'))).toBe(false);
    expect(buildPathExcludeMatcher(root, [])(join(root, 'anything'))).toBe(false);
  });
});

describe('walkDirectoryTree', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'fs-walk-'));
  });

  afterEach(async () => {
    await chmod(join(root, 'locked'), 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  async function collect(
    options: Parameters<typeof walkDirectoryTree>[1] extends never ? never : Partial<Parameters<typeof walkDirectoryTree>[1]> = {},
  ) {
    const visited: WalkedDirectory[] = [];
    const result = await walkDirectoryTree(root, { ...options, visit: (directory) => void visited.push(directory) });
    return { visited, ...result };
  }

  it('visits every directory, parents before children, and lists only regular files', async () => {
    await mkdir(join(root, 'show', 'season'), { recursive: true });
    await writeFile(join(root, 'root.mp3'), 'a');
    await writeFile(join(root, 'show', 'one.mp3'), 'b');
    await writeFile(join(root, 'show', 'season', 'two.mp3'), 'c');

    const { visited } = await collect();

    expect(visited.map((directory) => basename(directory.path))).toEqual([basename(root), 'show', 'season']);
    expect(visited[0]!.filePaths.map((file) => basename(file))).toEqual(['root.mp3']);
    expect(visited[0]!.subdirectoryPaths.map((directory) => basename(directory))).toEqual(['show']);
  });

  it('skips dotfiles, dot directories, and excluded names', async () => {
    await mkdir(join(root, '.hidden'), { recursive: true });
    await mkdir(join(root, '@eaDir'), { recursive: true });
    await writeFile(join(root, '.secret.mp3'), 'a');
    await writeFile(join(root, '.hidden', 'inside.mp3'), 'b');
    await writeFile(join(root, 'kept.mp3'), 'c');

    const { visited } = await collect({ excludePath: buildPathExcludeMatcher(root, ['@eaDir']) });

    expect(visited).toHaveLength(1);
    expect(visited[0]!.filePaths.map((file) => basename(file))).toEqual(['kept.mp3']);
  });

  it('leaves out the directories it is told to skip, with everything under them', async () => {
    await mkdir(join(root, 'comics', 'Saga'), { recursive: true });
    await mkdir(join(root, 'comics-extra'), { recursive: true });
    await writeFile(join(root, 'comics', 'Saga', 'saga.cbz'), 'a');
    await writeFile(join(root, 'comics-extra', 'extra.cbz'), 'b');

    const { visited } = await collect({ skipDirectories: new Set([join(root, 'comics')]) });

    expect(visited.map((directory) => basename(directory.path))).toEqual([basename(root), 'comics-extra']);
    expect(visited[0]!.subdirectoryPaths.map((directory) => basename(directory))).toEqual(['comics-extra']);
  });

  it('walks nothing when the root itself is to be skipped', async () => {
    await writeFile(join(root, 'book.epub'), 'a');

    const { visited } = await collect({ skipDirectories: new Set([root]) });

    expect(visited).toEqual([]);
  });

  it('reports symlinked entries instead of following them', async () => {
    await writeFile(join(root, 'real.mp3'), 'a');
    await mkdir(join(root, 'target'), { recursive: true });
    await writeFile(join(root, 'target', 'inner.mp3'), 'b');
    await symlink(join(root, 'real.mp3'), join(root, 'link.mp3'));
    await symlink(join(root, 'target'), join(root, 'linkdir'));

    const skipped: Array<{ path: string; reason: string }> = [];
    const { visited } = await collect({ onSkippedEntry: (entry) => skipped.push(entry) });

    expect(skipped.map((entry) => `${basename(entry.path)}:${entry.reason}`).sort()).toEqual(['link.mp3:symlink', 'linkdir:symlink']);
    expect(visited.map((directory) => basename(directory.path)).sort()).toEqual([basename(root), 'target'].sort());
  });

  it('reports a path over the ceiling rather than handing it to the caller', async () => {
    await writeFile(join(root, 'short.mp3'), 'a');
    const skipped: Array<{ path: string; reason: string }> = [];

    const { visited } = await collect({ maxPathLength: root.length + 3, onSkippedEntry: (entry) => skipped.push(entry) });

    expect(visited[0]!.filePaths).toEqual([]);
    expect(skipped).toEqual([{ path: join(root, 'short.mp3'), reason: 'path_too_long' }]);
  });

  it('tolerates an unreadable directory and names it in the result', async () => {
    await mkdir(join(root, 'locked'), { recursive: true });
    await writeFile(join(root, 'locked', 'inside.mp3'), 'a');
    await writeFile(join(root, 'readable.mp3'), 'b');
    await chmod(join(root, 'locked'), 0o000);

    const { visited, skippedDirs } = await collect();

    expect([...skippedDirs]).toEqual([join(root, 'locked')]);
    expect(visited.map((directory) => basename(directory.path))).toEqual([basename(root)]);
  });

  it('skips a subdirectory that disappears after its parent lists it and keeps walking its siblings', async () => {
    await mkdir(join(root, 'stale'), { recursive: true });
    await mkdir(join(root, 'sibling'), { recursive: true });
    await writeFile(join(root, 'sibling', 'book.epub'), 'a');

    const visited: string[] = [];
    const messages: string[] = [];
    const { skippedDirs } = await walkDirectoryTree(root, {
      logger: (message) => messages.push(message),
      visit: async (directory) => {
        visited.push(basename(directory.path));
        if (directory.path === root) await rm(join(root, 'stale'), { recursive: true });
      },
    });

    expect([...skippedDirs]).toEqual([join(root, 'stale')]);
    expect(visited.sort()).toEqual([basename(root), 'sibling'].sort());
    expect(messages).toEqual([`Cannot read folder (ENOENT), skipping: ${join(root, 'stale')}`]);
  });

  it('skips a subdirectory that was replaced by a file after its parent listed it', async () => {
    await mkdir(join(root, 'swapped'), { recursive: true });

    const { skippedDirs } = await walkDirectoryTree(root, {
      visit: async (directory) => {
        if (directory.path !== root) return;
        await rm(join(root, 'swapped'), { recursive: true });
        await writeFile(join(root, 'swapped'), 'now a file');
      },
    });

    expect([...skippedDirs]).toEqual([join(root, 'swapped')]);
  });

  it('still fails when the root itself is missing', async () => {
    await expect(walkDirectoryTree(join(root, 'unmounted'), { visit: () => undefined })).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
