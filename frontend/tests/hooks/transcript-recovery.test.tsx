import React from 'react';
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { indexedDBService } from '../../src/services/indexedDBService';
import { storageService } from '../../src/services/storageService';
import { useTranscriptRecovery } from '../../src/hooks/useTranscriptRecovery';

const invoke = mock(async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => null);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

let getMeetingMetadataSpy: ReturnType<typeof spyOn>;
let getTranscriptsSpy: ReturnType<typeof spyOn>;
let markMeetingSavedSpy: ReturnType<typeof spyOn>;
let saveMeetingSpy: ReturnType<typeof spyOn>;

let state: ReturnType<typeof useTranscriptRecovery>;
let renderer: ReactTestRenderer | undefined;

function Harness() {
  state = useTranscriptRecovery();
  return null;
}

beforeEach(() => {
  invoke.mockReset();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke,
      },
    },
  });

  getMeetingMetadataSpy = spyOn(indexedDBService, 'getMeetingMetadata').mockResolvedValue(null);
  getTranscriptsSpy = spyOn(indexedDBService, 'getTranscripts').mockResolvedValue([]);
  markMeetingSavedSpy = spyOn(indexedDBService, 'markMeetingSaved').mockResolvedValue(undefined);
  saveMeetingSpy = spyOn(storageService, 'saveMeeting').mockResolvedValue({
    meeting_id: 'meeting-saved-1',
  });
});

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  getMeetingMetadataSpy.mockRestore();
  getTranscriptsSpy.mockRestore();
  markMeetingSavedSpy.mockRestore();
  saveMeetingSpy.mockRestore();
  invoke.mockReset();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('无转录内容但有音频分片时，能够成功恢复纯录音会议并清理分片', async () => {
  const folderPath = 'C:\\Users\\Administrator\\Music\\meetily-recordings\\Meeting-20261208084839';
  getMeetingMetadataSpy.mockResolvedValue({
    meetingId: 'meeting-1',
    title: 'Meeting 08_12_26_08_48_39',
    startTime: Date.now() - 60_000,
    lastUpdated: Date.now() - 10_000,
    transcriptCount: 0,
    savedToSQLite: false,
    folderPath,
  });
  getTranscriptsSpy.mockResolvedValue([]);
  invoke.mockImplementation(async (command: string) => {
    if (command === 'recover_audio_from_checkpoints') {
      return {
        status: 'success',
        chunk_count: 136,
        estimated_duration_seconds: 4080,
        audio_file_path: `${folderPath}\\audio.mp4`,
        message: 'Successfully recovered 136 audio chunks',
      };
    }
    if (command === 'cleanup_checkpoints') {
      return undefined;
    }
    return null;
  });

  await act(async () => {
    renderer = create(<Harness />);
  });

  let result: Awaited<ReturnType<typeof state.recoverMeeting>> | undefined;
  await act(async () => {
    result = await state.recoverMeeting('meeting-1');
  });

  expect(result?.success).toBe(true);
  expect(result?.meetingId).toBe('meeting-saved-1');
  expect(result?.transcriptCount).toBe(0);
  expect(result?.audioRecoveryStatus?.status).toBe('success');
  expect(saveMeetingSpy).toHaveBeenCalledWith('Meeting 08_12_26_08_48_39', [], folderPath);
  expect(markMeetingSavedSpy).toHaveBeenCalledWith('meeting-1');
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toContain('recover_audio_from_checkpoints');
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toContain('cleanup_checkpoints');
});

test('既无转录内容也无可用音频时，恢复失败且不会保存空会议', async () => {
  getMeetingMetadataSpy.mockResolvedValue({
    meetingId: 'meeting-empty',
    title: 'Empty Meeting',
    startTime: Date.now() - 60_000,
    lastUpdated: Date.now() - 10_000,
    transcriptCount: 0,
    savedToSQLite: false,
    folderPath: undefined,
  });
  getTranscriptsSpy.mockResolvedValue([]);
  invoke.mockRejectedValue(new Error('no active recording folder'));

  await act(async () => {
    renderer = create(<Harness />);
  });

  let caughtError: unknown;
  await act(async () => {
    try {
      await state.recoverMeeting('meeting-empty');
    } catch (error) {
      caughtError = error;
    }
  });

  expect(caughtError).toBeInstanceOf(Error);
  expect((caughtError as Error).message).toContain('没有可恢复的转录内容或音频文件');
  expect(saveMeetingSpy).not.toHaveBeenCalled();
  expect(markMeetingSavedSpy).not.toHaveBeenCalled();
});

test('无转录内容且音频合并失败时，报错并保留检查点不误删', async () => {
  const folderPath = 'C:\\recordings\\Meeting-broken';
  getMeetingMetadataSpy.mockResolvedValue({
    meetingId: 'meeting-broken',
    title: 'Broken Audio Meeting',
    startTime: Date.now() - 60_000,
    lastUpdated: Date.now() - 10_000,
    transcriptCount: 0,
    savedToSQLite: false,
    folderPath,
  });
  getTranscriptsSpy.mockResolvedValue([]);
  invoke.mockImplementation(async (command: string) => {
    if (command === 'recover_audio_from_checkpoints') {
      return {
        status: 'failed',
        chunk_count: 2,
        estimated_duration_seconds: 60,
        message: 'FFmpeg failed: corrupt moov atom',
      };
    }
    return null;
  });

  await act(async () => {
    renderer = create(<Harness />);
  });

  let caughtError: unknown;
  await act(async () => {
    try {
      await state.recoverMeeting('meeting-broken');
    } catch (error) {
      caughtError = error;
    }
  });

  expect(caughtError).toBeInstanceOf(Error);
  expect((caughtError as Error).message).toContain('音频恢复失败');
  expect(saveMeetingSpy).not.toHaveBeenCalled();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('cleanup_checkpoints');
});

test('有转录内容但音频合并失败时，仍保存转录且不删除检查点目录', async () => {
  const folderPath = 'C:\\recordings\\Meeting-with-transcripts';
  getMeetingMetadataSpy.mockResolvedValue({
    meetingId: 'meeting-tr',
    title: 'Transcript Meeting',
    startTime: Date.now() - 60_000,
    lastUpdated: Date.now() - 10_000,
    transcriptCount: 1,
    savedToSQLite: false,
    folderPath,
  });
  getTranscriptsSpy.mockResolvedValue([
    {
      id: 1,
      meetingId: 'meeting-tr',
      text: 'Hello recovery test',
      timestamp: '2026-12-08T01:00:00.000Z',
      confidence: 0.95,
      sequenceId: 1,
      storedAt: Date.now() - 15_000,
    },
  ]);
  invoke.mockImplementation(async (command: string) => {
    if (command === 'recover_audio_from_checkpoints') {
      return {
        status: 'failed',
        chunk_count: 1,
        estimated_duration_seconds: 30,
        message: 'FFmpeg failed',
      };
    }
    return null;
  });

  await act(async () => {
    renderer = create(<Harness />);
  });

  let result: Awaited<ReturnType<typeof state.recoverMeeting>> | undefined;
  await act(async () => {
    result = await state.recoverMeeting('meeting-tr');
  });

  expect(result?.success).toBe(true);
  expect(result?.transcriptCount).toBe(1);
  expect(saveMeetingSpy).toHaveBeenCalledTimes(1);
  expect(markMeetingSavedSpy).toHaveBeenCalledWith('meeting-tr');
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('cleanup_checkpoints');
});
