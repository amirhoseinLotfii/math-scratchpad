import { describe, expect, it } from 'vitest';
import {
  cleanupReadingPositionSync,
  getTimeSinceLastSync,
  initializeReadingPositionSync,
} from '../../src/features/progress/reading-position-sync';

describe('reading-position-sync boot wiring', () => {
  it('exposes backward-compatible no-op initializers', () => {
    expect(() => initializeReadingPositionSync()).not.toThrow();
    expect(() => cleanupReadingPositionSync()).not.toThrow();
    expect(getTimeSinceLastSync()).toBeNull();
  });
});
