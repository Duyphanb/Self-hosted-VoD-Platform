import { useContext } from 'react';
import { controls } from '../../strings/playerControls';
import { FrameContext } from './frameContext';
import { PlayerIcon } from './PlayerIcon';

export function AutoNextToggle({ future = false }: { future?: boolean }) {
  const { autoNext, toggleAutoNext } = useContext(FrameContext)!;
  const label = future ? controls.future : controls.autoNext;
  return (
    <button type="button" className="vod-auto" title={label} aria-label={label} aria-pressed={autoNext}
      onClick={toggleAutoNext}>
      <PlayerIcon name="autoNext" />
      {future ? label : controls.autoShort}
      <span aria-hidden="true" className="text-xs">{autoNext ? controls.autoOn : controls.autoOff}</span>
    </button>
  );
}
