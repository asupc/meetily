import { Store } from '@tauri-apps/plugin-store';

export const recordingAnnouncementOptions = [
  { key: 'announce_recording_start', label: '录音开始时间播报' },
  { key: 'announce_recording_end', label: '录音结束时间播报' },
] as const;

export async function announceRecordingStart() {
  if (typeof window === 'undefined') return;
  const time = new Date();
  try {
    const store = await Store.load('preferences.json');
    if (await store.get<boolean>('announce_recording_start') === false) return;
  } catch (error) {
    console.warn('无法读取录音开始播报偏好', error);
  }
  await announceRecordingTime('开始', time);
}

export function recordingAnnouncement(event: '开始' | '结束', time: Date): string {
  const date = `${time.getFullYear()}年${time.getMonth() + 1}月${time.getDate()}日`;
  const clock = `${time.getHours()}时${time.getMinutes()}分${time.getSeconds()}秒`;
  return `录音${event}，当前时间，${date}，${clock}。`;
}

export async function announceRecordingTime(event: '开始' | '结束', time = new Date()) {
  try {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    const speech = new SpeechSynthesisUtterance(recordingAnnouncement(event, time));
    speech.lang = 'zh-CN';
    await new Promise<void>((resolve) => {
      speech.onend = () => resolve();
      speech.onerror = ({ error }) => {
        console.warn('录音报时失败', error);
        resolve();
      };
      window.speechSynthesis.speak(speech);
    });
  } catch {
    console.warn('录音报时不可用');
  }
}
