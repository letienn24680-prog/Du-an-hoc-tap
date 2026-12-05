const ENGLISH_SUBJECT_KEYWORDS = [
  'tiếng anh',
  'tieng anh',
  'english',
  'global success',
  'anh văn',
  'anh van',
  'ielts',
];

// Non-Latin / third-language scripts (CJK, Japanese Kana, Korean Hangul, Cyrillic, Arabic, Thai)
const THIRD_LANGUAGE_SCRIPT_RE =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]+/g;

// Vietnamese-specific diacritic characters
const VIETNAMESE_CHAR_RE =
  /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬĐÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴ]/;

/**
 * Return true only when the active subject is English.
 */
export function isEnglishSubject(subject: string): boolean {
  const norm = (subject || '').normalize('NFC').toLowerCase();
  return ENGLISH_SUBJECT_KEYWORDS.some((kw) => norm.includes(kw));
}

/**
 * Fallback sanitizer ensuring Web Speech TTS never reads raw LaTeX tokens or third-language scripts aloud.
 */
export function sanitizeTextForSpeech(raw: string, allowEnglish = false): string {
  let cleaned = (raw || '')
    .replace(THIRD_LANGUAGE_SCRIPT_RE, ' ')
    .replace(/\$\$/g, ' ')
    .replace(/\$/g, ' ')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '$1 phần $2')
    .replace(/\\sqrt\{([^}]+)\}/g, 'căn bậc hai của $1')
    .replace(/\\vec\{([^}]+)\}/g, 'véc tơ $1')
    .replace(/\\le/g, ' nhỏ hơn hoặc bằng ')
    .replace(/\\ge/g, ' lớn hơn hoặc bằng ')
    .replace(/\\ne/g, ' khác ')
    .replace(/\\cdot/g, ' nhân ')
    .replace(/\\times/g, ' nhân ')
    .replace(/\^2/g, ' bình phương')
    .replace(/\^3/g, ' lập phương')
    .replace(/\\([a-zA-Z]+)/g, ' $1 ')
    .replace(/[*#_`{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!allowEnglish) {
    cleaned = cleaned.replace(/\s+/g, ' ').trim();
  }
  return cleaned;
}

export interface MinimalVoice {
  lang: string;
  name?: string;
}

/**
 * Restrict browser SpeechSynthesis voice strictly to Vietnamese (default)
 * or Vietnamese/English (only when studying English subject). Never pick any third language.
 */
export function pickAllowedTtsVoice<T extends MinimalVoice>(
  voices: T[],
  text: string,
  allowEnglish: boolean
): { voice: T | null; lang: 'vi-VN' | 'en-US' } {
  const viVoice = voices.find((v) => v.lang.toLowerCase().startsWith('vi')) || null;

  if (!allowEnglish) {
    return { voice: viVoice, lang: 'vi-VN' };
  }

  const hasVietnameseChars = VIETNAMESE_CHAR_RE.test(text);
  const asciiWordCount = (text.match(/\b[A-Za-z]{2,}\b/g) || []).length;
  const preferEnglish = !hasVietnameseChars && asciiWordCount >= 2;

  if (preferEnglish) {
    const enVoice =
      voices.find((v) => v.lang.toLowerCase().startsWith('en-us')) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('en')) ||
      null;
    return { voice: enVoice, lang: 'en-US' };
  }

  return { voice: viVoice, lang: 'vi-VN' };
}
