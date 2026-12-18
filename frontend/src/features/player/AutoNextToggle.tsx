import { useContext } from 'react';
import { controls } from '../../strings/playerControls';
import { FrameContext } from './frameContext';
import { PlayerIcon } from './PlayerIcon';

export function AutoNextToggle() {
  const { autoNext, toggleAutoNext } = useContext(FrameContext)!;
  return (
    <button type="button" className="vod-auto" title={controls.autoNext} aria-label={controls.autoNext} aria-pressed={autoNext}
      onClick={toggleAutoNext}>
      <PlayerIcon name="autoNext" />
    </button>
  );
}
