import { Button } from '@/components/ui/button';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquarePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ChatQuote } from '@/lib/chatQuotes';
import { appendQuoteToDraft } from '@/lib/composerDraftStore';
import {
  getFloatingAnchor,
  getFloatingPosition,
  limitQuoteText,
  QUOTE_MAX_CHARS,
  readQuoteText,
  trimQuoteNewlines,
  type FloatingAnchor,
} from './selectionQuoteText';

interface SelectionAnchor extends FloatingAnchor {
  text: string;
}

export function SelectionQuoteButton({
  sessionId,
  draftKey = sessionId,
  containerRef,
  sourcePath,
  getQuoteText,
  getQuoteMetadata,
  onAskInSideChat,
}: {
  onAskInSideChat?: (quote: string) => Promise<boolean>;
  sessionId: string;
  draftKey?: string;
  sourcePath?: string;
  getQuoteText?: () => string | null;
  getQuoteMetadata?: () => Pick<ChatQuote, 'startLine' | 'endLine'> | null;
  containerRef: React.RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<SelectionAnchor | null>(null);
  const [openingSideChat, setOpeningSideChat] = useState(false);
  const pillRef = useRef<HTMLDivElement>(null);
  const [pillWidth, setPillWidth] = useState(200);
  useLayoutEffect(() => {
    if (anchor && pillRef.current) setPillWidth(pillRef.current.getBoundingClientRect().width);
  }, [anchor, openingSideChat, onAskInSideChat, t]);
  const anchorRef = useRef<SelectionAnchor | null>(null);
  anchorRef.current = anchor;

  const commitQuote = useCallback((selectionAnchor: SelectionAnchor) => {
    const text = limitQuoteText(selectionAnchor.text);
    const metadata = getQuoteMetadata?.() ?? null;
    appendQuoteToDraft(
      draftKey,
      sourcePath ? { text, sourcePath, ...(metadata ?? {}) } : { text },
    );
    window.getSelection()?.removeAllRanges();
    setAnchor(null);
  }, [draftKey, getQuoteMetadata, sourcePath]);

  useEffect(() => {
    const readSelectionInStream = (): SelectionAnchor | null => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const container = containerRef.current;
      if (!container) return null;
      const range = sel.getRangeAt(0);
      if (
        !container.contains(range.startContainer) ||
        !container.contains(range.endContainer)
      ) {
        return null;
      }
      const raw = getQuoteText?.() ?? readQuoteText(sel, range);
      if (!raw.trim()) return null;
      const text = trimQuoteNewlines(raw);
      const floatingAnchor = getFloatingAnchor(sel, range);
      if (!floatingAnchor) return null;

      return { text, ...floatingAnchor };
    };

    const onMouseUp = () => {
      requestAnimationFrame(() => setAnchor(readSelectionInStream()));
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if ((!sel || sel.isCollapsed) && anchorRef.current) setAnchor(null);
    };
    const onScrollOrResize = () => {
      if (anchorRef.current) setAnchor(null);
    };
    const container = containerRef.current;
    if (container) container.dataset.selectionQuoteContext = '';
    const unsubscribeAddToChat = window.electronAPI.onSelectionContextMenuAddToChat(() => {
      const currentSelection = readSelectionInStream();
      if (currentSelection) commitQuote(currentSelection);
    });
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      unsubscribeAddToChat();
      if (container?.dataset.selectionQuoteContext === '') {
        delete container.dataset.selectionQuoteContext;
      }
    };
  }, [commitQuote, containerRef, getQuoteText]);

  if (!anchor) return null;

  const handleAdd = () => {
    commitQuote(anchor);
  };

  return createPortal(
    <div
      ref={pillRef}
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-float-top flex w-max max-w-[calc(100vw-16px)] flex-wrap justify-center gap-1 rounded-full bg-popover p-1 shadow-[shadow:var(--shadow-menu)]"
      style={getFloatingPosition(anchor, pillWidth)}
    >
      <Button variant="secondary" size="sm" compact type="button" onClick={handleAdd}>
        <MessageSquarePlus className="h-3.5 w-3.5" />
        {t('chat.quote.addToChat')}
      </Button>
      {onAskInSideChat && <Button variant="secondary" size="sm" compact type="button" disabled={openingSideChat}
        onClick={async () => {
          setOpeningSideChat(true);
          try {
            if (await onAskInSideChat(anchor.text.slice(0, QUOTE_MAX_CHARS))) {
              window.getSelection()?.removeAllRanges();
              setAnchor(null);
            }
          } finally { setOpeningSideChat(false); }
        }}>
        {t(openingSideChat ? 'chat.sideChat.opening' : 'chat.sideChat.title')}
      </Button>}
    </div>,
    document.body,
  );
}
