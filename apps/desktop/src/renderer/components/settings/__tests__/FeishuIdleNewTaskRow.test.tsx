// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FeishuIdleNewTaskRow } from '../FeishuIdleNewTaskRow';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));

const api = { getFeishuIdleNewTask: vi.fn(), setFeishuIdleNewTask: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  api.getFeishuIdleNewTask.mockResolvedValue({ enabled: true });
  (window as unknown as { electronAPI: unknown }).electronAPI = { hookControl: api };
});
afterEach(cleanup);

it('shows the saved value and turns it off', async () => {
  api.setFeishuIdleNewTask.mockResolvedValue({ enabled: false });
  render(<FeishuIdleNewTaskRow />);
  const toggle = await screen.findByRole('switch');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  expect(api.setFeishuIdleNewTask).toHaveBeenCalledWith(false);
});

it('keeps the saved value and says so when the change fails', async () => {
  api.setFeishuIdleNewTask.mockRejectedValue(new Error('offline'));
  render(<FeishuIdleNewTaskRow />);
  const toggle = await screen.findByRole('switch');
  fireEvent.click(toggle);
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

it('stays hidden when the setting cannot be read', async () => {
  (window as unknown as { electronAPI: unknown }).electronAPI = { hookControl: {} };
  const { container } = render(<FeishuIdleNewTaskRow />);
  await Promise.resolve();
  expect(container.childElementCount).toBe(0);
});
