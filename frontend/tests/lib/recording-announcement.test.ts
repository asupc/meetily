import { expect, test } from 'bun:test';
import { recordingAnnouncement } from '../../src/lib/recording-announcement';

test('uses local 24-hour time and includes seconds across midnight', () => {
  expect(recordingAnnouncement('开始', new Date(2026, 11, 31, 23, 59, 58)))
    .toBe('录音开始，当前时间，2026年12月31日，23时59分58秒。');
  expect(recordingAnnouncement('结束', new Date(2027, 0, 1, 0, 0, 3)))
    .toBe('录音结束，当前时间，2027年1月1日，0时0分3秒。');
});
