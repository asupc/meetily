import React from 'react';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

interface MockAudioNode {
  play: ReturnType<typeof mock>;
  pause: ReturnType<typeof mock>;
  currentTime: number;
  duration: number;
  playbackRate: number;
  readyState: number;
}

function createMockAudio(overrides: Partial<MockAudioNode> = {}): MockAudioNode {
  return {
    play: mock(() => Promise.resolve()),
    pause: mock(() => {}),
    currentTime: 0,
    duration: 3600,
    playbackRate: 1,
    readyState: 1,
    ...overrides,
  };
}

const invoke = mock(async (_command: string, _args: { meetingId: string; confirm: boolean }): Promise<unknown> => null);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
let memoryStorage: Storage;

beforeEach(() => {
  memoryStorage = createMemoryStorage();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: memoryStorage,
      addEventListener: mock(() => {}),
      removeEventListener: mock(() => {}),
      __TAURI_INTERNALS__: {
        invoke,
        convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
      },
    },
  });
});

const { AudioPlayer } = await import('../../src/components/AudioPlayer');
const ready = (path: string) => ({ status: 'ready', path });
let renderer: ReactTestRenderer | undefined;

async function render(meetingId: string, audioMock: MockAudioNode = createMockAudio()) {
  await act(async () => {
    renderer = create(<AudioPlayer key={meetingId} meetingId={meetingId} />, {
      createNodeMock: (element) => (element.type === 'audio' ? audioMock : null),
    });
  });
  return { player: renderer!, audioMock };
}

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  invoke.mockReset();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('录音使用原生控件并隐藏原生倍速菜单，不自动播放，同一会议刷新不重新加载', async () => {
  const path = 'D:\\会议 01\\audio.mp4';
  invoke.mockResolvedValueOnce(ready(path));
  const { player } = await render('a');
  expect(player.root.findByType('audio').props).toMatchObject({
    src: `asset://localhost/${encodeURIComponent(path)}`,
    controls: true,
    controlsList: 'noplaybackrate nodownload',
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
  const { player } = await render('a');
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(player.root.findByProps({ role: 'status' }).props.children).toBe('未找到可播放的录音文件。');
});

test('读取录音失败时不显示播放器', async () => {
  invoke.mockRejectedValueOnce(new Error('Access denied'));
  const { player } = await render('a');
  expect(player.root.findAllByType('audio')).toHaveLength(0);
  expect(player.root.findByProps({ role: 'status' }).props.children).toContain('无法读取录音');
});

test('自定义目录需要确认，取消后可再次确认', async () => {
  invoke.mockResolvedValueOnce({ status: 'needs_permission' });
  const { player } = await render('a');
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
  const audioMock = createMockAudio();
  invoke.mockResolvedValueOnce(ready('/first/audio.mp4'));
  const { player } = await render('first', audioMock);
  let resolveSecond!: (audio: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
  await act(async () => player.update(<AudioPlayer key="second" meetingId="second" />));
  expect(audioMock.pause).toHaveBeenCalledTimes(1);
  expect(player.root.findAllByType('audio')).toHaveLength(0);

  invoke.mockResolvedValueOnce(ready('/third/audio.mp4'));
  await act(async () => player.update(<AudioPlayer key="third" meetingId="third" />));
  await act(async () => resolveSecond(ready('/second/audio.mp4')));
  expect(player.root.findByType('audio').props.src).toBe(`asset://localhost/${encodeURIComponent('/third/audio.mp4')}`);
});

test('播放速度下拉菜单向下展开，选择倍速后生效并跨会话保留', async () => {
  invoke.mockResolvedValueOnce(ready('/meeting-1/audio.mp4'));
  const { player, audioMock } = await render('meeting-1');

  const speedButton = player.root.findByProps({ 'aria-label': '播放速度', 'aria-haspopup': 'menu' });
  expect(speedButton.props['aria-expanded']).toBe(false);
  expect(player.root.findAllByProps({ role: 'menu' })).toHaveLength(0);

  await act(async () => speedButton.props.onClick());
  const menu = player.root.findByProps({ role: 'menu' });
  expect(menu.props.className).toContain('top-full');

  const option15 = player.root.findAllByProps({ role: 'menuitemradio' })
    .find((node) => node.findByType('span').props.children.join('') === '1.5x');
  expect(option15).toBeDefined();

  await act(async () => option15!.props.onClick());
  expect(audioMock.playbackRate).toBe(1.5);
  expect(player.root.findAllByProps({ role: 'menu' })).toHaveLength(0);

  // 重新挂载新会议时应保留 1.5x 倍速并同步到音频元素
  await act(async () => player.unmount());
  renderer = undefined;
  invoke.mockResolvedValueOnce(ready('/meeting-2/audio.mp4'));
  const secondAudio = createMockAudio();
  const { player: secondPlayer } = await render('meeting-2', secondAudio);
  await act(async () => secondPlayer.root.findByType('audio').props.onLoadedMetadata());
  expect(secondAudio.playbackRate).toBe(1.5);
});

test('按会议保存并恢复播放进度，卸载时保留进度且不互相干扰', async () => {
  // 会议 A 播放到 125.5 秒后卸载（模拟切换会议或关闭页面）
  invoke.mockResolvedValueOnce(ready('/a/audio.mp4'));
  const audioA1 = createMockAudio({ duration: 4080 });
  const { player: playerA1 } = await render('meeting-a', audioA1);
  await act(async () => playerA1.root.findByType('audio').props.onLoadedMetadata());
  audioA1.currentTime = 125.5;
  await act(async () => playerA1.root.findByType('audio').props.onPause());

  // 再前进到 132.2 秒并直接卸载，验证 cleanup 也能保存最新进度
  audioA1.currentTime = 132.2;
  await act(async () => playerA1.unmount());
  renderer = undefined;

  // 打开会议 B：进度应为 0，不会串用会议 A 的进度
  invoke.mockResolvedValueOnce(ready('/b/audio.mp4'));
  const audioB = createMockAudio({ duration: 600 });
  const { player: playerB } = await render('meeting-b', audioB);
  await act(async () => playerB.root.findByType('audio').props.onLoadedMetadata());
  expect(audioB.currentTime).toBe(0);
  await act(async () => playerB.unmount());
  renderer = undefined;

  // 重新打开会议 A 但尚未加载完 metadata 就离开：不能把 132.2 覆盖为 0
  invoke.mockResolvedValueOnce(ready('/a/audio.mp4'));
  const audioAInterrupted = createMockAudio({ duration: 4080, currentTime: 0 });
  const { player: playerAInterrupted } = await render('meeting-a', audioAInterrupted);
  await act(async () => playerAInterrupted.unmount());
  renderer = undefined;

  // 再次打开会议 A 并加载 metadata：恢复到 132.2 秒
  invoke.mockResolvedValueOnce(ready('/a/audio.mp4'));
  const audioA2 = createMockAudio({ duration: 4080 });
  const { player: playerA2 } = await render('meeting-a', audioA2);
  await act(async () => playerA2.root.findByType('audio').props.onLoadedMetadata());
  expect(audioA2.currentTime).toBe(132.2);

  // 播放结束时清零进度
  await act(async () => playerA2.root.findByType('audio').props.onEnded());
  await act(async () => playerA2.unmount());
  renderer = undefined;

  invoke.mockResolvedValueOnce(ready('/a/audio.mp4'));
  const audioA3 = createMockAudio({ duration: 4080 });
  const { player: playerA3 } = await render('meeting-a', audioA3);
  await act(async () => playerA3.root.findByType('audio').props.onLoadedMetadata());
  expect(audioA3.currentTime).toBe(0);
});

test('点击转录段落时支持 seekAndPlay 跳转到指定时间并播放，且在加载前点击不会被旧进度覆盖', async () => {
  const { AudioPlayer: AudioPlayerWithRef } = await import('../../src/components/AudioPlayer');
  type Handle = import('../../src/components/AudioPlayer').AudioPlayerHandle;

  // 先预存一个旧进度（300 秒）
  invoke.mockResolvedValueOnce(ready('/seek/audio.mp4'));
  const initialAudio = createMockAudio({ duration: 1000 });
  const { player: initialPlayer } = await render('meeting-seek', initialAudio);
  await act(async () => initialPlayer.root.findByType('audio').props.onLoadedMetadata());
  initialAudio.currentTime = 300;
  await act(async () => initialPlayer.root.findByType('audio').props.onPause());
  await act(async () => initialPlayer.unmount());
  renderer = undefined;

  // 重新挂载，音频 metadata 尚未就绪（readyState = 0）时调用 seekAndPlay(95.5)
  invoke.mockResolvedValueOnce(ready('/seek/audio.mp4'));
  const audio = createMockAudio({ duration: 1000, readyState: 0 });
  const playerRef = React.createRef<Handle>();
  await act(async () => {
    renderer = create(<AudioPlayerWithRef ref={playerRef} key="meeting-seek" meetingId="meeting-seek" />, {
      createNodeMock: (element) => (element.type === 'audio' ? audio : null),
    });
  });

  let handled = false;
  await act(async () => {
    handled = playerRef.current!.seekAndPlay(95.5);
  });
  expect(handled).toBe(true);
  expect(audio.play).toHaveBeenCalledTimes(0);

  // metadata 加载完成后应跳转到 95.5 秒并播放，而不是被旧的 300 秒覆盖
  audio.readyState = 1;
  await act(async () => renderer!.root.findByType('audio').props.onLoadedMetadata());
  expect(audio.currentTime).toBe(95.5);
  expect(audio.play).toHaveBeenCalledTimes(1);

  // 已就绪状态下再次点击其他时间节点，立即跳转并播放
  await act(async () => {
    handled = playerRef.current!.seekAndPlay(420.25);
  });
  expect(handled).toBe(true);
  expect(audio.currentTime).toBe(420.25);
  expect(audio.play).toHaveBeenCalledTimes(2);

  // 超出时长或负数时应安全钳制
  await act(async () => {
    playerRef.current!.seekAndPlay(-10);
  });
  expect(audio.currentTime).toBe(0);
  await act(async () => {
    playerRef.current!.seekAndPlay(5000);
  });
  expect(audio.currentTime).toBe(999.9);
});

test('无可用录音时 seekAndPlay 返回 false 且不报错', async () => {
  const { AudioPlayer: AudioPlayerWithRef } = await import('../../src/components/AudioPlayer');
  type Handle = import('../../src/components/AudioPlayer').AudioPlayerHandle;

  invoke.mockResolvedValueOnce({ status: 'unavailable' });
  const playerRef = React.createRef<Handle>();
  await act(async () => {
    renderer = create(<AudioPlayerWithRef ref={playerRef} key="no-audio" meetingId="no-audio" />);
  });

  expect(playerRef.current!.seekAndPlay(12)).toBe(false);
});
