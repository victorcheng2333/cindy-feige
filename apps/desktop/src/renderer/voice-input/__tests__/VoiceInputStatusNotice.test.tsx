// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoiceInputStatusNotice } from '../VoiceInputStatusNotice';

describe('VoiceInputStatusNotice', () => {
  afterEach(() => {
    cleanup();
  });

  it('hides the notice through its close button when the caller allows dismissal', () => {
    const onDismiss = vi.fn();
    const onAction = vi.fn();
    render(
      <VoiceInputStatusNotice
        message="No text recognized"
        actionLabel="Retry"
        onAction={onAction}
        onDismiss={onDismiss}
        dismissLabel="Close"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
  });

  it('renders no close button when dismissal is not offered', () => {
    render(<VoiceInputStatusNotice message="No text recognized" />);

    expect(screen.queryByRole('button')).toBeNull();
  });
});
