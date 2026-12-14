export function languageLabel(language: string): string {
  const normalized = language.toLowerCase();
  if (normalized === 'zh-cn' || normalized === 'zh' || normalized === 'zh-hans') {
    return '简体中文';
  }
  if (normalized === 'zh-tw' || normalized === 'zh-hant') {
    return '繁體中文';
  }
  if (normalized === 'en' || normalized === 'en-us') {
    return 'English';
  }
  if (normalized === 'ja') {
    return '日本語';
  }
  if (normalized === 'ko') {
    return '한국어';
  }
  if (normalized === 'fr') {
    return 'français';
  }
  if (normalized === 'de') {
    return 'Deutsch';
  }
  if (normalized === 'es') {
    return 'español';
  }
  return language;
}

export function isLocalUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}
