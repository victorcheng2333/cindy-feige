import { useLayoutEffect, useRef, useState } from 'react';

import { isComposerTypingRecently } from '@/lib/composerTypingActivity';
import { isWindowHidden } from '@/lib/hiddenAnimationGate';
import { isPowerSavingMotion } from '@/lib/powerSavingMotion';

import { STREAM_REVEAL, StreamingRevealBuffer, streamingRevealPublishInterval } from './streamingRevealBuffer';

export { alignRevealBoundary, STREAM_REVEAL, StreamingRevealBuffer, streamingRevealPublishInterval } from './streamingRevealBuffer';

interface RevealController {
  buffer: StreamingRevealBuffer;
  frame: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastPublishAt: number;
  costMs: number;
  renderPending: boolean;
  renderStartedAt: number | null;
  frameDelayMs: number;
  frameRequestedAt: number;
  pace: boolean;
  drainUntil: number | null;
  publishedText: string;
  publish: (text: string, draining: boolean) => void;
}

function cancelScheduled(controller: RevealController): void {
  if (controller.frame !== null) cancelAnimationFrame(controller.frame);
  if (controller.timer !== null) clearTimeout(controller.timer);
  controller.frame = null;
  controller.timer = null;
}

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'hidden' || isWindowHidden();
}

export const STREAM_REVEAL_END_DRAIN_MS = 150;
const FRAME_SLACK_MS = 2;
const LONG_WAIT_MS = 34;
const HIDDEN_PUBLISH_MS = 100;
const POWER_SAVING_PUBLISH_MS = 50;

function runFrame(controller: RevealController, viaFrame = false): void {
  controller.frame = null;
  controller.timer = null;
  const now = performance.now();
  if (viaFrame) {
    const delay = now - controller.frameRequestedAt;
    controller.frameDelayMs += (delay - controller.frameDelayMs) * STREAM_REVEAL.costSmoothing;
  }
  const hidden = isDocumentHidden();
  const draining = controller.drainUntil !== null;
  const interval = draining
    ? 0
    : Math.max(
        streamingRevealPublishInterval(controller.costMs, isComposerTypingRecently(), controller.frameDelayMs),
        hidden ? HIDDEN_PUBLISH_MS : 0,
        isPowerSavingMotion() ? POWER_SAVING_PUBLISH_MS : 0,
      );
  const wait = controller.lastPublishAt + interval - now;
  if (wait > FRAME_SLACK_MS) {
    if (hidden || wait > LONG_WAIT_MS) {
      controller.timer = setTimeout(() => {
        controller.timer = null;
        scheduleReveal(controller, true);
      }, hidden ? wait : wait - LONG_WAIT_MS / 2);
    } else {
      controller.frameRequestedAt = performance.now();
      controller.frame = requestAnimationFrame(() => runFrame(controller, true));
    }
    return;
  }
  if (!controller.pace || hidden) controller.buffer.flush();
  else if (draining) controller.buffer.tick(now, controller.drainUntil! - now);
  else controller.buffer.tick(now);
  if (draining && now >= controller.drainUntil!) controller.buffer.flush();
  const next = controller.buffer.text;
  const finished = draining && !controller.buffer.pending;
  if (finished) controller.drainUntil = null;
  controller.lastPublishAt = now;
  if (next !== controller.publishedText) {
    controller.publish(next, draining);
  }
  if (finished) {
    controller.publish(next, false);
  }
  if (controller.buffer.pending) scheduleReveal(controller);
}

function scheduleReveal(controller: RevealController, fromTimer = false): void {
  if (controller.frame !== null || (controller.timer !== null && !fromTimer)) return;
  if (isDocumentHidden() || typeof requestAnimationFrame !== 'function') {
    controller.timer = setTimeout(() => runFrame(controller), STREAM_REVEAL.minPublishMs);
  } else {
    controller.frameRequestedAt = performance.now();
    controller.frame = requestAnimationFrame(() => runFrame(controller, true));
  }
}

export interface StreamingRevealState {
  text: string;
  draining: boolean;
}

export function useStreamingReveal(content: string, streaming: boolean, pace: boolean, skipEndDrain?: (source: string) => boolean): StreamingRevealState {
  const [state, setState] = useState<StreamingRevealState>({ text: content, draining: false });
  const controllerRef = useRef<RevealController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = {
      buffer: new StreamingRevealBuffer(content),
      frame: null,
      timer: null,
      lastPublishAt: 0,
      costMs: 0,
      renderPending: false,
      renderStartedAt: null,
      frameDelayMs: 0,
      frameRequestedAt: 0,
      pace,
      drainUntil: null,
      publishedText: content,
      publish: (text, draining) => {
        controllerRef.current!.renderPending = true;
        controllerRef.current!.publishedText = text;
        setState({ text, draining });
      },
    };
  }
  const controller = controllerRef.current;
  if (controller.renderPending && controller.renderStartedAt === null) {
    controller.renderStartedAt = performance.now();
  }
  const wasStreamingRef = useRef(streaming);
  const endingWithBacklog = !streaming && wasStreamingRef.current && pace && !isDocumentHidden() &&
    typeof requestAnimationFrame === 'function' && (controller.buffer.pending || content !== state.text) &&
    !skipEndDrain?.(content);

  useLayoutEffect(() => {
    wasStreamingRef.current = streaming;
    controller.pace = pace;
    const now = performance.now();
    if (streaming) {
      controller.drainUntil = null;
      controller.buffer.update(content, now);
      if (controller.buffer.text !== controller.publishedText || controller.buffer.pending) scheduleReveal(controller);
      return;
    }
    if (endingWithBacklog) {
      controller.buffer.update(content, now);
      if (controller.buffer.pending) {
        controller.drainUntil = now + STREAM_REVEAL_END_DRAIN_MS;
        controller.buffer.restartClock(now);
        controller.publishedText = controller.buffer.text;
        setState({ text: controller.buffer.text, draining: true });
        cancelScheduled(controller);
        scheduleReveal(controller);
        return;
      }
    }
    if (controller.drainUntil !== null && controller.buffer.pending) {
      controller.buffer.update(content, now);
      cancelScheduled(controller);
      scheduleReveal(controller);
      return;
    }
    cancelScheduled(controller);
    controller.drainUntil = null;
    controller.buffer = new StreamingRevealBuffer(content);
    controller.lastPublishAt = 0;
    controller.publishedText = content;
    if (state.text !== content || state.draining) setState({ text: content, draining: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, streaming, pace, controller]);

  useLayoutEffect(() => {
    if (controller.renderStartedAt === null) return;
    const cost = performance.now() - controller.renderStartedAt;
    controller.renderStartedAt = null;
    controller.renderPending = false;
    controller.costMs += (cost - controller.costMs) * STREAM_REVEAL.costSmoothing;
  }, [state, controller]);

  useLayoutEffect(() => () => cancelScheduled(controller), [controller]);

  const live = streaming || state.draining || endingWithBacklog;
  if (!live) return { text: content, draining: false };
  return {
    text: content.startsWith(state.text) ? state.text : content,
    draining: !streaming && (state.draining || endingWithBacklog),
  };
}
