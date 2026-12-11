import { formatQuotesForSend, parseChatQuoteSegments, type ChatQuote } from '@cindy/maker-shared/chat-quotes';

export const PLUGIN_MESSAGE_QUOTES_MAX = 8;

const QUOTE_MARKER = '<!-- cindy-composer-quote -->';
const SOURCE_LINE_PREFIX = '— source: ';

export function neutralizeChatQuoteMarkers(text: string): string {
  return text.split(QUOTE_MARKER).join('');
}

function neutralizeQuoteText(text: string): string {
  const lines = neutralizeChatQuoteMarkers(text).trim().split('\n');
  const last = lines.length - 1;
  if (last > 0 && lines[last]!.startsWith(SOURCE_LINE_PREFIX)) lines[last] = ` ${lines[last]}`;
  return lines.join('\n');
}

export function encodePluginQuotedMessage(quotes: readonly string[], question: string): string {
  const body = neutralizeChatQuoteMarkers(question).trim();
  const items = quotes.map(neutralizeQuoteText).filter(text => text.trim()).slice(0, PLUGIN_MESSAGE_QUOTES_MAX);
  return items.length ? formatQuotesForSend(items.map(text => ({ text })), body) : body;
}

export function isPluginQuotedMessage(text: string): boolean {
  if (!text.includes(QUOTE_MARKER)) return false;
  const quotes: ChatQuote[] = [];
  let body: string | null = null;
  for (const segment of parseChatQuoteSegments(text)) {
    if (segment.kind === 'quote') {
      if (body !== null) return false;
      quotes.push(segment.quote);
    } else {
      if (body !== null) return false;
      body = segment.text;
    }
  }
  if (!quotes.length || quotes.length > PLUGIN_MESSAGE_QUOTES_MAX || !body?.trim()) return false;
  if (quotes.some(quote => quote.sourcePath !== undefined || !quote.text.trim())) return false;
  return formatQuotesForSend(quotes, body) === text;
}
