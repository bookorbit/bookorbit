import { readdir, readFile } from 'fs/promises';
import { join } from 'path';

const MODULES_DIR = join(__dirname, 'modules');

function findControllers(dir: string): Promise<string[]> {
  return readdir(dir, { withFileTypes: true }).then((entries) =>
    Promise.all(
      entries.map(async (entry) => {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          return findControllers(fullPath);
        }
        return entry.isFile() && entry.name.endsWith('.controller.ts') ? [fullPath] : [];
      }),
    ).then((results) => results.flat()),
  );
}

describe('RequireAppAttest decorator', () => {
  it('must not be present on any controller', async () => {
    const controllers = await findControllers(MODULES_DIR);
    const violations: string[] = [];

    for (const controller of controllers) {
      const content = await readFile(controller, 'utf-8');
      if (content.includes('@RequireAppAttest')) {
        violations.push(controller);
      }
    }

    expect(violations).toEqual([]);
  });
});
