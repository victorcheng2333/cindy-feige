import { joinChatQuoteTextSegments, parseChatQuoteSegments, stripChatQuoteMarkerLines } from '@cindy/maker-shared/chat-quotes';

export function pluginTitleInput(text: string, quoted: boolean, sourceTitle?: string) {
  const source = sourceTitle?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!source) {
    const words = quoted ? stripChatQuoteMarkerLines(text) : text;
    return { seed: words, placeholder: words };
  }
  const segments = quoted ? parseChatQuoteSegments(text) : [];
  const question = quoted ? joinChatQuoteTextSegments(segments).trim() : text;
  const excerpts = segments.flatMap(part => part.kind === 'quote' ? [part.quote.text] : []);
  const seed = [`> ${source}`, question, ...excerpts].join('\n');
  const line = question.replace(/\s+/g, ' ').trim();
  if (line.toLowerCase().includes(source.toLowerCase())) return { seed, placeholder: line };
  const room = Math.max(18, 37 - Array.from(source).length);
  const words = Array.from(line);
  const action = words.length > room ? words.slice(0, room - 1).join('').trimEnd() + '…' : line;
  return { seed, placeholder: action ? `${action} · ${source}` : source };
}
