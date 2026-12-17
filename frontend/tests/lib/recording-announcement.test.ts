import { expect, test } from 'bun:test';
import { Store } from '@tauri-apps/plugin-store';
import { announceRecordingStart, recordingAnnouncement } from '../../src/lib/recording-announcement';

test('uses local 24-hour time and includes seconds across midnight', () => {
  expect(recordingAnnouncement('开始', new Date(2026, 11, 31, 23, 59, 58)))
    .toBe('录音开始，当前时间，2026年12月31日，23时59分58秒。');
  expect(recordingAnnouncement('结束', new Date(2027, 0, 1, 0, 0, 3)))
    .toBe('录音结束，当前时间，2027年1月1日，0时0分3秒。');
});

for (const enabled of [undefined, false, true]) {
  test(`start announcement honors the saved preference: ${enabled}`, async () => {
    const loadStore = Store.load;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalUtterance = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance');
    const spoken: string[] = [];
    const synthesize = (speech: { text: string; onend: () => void }) => {
      spoken.push(speech.text);
      speech.onend();
    };
    class Utterance {
      constructor(readonly text: string) {}
    }
    try {
      Store.load = (async () => ({ get: async () => enabled })) as unknown as typeof Store.load;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { speechSynthesis: { speak: synthesize }, SpeechSynthesisUtterance: Utterance },
      });
      Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', { configurable: true, value: Utterance });
      await announceRecordingStart();
      expect(spoken).toHaveLength(enabled === false ? 0 : 1);
      if (enabled !== false) expect(spoken[0]).toStartWith('录音开始，当前时间，');
    } finally {
      Store.load = loadStore;
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (originalUtterance) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', originalUtterance);
      else Reflect.deleteProperty(globalThis, 'SpeechSynthesisUtterance');
    }
  });
}
