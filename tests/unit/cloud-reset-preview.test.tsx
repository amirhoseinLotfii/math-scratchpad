import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CloudResetPreviewDialog } from '../../src/features/session/components/cloud-reset-preview';
import type { BrowserSyncRuntime, ResetPreview } from '../../src/sync/runtime';

function previewFixture(overrides: Partial<ResetPreview> = {}): ResetPreview {
  return {
    matchingEvents: 1234,
    totalEvents: 5678,
    lastSeq: 5678,
    sharedStateKeysRequiringSelectiveMerge: 12,
    protectedBankAndIdentityStateKeys: 7,
    notionPageReferencesRequiringReconciliation: 34,
    ...overrides,
  } as ResetPreview;
}

function runtimeStub(preview: Promise<ResetPreview>): BrowserSyncRuntime {
  return { previewAllReset: () => preview } as unknown as BrowserSyncRuntime;
}

describe('CloudResetPreviewDialog', () => {
  it('shows an error and no impact section when sync runtime is unavailable', async () => {
    render(<CloudResetPreviewDialog open onOpenChange={() => {}} />);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('اتصال همگام‌سازی آماده نیست'));
    expect(screen.queryByLabelText('Cloud reset impact')).toBeNull();
  });

  it('renders the impact preview with Persian-formatted numbers', async () => {
    render(<CloudResetPreviewDialog open onOpenChange={() => {}} runtime={runtimeStub(Promise.resolve(previewFixture()))} />);

    const impact = await screen.findByRole('status', { name: 'Cloud reset impact' });
    expect(impact).toHaveTextContent('۱٬۲۳۴');
    expect(impact).toHaveTextContent('۵٬۶۷۸');
    expect(impact).toHaveTextContent('۱۲');
    expect(impact).toHaveTextContent('۷');
    expect(impact).toHaveTextContent('۳۴');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('omits the Notion line when the reference count is not reported', async () => {
    render(
      <CloudResetPreviewDialog
        open
        onOpenChange={() => {}}
        runtime={runtimeStub(Promise.resolve(previewFixture({ notionPageReferencesRequiringReconciliation: null })))}
      />,
    );

    await screen.findByRole('status', { name: 'Cloud reset impact' });
    expect(screen.queryByText(/ارجاع‌های Notion/)).toBeNull();
  });

  it('reports preview failures through the alert role', async () => {
    render(
      <CloudResetPreviewDialog
        open
        onOpenChange={() => {}}
        runtime={runtimeStub(Promise.reject(new Error('server unreachable')))}
      />,
    );

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('server unreachable'));
    expect(screen.queryByLabelText('Cloud reset impact')).toBeNull();
  });

  it('stays a preview-only surface: no destructive control exists', async () => {
    const onOpenChange = vi.fn();
    render(<CloudResetPreviewDialog open onOpenChange={onOpenChange} runtime={runtimeStub(Promise.resolve(previewFixture()))} />);

    await screen.findByRole('status', { name: 'Cloud reset impact' });

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent('بستن');

    await userEvent.click(buttons[0]!);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
