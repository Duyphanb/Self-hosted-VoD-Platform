import { vietnameseStrings as strings } from '../strings/vi';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { NotFoundPage } from './NotFoundPage';

describe('NotFoundPage', () => {
  it('describes an unknown address and links home by default', () => {
    renderPage(<NotFoundPage />);

    expect(screen.getByRole('heading', { level: 1, name: strings.layout.notFound })).toBeInTheDocument();
    expect(screen.getByText(strings.layout.addressNotFound)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: strings.common.backHome })).toHaveAttribute('href', '/');
  });

  it('takes its own title, description and link', () => {
    renderPage(
      <NotFoundPage
        description="It may have been removed."
        link={{ to: '/titles', label: strings.catalog.backToTitles }}
        title={strings.catalog.titleMissing}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.getByText('It may have been removed.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: strings.catalog.backToTitles })).toHaveAttribute('href', '/titles');
    expect(screen.queryByText(strings.layout.notFound)).not.toBeInTheDocument();
  });
});

function renderPage(page: ReactElement) {
  return render(
    <MemoryRouter>{page}</MemoryRouter>
  );
}
