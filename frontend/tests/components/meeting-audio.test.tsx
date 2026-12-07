import React from 'react';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const invoke = mock(async (_command: string, _args: { meetingId: string; confirm: boolean }): Promise<unknown> => null);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    __TAURI_INTERNALS__: {
      invoke,
      convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
    },
  } });
});

const { AudioPlayer } = await import('../../src/components/AudioPlayer');
const ready = (path: string) => ({ status: 'ready', path });
let renderer: ReactTestRenderer | undefined;

async function render(meetingId: string, pause = mock(() => {})) {
  await act(async () => {
    renderer = create(<AudioPlayer key={meetingId} meetingId={meetingId} />, {
      createNodeMock: (element) => element.type === 'audio' ? { pause } : null,
    });
  });
  return renderer!;
}

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  invoke.mockReset();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('录音使用原生控件，不自动播放，同一会议刷新不重新加载', async () => {
  const path = 'D:\\会议 01\\audio.mp4';
  invoke.mockResolvedValueOnce(ready(path));
  const player = await render('a');
  expect(player.root.findByType('audio').props).toMatchObject({
    src: `asset://localhost/${encodeURIComponent(path)}`,
    controls: true,
    preload: 'metadata',
  });
  expect(player.root.findByType('audio').props.autoPlay).toBeUndefined();
  await act(async () => player.update(<AudioPlayer key="a" meetingId="a" />));
  expect(invoke).toHaveBeenCalledTimes(1);

  await act(async () => player.root.findByType('audio').props.onError());
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(player.root.findByProps({ role: 'status' }).props.children).toContain('无法播放录音');
});

test('未保存录音时显示中文提示', async () => {
  invoke.mockResolvedValueOnce({ status: 'unavailable' });
  const player = await render('a');
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(player.root.findByProps({ role: 'status' }).props.children).toBe('未找到可播放的录音文件。');
});

test('读取录音失败时不显示播放器', async () => {
  invoke.mockRejectedValueOnce(new Error('Access denied'));
  const player = await render('a');
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(player.root.findByProps({ role: 'status' }).props.children).toContain('无法读取录音');
});

test('自定义目录需要确认，取消后可再次确认', async () => {
  invoke.mockResolvedValueOnce({ status: 'needs_permission' });
  const player = await render('a');
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(invoke).toHaveBeenLastCalledWith('get_meeting_audio', { meetingId: 'a', confirm: false }, undefined);
  invoke.mockResolvedValueOnce({ status: 'needs_permission' });
  await act(async () => player.root.findByType('button').props.onClick());
  expect(invoke).toHaveBeenLastCalledWith('get_meeting_audio', { meetingId: 'a', confirm: true }, undefined);
  expect(player.root.findByProps({ role: 'status' }).props.children).toContain('需要确认');
  invoke.mockResolvedValueOnce(ready('/custom/audio.mp4'));
  await act(async () => player.root.findByType('button').props.onClick());
  expect(player.root.findAllByType('audio')).toHaveLength(1);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test('切换会议停止上一段录音，不采用迟到的音源', async () => {
  const pause = mock(() => {});
  invoke.mockResolvedValueOnce(ready('/first/audio.mp4'));
  const player = await render('first', pause);
  let resolveSecond!: (audio: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
  await act(async () => player.update(<AudioPlayer key="second" meetingId="second" />));
  expect(pause).toHaveBeenCalledTimes(1);
  expect(player.root.findAllByType('audio')).toHaveLength(0);

  invoke.mockResolvedValueOnce(ready('/third/audio.mp4'));
  await act(async () => player.update(<AudioPlayer key="third" meetingId="third" />));
  await act(async () => resolveSecond(ready('/second/audio.mp4')));
  expect(player.root.findByType('audio').props.src).toBe(`asset://localhost/${encodeURIComponent('/third/audio.mp4')}`);
});
