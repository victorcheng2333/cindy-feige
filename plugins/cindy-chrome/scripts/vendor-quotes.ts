export { formatQuotesForSend, parseChatQuoteSegments, joinChatQuoteTextSegments } from '../../../packages/maker-shared/src/chatQuotes';
export { encodePluginQuotedMessage, isPluginQuotedMessage, neutralizeChatQuoteMarkers, splitQuotedMessage } from '../../../apps/desktop/src/shared/pluginMessageQuotes';
export { getFloatingAnchor, getFloatingPosition, limitQuoteText, readQuoteText, trimQuoteNewlines, QUOTE_MAX_CHARS } from '../../../apps/desktop/src/renderer/components/chat/selectionQuoteText';
export { BARE_HTTP_URL_RE_SOURCE, clipBareHttpAutolink } from '../../../packages/maker-shared/src/urlTextBoundary';
export { formatSessionDuration } from '../../../apps/desktop/src/renderer/lib/sessionDurationFormat';
export { promptPreviewLine } from '../../../packages/maker-shared/src/questionPreview';
export { findMarkdownLabelStart, parseSessionDeepLinkHref, SESSION_DEEP_LINK_RE_SOURCE, unescapeMarkdownLabelBrackets } from '../../../apps/desktop/src/renderer/lib/deepLink';
export { extractTurnFiles } from '../../../packages/maker-shared/src/payloadSummary';
