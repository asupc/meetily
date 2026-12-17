import { afterAll, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const originalCore = { ...await import('@tauri-apps/api/core') };
const originalOs = { ...await import('@tauri-apps/plugin-os') };
afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalCore);
  mock.module('@tauri-apps/plugin-os', () => originalOs);
});

let platform: 'windows' | 'macos';
let commands: string[];
let saved: unknown;
mock.module('@tauri-apps/plugin-os', () => ({ platform: () => platform }));
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: { status: unknown }) => {
    commands.push(command);
    switch (command) {
      case 'check_first_launch': return true;
      case 'check_default_legacy_database':
      case 'get_onboarding_status': return null;
      case 'initialize_fresh_database': return;
      case 'save_onboarding_status_cmd': saved = args?.status; return;
      default: throw new Error(`Unexpected onboarding command: ${command}`);
    }
  },
}));

const { OnboardingProvider } = await import('../../src/contexts/OnboardingContext');
const { OnboardingFlow } = await import('../../src/components/onboarding/OnboardingFlow');

for (const target of ['windows', 'macos'] as const) {
  test(`onboarding completes without downloading or checking models on ${target}`, async () => {
    platform = target;
    commands = [];
    saved = undefined;
    const onComplete = mock(() => {});
    let view: ReactTestRenderer;
    try {
      await act(async () => {
        view = create(<OnboardingProvider><OnboardingFlow onComplete={onComplete} /></OnboardingProvider>);
      });
      const findButton = (text: string) => view.root.findAllByType('button')
        .find(node => node.props.children === text)!;
      await act(async () => { findButton('开始使用').props.onClick(); });
      if (target === 'macos') {
        expect(onComplete).not.toHaveBeenCalled();
        expect(findButton('完成设置').props.disabled).toBe(true);
        await act(async () => { findButton('稍后再设置').props.onClick(); });
      }
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(commands).toEqual([
        'check_first_launch', 'check_default_legacy_database', 'initialize_fresh_database',
        'get_onboarding_status', 'save_onboarding_status_cmd',
      ]);
      expect(saved).toMatchObject({
        completed: true,
        model_status: { parakeet: 'not_downloaded', summary: 'not_downloaded' },
      });
    } finally {
      await act(async () => { view?.unmount(); });
    }
  });
}
