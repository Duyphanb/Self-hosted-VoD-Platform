const paths = {
  autoNext: 'M4 5l10 7-10 7zM18 5v14',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5V19M16 5V19',
  replay: 'M4 11A8 8 0 1 1 6 17M4 5V11H10',
  back: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5',
  forward: 'M21 12a9 9 0 1 1-3-6.7M21 4v5h-5',
  mute: 'M3 9H7L12 5V19L7 15H3ZM16 9L22 15M16 15L22 9',
  sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  pip: 'M5 5H19Q21 5 21 7V17Q21 19 19 19H5Q3 19 3 17V7Q3 5 5 5ZM12 12H18V16H12Z',
  theater: 'M4 7H20Q22 7 22 9V15Q22 17 20 17H4Q2 17 2 15V9Q2 7 4 7Z',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  exit: 'M9 3V9H3M15 3V9H21M15 21V15H21M9 21V15H3'
};

export function PlayerIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d={paths[name]} fill={name === 'play' ? 'currentColor' : 'none'}
        strokeWidth={name === 'pause' ? 3 : name === 'play' ? 0 : 2} />
      {(name === 'back' || name === 'forward') && (
        <text x="12" y="16" fontSize="9" textAnchor="middle" fill="currentColor" stroke="none">10</text>
      )}
    </svg>
  );
}
