import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { order as t } from '../strings/order';
import { vietnameseStrings as strings } from '../strings/vi';
import { OrderControls } from './OrderControls';

const label = 'Phần B';

describe('Admin order controls', () => {
  it('names both destinations, shows the save policy and moves focus to the available direction', () => {
    const onMove = vi.fn();
    const props = { label, count: 3, save: 'manual', onMove } as const;
    const view = render(<OrderControls {...props} index={1} />);
    const up = screen.getByRole('button', { name: t.action(strings.admin.up, label, 2) });
    const down = screen.getByRole('button', { name: t.action(strings.admin.down, label, 2) });
    expect(screen.getByText(t.position(2, 3))).toBeVisible();
    expect(screen.getByText(t.manual)).toBeVisible();
    expect(up).toHaveAccessibleDescription(`${t.target(1, 3)} ${t.manual}`);
    expect(down).toHaveAccessibleDescription(`${t.target(3, 3)} ${t.manual}`);
    down.focus();
    fireEvent.click(down);
    expect(onMove.mock.calls).toEqual([[1]]);
    view.rerender(<OrderControls {...props} index={2} />);
    expect(up).toHaveFocus();
    expect(down).toBeDisabled();
    expect(down).toHaveAccessibleDescription(`${t.last} ${t.manual}`);
    fireEvent.click(down);
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it('waits for an immediate write, including when a conflict keeps the same position', () => {
    const onMove = vi.fn();
    const props = { label, count: 2, index: 1, save: 'immediate', onMove } as const;
    const view = render(<OrderControls {...props} />);
    const up = screen.getByRole('button', { name: t.action(strings.admin.up, label, 2) });
    expect(screen.getByText(t.immediate)).toBeVisible();
    up.focus();
    fireEvent.click(up);
    view.rerender(<OrderControls {...props} disabled />);
    up.blur();
    expect(up).toBeDisabled();
    fireEvent.click(up);
    expect(onMove.mock.calls).toEqual([[-1]]);
    view.rerender(<OrderControls {...props} />);
    expect(up).toHaveFocus();
  });

  it('does not pull focus back after the admin moves on during a write', () => {
    const props = { label, count: 2, save: 'immediate', onMove: vi.fn() } as const;
    const rows = (index: number, disabled = false) => <>
      <OrderControls {...props} index={index} disabled={disabled} />
      <input />
    </>;
    const view = render(rows(1));
    fireEvent.click(screen.getByRole('button', { name: t.action(strings.admin.up, label, 2) }));
    view.rerender(rows(1, true));
    const next = screen.getByRole('textbox');
    next.focus();
    view.rerender(rows(0));
    expect(next).toHaveFocus();
  });

  it('keeps editorial boundary actions focusable without moving the only item', () => {
    const onMove = vi.fn();
    render(<OrderControls label={label} count={1} index={0} save="manual" retainDirection onMove={onMove} />);
    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      button.focus();
      fireEvent.click(button);
      expect(button).toHaveFocus();
    }
    expect(onMove).not.toHaveBeenCalled();
  });
});
