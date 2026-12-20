import { useState } from 'react';
import { createWatchMatcher } from '../domain/watch';
import { wordsOf } from '../domain/watch-profile';
import type { WatchProfile } from '../shared/protocol';

// Isolated from session state. Synthetic timings exercise the same word rules
// but can never create a live alert or stand in for microphone evidence.
export function checkText(profile: WatchProfile, text: string) {
  const tokens = wordsOf(text).map(({ start, end }, i) => ({
    text: text.slice(start, end), startMs: i * 300, endMs: i * 300 + 250, confidence: 1,
  }));
  return createWatchMatcher(profile, 'practice').accept({
    epoch: 'practice', id: 'sample', text, tokens, startMs: 0, endMs: tokens.at(-1)?.endMs ?? 0,
  }).status === 'candidate';
}

export function Practice({ profile, hindi }: { profile: WatchProfile | null; hindi: boolean }) {
  const sample = profile ? profile.kind === 'phrase' ? profile.cue : profile.context + ' ' + profile.cue : '';
  const [text, setText] = useState(sample);
  const [match, setMatch] = useState<boolean>();
  return <section className="practice">
    <label htmlFor="sample">{hindi ? 'घोषणा का उदाहरण' : 'Sample announcement'}</label>
    <input id="sample" value={text} maxLength={600} placeholder={hindi ? 'घोषणा लिखें' : 'Type an announcement'}
      onChange={event => { setText(event.target.value); setMatch(undefined); }} />
    <p className="hint">{hindi ? 'सिर्फ़ टेक्स्ट की जाँच। माइक बंद है और टेक्स्ट इसी टैब में रहता है।' :
      'Edit the sample to try different words. This check stays in your tab and uses no microphone.'}</p>
    <button className="primary action" type="submit" disabled={!profile || !text.trim()}
      onClick={event => { event.preventDefault(); if (profile) setMatch(checkText(profile, text.trim())); }}>
      {hindi ? 'संकेत जाँचें' : 'Test cue'} <span aria-hidden="true">→</span>
    </button>
    <div role="status">{match !== undefined && <p className={match ? 'preview' : 'notice'}>
      {match ? (hindi ? 'शब्द मेल खाते हैं।' : 'Cue matched in the sample.') :
      (hindi ? 'शब्द मेल नहीं खाते। शब्दों का क्रम जाँचें।' : 'No exact match. Check the wording, order and any other IDs.')}
    </p>}</div>
  </section>;
}

export function Wave() {
  return <svg className="wave" viewBox="0 0 500 190" aria-hidden="true">
    <defs><linearGradient id="spectrum">
      {['#687afa','#8a92ff','#c399ff','#ff9099','#ffbc75'].map((color,i) =>
        <stop key={color} offset={i/4} stopColor={color}/>)}
    </linearGradient></defs>
    {Array.from({length: 42}, (_, i) => {
      const t = i / 41;
      const points = Array.from({length: 251}, (_, j) => {
        const x = j / 250;
        const y = Math.sin(x * Math.PI) * (72 * Math.sin(13 * x + t * 3.5) +
          18 * Math.sin(22 * x - t * 2)) + (t - 0.5) * 14;
        return j * 2 + ',' + (95 + y).toFixed(1);
      });
      return <polyline key={i} points={points.join(' ')} stroke="url(#spectrum)" opacity={0.42 + t * .45} fill="none"/>;
    })}
  </svg>;
}
