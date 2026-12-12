export function recordingAnnouncement(event: '开始' | '结束', time: Date): string {
  const date = `${time.getFullYear()}年${time.getMonth() + 1}月${time.getDate()}日`;
  const clock = `${time.getHours()}时${time.getMinutes()}分${time.getSeconds()}秒`;
  return `录音${event}，当前时间，${date}，${clock}。`;
}

export async function announceRecordingTime(event: '开始' | '结束') {
  try {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    const speech = new SpeechSynthesisUtterance(recordingAnnouncement(event, new Date()));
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
