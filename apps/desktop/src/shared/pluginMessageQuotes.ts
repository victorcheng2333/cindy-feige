import {
  formatQuoteForSend,
  parseChatQuoteSegments,
  type ChatQuote,
  type ChatQuoteSegment,
} from '@cindy/maker-shared/chat-quotes';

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

function formatSegments(segments: readonly ChatQuoteSegment[]): string {
  let text = '';
  let joined = true;
  segments.forEach((segment, index) => {
    const lineBreaksBetweenQuotes =
      segment.kind === 'text' &&
      /^\n+$/.test(segment.text) &&
      segments[index - 1]?.kind === 'quote' &&
      segments[index + 1]?.kind === 'quote';
    if (!joined) text += '\n\n';
    text += segment.kind === 'quote' ? formatQuoteForSend(segment.quote) : segment.text;
    joined = lineBreaksBetweenQuotes;
  });
  return text;
}

export function encodePluginQuotedMessage(
  quotes: readonly string[],
  question: string,
  positions: readonly number[] = [],
): string {
  const body = question.trim();
  const lead = question.length - question.trimStart().length;
  const items = quotes
    .map((text, index) => ({
      text: neutralizeQuoteText(text),
      at: Math.min(body.length, Math.max(0, (positions[index] ?? 0) - lead)),
    }))
    .filter(item => item.text.trim())
    .slice(0, PLUGIN_MESSAGE_QUOTES_MAX)
    .sort((a, b) => a.at - b.at);
  if (!items.length) return neutralizeChatQuoteMarkers(question).trim();
  const segments: ChatQuoteSegment[] = [];
  const addText = (start: number, end?: number) => {
    const text = neutralizeChatQuoteMarkers(body.slice(start, end));
    if (text) segments.push({ kind: 'text', text });
  };
  let from = 0;
  for (const item of items) {
    addText(from, item.at);
    segments.push({ kind: 'quote', quote: { text: item.text } });
    from = item.at;
  }
  addText(from);
  return formatSegments(segments).trim();
}

export function splitQuotedMessage(message: string): {
  text: string;
  quotes: ChatQuote[];
  positions: number[];
} {
  let joined = '';
  const quotes: ChatQuote[] = [];
  const offsets: number[] = [];
  for (const segment of parseChatQuoteSegments(message)) {
    if (segment.kind === 'text') joined += segment.text;
    else {
      quotes.push(segment.quote);
      offsets.push(joined.length);
    }
  }
  const text = joined.trim();
  const lead = joined.length - joined.trimStart().length;
  return {
    text,
    quotes,
    positions: offsets.map(offset => Math.min(text.length, Math.max(0, offset - lead))),
  };
}

export function isPluginQuotedMessage(text: string): boolean {
  if (!text.includes(QUOTE_MARKER) || text !== text.trim()) return false;
  const segments = parseChatQuoteSegments(text);
  const quotes = segments.flatMap(segment => (segment.kind === 'quote' ? [segment.quote] : []));
  if (!quotes.length || quotes.length > PLUGIN_MESSAGE_QUOTES_MAX) return false;
  if (!segments.some(segment => segment.kind === 'text' && segment.text.trim())) return false;
  if (quotes.some(quote => quote.sourcePath !== undefined || !quote.text.trim())) return false;
  return formatSegments(segments) === text;
}
