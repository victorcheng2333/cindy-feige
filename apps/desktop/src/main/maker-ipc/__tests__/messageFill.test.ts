import { describe, expect, it } from 'vitest';
import { fillMessage } from '../messageFill.js';

describe('fillMessage', () => {
  it('spaces a Latin name set between Chinese characters', () => {
    expect(fillMessage('允许{{companion}}运行这条命令？', { companion: 'Cindy' })).toBe('允许 Cindy 运行这条命令？');
  });

  it('leaves a Chinese name and Chinese punctuation edges as they are', () => {
    expect(fillMessage('允许{{companion}}运行？', { companion: '小助手' })).toBe('允许小助手运行？');
    expect(fillMessage('使用「{{tool}}」？', { tool: 'Bash' })).toBe('使用「Bash」？');
  });

  it('fills every occurrence and keeps unknown placeholders', () => {
    expect(fillMessage('{{a}} and {{a}} with {{b}}', { a: 'x' })).toBe('x and x with {{b}}');
  });

  it('does not add spaces in non-Chinese text', () => {
    expect(fillMessage('Allow {{companion}} to run this command?', { companion: 'Cindy' })).toBe('Allow Cindy to run this command?');
    expect(fillMessage('{{companion}}にこのコマンドの実行を許可しますか？', { companion: 'Cindy' })).toBe('Cindyにこのコマンドの実行を許可しますか？');
  });

  it('fills only the names it was given, not inherited ones', () => {
    expect(fillMessage('{{constructor}} {{a}}', { a: 'x' })).toBe('{{constructor}} x');
  });

  it('does not treat a value containing a placeholder as a template', () => {
    expect(fillMessage('{{a}}{{b}}', { a: '{{b}}', b: 'y' })).toBe('{{b}}y');
  });
});
