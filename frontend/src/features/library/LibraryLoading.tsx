import { LoadingState } from '../../components/StateViews';
import { vietnameseStrings as strings } from '../../strings/vi';

const layouts = {
  rows: 'grid grid-cols-1 gap-2',
  resume: 'library-resume',
  lists: 'library-lists',
  stats: 'grid grid-cols-2 gap-2 sm:grid-cols-3 min-[900px]:grid-cols-6'
};

export function LibraryLoading({ layout }: { layout: keyof typeof layouts }) {
  return <LoadingState label={strings.library.loading}>
    <div className={layouts[layout]}>
      {Array.from({ length: layout === 'resume' ? 4 : 6 }, (_, i) =>
        <div key={i} className={'rounded-lg bg-surface ' + (layout === 'resume' ? 'aspect-video' : 'h-24')} />)}
    </div>
  </LoadingState>;
}
