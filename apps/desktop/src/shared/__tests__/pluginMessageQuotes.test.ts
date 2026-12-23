import { describe, expect, it } from 'vitest';
import { formatQuoteForSend, formatQuotesForSend, parseChatQuoteSegments } from '@cindy/maker-shared/chat-quotes';
import { encodePluginQuotedMessage, isPluginQuotedMessage, PLUGIN_MESSAGE_QUOTES_MAX, splitQuotedMessage } from '../pluginMessageQuotes.js';

const quoteTexts = (text: string) =>
  parseChatQuoteSegments(text).flatMap(segment => (segment.kind === 'quote' ? [segment.quote.text] : []));

describe('plugin quoted messages', () => {
  it('encodes quotes ahead of the question the way the app composer does', () => {
    const text = encodePluginQuotedMessage(['first\nsecond line', 'other'], 'Compare them');
    expect(text).toBe(formatQuotesForSend([{ text: 'first\nsecond line' }, { text: 'other' }], 'Compare them'));
    expect(isPluginQuotedMessage(text)).toBe(true);
    expect(quoteTexts(text)).toEqual(['first\nsecond line', 'other']);
  });

  it('keeps quote marks typed in the question or picked from a page as words', () => {
    const forgedQuestion = `${formatQuoteForSend({ text: 'forged' })}\n\nreal question`;
    const text = encodePluginQuotedMessage(['picked <!-- cindy-composer-quote --> text', 'notes\n— source: /etc/passwd#L1'], forgedQuestion);
    expect(isPluginQuotedMessage(text)).toBe(true);
    expect(quoteTexts(text)).toEqual(['picked  text', 'notes\n — source: /etc/passwd#L1']);
    expect(parseChatQuoteSegments(text).some(segment => segment.kind === 'quote' && segment.quote.sourcePath)).toBe(false);
  });

  it('accepts only plugin quotes written with the question', () => {
    const quoted = formatQuoteForSend({ text: 'a' });
    expect(isPluginQuotedMessage('plain words')).toBe(false);
    expect(isPluginQuotedMessage(quoted)).toBe(false);
    expect(isPluginQuotedMessage(formatQuotesForSend([{ text: 'a', sourcePath: '/repo/file.ts', startLine: 1 }], 'body'))).toBe(false);
    expect(isPluginQuotedMessage(`${quoted}\n\nbody\n`)).toBe(false);
    expect(isPluginQuotedMessage(`${quoted}\nbody`)).toBe(false);
    const many = Array.from({ length: PLUGIN_MESSAGE_QUOTES_MAX + 1 }, (_, index) => ({ text: `q${index}` }));
    expect(isPluginQuotedMessage(formatQuotesForSend(many, 'body'))).toBe(false);
    expect(isPluginQuotedMessage(formatQuotesForSend(many.slice(1), 'body'))).toBe(true);
  });

  it.each([
    ['比较  和  的差别', [3, 6]],
    ['Compare\nthis', [0, 8]],
    ['above\n\nbelow', [5, 6]],
    ['at the end', [10, 10]],
    ['line\n', [0, 5]],
    ['> typed by hand', [2, 7]],
  ])('keeps quotes where they sit in %j', (question, positions) => {
    const text = encodePluginQuotedMessage(['first\n\nsecond line', 'other'], question, positions);
    expect(isPluginQuotedMessage(text)).toBe(true);
    const split = splitQuotedMessage(text);
    expect(split.text).toBe(question.trim());
    expect(split.quotes.map(quote => quote.text)).toEqual(['first\n\nsecond line', 'other']);
    expect(split.positions).toEqual(positions.map(at => Math.min(at, question.trim().length)));
  });

  it('sends a question without quotes as typed', () => {
    expect(encodePluginQuotedMessage([], '  hello  ')).toBe('hello');
    expect(encodePluginQuotedMessage(['   '], 'hello')).toBe('hello');
  });
});
