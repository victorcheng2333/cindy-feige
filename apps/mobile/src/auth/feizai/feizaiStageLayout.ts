import {
  LOGIN_CONSENT_ROW,
  LOGIN_GROUP,
  type LoginSurfaceLayout,
} from '@/auth/loginSkinLayout';

export const FEIZAI_EARS_TOP = 0.112;
export const FEIZAI_BODY = { left: 0.11, width: 0.77 } as const;
const BODY_CENTER = FEIZAI_BODY.left + FEIZAI_BODY.width / 2;
const WORDMARK_RATIO = 290 / 846;
const FLOW_HEIGHT = LOGIN_CONSENT_ROW.y + LOGIN_CONSENT_ROW.height;

export interface FeizaiBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FeizaiInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface FeizaiScene {
  dog: FeizaiBox;
  wordmark: FeizaiBox | null;
}

export interface FeizaiStageLayout {
  sceneShift: number;
  splash: FeizaiScene & { status: FeizaiBox & { centered: boolean } };
  login: FeizaiScene;
  card: FeizaiBox & { sheet: boolean; cornerRadius: number };
}

function dogBox(centerX: number, bottom: number, size: number): FeizaiBox {
  return { x: centerX - size * BODY_CENTER, y: bottom - size, width: size, height: size };
}

function wordmarkBox(centerX: number, y: number, width: number): FeizaiBox {
  return { x: centerX - width / 2, y, width, height: width * WORDMARK_RATIO };
}

export function resolveFeizaiStage(
  surface: LoginSurfaceLayout,
  insets: FeizaiInsets,
  keyboardShift = 0,
): FeizaiStageLayout {
  const { viewportWidth: width, viewportHeight: height } = surface;
  const groupScale = surface.scale * surface.loginGroupScale;
  const group = {
    x: surface.offsetX + surface.loginX * surface.scale,
    y: surface.offsetY + surface.loginY * surface.scale,
    width: LOGIN_GROUP.width * groupScale,
    height: FLOW_HEIGHT * groupScale,
  };
  const top = insets.top + 8;

  if (surface.mode === 'pad-landscape' || surface.mode === 'compact-wide') {
    const pad = 16;
    const cardTop = Math.max(8, group.y - pad);
    const card = {
      x: group.x - pad,
      y: cardTop,
      width: group.width + pad * 2,
      height: Math.min(height - 8, group.y + group.height + pad) - cardTop,
      sheet: false,
      cornerRadius: 20,
    };
    const region = card.x - insets.left;
    const loginSize = Math.min(height * 0.76, (region * 0.94) / FEIZAI_BODY.width);
    const loginCenter = insets.left + region / 2;
    const loginDog = dogBox(loginCenter, height, loginSize);
    const loginEars = loginDog.y + loginSize * FEIZAI_EARS_TOP;
    const loginWordWidth = Math.min(
      loginSize * 0.56,
      region * 0.8,
      Math.max(0, loginEars - top - 8) / WORDMARK_RATIO,
    );
    const splashSize = Math.min(height * 0.76, width * 0.6);
    const splashDog = dogBox(width / 2, height, splashSize);
    const splashEars = splashDog.y + splashSize * FEIZAI_EARS_TOP;
    const splashWordBottom = splashEars + splashSize * 0.07;
    const splashWordWidth = Math.min(
      splashSize * 1.3,
      width * 0.7,
      Math.max(0, splashWordBottom - top) / WORDMARK_RATIO,
    );
    return {
      sceneShift: 0,
      card,
      login: {
        dog: loginDog,
        wordmark:
          loginWordWidth > 60
            ? wordmarkBox(
                loginCenter,
                loginEars - 8 - loginWordWidth * WORDMARK_RATIO,
                loginWordWidth,
              )
            : null,
      },
      splash: {
        dog: splashDog,
        wordmark: wordmarkBox(
          width / 2,
          splashWordBottom - splashWordWidth * WORDMARK_RATIO,
          splashWordWidth,
        ),
        status: {
          x: insets.left + 24,
          y: height - insets.bottom - 44,
          width: Math.max(
            80,
            splashDog.x + splashSize * FEIZAI_BODY.left - insets.left - 32,
          ),
          height: 40,
          centered: false,
        },
      },
    };
  }

  const sheet = surface.mode === 'phone';
  const cardTop = group.y - (sheet ? 16 : 24);
  const card = sheet
    ? { x: 0, y: cardTop, width, height: height - cardTop, sheet, cornerRadius: 28 }
    : {
        x: group.x - 24,
        y: cardTop,
        width: group.width + 48,
        height: group.height + 48,
        sheet,
        cornerRadius: 28,
      };
  const loginWord = wordmarkBox(width / 2, top, Math.min(width * 0.46, 320));
  const roomBelowWord = cardTop - (loginWord.y + loginWord.height + 12);
  const showLoginWord =
    keyboardShift === 0 && roomBelowWord / (1 - FEIZAI_EARS_TOP) >= 130;
  const loginRoom = showLoginWord ? roomBelowWord : Math.max(1, cardTop - keyboardShift - top);
  const loginSize = Math.min(
    loginRoom / (1 - FEIZAI_EARS_TOP),
    (width * 0.94) / FEIZAI_BODY.width,
    560,
  );
  const splashSize = Math.min(height * 0.56, (width * 0.94) / FEIZAI_BODY.width);
  const splashDog = dogBox(width / 2, height, splashSize);
  const splashEars = splashDog.y + splashSize * FEIZAI_EARS_TOP;
  const statusHeight = 44;
  const splashRoom = splashEars - top - statusHeight - 28;
  const splashWordWidth = Math.min(
    width * 0.8,
    620,
    Math.max(0, splashRoom) / WORDMARK_RATIO,
  );
  const splashWordHeight = splashWordWidth * WORDMARK_RATIO;
  const splashWordY = top + Math.max(0, splashRoom - splashWordHeight) * 0.55;
  return {
    sceneShift: keyboardShift,
    card,
    login: {
      dog: dogBox(width / 2, cardTop, loginSize),
      wordmark: showLoginWord ? loginWord : null,
    },
    splash: {
      dog: splashDog,
      wordmark: wordmarkBox(width / 2, splashWordY, splashWordWidth),
      status: {
        x: 24,
        y: splashWordY + splashWordHeight + 16,
        width: width - 48,
        height: statusHeight,
        centered: true,
      },
    },
  };
}
