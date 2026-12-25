import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';

import { panelPlacement } from './loginScale';
import { LOGIN_GROUP, LOGIN_LOCAL_MODE } from './loginDesignTokens';
import { LOCAL_PREFERENCE_SHIBA_STAGE } from './shiba/preference';
import { SHIBA_CARD_SURFACE, ShibaCardBackdrop } from './shiba/ShibaCardBackdrop';
import { shibaLoginCard, shibaLoginReserve } from './shiba/shibaStageLayout';
import { useReportLoginReserve } from './shiba/splashCardState';

export function useViewportSize(): { width: number; height: number } {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

export function LoginStage({
  children,
  ssoOrgGroupY = false,
  groupStyle,
  footer,
  bottomReserve = 0,
}: {
  children: ReactNode;
  ssoOrgGroupY?: boolean;
  groupStyle?: CSSProperties;
  footer?: ReactNode;
  bottomReserve?: number;
}) {
  const { width, height } = useViewportSize();
  const groupY = ssoOrgGroupY ? LOGIN_GROUP.ySsoOrg : LOGIN_GROUP.yDefault;
  const shibaReserve = shibaLoginReserve(Boolean(footer), bottomReserve);
  useReportLoginReserve(shibaReserve);
  const shiba = LOCAL_PREFERENCE_SHIBA_STAGE ? shibaLoginCard(width, height, shibaReserve) : null;
  const placement = shiba?.panel ?? panelPlacement(width, height, groupY, bottomReserve);

  return (
    <div
      className="fixed inset-0 overflow-hidden"
      data-testid="login-panel-stage-root"
    >
      {shiba && <ShibaCardBackdrop rect={shiba.card} style={groupStyle} />}
      <div
        data-testid="login-stage"
        className="absolute"
        style={{
          ...(shiba && SHIBA_CARD_SURFACE),
          left: placement.centerX,
          top: placement.topY,
          width: LOGIN_GROUP.width,
          height: LOGIN_GROUP.height,
          transform: `translateX(-50%) scale(${placement.scale})`,
          transformOrigin: 'top center',
        }}
      >
        <div
          data-testid="login-group"
          className="absolute inset-0"
          style={groupStyle}
        >
          {children}
        </div>
      </div>
      {footer && (
        <div
          data-testid="login-stage-footer"
          className="absolute z-30 flex flex-col items-center text-center"
          style={{
            left: placement.centerX,
            top:
              placement.topY +
              LOGIN_GROUP.height * placement.scale +
              LOGIN_LOCAL_MODE.gap,
            width: `min(${LOGIN_GROUP.width}px, calc(100vw - 32px))`,
            opacity: groupStyle?.opacity,
            transform: 'translateX(-50%)',
            pointerEvents: groupStyle?.pointerEvents,
            transition: groupStyle?.transition,
          }}
        >
          {footer}
        </div>
      )}
    </div>
  );
}
