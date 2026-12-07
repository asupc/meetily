/**
 * Rust 后端稳定错误码 ↔ 中文文案映射。
 *
 * 后端把「需要前端做控制流判断」的错误改成固定错误码（而不是英文句子），
 * 这样界面文案翻译成中文后，前端的 `includes('already in progress')` 之类的
 * 判断不会静默失效。
 *
 * 错误码格式：
 * - `ERR_XXX`：无附加信息。
 * - `ERR_XXX:payload`：冒号后是附加信息（例如设备角色）。
 *
 * 注意：这些字符串必须与 `src-tauri/src/audio/error_codes.rs` 保持一致。
 */
import { t, type MessageKey } from './index';

export const ERR_RECORDING_ALREADY_IN_PROGRESS = 'ERR_RECORDING_ALREADY_IN_PROGRESS';
export const ERR_DOWNLOAD_ALREADY_IN_PROGRESS = 'ERR_DOWNLOAD_ALREADY_IN_PROGRESS';
export const ERR_DEVICE_SELECTION_NEEDS_UPDATE = 'ERR_DEVICE_SELECTION_NEEDS_UPDATE';
export const ERR_IMPORT_ALREADY_IN_PROGRESS = 'ERR_IMPORT_ALREADY_IN_PROGRESS';
export const ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS = 'ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS';
export const ERR_RECORDING_START_TIMED_OUT = 'ERR_RECORDING_START_TIMED_OUT';

/** 语音识别运行时初始化失败的机器码（保持英文，前端用 === 精确匹配）。 */
export const TRANSCRIPTION_RUNTIME_START_ERROR_CODE = 'TRANSCRIPTION_RUNTIME_INITIALIZATION_FAILED';

/** 取消类错误的前缀（机器标记，不翻译）。 */
export const CANCELLED_PREFIX = 'CANCELLED:';

const CODE_MESSAGES: Record<string, MessageKey> = {
  [ERR_RECORDING_ALREADY_IN_PROGRESS]: 'error.recordingAlreadyInProgress',
  [ERR_DOWNLOAD_ALREADY_IN_PROGRESS]: 'error.downloadAlreadyInProgress',
  [ERR_IMPORT_ALREADY_IN_PROGRESS]: 'error.importAlreadyInProgress',
  [ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS]: 'error.retranscriptionAlreadyInProgress',
  [ERR_RECORDING_START_TIMED_OUT]: 'error.recordingStartTimedOut',
};

/** 把任意错误值转成字符串，兼容 `Error`、字符串和 Tauri 的拒绝值。 */
export function errorToString(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'toString' in error) {
    try {
      return String(error);
    } catch {
      return '';
    }
  }
  return '';
}

/** 判断错误串是否以某个稳定错误码开头（允许 `:payload` 后缀）。 */
export function hasErrorCode(message: string, code: string): boolean {
  return message === code || message.startsWith(`${code}:`);
}

/**
 * 判断是否为「录音已在进行中」。兼容旧版英文文案，避免升级过渡期出现回归。
 */
export function isRecordingAlreadyInProgress(error: unknown): boolean {
  const message = errorToString(error);
  return hasErrorCode(message, ERR_RECORDING_ALREADY_IN_PROGRESS)
    || message.includes('already in progress')
    || message.includes('录音已在进行中');
}

/** 判断是否为「下载已在进行中」。 */
export function isDownloadAlreadyInProgress(error: unknown): boolean {
  const message = errorToString(error);
  return hasErrorCode(message, ERR_DOWNLOAD_ALREADY_IN_PROGRESS)
    || message.includes('Download already in progress')
    || message.includes('下载已在进行中');
}

/** 判断是否为「录音启动超时」。 */
export function isRecordingStartTimedOut(error: unknown): boolean {
  const message = errorToString(error);
  return hasErrorCode(message, ERR_RECORDING_START_TIMED_OUT)
    || message.includes('Recording start timed out')
    || message.includes('录音启动超时');
}

/** 判断是否为「已保存的设备选择需要更新」。 */
export function isDeviceSelectionNeedsUpdate(error: unknown): boolean {
  const message = errorToString(error);
  return hasErrorCode(message, ERR_DEVICE_SELECTION_NEEDS_UPDATE)
    || message.includes('Choose a device in Recording Settings.');
}

/** 判断是否为取消类错误（前缀 `CANCELLED:`）。 */
export function isCancelledError(error: unknown): boolean {
  return errorToString(error).startsWith(CANCELLED_PREFIX);
}

/**
 * 把已知错误码翻译成中文；未知错误原样返回（可能是后端已翻译的句子）。
 */
export function translateError(error: unknown): string {
  const message = errorToString(error);
  for (const [code, key] of Object.entries(CODE_MESSAGES)) {
    if (hasErrorCode(message, code)) return t(key);
  }
  if (hasErrorCode(message, TRANSCRIPTION_RUNTIME_START_ERROR_CODE)) {
    return t('error.transcriptionRuntimeInit');
  }
  return message;
}
