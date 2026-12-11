import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vietnameseStrings as strings } from '../../strings/vi';
import { renderWithMemoryRouter } from '../../test/queryClient';
import { useAuth } from '../auth/AuthContext';
import { findSuggestions } from './searchApi';
import { SearchBox } from './SearchBox';

vi.mock('../auth/AuthContext', () => ({
  useAuth: vi.fn(),
  useApiClient: () => null
}));
vi.mock('./searchApi', () => ({ findSuggestions: vi.fn() }));

const auth = vi.mocked(useAuth);
const suggestions = vi.mocked(findSuggestions);
const item = {
  titleId: '5f1e2d3c-4b5a-4968-8776-655443322110',
  displayTitle: 'Kết quả cũ',
  matchedName: null,
  contentType: 'MOVIE' as const,
  partLabel: null,
  releaseYear: null,
  franchiseName: null
};

function setAccount(id: string) {
  auth.mockReturnValue({ user: { id } } as ReturnType<typeof useAuth>);
}

describe('SearchBox request lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    suggestions.mockReset();
    setAccount('first');
  });

  afterEach(() => vi.useRealTimers());

  it.each(['query', 'account'] as const)('aborts and discards a late result after the %s changes', async (change) => {
    let resolveOld: (items: typeof item[]) => void = () => undefined;
    suggestions.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOld = resolve;
    }));
    suggestions.mockResolvedValueOnce([{ ...item, displayTitle: 'Kết quả hiện tại' }]);
    const app = () => <MemoryRouter><SearchBox /></MemoryRouter>;
    const { rerender } = render(app());
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'cũ' } });
    expect(screen.getByRole('status')).toHaveTextContent(strings.search.loadingSuggestions);
    await tick(299);
    expect(suggestions).not.toHaveBeenCalled();
    await tick(1);
    const oldSignal = suggestions.mock.calls[0][2];

    if (change === 'account') {
      setAccount('second');
      rerender(app());
    }
    fireEvent.change(screen.getByRole('combobox'), { target: { value: change === 'query' ? 'mới' : 'cũ' } });
    expect(oldSignal.aborted).toBe(true);
    await tick(300);
    expect(screen.getByRole('option')).toHaveTextContent('Kết quả hiện tại');
    await act(async () => resolveOld([item]));
    expect(screen.queryByText(item.displayTitle)).not.toBeInTheDocument();
    expect(screen.getByRole('option')).toHaveTextContent('Kết quả hiện tại');
  });

  it('announces empty and error responses and closes on Escape', async () => {
    suggestions.mockResolvedValueOnce([]);
    suggestions.mockRejectedValueOnce(new Error('fixture failure'));
    renderWithMemoryRouter(<SearchBox />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'trống' } });
    await tick(300);
    expect(screen.getByRole('status')).toHaveTextContent(strings.search.noSuggestions);
    fireEvent.change(input, { target: { value: 'lỗi' } });
    await tick(300);
    expect(screen.getByRole('status')).toHaveTextContent(strings.search.suggestionError);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});

async function tick(milliseconds: number) {
  await act(async () => vi.advanceTimersByTimeAsync(milliseconds));
}
