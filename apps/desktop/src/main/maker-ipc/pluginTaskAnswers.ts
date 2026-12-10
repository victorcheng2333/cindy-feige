export function answerText(content: unknown): string {
  if (Array.isArray(content))
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
  if (content && typeof content === 'object') {
    const value = (content as { text?: unknown }).text;
    return typeof value === 'string' ? value : '';
  }
  if (typeof content !== 'string') return '';
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'string' || (parsed && typeof parsed === 'object') ? answerText(parsed) : content;
  } catch {
    return content;
  }
}
