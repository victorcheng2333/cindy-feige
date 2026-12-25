import type { CSSProperties } from 'react';

import { LOGIN_COLORS } from '../loginDesignTokens';
import type { Rect } from './shibaStageLayout';

export const SHIBA_CARD_SURFACE = { '--login-panel-border': 'transparent' } as CSSProperties;

export function ShibaCardBackdrop({ rect, style }: { rect: Rect; style?: CSSProperties }) {
  return (
    <div
      aria-hidden
      data-testid="shiba-card"
      className="absolute rounded-[24px] shadow-[var(--shadow-soft-panel)]"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        background: LOGIN_COLORS.panelBg,
        opacity: style?.opacity,
        transform: style?.transform,
        transition: style?.transition,
      }}
    />
  );
}
