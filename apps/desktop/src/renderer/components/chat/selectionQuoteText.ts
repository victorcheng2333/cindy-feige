import { CHAT_SELECTION_EXCLUDE_SELECTOR, hasChatSelectionGap, isChatSelectionRow } from './chatSelectionClipboard';

export const QUOTE_MAX_CHARS = 4000;

export interface FloatingAnchor {
  x: number;
  y: number;
  placement: 'above' | 'below';
}

export interface FloatingBounds {
  top: number;
  bottom: number;
}

export interface FloatingPosition {
  left: number;
  top: number;
  transform: string;
}

export const BUTTON_GAP_PX = 8;
export const BUTTON_HEIGHT_ESTIMATE_PX = 28;
export const BUTTON_MIN_TOP_PX = 44;
export const BUTTON_EDGE_MARGIN_PX = 8;

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function viewportBounds(): FloatingBounds {
  return { top: BUTTON_MIN_TOP_PX, bottom: window.innerHeight };
}

function getSelectionDirection(selection: Selection): 'forward' | 'backward' {
  if (!selection.anchorNode || !selection.focusNode) return 'forward';
  if (selection.anchorNode === selection.focusNode) {
    return selection.focusOffset >= selection.anchorOffset ? 'forward' : 'backward';
  }

  const position = selection.anchorNode.compareDocumentPosition(selection.focusNode);
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) return 'forward';
  if (position & Node.DOCUMENT_POSITION_PRECEDING) return 'backward';
  return 'forward';
}

function getRectBounds(rects: readonly DOMRect[]): RectBounds | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }

  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return null;
  }

  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

export function getFloatingAnchor(
  selection: Selection,
  range: Range,
  bounds: FloatingBounds = viewportBounds(),
): FloatingAnchor | null {
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  if (rects.length === 0) return null;

  const selectionBounds = getRectBounds(rects);
  if (!selectionBounds) return null;

  const direction = getSelectionDirection(selection);
  const edgeRect = direction === 'forward' ? rects[rects.length - 1] : rects[0];
  if (!edgeRect) return null;

  const edgeMiddleY = edgeRect.top + edgeRect.height / 2;
  const boundsMiddleY = selectionBounds.top + selectionBounds.height / 2;
  const canPlaceAbove =
    edgeRect.top - BUTTON_GAP_PX - BUTTON_HEIGHT_ESTIMATE_PX >= bounds.top;
  const canPlaceBelow =
    edgeRect.bottom + BUTTON_GAP_PX + BUTTON_HEIGHT_ESTIMATE_PX <= bounds.bottom;
  const placement =
    edgeMiddleY > boundsMiddleY && canPlaceBelow ? 'below' : canPlaceAbove ? 'above' : 'below';

  return {
    x: direction === 'forward' ? edgeRect.right : edgeRect.left,
    y: placement === 'above' ? edgeRect.top : edgeRect.bottom,
    placement,
  };
}

export function getFloatingPosition(
  anchor: FloatingAnchor,
  width: number,
  viewportWidth: number = window.innerWidth,
  bounds: FloatingBounds = viewportBounds(),
): FloatingPosition {
  return {
    left: clamp(anchor.x, width / 2 + BUTTON_EDGE_MARGIN_PX, viewportWidth - width / 2 - BUTTON_EDGE_MARGIN_PX),
    top:
      anchor.placement === 'above'
        ? Math.max(anchor.y - BUTTON_GAP_PX, bounds.top)
        : Math.min(
            anchor.y + BUTTON_GAP_PX,
            Math.max(
              bounds.top,
              bounds.bottom - BUTTON_HEIGHT_ESTIMATE_PX - BUTTON_GAP_PX,
            ),
          ),
    transform: anchor.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
  };
}

export function limitQuoteText(text: string): string {
  return text.length > QUOTE_MAX_CHARS ? `${text.slice(0, QUOTE_MAX_CHARS)}…` : text;
}

export function trimQuoteNewlines(text: string): string {
  return text.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, '');
}

export function readQuoteText(selection: Selection, range: Range): string {
  const scopeSelector = '[data-selection-quote-scope]';
  const bodySelector = '[data-selection-quote-body]';
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  if (!element) return '';
  if (element.closest(bodySelector) || (
    !element.closest(scopeSelector)
    && !Array.from(element.querySelectorAll(scopeSelector)).some(node => range.intersectsNode(node))
  )) return selection.toString();

  return readSelectionRangeText(range);
}

export function readSelectionRangeText(range: Range): string {
  const common = range.commonAncestorContainer;
  const scopeSelector = '[data-selection-quote-scope]';
  const bodySelector = '[data-selection-quote-body]';
  let text = '';
  let pendingBreaks = 0;
  let pendingSpace = false;
  let tableRow: { separator: string; inCell: boolean } | null = null;
  const selectability = new WeakMap<Element, boolean>();
  const canSelect = (el: Element): boolean => {
    const cached = selectability.get(el);
    if (cached !== undefined) return cached;
    const value = getComputedStyle(el).userSelect;
    const selectable = value === 'none' ? false
      : value === 'text' || value === 'all' || !el.parentElement ? true : canSelect(el.parentElement);
    selectability.set(el, selectable);
    return selectable;
  };
  const append = (value: string) => {
    if (!value) return;
    if (text && pendingBreaks) {
      const trailing = text.match(/\n*$/)![0].length;
      const leading = value.match(/^\n*/)![0].length;
      text += '\n'.repeat(Math.max(0, pendingBreaks - trailing - leading));
    }
    if (tableRow?.inCell) {
      text += tableRow.separator;
      tableRow.separator = '';
    }
    if (pendingSpace && text && !/\s$/.test(text) && !/^\s/.test(value)) text += ' ';
    text += value;
    pendingBreaks = 0;
    pendingSpace = false;
  };
  const visit = (node: Node, parentStyle?: CSSStyleDeclaration) => {
    if (!range.intersectsNode(node)) return;
    const el = node instanceof Element ? node : node.parentElement;
    if (!el) return;
    if (el.closest(CHAT_SELECTION_EXCLUDE_SELECTOR)) return;
    if (el.closest(scopeSelector) && !el.closest(bodySelector) && !el.querySelector(bodySelector)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!canSelect(el)) return;
      const value = node.textContent ?? '';
      append(value.slice(node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : value.length));
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.matches('.katex-mathml, input, textarea, select')) return;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (node.tagName === 'BR') { if (canSelect(node)) append('\n'); return; }
    const rowItem = style.display === 'block' && parentStyle && isChatSelectionRow(parentStyle);
    const breaks = node.tagName === 'P' ? 2 : rowItem ? 0
      : /^(block|flex|grid|list-item|table|table-row)$/.test(style.display) ? 1 : 0;
    const outerRow = tableRow;
    if (style.display === 'table-row') tableRow = { separator: '', inCell: false };
    if (style.display === 'table-cell' && tableRow) tableRow.inCell = true;
    pendingBreaks = Math.max(pendingBreaks, breaks);
    if (node.tagName === 'DETAILS' && !node.hasAttribute('open')) {
      const summary = Array.from(node.children).find(child => child.tagName === 'SUMMARY');
      if (summary) visit(summary, style);
    } else if (hasChatSelectionGap(style) && !node.closest('.katex-html')) {
      const outerSpace = pendingSpace;
      let selectedChild = false;
      node.childNodes.forEach(child => {
        const before = text.length;
        pendingSpace ||= selectedChild;
        visit(child, style);
        selectedChild ||= text.length > before;
      });
      pendingSpace = selectedChild ? false : outerSpace;
    } else {
      node.childNodes.forEach(child => visit(child, style));
    }
    pendingBreaks = Math.max(pendingBreaks, breaks);
    if (style.display === 'table-cell' && tableRow) {
      if (canSelect(node)) tableRow.separator += '\t';
      tableRow.inCell = false;
    }
    tableRow = outerRow;
  };
  visit(common, common.parentElement ? getComputedStyle(common.parentElement) : undefined);
  return text;
}
