/**
 * 轻量 i18n 入口。
 *
 * 本项目当前只有简体中文一种界面语言，因此不引入 React Context：
 * 纯模块函数可以被组件、hooks、contexts、services 直接调用，
 * 也能被 Provider 树之外的 `Toaster` 使用。
 */
import { zhCN, type MessageKey } from './messages';

export type { MessageKey };
export { zhCN };

/** 插值参数，例如 `t('model.downloadStarted', { name: 'small' })`。 */
export type MessageParams = Record<string, string | number>;

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * 取中文文案并替换 `{name}` 形式的占位符。
 * 找不到键时返回键名本身，便于在界面上快速定位遗漏。
 */
export function t(key: MessageKey, params?: MessageParams): string {
  const template: string = zhCN[key] ?? key;
  if (!params) return template;
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

export default t;
