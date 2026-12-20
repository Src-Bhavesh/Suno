import { useEffect, useRef, useState } from 'react';
import { parseWatch } from '../domain/watch-profile';
import type { WatchInput } from '../shared/protocol';
import { checkText } from './Practice';

type Scenario = { label: 'queue' | 'airport' | 'event'; name: string; watch: WatchInput; lines: [string, string]; explanation: string };
export const scenarios: Record<'en' | 'hi', Scenario[]> = {
  en: [
    { label: 'queue', name: 'Queue', watch: { kind: 'context-id', cue: '47', context: 'now serving' },
      lines: ['Now serving 74', 'Now serving 47'], explanation: 'The words match both announcements. Only ticket 47 matches the ID.' },
    { label: 'airport', name: 'Airport', watch: { kind: 'phrase', cue: 'Group B now boarding' },
      lines: ['Group B now boarding', 'Group D now boarding'], explanation: 'One letter changes the boarding group. SUNO checks the complete phrase.' },
    { label: 'event', name: 'Event', watch: { kind: 'phrase', cue: 'Doors are open' },
      lines: ['Doors are opening soon', 'Doors are open'], explanation: '“Opening soon” and “open” have different meanings. SUNO looks for the exact words.' },
  ],
  hi: [
    { label: 'queue', name: 'कतार', watch: { kind: 'context-id', cue: '४७', context: 'अगला टोकन' },
      lines: ['अगला टोकन ७४', 'अगला टोकन ४७'], explanation: 'दोनों घोषणाओं के शब्द एक जैसे हैं। सिर्फ़ ४७ सही टोकन है।' },
    { label: 'airport', name: 'हवाई अड्डा', watch: { kind: 'phrase', cue: 'ग्रुप बी की बोर्डिंग शुरू' },
      lines: ['ग्रुप बी की बोर्डिंग शुरू', 'ग्रुप डी की बोर्डिंग शुरू'], explanation: 'एक अक्षर से ग्रुप बदल जाता है। SUNO पूरे वाक्यांश की जाँच करता है।' },
    { label: 'event', name: 'कार्यक्रम', watch: { kind: 'phrase', cue: 'दरवाज़े खुल गए हैं' },
      lines: ['दरवाज़े जल्द खुलेंगे', 'दरवाज़े खुल गए हैं'], explanation: '“जल्द खुलेंगे” और “खुल गए हैं” अलग बातें हैं। SUNO ठीक वही शब्द खोजता है।' },
  ],
};

export function Demo({ hindi }: { hindi: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const [index, setIndex] = useState(0);
  const [pick, setPick] = useState<number>();
  const [playing, setPlaying] = useState<number>();
  const [silent, setSilent] = useState(false);
  const cases = scenarios[hindi ? 'hi' : 'en'];
  const { watch, lines, explanation } = cases[index];
  const profile = parseWatch(watch, hindi ? 'hi-IN' : 'en-IN');
  const matches = lines.map(line => profile && checkText(profile, line));
  const cue = watch.kind === 'phrase' ? watch.cue : watch.context + ' ' + watch.cue;

  function stop() {
    if (!utterance.current) return;
    utterance.current = null;
    window.speechSynthesis.cancel();
    setPlaying(undefined);
  }
  useEffect(() => {
    function hide() { if (document.hidden) stop(); }
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); stop(); };
  }, []);

  function play(i: number) {
    stop();
    if (playing === i) return;
    const synth = window.speechSynthesis;
    const lang = hindi ? 'hi' : 'en';
    const voices = synth?.getVoices().filter(v => v.localService && v.lang.split(/[-_]/)[0] === lang);
    const voice = voices?.find(v => v.lang === lang + '-IN') ?? voices?.[0];
    if (!voice || !window.SpeechSynthesisUtterance) { setSilent(true); return; }
    const speech = new SpeechSynthesisUtterance(lines[i]);
    speech.voice = voice;
    speech.lang = voice.lang;
    speech.rate = 0.92;
    utterance.current = speech;
    function finish(error: boolean) {
      if (utterance.current !== speech) return;
      utterance.current = null;
      setPlaying(undefined);
      setSilent(error);
    }
    speech.onend = () => finish(false);
    speech.onerror = () => finish(true);
    setSilent(false);
    setPlaying(i);
    try { synth.speak(speech); } catch { finish(true); }
  }
  function choose(next: number) {
    stop();
    setPick(undefined);
    setIndex(next);
    setSilent(false);
  }
  return <>
    <button type="button" className="action demo-open" aria-haspopup="dialog" onClick={() => {
      choose(0);
      dialog.current?.showModal();
      window.speechSynthesis?.getVoices();
    }}><span aria-hidden="true">▷</span> {hindi ? 'डेमो आज़माएँ' : 'Try interactive demo'}</button>
    <dialog className="demo" ref={dialog} aria-labelledby="demo-title" onClose={stop}>
      <div className="form-head">
        <h2 id="demo-title">{hindi ? 'कौन सी घोषणा मेल खाती है?' : 'Which announcement matches?'}</h2>
        <button className="action example" type="button" aria-label={hindi ? 'बंद करें' : 'Close demo'}
          onClick={() => dialog.current?.close()}>×</button>
      </div>
      <p className="hint">{hindi ? 'ये तय उदाहरण हैं। माइक बंद है। सुनने के लिए डिवाइस की आवाज़ का इस्तेमाल होता है।' :
        'Scripted examples. The mic stays off. Play uses a voice on your device.'}</p>
      <div className="demo-options">{cases.map((item, i) =>
        <button key={i} type="button" className="action example" aria-pressed={index === i} onClick={() => choose(i)}>{item.name}</button>)}</div>
      <p className="hint">{hindi ? 'आपका संकेत' : 'Your cue'}</p>
      <p className="demo-cue">{cue}</p>
      {lines.map((line, i) => <div key={i} className="demo-line">
        <button type="button" className="action" aria-label={(playing === i ? (hindi ? 'रोकें' : 'Stop') : (hindi ? 'सुनें' : 'Play')) + ' ' + line}
          onClick={() => play(i)}>{playing === i ? '■' : '▷'}</button>
        <button type="button" className="action answer" aria-pressed={pick === i}
          onClick={() => { stop(); setPick(i); }}>{line}</button>
      </div>)}
      {silent && <p role="status" className="hint">{hindi ? 'इस डिवाइस पर आवाज़ उपलब्ध नहीं है। सही शब्द चुनें।' :
        'Local audio is unavailable. You can still select the matching text.'}</p>}
      <div aria-live="polite" aria-atomic="true">
        {pick === undefined ? <p className="hint">{hindi ? 'सही घोषणा के शब्द चुनें।' : 'Select the words that match your cue.'}</p> :
          <div className={matches[pick] ? 'preview' : 'notice'}>
            <strong>{matches[pick] ? (hindi ? 'सही जवाब!' : 'That’s a match.') : (hindi ? 'फिर कोशिश करें।' : 'Try the other announcement.')}</strong>
            <p>{explanation}</p>
          </div>}
      </div>
      {pick !== undefined && matches[pick] && <button className="primary action" type="button"
        onClick={() => index === cases.length - 1 ? dialog.current?.close() : choose(index + 1)}>
        {index === cases.length - 1 ? (hindi ? 'डेमो समाप्त करें' : 'Finish demo') : (hindi ? 'अगला उदाहरण' : 'Next example')}</button>}
    </dialog>
  </>;
}
