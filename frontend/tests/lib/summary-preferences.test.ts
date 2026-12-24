import { afterEach, describe, expect, test } from 'bun:test';
import {
  mergeModelOptions,
  normaliseSummarySpeedMode,
  readRememberedSummaryModel,
  readSummarySpeedMode,
  resolveEffectiveSummaryModel,
  writeRememberedSummaryModel,
  writeSummarySpeedMode,
} from '../../src/lib/summary-preferences';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

function installMockWindow() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
      },
    },
  });
}

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

describe('summary preferences', () => {
  test('speed mode defaults to fast and validates stored values', () => {
    installMockWindow();
    expect(readSummarySpeedMode()).toBe('fast');
    writeSummarySpeedMode('standard');
    expect(readSummarySpeedMode()).toBe('standard');
    expect(normaliseSummarySpeedMode('detailed')).toBe('detailed');
    expect(normaliseSummarySpeedMode('bogus')).toBe('fast');
  });

  test('remembers summary model per meeting', () => {
    installMockWindow();
    expect(readRememberedSummaryModel('m1')).toBeNull();
    writeRememberedSummaryModel('m1', 'deepseek-v4.1-flash');
    writeRememberedSummaryModel('m2', 'gpt-6.1-sol');
    expect(readRememberedSummaryModel('m1')).toBe('deepseek-v4.1-flash');
    expect(readRememberedSummaryModel('m2')).toBe('gpt-6.1-sol');
    expect(readRememberedSummaryModel('m3')).toBeNull();
  });

  test('resolves effective model override before remembered and default', () => {
    expect(resolveEffectiveSummaryModel('a', 'b', 'c')).toBe('a');
    expect(resolveEffectiveSummaryModel('', 'b', 'c')).toBe('b');
    expect(resolveEffectiveSummaryModel(null, undefined, 'c')).toBe('c');
    expect(resolveEffectiveSummaryModel('  ', ' ', ' ')).toBe('');
  });

  test('mergeModelOptions dedupes and puts preferred first', () => {
    expect(mergeModelOptions(['m1', 'm2', 'm1', ' '], 'm2')).toEqual(['m2', 'm1']);
    expect(mergeModelOptions([], null)).toEqual([]);
  });
});
