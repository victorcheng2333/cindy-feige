import { describe, expect, it } from 'vitest';
import { resolveVoiceHoldZoneForEvent } from '@/session/voiceHoldGesture';

const window = { width: 390, height: 844 };
const start = { startPageX: 195, startPageY: 780 };
const zoneAt = (pageX: number, pageY: number, frame: { x: number; y: number; width: number; height: number } | null = null) =>
  resolveVoiceHoldZoneForEvent({ frame, window, ...start, pageX, pageY });

describe('voice hold release zone', () => {
  it('sends when the finger stays near where it pressed', () => {
    expect(zoneAt(195, 780)).toBe('send');
    expect(zoneAt(185, 740)).toBe('send');
    expect(zoneAt(240, 780)).toBe('send');
    expect(zoneAt(150, 780)).toBe('send');
  });

  it('cancels on a left slide and edits on a right slide, without lifting to the buttons', () => {
    expect(zoneAt(195 - 100, 780)).toBe('cancel');
    expect(zoneAt(195 + 100, 780)).toBe('edit');
  });

  it('cancels / edits when the finger reaches the left / right zone above', () => {
    expect(zoneAt(90, 640)).toBe('cancel');
    expect(zoneAt(300, 640)).toBe('edit');
  });

  it('keeps the center gap as send so the result does not flicker', () => {
    expect(zoneAt(195, 640)).toBe('send');
  });

  it('measures zones relative to the overlay frame when it is offset in the window', () => {
    const frame = { x: 300, y: 0, width: 390, height: 844 };
    const at = (pageX: number, pageY: number) =>
      resolveVoiceHoldZoneForEvent({ frame, window, startPageX: 495, startPageY: 780, pageX, pageY });
    expect(at(420, 640)).toBe('cancel');
    expect(at(600, 640)).toBe('edit');
  });
});
