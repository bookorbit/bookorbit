import { vi } from 'vitest';

vi.mock('../src/common/utils/fs-stability.utils', () => ({
  waitForStability: vi.fn().mockResolvedValue(true),
  waitForDirectoryStability: vi.fn().mockResolvedValue(true),
}));
