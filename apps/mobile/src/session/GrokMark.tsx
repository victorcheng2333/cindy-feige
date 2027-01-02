import { GROK_MARK_PATH, GROK_MARK_VIEW_BOX } from '@cindy/maker-shared/branding';
import Svg, { Path } from 'react-native-svg';

export function GrokMark({ size, color, testID }: { size: number; color: string; testID?: string }) {
  return (
    <Svg width={size} height={size} viewBox={GROK_MARK_VIEW_BOX} testID={testID}>
      <Path d={GROK_MARK_PATH} fill={color} />
    </Svg>
  );
}
