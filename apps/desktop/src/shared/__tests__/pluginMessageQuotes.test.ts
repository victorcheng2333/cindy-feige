import { describe, expect, it } from 'vitest';
import { formatQuoteForSend, formatQuotesForSend, parseChatQuoteSegments } from '@cindy/maker-shared/chat-quotes';
import { encodePluginQuotedMessage, isPluginQuotedMessage, PLUGIN_MESSAGE_QUOTES_MAX } from '../pluginMessageQuotes.js';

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

  it('accepts only leading plugin quotes followed by the question', () => {
    const quoted = formatQuoteForSend({ text: 'a' });
    expect(isPluginQuotedMessage('plain words')).toBe(false);
    expect(isPluginQuotedMessage(`${quoted}\n\nbody\n\n${formatQuoteForSend({ text: 'b' })}`)).toBe(false);
    expect(isPluginQuotedMessage(`body\n\n${quoted}`)).toBe(false);
    expect(isPluginQuotedMessage(quoted)).toBe(false);
    expect(isPluginQuotedMessage(formatQuotesForSend([{ text: 'a', sourcePath: '/repo/file.ts', startLine: 1 }], 'body'))).toBe(false);
    expect(isPluginQuotedMessage(`${quoted}\n\nbody\n`)).toBe(false);
    expect(isPluginQuotedMessage(`${quoted}\nbody`)).toBe(false);
    const many = Array.from({ length: PLUGIN_MESSAGE_QUOTES_MAX + 1 }, (_, index) => ({ text: `q${index}` }));
    expect(isPluginQuotedMessage(formatQuotesForSend(many, 'body'))).toBe(false);
    expect(isPluginQuotedMessage(formatQuotesForSend(many.slice(1), 'body'))).toBe(true);
  });

  it('sends a question without quotes as typed', () => {
    expect(encodePluginQuotedMessage([], '  hello  ')).toBe('hello');
    expect(encodePluginQuotedMessage(['   '], 'hello')).toBe('hello');
  });
});
