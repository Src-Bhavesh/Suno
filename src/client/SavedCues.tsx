import { useEffect, useState } from 'react';
import { parseWatch } from '../domain/watch-profile';
import type { WatchInput } from '../shared/protocol';

const KEY = 'suno.saved-cues.v1';
const LIMIT = 8;

function readCues(): WatchInput[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(data)) return [];
    return data.slice(0, LIMIT).filter(item => parseWatch(item, 'multi') !== null);
  } catch {
    return [];
  }
}

function caption(input: WatchInput) {
  return input.kind === 'phrase' ? input.cue : input.context + ' · ' + input.cue;
}

export function SavedCues({ input, hindi, select }: {
  input: WatchInput | null; hindi: boolean; select: (value: WatchInput) => void;
}) {
  const [items, setItems] = useState(readCues);
  const [failed, setFailed] = useState(false);
  const exists = input && items.some(item => caption(item) === caption(input) && item.kind === input.kind);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (!event.key || event.key === KEY) setItems(readCues());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function update(next: WatchInput[]) {
    try {
      if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
      else localStorage.removeItem(KEY);
      setItems(next);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <details className="saved">
    <summary>{hindi ? 'सहेजे गए संकेत' : 'Saved cues'} ({items.length})</summary>
    <p className="hint">{hindi ? 'इस ब्राउज़र पर सहेजे गए शब्द दूसरे उपयोगकर्ता भी देख सकते हैं। ऑडियो और प्रीव्यू कोड नहीं सहेजे जाते।' :
      'Anyone using this browser can see saved cues. Only cue text is saved here. Audio and access codes stay out of this list.'}</p>
    <button type="button" className="action example" disabled={!input || !!exists || items.length >= LIMIT}
      onClick={() => { if (input) update([input, ...items]); }}>
      {exists ? (hindi ? 'सहेजा गया' : 'Already saved') : (hindi ? 'यह संकेत सहेजें' : 'Save current cue')}
    </button>
    {items.length >= LIMIT && <p className="hint">{hindi ? 'नया संकेत सहेजने के लिए एक हटाएँ।' : 'Remove a cue to make room for another.'}</p>}
    {failed && <p role="alert" className="hint invalid">{hindi ? 'ब्राउज़र में सहेजना संभव नहीं है।' : 'Browser storage unavailable. Changes were not saved.'}</p>}
    {items.map((item, i) => <div className="saved-row" key={JSON.stringify(item)}>
      <button className="action" type="button" onClick={() => select(item)}><bdi>{caption(item)}</bdi></button>
      <button className="action" type="button" aria-label={(hindi ? 'हटाएँ ' : 'Remove ') + caption(item)}
        onClick={() => update(items.filter((_, index) => index !== i))}>×</button>
    </div>)}
  </details>;
}
