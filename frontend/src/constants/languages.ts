// ISO 639-1 language codes supported by Whisper
import { languageNameZh } from '@/lib/i18n/languages';

const CODES = [
  'auto', 'auto-translate', 'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja',
  'pt', 'tr', 'pl', 'ca', 'nl', 'ar', 'sv', 'it', 'id', 'hi', 'fi', 'vi',
  'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no', 'th', 'ur',
  'hr', 'bg', 'lt',
] as const;

export const LANGUAGES = CODES.map((code) => ({ code, name: languageNameZh(code) }));
