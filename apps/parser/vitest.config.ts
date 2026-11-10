import { mergeConfig } from 'vitest/config';
import workspaceConfig from '../../vitest.config';

export default mergeConfig(workspaceConfig, {
  test: {
    include: ['src/**/*.test.ts'],
  },
});
