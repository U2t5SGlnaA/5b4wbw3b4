// Language codes offered in the UI. `deepl` is only set when DeepL's code
// differs from the upper-cased one.
export const LANGUAGES = [
  { code: 'en', deepl: 'EN-US' },
  { code: 'zh-Hans', deepl: 'ZH-HANS' },
  { code: 'zh-Hant', deepl: 'ZH-HANT' },
  { code: 'es' }, { code: 'pt-BR' }, { code: 'pt-PT' }, { code: 'fr' },
  { code: 'de' }, { code: 'it' }, { code: 'ru' }, { code: 'ar' }, { code: 'hi' },
  { code: 'id' }, { code: 'ms' }, { code: 'th' }, { code: 'vi' }, { code: 'ja' },
  { code: 'ko' }, { code: 'tr' }, { code: 'fa' }, { code: 'ur' }, { code: 'bn' },
  { code: 'pl' }, { code: 'nl' }, { code: 'uk' }, { code: 'he' }, { code: 'el' },
  { code: 'cs' }, { code: 'ro' }, { code: 'hu' }, { code: 'sv' }, { code: 'da' },
  { code: 'fi' }, { code: 'nb' }, { code: 'sw' }, { code: 'tl' },
];

export const isKnown = (code) => LANGUAGES.some((l) => l.code === code);

export function deeplCode(code) {
  const lang = LANGUAGES.find((l) => l.code === code);
  return lang?.deepl ?? code.toUpperCase();
}

export function languageName(code, uiLocale = 'en') {
  return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code) ?? code;
}

// Maps a browser locale such as "zh-CN" or "pt" to one of LANGUAGES.
export function fromLocale(locale) {
  if (isKnown(locale)) return locale;
  const { language, script, region } = new Intl.Locale(locale).maximize();
  if (language === 'zh') return script === 'Hant' ? 'zh-Hant' : 'zh-Hans';
  if (language === 'pt') return region === 'PT' ? 'pt-PT' : 'pt-BR';
  if (language === 'no') return 'nb';
  if (language === 'fil') return 'tl';
  return isKnown(language) ? language : 'en';
}
