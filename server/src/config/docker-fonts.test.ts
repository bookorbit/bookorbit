import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dockerfile = readFileSync(resolve(__dirname, '../../../Dockerfile'), 'utf8');
const runtimeStage = dockerfile.slice(dockerfile.indexOf('AS runtime'));

describe('Docker runtime fonts', () => {
  it('installs a font package alongside poppler so non-embedded PDF fonts render in covers', () => {
    expect(runtimeStage).toMatch(/apk add[^\n]*\bpoppler-utils\b/);
    expect(runtimeStage).toMatch(/apk add[^\n]*\bfont-liberation\b/);
  });
});
