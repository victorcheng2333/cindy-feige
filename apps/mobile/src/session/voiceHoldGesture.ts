export type VoiceHoldZone = 'send' | 'cancel' | 'edit';

export interface VoiceHoldFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VoiceHoldLayout {
  frame: VoiceHoldFrame;
  zoneTop: number;
  zoneBottom: number;
  centerX: number;
}

export const VOICE_HOLD_DELAY_MS = 350;

export const VOICE_HOLD_PRESS_RETENTION = { top: 10000, bottom: 10000, left: 10000, right: 10000 } as const;

export const VOICE_HOLD_ZONE_HEIGHT = 72;
export const VOICE_HOLD_ZONE_LIFT = 96;
export const VOICE_HOLD_ZONE_MIN_TOP = 160;
export const VOICE_HOLD_CENTER_GAP = 24;
export const VOICE_HOLD_SLIDE = 96;

export function resolveVoiceHoldFallbackFrame(window: { width: number; height: number }): VoiceHoldFrame {
  return { x: 0, y: 0, width: window.width, height: window.height };
}

export function resolveVoiceHoldZoneForEvent(input: {
  frame: VoiceHoldFrame | null;
  window: { width: number; height: number };
  startPageX: number;
  startPageY: number;
  pageX: number;
  pageY: number;
}): VoiceHoldZone {
  const frame = input.frame ?? resolveVoiceHoldFallbackFrame(input.window);
  return resolveVoiceHoldZone({
    layout: computeVoiceHoldLayout({ frame, startPageY: input.startPageY }),
    startPageX: input.startPageX,
    pageX: input.pageX,
    pageY: input.pageY,
  });
}

export function computeVoiceHoldLayout(input: {
  frame: VoiceHoldFrame;
  startPageY: number;
}): VoiceHoldLayout {
  const { frame } = input;
  const localStartY = input.startPageY - frame.y;
  const maxTop = Math.max(0, frame.height - VOICE_HOLD_ZONE_HEIGHT);
  const minTop = Math.min(VOICE_HOLD_ZONE_MIN_TOP, maxTop);
  const zoneTop = Math.min(maxTop, Math.max(minTop, localStartY - VOICE_HOLD_ZONE_LIFT - VOICE_HOLD_ZONE_HEIGHT));
  return {
    frame,
    zoneTop,
    zoneBottom: zoneTop + VOICE_HOLD_ZONE_HEIGHT,
    centerX: frame.width / 2,
  };
}

export function resolveVoiceHoldZone(input: {
  layout: VoiceHoldLayout;
  startPageX: number;
  pageX: number;
  pageY: number;
}): VoiceHoldZone {
  const { layout } = input;
  const x = input.pageX - layout.frame.x;
  const y = input.pageY - layout.frame.y;
  const halfGap = VOICE_HOLD_CENTER_GAP / 2;
  if (y <= layout.zoneBottom) {
    if (x < layout.centerX - halfGap) return 'cancel';
    if (x > layout.centerX + halfGap) return 'edit';
  }
  const slide = input.pageX - input.startPageX;
  if (slide <= -VOICE_HOLD_SLIDE) return 'cancel';
  if (slide >= VOICE_HOLD_SLIDE) return 'edit';
  return 'send';
}
