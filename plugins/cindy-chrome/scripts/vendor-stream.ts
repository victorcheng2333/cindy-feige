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
export { repairStreamingMarkdown } from '../../../apps/desktop/src/renderer/components/chat/repairStreamingMarkdown';
export { formatCompactTimeUntilReset } from '../../../apps/desktop/src/renderer/lib/compactQuotaCountdown';
export {
  REPIN_AT_BOTTOM_PX,
  resolveNearBottomOnScroll,
  shouldRepinOnWheel,
  shouldUnpinOnWheel,
} from '../../../apps/desktop/src/renderer/components/chat/autoFollowIntent';

type Decorate = (block: HTMLElement, index: number) => void;
type Render = (text: string, decorate?: Decorate) => void;

type Shown = { chars: string; startAt: number[]; duration: number[] };

function carryOver(previous: Shown | undefined, chars: string): Shown {
  const startAt: number[] = [];
  const duration: number[] = [];
  let from = 0;
  for (const char of chars.split('')) {
    let match = -1;
    if (previous && from < previous.chars.length) {
      match = previous.chars.slice(from, from + 8).indexOf(char);
    }
    if (match < 0) {
      startAt.push(NaN);
      duration.push(WORD_FADE_DURATION_MS);
      continue;
    }
    from += match;
    startAt.push(previous!.startAt[from]);
    duration.push(previous!.duration[from]);
    from++;
  }
  return { chars, startAt, duration };
}

function wordFade(): Decorate {
  const state = createWordFadeState();
  const shownByBlock = new Map<number, Shown>();
  return (block, index) => {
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
    const shown = carryOver(shownByBlock.get(index), texts.map(node => node.data).join('').replace(/\s/g, ''));
    const { startAtByKey, durationByKey } = state.timeline;
    startAtByKey.clear();
    durationByKey.clear();
    let offset = 0;
    let at = 0;
    for (const node of texts) {
      const source = node.data;
      let skip = Math.min(source.length, Math.max(0, start - offset));
      if (skip > 0 && skip < source.length && /[\uDC00-\uDFFF]/.test(source[skip])) skip--;
      offset += source.length;
      const fragment = document.createDocumentFragment();
      let plain = source.slice(0, skip);
      for (const end = at + plain.replace(/\s/g, '').length; at < end; at++) {
        if (Number.isNaN(shown.startAt[at])) shown.startAt[at] = -Infinity;
      }
      for (const word of splitWords(source.slice(skip))) {
        const first = at;
        const end = at + word.replace(/\s/g, '').length;
        at = end;
        if (first === end) { plain += word; continue; }
        const key = String(first);
        const known = shown.startAt.slice(first, end).findIndex(value => !Number.isNaN(value));
        if (known >= 0) {
          startAtByKey.set(key, shown.startAt[first + known]);
          durationByKey.set(key, shown.duration[first + known]);
        }
        const since = startAtByKey.get(key);
        const lasts = durationByKey.get(key) ?? WORD_FADE_DURATION_MS;
        if (since !== undefined && now - since >= lasts) plain += word;
        else {
          if (plain) { fragment.append(plain); plain = ''; }
          const span = document.createElement('span');
          span.className = 'stream-word';
          span.textContent = word;
          scheduleWordFadeSegment(state, key, span);
          fragment.append(span);
        }
        shown.startAt.fill(startAtByKey.get(key)!, first, end);
        shown.duration.fill(durationByKey.get(key) ?? WORD_FADE_DURATION_MS, first, end);
      }
      if (plain) fragment.append(plain);
      node.replaceWith(fragment);
    }
    shownByBlock.set(index, shown);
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

  element.addEventListener('animationend', event => {
    (event.target as HTMLElement).classList.remove('stream-word');
  });
  function holdFade() {
    const words = [...element.querySelectorAll<HTMLElement>('.stream-word')].map(word => {
      const [animation] = word.getAnimations();
      return { word, animation, at: Number(animation?.currentTime), delay: Number(animation?.effect?.getTiming().delay) };
    });
    for (const { word, animation, at, delay } of words) {
      if (!animation || animation.playState === 'finished') word.classList.remove('stream-word');
      else word.style.setProperty('--wf-delay', `${Math.round(delay - at)}ms`);
    }
  }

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
  return { update, cancel, holdFade };
}
