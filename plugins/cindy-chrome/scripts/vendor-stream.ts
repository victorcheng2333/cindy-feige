import {
  STREAM_REVEAL,
  StreamingRevealBuffer,
  streamingRevealPublishInterval,
} from '../../../apps/desktop/src/renderer/components/chat/streamingRevealBuffer';
import {
  createWordFadeState,
  scheduleWordFadeSegment,
  splitWords,
  WORD_FADE_DURATION_MS,
  WORD_FADE_MAX_ACTIVE,
} from '../../../apps/desktop/src/renderer/components/chat/rehypeStreamWordFade';

export { buildWorkRhythm, clipToColumns } from '../../../packages/maker-shared/src/workActivityProjection';
export {
  STATUS_CARD_HOVER_CLOSE_GRACE_MS,
  STATUS_CARD_HOVER_OPEN_DELAY_MS,
} from '../../../apps/desktop/src/renderer/lib/statusBarCards';
export { formatCompactTimeUntilReset } from '../../../apps/desktop/src/renderer/lib/compactQuotaCountdown';
export {
  REPIN_AT_BOTTOM_PX,
  resolveNearBottomOnScroll,
  shouldRepinOnWheel,
  shouldUnpinOnWheel,
} from '../../../apps/desktop/src/renderer/components/chat/autoFollowIntent';

type Decorate = (block: HTMLElement, index: number) => void;
type Render = (text: string, decorate?: Decorate) => void;

function wordFade(): Decorate {
  const state = createWordFadeState();
  let latestBlock = -1;
  return (block, index) => {
    if (index > latestBlock) {
      state.timeline.startAtByKey.clear();
      state.timeline.durationByKey.clear();
      latestBlock = index;
    }
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    let length = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('pre, button, textarea, .md-code, .math-pending, .katex, .rich-answer, .md-media, svg')) continue;
      texts.push(node as Text);
      length += (node as Text).length;
    }
    const now = performance.now();
    const start = Math.max(0, length - WORD_FADE_MAX_ACTIVE * 4);
    let offset = 0;
    for (const node of texts) {
      const source = node.data;
      let skip = Math.min(source.length, Math.max(0, start - offset));
      if (skip > 0 && skip < source.length && /[\uDC00-\uDFFF]/.test(source[skip])) skip--;
      offset += skip;
      if (skip === source.length) continue;
      const fragment = document.createDocumentFragment();
      let plain = source.slice(0, skip);
      for (const word of splitWords(source.slice(skip))) {
        const key = index + '/' + offset;
        offset += word.length;
        const since = state.timeline.startAtByKey.get(key);
        if (!word.trim() || (since !== undefined && now - since >= WORD_FADE_DURATION_MS)) {
          plain += word;
          continue;
        }
        if (plain) { fragment.append(plain); plain = ''; }
        const span = document.createElement('span');
        span.className = 'stream-word';
        span.textContent = word;
        scheduleWordFadeSegment(state, key, span);
        fragment.append(span);
      }
      if (plain) fragment.append(plain);
      node.replaceWith(fragment);
    }
  };
}

export function createReveal(element: HTMLElement, render: Render) {
  const buffer = new StreamingRevealBuffer();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let source = '';
  let published = '';
  let frame: number | null = null;
  let lastDraw = 0;
  let cost = 0;
  let fade = wordFade();

  function cancel() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }
  const immediate = () => reduce.matches || document.hidden || !element.parentElement?.getClientRects().length;
  function draw(animate: boolean) {
    const text = buffer.text;
    if (published === text) return;
    published = text;
    lastDraw = performance.now();
    render(text, animate ? fade : undefined);
    cost += (performance.now() - lastDraw - cost) * STREAM_REVEAL.costSmoothing;
  }
  function schedule() {
    if (frame !== null) return;
    const requested = performance.now();
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!element.isConnected) return;
      if (immediate()) {
        buffer.flush();
        draw(false);
        return;
      }
      const now = performance.now();
      const typing = document.activeElement instanceof HTMLTextAreaElement && !!document.activeElement.value;
      if (now - lastDraw >= streamingRevealPublishInterval(cost, typing, now - requested) && buffer.tick(now)) draw(true);
      if (buffer.pending) schedule();
    });
  }
  function update(text: string) {
    if (text === source) return;
    const replace = !text.startsWith(source);
    if (replace) fade = wordFade();
    source = text;
    buffer.update(text, performance.now());
    const instant = immediate();
    if (!text || instant || replace || text.length <= 24) {
      cancel();
      buffer.flush();
      draw(!instant && !replace);
    } else schedule();
  }
  return { update, cancel };
}
