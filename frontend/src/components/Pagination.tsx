import { vietnameseStrings as strings } from '../strings/vi';
import { paginationItems } from '../lib/pagination';

interface PaginationProps {
  /** Current 1-based page. */
  page: number;
  totalPages: number;
  numberedOnMobile?: boolean;
  onPageChange(page: number): void;
}

const stepButtonClass = 'rounded-md border border-slate-700 px-3 py-2 text-sm font-medium text-slate-200 '
  + 'transition hover:border-slate-500 hover:text-white '
  + 'disabled:cursor-not-allowed disabled:border-slate-800 disabled:text-slate-400 disabled:hover:border-slate-800';
const pageButtonClass = 'min-w-10 rounded-md border px-3 py-2 text-sm font-medium transition';
const currentPageClass = 'border-sky-500 bg-sky-500 text-slate-950';
const otherPageClass = 'border-slate-700 text-slate-200 hover:border-slate-500 hover:text-white';

/**
 * Previous, numbered pages with ellipses, Next and "Page X of Y"; renders nothing for a single page.
 * The Viewer keeps page numbers on small screens. Other tables retain the compact controls.
 */
export function Pagination({ page, totalPages, onPageChange, numberedOnMobile = false }: PaginationProps) {
  if (totalPages <= 1) {
    return null;
  }

  // On small Viewer screens both step buttons follow the numbered row in Tab order.
  const previous = (visibility: string) => (
    <button
      className={stepButtonClass + ' ' + visibility}
      disabled={page <= 1}
      onClick={() => onPageChange(page - 1)}
      type="button"
    >
      {strings.common.previous}
    </button>
  );
  return (
    <nav aria-label={strings.common.pagination} className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-3
      ${numberedOnMobile ? 'viewer-pagination' : ''}`}>
      {previous(numberedOnMobile ? 'max-sm:hidden' : '')}
      <ul className={`flex-wrap items-center justify-center gap-2 ${numberedOnMobile
        ? 'flex max-sm:basis-full' : 'hidden sm:flex'}`}>
        {paginationItems(page, totalPages).map((item) => (typeof item === 'number' ? (
          <li key={item}>
            <button
              aria-current={item === page ? 'page' : undefined}
              aria-label={strings.common.page(item)}
              className={`${pageButtonClass} ${item === page ? currentPageClass : otherPageClass}`}
              onClick={() => {
                if (item !== page) {
                  onPageChange(item);
                }
              }}
              type="button"
            >
              {strings.common.formatNumber(item)}
            </button>
          </li>
        ) : (
          <li aria-hidden="true" className="px-1 text-slate-400" key={item}>…</li>
        )))}
      </ul>
      {numberedOnMobile && previous('sm:hidden')}
      {/* Between the step buttons on narrow screens; on its own line below them from sm. */}
      <p className="flex-1 text-center text-sm text-slate-400 sm:order-last sm:basis-full">
        {strings.common.pageOf(page, totalPages)}
      </p>
      <button
        className={stepButtonClass}
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        type="button"
      >
        {strings.common.next}
      </button>
    </nav>
  );
}
