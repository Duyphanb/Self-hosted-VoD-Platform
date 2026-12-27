export function qualityLabel(width: number, height: number) {
  if (!width || !height) return '';
  const p = Math.max(Math.min(width, height), Math.max(width, height) * 9 / 16);
  const level = [2160, 1440, 1080, 720, 480, 360].find(s => Math.abs(s - p) <= s * 0.02);
  return `${level ?? Math.floor(p)}p`;
}

export function playerKey(event: KeyboardEvent) {
  // Controls created in a Document PiP window keep their original realm when moved back.
  const target = event.target as HTMLElement | null;
  if (target?.nodeType !== Node.ELEMENT_NODE || event.defaultPrevented || event.isComposing || event.key === 'Process'
    || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if (target.isContentEditable || target.closest(
    'input:not(.vod-bar input),textarea,select,[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton]'
  )) return;
  if (target.ownerDocument.querySelector('[aria-modal=true]') || target.closest(
    '[role=dialog],[role=alertdialog],[role=menu],[role=menubar],[role=listbox],[aria-haspopup][aria-expanded=true]'
  )) return;
  const key = event.key.toLowerCase();
  if (target.closest('button') && [' ', 'enter'].includes(key)) return;
  if (target.closest('[aria-haspopup]') && ['arrowup', 'arrowdown'].includes(key)) return;
  if (target.closest('[role=slider],input[type=range]') && /^(arrow|home|end|page)/.test(key)) return;
  if (event.repeat && !['j', 'l', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) return;
  return key;
}
