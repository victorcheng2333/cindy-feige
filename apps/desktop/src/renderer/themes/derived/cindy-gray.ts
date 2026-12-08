import type { Theme } from '../types';
import { cindyDark } from '../builtin/cindy-dark';
import { cindyLight } from '../builtin/cindy-light';

export const cindyGrayLight: Theme = {
  ...cindyLight,
  id: 'cindy-gray-light',
  name: 'Cindy Gray Light',
  skin: cindyLight.id,
  colors: { ...cindyLight.colors, 'sidebar-item-active': '0 0% 85%' },
};

export const cindyGrayDark: Theme = {
  ...cindyDark,
  id: 'cindy-gray-dark',
  name: 'Cindy Gray Dark',
  skin: cindyDark.id,
  colors: { ...cindyDark.colors, 'sidebar-item-active': '60 2% 17%' },
};
