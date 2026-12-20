import { SavedCues } from './SavedCues';
import { Demo, scenarios } from './Demo';
import { Practice, Wave } from './Practice';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { canonicalId, parseWatch } from '../domain/watch-profile';
import { serializeWatchStart, type Mode, type WatchInput } from '../shared/protocol';
import { createSession, type InterfaceLanguage, type SessionView } from './session';

const en = {
  brand: 'SUNO', fieldGuide: 'PERSONAL CUE LISTENER', ready: 'PERSONAL CUE LISTENER', switchLang: 'हिन्दी',
  intro: 'What are you listening for?', sub: 'Choose a phrase or number to catch in a busy place. When SUNO hears it, replay the original announcement.',
  micOff: 'Mic off', oneCue: 'One cue at a time', sessionLimit: '10-minute session', originals: 'Original audio',
  kind: 'Watch type', phrase: 'Phrase', contextual: 'ID + context', id: 'ID', context: 'Context words',
  phraseHint: 'Enter the exact words you expect to hear (2–8 words).',
  phraseInvalid: 'Use 2–8 exact words, not just a number or a question.',
  idHint: 'Use a 2–12 character code that includes a digit.',
  idInvalid: 'Enter a supported ID with at least one digit. For a named cue, use Phrase.',
  contextHint: 'Add 2–8 distinct words spoken with the ID. Leave out numbers and other codes.',
  contextInvalid: 'Use 2–8 distinct context words without digits, number words, or another code.',
  wireInvalid: 'This cue is too long to send. Shorten it without changing the words you need to hear.',
  examples: 'Try an example', queue: 'Queue', airport: 'Airport', event: 'Event',
  preview: 'SUNO will listen for', withContext: 'with', mode: 'Announcement language',
  hi: 'Hindi', english: 'Indian English', multi: 'Hindi + Indian English',
  code: 'Private preview code', codeHint: 'Use the code from your preview operator.',
  privacy: 'Your microphone and privacy',
  disclosure: 'SUNO streams microphone audio to Amazon Transcribe during connection and listening. Stopping clears this tab’s clips and transcripts. Amazon’s data policies apply separately.',
  ai: 'AI importance alerts', aiTitle: 'Important announcements', aiReport: 'AI flagged this message',
  aiHint: 'Send final speech transcripts to Amazon Bedrock to flag calls, changes, deadlines and requests. No exact cue needed. AI can miss or misjudge a message.',
  background: 'Keep listening in the background', spoken: 'Read alerts aloud',
  backgroundHint: 'After Listening appears, you can switch tabs for the rest of the 10-minute session. Audio still streams. Closing the page, sleep or a screen lock can stop listening.',
  voiceHint: 'People nearby may hear the words or original clip. Mic input is silenced briefly during alerts to prevent feedback.',
  voiceFailed: 'Audio alert unavailable. Check your sound settings or replay the clip.', silence: 'Silence alert',
  foreground: 'Keep this tab visible to continue listening.',
  consent: 'Use only audio you have permission to process. Not for private conversations or safety alerts.',
  start: 'Start listening', resume: 'Resume listening', stop: 'Stop listening',
  connecting: 'Connecting', listening: 'Listening', paused: 'Mic off · replay paused', pausing: 'Pausing for replay',
  left: 'time left', meter: 'Microphone level', quiet: 'Quiet', signal: 'Sound detected',
  wait: 'No match yet', noSignal: 'This does not mean there was no announcement.', watching: 'LISTENING FOR',
  feed: 'Cue history', report: 'Heard your cue', review: 'Check the original',
  timeOnly: 'A timestamped mention, not current status.', caution: 'Some of the matching words were unclear.',
  replay: 'Replay original', stopAudio: 'Stop replay', changed: 'Cue notices',
  source: 'Repeated confirmed mentions are quiet for 30 seconds.',
  interrupted: 'Not listening. Announcements may have been missed.',
  newAlert: 'Heard your cue. Open the alert cards for details.',
};
const hi: typeof en = {
  brand: 'SUNO', fieldGuide: 'आपका संकेत सुनने के लिए', ready: 'निजी प्रीव्यू · इस टैब में', switchLang: 'English',
  intro: 'आप क्या सुनना चाहते हैं?', sub: 'भीड़ में सिर्फ़ अपने काम के शब्द सुनें। जाँच के लिए मूल ऑडियो फिर चलाएँ।',
  micOff: 'माइक बंद है', oneCue: 'एक बार में एक संकेत', sessionLimit: '10 मिनट का सत्र', originals: 'मूल ऑडियो',
  kind: 'संकेत का प्रकार', phrase: 'शब्दों का क्रम', contextual: 'आईडी + संदर्भ', id: 'आईडी', context: 'संदर्भ के शब्द',
  phraseHint: 'ठीक वही 2–8 शब्द लिखें जो आप सुनना चाहते हैं।',
  phraseInvalid: 'ठीक 2–8 शब्द लिखें, सिर्फ़ संख्या या सवाल नहीं।',
  idHint: '2–12 अक्षरों का कोड लिखें जिसमें कम से कम एक अंक हो।',
  idInvalid: 'कम से कम एक अंक वाली आईडी लिखें। सिर्फ़ नाम के लिए शब्दों वाला विकल्प चुनें।',
  contextHint: 'आईडी के साथ बोले जाने वाले 2–8 अलग शब्द लिखें। अंक या दूसरे कोड न लिखें।',
  contextInvalid: 'बिना अंकों, संख्या बताने वाले शब्दों या दूसरे कोड के 2–8 अलग शब्द लिखें।',
  wireInvalid: 'संकेत भेजने के लिए बहुत लंबा है। ज़रूरी शब्द रखकर इसे छोटा करें।',
  examples: 'उदाहरण आज़माएँ', queue: 'कतार', airport: 'हवाई अड्डा', event: 'कार्यक्रम',
  preview: 'SUNO यह सुनेगा', withContext: 'के साथ', mode: 'घोषणा की भाषा',
  hi: 'हिन्दी', english: 'भारतीय अंग्रेज़ी', multi: 'हिन्दी और भारतीय अंग्रेज़ी',
  code: 'निजी प्रीव्यू कोड', codeHint: 'प्रीव्यू चलाने वाले व्यक्ति से मिला कोड लिखें।',
  privacy: 'माइक्रोफ़ोन और निजता',
  disclosure: 'कनेक्ट होते समय और सुनते समय SUNO माइक का ऑडियो Amazon Transcribe को भेजता है। रुकने पर इस टैब से ऑडियो और टेक्स्ट हट जाते हैं। Amazon की नीतियाँ अलग से लागू होती हैं।',
  ai: 'एआई से ज़रूरी सूचनाएँ', aiTitle: 'ज़रूरी घोषणाएँ', aiReport: 'एआई ने ज़रूरी माना',
  aiHint: 'कॉल, बदलाव, समय सीमा और अनुरोध पहचानने के लिए बोली गई बातों का टेक्स्ट Amazon Bedrock को भेजें। एआई से गलती हो सकती है।',
  background: 'बैकग्राउंड में सुनते रहें', spoken: 'सूचनाएँ बोलकर सुनाएँ',
  backgroundHint: 'सुनना शुरू होने पर टैब बदल सकते हैं। 10 मिनट के सत्र में ऑडियो भेजना जारी रहेगा। पेज बंद करने, स्क्रीन लॉक या स्लीप मोड से सुनना रुक सकता है।',
  voiceHint: 'आसपास के लोग भी सूचना या मूल ऑडियो सुन सकते हैं। आवाज़ दोबारा रिकॉर्ड होने से बचाने के लिए माइक इनपुट थोड़ी देर बंद रहेगा।',
  voiceFailed: 'सूचना सुनाई नहीं जा सकी। आवाज़ की सेटिंग जाँचें या रिकॉर्डिंग चलाएँ।', silence: 'सूचना की आवाज़ रोकें',
  foreground: 'सुनना जारी रखने के लिए यह टैब सामने रखें।',
  consent: 'सिर्फ़ वही ऑडियो इस्तेमाल करें जिसकी अनुमति आपके पास है। निजी बातचीत या सुरक्षा अलर्ट के लिए इस्तेमाल न करें।',
  start: 'सुनना शुरू करें', resume: 'फिर सुनना शुरू करें', stop: 'सुनना बंद करें',
  connecting: 'कनेक्ट हो रहा है', listening: 'सुन रहा है', paused: 'माइक बंद है · ऑडियो चलाने के लिए रुका है',
  pausing: 'ऑडियो चलाने के लिए रुक रहा है',
  left: 'बाकी समय', meter: 'माइक्रोफ़ोन का स्तर', quiet: 'शांत', signal: 'आवाज़ आ रही है',
  wait: 'अभी कोई संकेत नहीं मिला', noSignal: 'इसका मतलब यह नहीं कि कोई घोषणा नहीं हुई।', watching: 'इन शब्दों को सुन रहा है',
  feed: 'सुने गए संकेत', report: 'आपका संकेत सुनाई दिया', review: 'मूल ऑडियो की जाँच करें',
  timeOnly: 'यह उस वक्त सुनी गई बात है, मौजूदा स्थिति नहीं।', caution: 'मिलते-जुलते कुछ शब्द साफ़ नहीं थे।',
  replay: 'मूल ऑडियो सुनें', stopAudio: 'ऑडियो रोकें', changed: 'संकेत की सूचनाएँ',
  source: 'पुष्टि होने के बाद 30 सेकंड तक वही संकेत दोहराने पर नई सूचना नहीं आती।',
  interrupted: 'अभी सुन नहीं रहा है। कुछ घोषणाएँ छूट सकती हैं।',
  newAlert: 'आपका संकेत सुनाई दिया। जानकारी के लिए अलर्ट कार्ड खोलें।',
};
const notices: Record<string, [string, string, string, string]> = {
  'ai-unavailable': ['AI analysis unavailable', 'Listening stopped. Check the Bedrock model and access permissions or use an exact cue.', 'एआई उपलब्ध नहीं है', 'सुनना बंद हुआ। Bedrock की सेटिंग जाँचें या संकेत चुनें।'],
  'ai-limit': ['AI analysis limit reached', 'Use a phrase or ID until the analysis budget resets.', 'एआई की सीमा पूरी हुई', 'फ़िलहाल शब्द या आईडी चुनें।'],
  'config-error': ['Could not load listening settings', 'Text practice is still available.', 'सुनने की सेटिंग लोड नहीं हुई', 'आप टेक्स्ट अभ्यास कर सकते हैं।'],
  disabled: ['Live listening unavailable', 'This private preview has no enabled announcement mode.', 'लाइव सुनने की सुविधा उपलब्ध नहीं है', 'इस निजी प्रीव्यू में कोई घोषणा मोड चालू नहीं है।'],
  'bad-code': ['Preview code not accepted', 'Check the code with your preview operator and try again.', 'प्रीव्यू कोड स्वीकार नहीं हुआ', 'प्रीव्यू चलाने वाले व्यक्ति से कोड जाँचें और फिर कोशिश करें।'],
  'grant-in-use': ['Preview code already in use', 'Use the browser that first authorized this code, or ask your operator.', 'प्रीव्यू कोड पहले से इस्तेमाल हो रहा है', 'जिस ब्राउज़र में पहले कोड डाला था उसे खोलें, या प्रीव्यू चलाने वाले से पूछें।'],
  unsupported: ['Microphone unavailable here', 'Open the private HTTPS preview in a browser that supports microphone access.', 'यहाँ माइक्रोफ़ोन उपलब्ध नहीं है', 'निजी HTTPS प्रीव्यू ऐसे ब्राउज़र में खोलें जो माइक्रोफ़ोन की अनुमति देता हो।'],
  'mic-denied': ['Microphone permission denied', 'Allow microphone access in this site’s browser settings, then tap Start listening.', 'माइक्रोफ़ोन की अनुमति नहीं मिली', 'ब्राउज़र की साइट सेटिंग में माइक्रोफ़ोन की अनुमति दें, फिर सुनना शुरू करें।'],
  'mic-ended': ['Microphone disconnected', 'Reconnect or select a working microphone, then start again.', 'माइक्रोफ़ोन का कनेक्शन टूट गया', 'माइक्रोफ़ोन जोड़ें या दूसरा माइक्रोफ़ोन चुनें, फिर शुरू करें।'],
  'mic-muted': ['Microphone muted', 'Unmute the device microphone, then start again.', 'माइक्रोफ़ोन म्यूट है', 'डिवाइस का माइक्रोफ़ोन अनम्यूट करें, फिर शुरू करें।'],
  hidden: ['Tab left the foreground', 'Listening stopped and clips were cleared. Keep this tab visible until listening starts. Your browser may suspend hidden tabs.', 'टैब सामने नहीं था', 'सुनना बंद हुआ और ऑडियो हटा दिया गया। फिर शुरू करने पर टैब खुला रखें।'],
  connection: ['Connection lost', 'Check your connection or code with the preview operator. Start again when ready.', 'कनेक्शन टूट गया', 'अपना कनेक्शन या प्रीव्यू कोड जाँचें। तैयार होने पर फिर शुरू करें।'],
  'capture-gap': ['Microphone input interrupted', 'Check that your microphone stays available, then start again.', 'माइक्रोफ़ोन से ऑडियो मिलना रुक गया', 'माइक्रोफ़ोन की जाँच करें, फिर शुरू करें।'],
  'input-timeout': ['Microphone input interrupted', 'Check that your microphone is still connected, then start again.', 'माइक्रोफ़ोन से ऑडियो मिलना रुक गया', 'माइक्रोफ़ोन का कनेक्शन जाँचें, फिर शुरू करें।'],
  'startup-timeout': ['Listening did not start', 'Check your microphone permission and connection before trying again.', 'सुनना शुरू नहीं हुआ', 'दोबारा कोशिश करने से पहले माइक्रोफ़ोन की अनुमति और कनेक्शन जाँचें।'],
  'provider-unavailable': ['Transcription unavailable', 'Live recognition did not start or stopped unexpectedly. Ask the preview operator to check the service.', 'लिप्यंतरण उपलब्ध नहीं है', 'आवाज़ की पहचान शुरू नहीं हुई या बीच में रुक गई। प्रीव्यू चलाने वाले से सेवा की जाँच करने को कहें।'],
  'provider-busy': ['Preview is busy', 'Ask your operator or try again later.', 'प्रीव्यू व्यस्त है', 'प्रीव्यू चलाने वाले से पूछें या बाद में कोशिश करें।'],
  'provider-limit': ['Preview limit reached', 'Ask the preview operator when live listening is available again.', 'प्रीव्यू की सीमा पूरी हुई', 'प्रीव्यू चलाने वाले से पूछें कि लाइव सुनना फिर कब उपलब्ध होगा।'],
  'unsupported-mode': ['Language mode unavailable', 'Reload for the current mode list or ask the preview operator.', 'भाषा मोड उपलब्ध नहीं है', 'मौजूदा भाषाएँ देखने के लिए पेज फिर खोलें या प्रीव्यू चलाने वाले से पूछें।'],
  'session-expired': ['Time limit reached', 'This session ended and its clips were cleared. Start a new session to listen again.', 'समय सीमा पूरी हुई', 'सत्र बंद हुआ और ऑडियो हटा दिया गया। फिर सुनने के लिए नया सत्र शुरू करें।'],
  expired: ['Time limit reached', 'This session ended and its clips were cleared. Start a new session to listen again.', 'समय सीमा पूरी हुई', 'सत्र बंद हुआ और ऑडियो हटा दिया गया। फिर सुनने के लिए नया सत्र शुरू करें।'],
  stopped: ['Listening stopped', 'The microphone is off and this session’s clips were cleared.', 'सुनना बंद हुआ', 'माइक्रोफ़ोन बंद है और इस सत्र का ऑडियो हटा दिया गया है।'],
  replay: ['Microphone off', 'Tap Resume listening when you want to listen again.', 'माइक्रोफ़ोन बंद है', 'दोबारा सुनने के लिए फिर सुनना शुरू करें दबाएँ।'],
  'replay-retry': ['Microphone off', 'The browser did not play the clip. Tap Replay original to try again.', 'माइक्रोफ़ोन बंद है', 'ब्राउज़र ने रिकॉर्डिंग नहीं चलाई। मूल ऑडियो सुनें दबाकर फिर कोशिश करें।'],
  pausing: ['Microphone off', 'Waiting for the stream to close before playing the clip.', 'माइक्रोफ़ोन बंद है', 'ऑडियो चलाने से पहले स्ट्रीम बंद होने का इंतज़ार है।'],
};
const knownMode = (mode: unknown): mode is Mode => mode === 'hi-IN' || mode === 'en-IN' || mode === 'multi';
const namedMode = (labels: typeof en, mode: Mode) => mode === 'hi-IN' ? labels.hi : mode === 'en-IN' ? labels.english : labels.multi;
const count = (ms: number) => {
  const secs = Math.ceil(ms / 1000);
  return Math.floor(secs / 60).toString().padStart(2, '0') + ':' + (secs % 60).toString().padStart(2, '0');
};
const wave = <Wave />;
const EXAMPLE_EPOCH = 'f'.repeat(36); // crypto.randomUUID() uses 36 ASCII characters on every start.
const excerptLanguage = (text: string) => /\p{Script=Devanagari}/u.test(text) ? 'hi' : 'en-IN';

function Signal({ levels, labels }: { levels: number[]; labels: typeof en }) {
  const now = Math.round((levels.at(-1) ?? 0) * 100);
  return <div className="signal">
    <div role="meter" aria-label={labels.meter} aria-valuemin={0} aria-valuemax={100} aria-valuenow={now}
      aria-valuetext={now > 1 ? labels.signal : labels.quiet}>
      <svg aria-hidden="true" viewBox="0 0 288 40" preserveAspectRatio="none">
        {levels.map((value, i) => {
          const size = 2 + Math.pow(value, 0.55) * 37;
          return <rect key={i} x={i * 12 + 2} y={(40 - size) / 2} width="6" height={size} rx="2" />;
        })}
      </svg>
    </div>
    <p className="tiny"><span>{labels.meter}</span><span>{now > 1 ? labels.signal : labels.quiet}</span></p>
  </div>;
}

export function App() {
  const [view, setView] = useState<SessionView>();
  const session = useRef<ReturnType<typeof createSession> | null>(null);
  const nextFocus = useRef<'watch' | 'setup' | null>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const [kind, setKind] = useState<WatchInput['kind']>('phrase');
  const [phraseCue, setPhraseCue] = useState('');
  const [idCue, setIdCue] = useState('');
  const [context, setContext] = useState('');
  const [code, setCode] = useState('');
  const [aiAvailable, setAiAvailable] = useState(false);
  const [important, setImportant] = useState(false);
  const [background, setBackground] = useState(false);
  const [spoken, setSpoken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [configState, setConfigState] = useState<'loading' | 'failed' | 'ready'>('loading');
  const failed = configState === 'failed';
  const [modes, setModes] = useState<Mode[]>();
  const [mode, setMode] = useState<Mode>('en-IN');
  const [language, setLanguage] = useState<InterfaceLanguage>('en');
  const announcementLanguage = useRef<InterfaceLanguage>('en');
  const labels = language === 'en' ? en : hi;
  const localize = language === 'en' ? 0 : 1;
  const phase = view?.phase ?? 'idle';
  const listening = phase === 'connecting' || phase === 'listening' || phase === 'replayPaused';
  const phaseLabel = view?.pendingReplay ? labels.pausing : phase === 'connecting' ? labels.connecting
    : phase === 'listening' ? labels.listening : phase === 'replayPaused' ? labels.paused : '';
  const [testing, setTesting] = useState(false);
  const practice = testing || modes?.length === 0;
  const ai = aiAvailable && important && !practice;
  const reason = failed ? 'config-error' : view?.notice || (modes?.length === 0 ? 'disabled' : '');
  const notice = reason ? notices[reason] ?? notices.connection : undefined;
  const noticeTitle = notice?.[localize * 2];
  const noticeBody = notice?.[localize * 2 + 1];
  const input: WatchInput = kind === 'phrase' ? { kind, cue: phraseCue } : { kind, cue: idCue, context };
  const useHindiExamples = modes?.length ? mode === 'hi-IN' || (mode === 'multi' && language === 'hi') : language === 'hi';
  const parsed = parseWatch(input, mode);
  const oversized = parsed !== null && serializeWatchStart(EXAMPLE_EPOCH, mode, input) === null;
  const cueInvalid = kind === 'phrase' ? Boolean(phraseCue && !parsed) : Boolean(idCue && !canonicalId(idCue));
  const contextInvalid = kind === 'context-id' && Boolean(context && !parseWatch({ kind, cue: '47', context }, mode));
  const interrupted = phase === 'interrupted' ? labels.interrupted : '';
  const granted = view?.granted === true;
  const codeInvalid = Boolean(code) && !/^[\x21-\x2b\x2d-\x7e]{24,128}$/.test(code);
  const canStart = !practice && (ai || (Boolean(parsed) && !oversized)) && Boolean(modes?.includes(mode)) && (granted || (Boolean(code) && !codeInvalid));
  useEffect(() => {
    let lastAnnouncement = 0;
    const controller = createSession(next => {
      const newest = next.announcements.at(-1)?.id ?? 0;
      if (newest > lastAnnouncement) {
        lastAnnouncement = newest;
        // Commit each confirmed addition before a later result can discard it
        // from the bounded live log. Ordinary PCM/state updates stay batched.
        flushSync(() => setView(next));
      } else setView(next);
    }, () => announcementLanguage.current);
    session.current = controller;
    return () => { controller.dispose(); session.current = null; };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    function fallback() {
      setConfigState('failed');
      setModes([]);
    }
    const timeout = window.setTimeout(() => {
      abort.abort();
      fallback();
    }, 5000);
    void fetch('/suno-modes.json', { cache: 'no-store', signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const config = await response.json();
        const list: unknown = config.modes;
        if (abort.signal.aborted) return;
        if (!Array.isArray(list) || !list.every(knownMode)) throw new Error();
        const available = [...new Set(list)];
        setAiAvailable(available.length > 0 && config.ai === true);
        setModes(available);
        setConfigState('ready');
        if (!available.length && attempt === 0) setPhraseCue(value => value || 'Group B now boarding');
        if (available.length) setMode(available.includes('en-IN') ? 'en-IN' : available[0]);
      }).catch(() => { if (!abort.signal.aborted) fallback(); })
      .finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); abort.abort(); };
  }, [attempt]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useLayoutEffect(() => {
    const target = nextFocus.current;
    nextFocus.current = null;
    // Only an explicit Start, Resume or Stop may move focus. Results and
    // unexpected interruptions must not move the user's reading position.
    if (target === 'watch' && phase === 'connecting') stopButton.current?.focus();
    if (target === 'setup' && phase === 'ended' && view?.notice === 'stopped') setupHeading.current?.focus();
  }, [phase, view]);
  function handleStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canStart && session.current?.start(ai ? { kind: 'important' } : input, mode, code, { background, spoken })) {
      nextFocus.current = 'watch';
      setCode('');
    }
  }
  function handleResume() {
    if (session.current?.resume()) nextFocus.current = 'watch';
  }
  function handleStop() {
    nextFocus.current = 'setup';
    session.current?.stop();
  }

  function example(input: WatchInput) {
    setKind(input.kind);
    if (input.kind === 'phrase') setPhraseCue(input.cue);
    else { setIdCue(input.cue); setContext(input.context); }
  }

  return <div className="shell">
    <header className="masthead">
      <div className="identity">
        <svg aria-hidden="true" viewBox="0 0 44 44"><rect x="1" y="1" width="42" height="42" rx="12"/>
          <path d="M10 23h5l3-9 6 16 3-8h7" /></svg>
        <div><strong>{labels.brand}</strong></div>
      </div>
      <div className="header-actions">{!listening && <span className="mic-off"><span className="dot"/>{labels.micOff}</span>}<button className="language action" type="button" lang={language === 'en' ? 'hi' : 'en'}
        onClick={() => {
          announcementLanguage.current = language === 'en' ? 'hi' : 'en';
          setLanguage(announcementLanguage.current);
        }}>{labels.switchLang}</button></div>
    </header>
    <main id="main" className={listening ? 'live layout' : 'layout'}>
      <div className="sr" role="status" aria-live="polite" aria-atomic="true">
        {reason === 'replay-retry' ? [noticeTitle, noticeBody].join('. ') : phaseLabel || noticeTitle || ''}
      </div>
      <div className="sr" role="log" aria-label={labels.changed} aria-live="polite" aria-atomic="false" aria-relevant="additions">
        <ol>{view?.announcements.map(item => {
          const spoken = item.language === 'hi' ? hi : en;
          return <li key={item.id} lang={item.language}>{view?.profile?.kind === 'important' ? spoken.aiReport : spoken.newAlert}</li>;
        })}</ol>
      </div>
      {!listening && <>
        <section className="intro">
          <div className="eyebrow"><span className="dot" />{labels.ready}</div>
          <h1 ref={setupHeading} tabIndex={-1}>{ai ? labels.aiTitle : labels.intro}</h1>
          <p>{ai ? (language === 'en' ? 'Listen for changes, calls and deadlines without choosing a phrase. Check the original recording before acting.' : 'बिना किसी खास शब्द के बदलाव, कॉल और समय सीमा की सूचनाएँ सुनें। निर्णय लेने से पहले रिकॉर्डिंग जाँचें।') : labels.sub}</p>
          <Demo key={language} hindi={language === 'hi'} />
          {wave}
          <ul className="intro-facts"><li>{ai ? labels.ai : labels.oneCue}</li><li>{labels.sessionLimit}</li><li>{labels.originals}</li></ul>
        </section>
        <section className="surface setup">
          <div className="form-head"><h2>{ai ? (language === 'en' ? 'Listening settings' : 'सुनने की सेटिंग') : language === 'en' ? 'Set your cue' : 'अपना संकेत चुनें'}</h2>
            {modes?.length ? <button type="button" className="action example" onClick={() => {
              setTesting(!testing);
              setCode('');
            }}>{testing ? (language === 'en' ? 'Back to live setup' : 'लाइव सेटअप पर लौटें')
              : (language === 'en' ? 'Try text practice' : 'टेक्स्ट अभ्यास करें')}</button>
              : practice && <span>{language === 'en' ? 'Text practice' : 'टेक्स्ट अभ्यास'}</span>}</div>
          {failed && <aside className="notice">
            <strong>{noticeTitle}</strong><p>{noticeBody}</p>
            <button className="action secondary" type="button" onClick={() => {
              setConfigState('loading');
              setAttempt(value => value + 1);
            }}>{language === 'en' ? 'Retry connection' : 'फिर कोशिश करें'}</button>
          </aside>}
          {configState === 'loading' && <p role="status" className="hint">
            {language === 'en' ? 'Checking listening settings…' : 'सुनने की सेटिंग जाँची जा रही है…'}
          </p>}
          {notice && !practice && <aside className="notice"><strong>{noticeTitle}</strong>
            {interrupted && <p role="status">{interrupted}</p>}<p>{noticeBody}</p>
          </aside>}
          <form onSubmit={handleStart} autoComplete="off">
            {aiAvailable && !practice && <label className="option ai-option">
              <input type="checkbox" checked={important} onChange={event => {
                setImportant(event.target.checked);
              }}/>
              <span>{labels.ai}<small>{labels.aiHint}</small></span>
            </label>}
            {!ai && <>
            <fieldset className="kind">
              <legend className="sr">{labels.kind}</legend>
              <label><input type="radio" name="watch-kind" checked={kind === 'phrase'} onChange={() => setKind('phrase')} />
                <span>{labels.phrase}</span></label>
              <label><input type="radio" name="watch-kind" checked={kind === 'context-id'} onChange={() => setKind('context-id')} />
                <span>{labels.contextual}</span></label>
            </fieldset>
            <label htmlFor="cue">{kind === 'phrase' ? labels.phrase : labels.id}</label>
            <input placeholder={kind === 'phrase' ? (useHindiExamples ? 'ग्रुप बी की बोर्डिंग शुरू' : 'Group B now boarding') : (useHindiExamples ? '४७' : '47')} id="cue"  className="cue-input" value={input.cue}
              onChange={event => (kind === 'phrase' ? setPhraseCue : setIdCue)(event.target.value)}
              spellCheck={false} autoCapitalize="none" aria-invalid={cueInvalid || oversized} aria-describedby="cue-hint" />
            <p className={'hint' + (cueInvalid || oversized ? ' invalid' : '')} id="cue-hint">
              {oversized ? labels.wireInvalid : kind === 'phrase'
                ? (cueInvalid ? labels.phraseInvalid : labels.phraseHint) : (cueInvalid ? labels.idInvalid : labels.idHint)}
            </p>
            {kind === 'context-id' && <>
              <label htmlFor="context">{labels.context}</label>
              <input id="context" placeholder={useHindiExamples ? 'अगला टोकन' : 'now serving'} value={context} onChange={event => setContext(event.target.value)}
                spellCheck={false} autoCapitalize="none" aria-invalid={contextInvalid} aria-describedby="context-hint" />
              <p className={'hint' + (contextInvalid ? ' invalid' : '')} id="context-hint">
                {contextInvalid ? labels.contextInvalid : labels.contextHint}
              </p>
            </>}
            <div className="examples" role="group" aria-label={labels.examples}>
              <p className="hint">{labels.examples}</p>
              <div>{scenarios[useHindiExamples ? 'hi' : 'en'].map(({ label, watch }) => <button className="example action" key={label} type="button"
                onClick={() => example(watch)}>{labels[label]}</button>)}</div>
            </div>
            <SavedCues input={parsed && !oversized ? input : null} hindi={language === 'hi'} select={example}/>
            </>}
            {modes && (practice ? <>
              <Practice key={JSON.stringify(input)} profile={oversized ? null : parsed} hindi={language === 'hi'}/>
              {!testing && <p className="offline">{failed ? '' : noticeTitle}
                <button type="button" disabled>{labels.start}</button>
              </p>}
              {modes.length === 0 && !failed && <details className="live-help">
                <summary>{language === 'en' ? 'How to enable live alerts' : 'लाइव सूचनाएँ कैसे चालू करें'}</summary>
                <p className="hint">{language === 'en'
                  ? 'This server is in practice mode. Live listening needs Amazon Transcribe and an access code. AI importance alerts also need a configured Amazon Bedrock model. Once enabled, choose background listening and spoken alerts before you start.'
                  : 'यह सर्वर अभ्यास मोड में है। लाइव सुनने के लिए Amazon Transcribe और एक्सेस कोड चाहिए। एआई सूचनाओं के लिए Amazon Bedrock मॉडल भी ज़रूरी है। शुरू करने से पहले बैकग्राउंड और आवाज़ के विकल्प चुनें।'}</p>
              </details>}
            </> : <>
            {!ai && parsed && !oversized && <p className="preview">
              <span>{labels.preview}</span><bdi>{parsed.cue}</bdi>
              {parsed.kind === 'context-id' && <><span>{labels.withContext}</span><bdi>{parsed.context}</bdi></>}
            </p>}
            <label htmlFor="mode">{labels.mode}</label>
            <select id="mode" value={mode} disabled={!modes?.length} onChange={event => {
              if (knownMode(event.target.value)) setMode(event.target.value);
            }}>
              {modes?.length ? modes.map(item => <option value={item} key={item}>{namedMode(labels, item)}</option>)
                : <option value={mode}>—</option>}
            </select>
            {!granted && <>
              <label htmlFor="code">{labels.code}</label>
              <input id="code" type="password" name="preview_code" autoComplete="off" value={code} maxLength={128}
                aria-invalid={codeInvalid} aria-describedby="code-hint" onChange={event => setCode(event.target.value)} spellCheck={false} />
              <p className={codeInvalid ? 'hint invalid' : 'hint'} id="code-hint">
                {codeInvalid ? (language === 'en' ? 'Enter 24–128 printable ASCII characters without spaces or commas.'
                  : 'बिना स्पेस या कॉमा के 24–128 प्रिंट करने योग्य ASCII अक्षर डालें।') : labels.codeHint}
              </p>
            </>}
            <div className="options">
              <label className="option"><input type="checkbox" checked={background}
                onChange={event => setBackground(event.target.checked)}/><span>{labels.background}
                <small>{background ? labels.backgroundHint : labels.foreground}</small></span></label>
              <label className="option"><input type="checkbox" checked={spoken}
                onChange={event => setSpoken(event.target.checked)}/><span>{labels.spoken}
                <small>{labels.voiceHint}</small></span></label>
            </div>
            <aside className="privacy"><strong>{labels.privacy}</strong><p>{labels.disclosure}</p><p>{labels.consent}</p></aside>
            <button className="primary action" type="submit" disabled={!canStart}>{labels.start}</button>
            </>)}
          </form>
        </section>
      </>}
      {listening && view?.profile && <>
        <div className="surface console-top">
          <p className="phase"><span className={'dot ' + (phase === 'listening' && !view.pendingReplay ? 'green' : '')}/>{phaseLabel}</p>
          <p className="time"><b>{count(view.remaining)}</b> {labels.left}</p>
          <progress className="session-time" aria-hidden="true" max={600000} value={view.remaining} />
        </div>
        <section className="surface console" aria-label={labels.changed}>
          <p className="eyebrow"><span>{labels.watching}</span><span className="console-lang">{namedMode(labels, view.profile.mode)}</span></p>
          <h1 className="cue-chip"><bdi>{view.profile.kind === 'important' ? labels.aiTitle : view.profile.cue}</bdi></h1>
          {view.profile.kind === 'context-id' && <p className="watch-context">{labels.withContext} <bdi>{view.profile.context}</bdi></p>}
          {(spoken || background) && <p className="hint">{[background && labels.background, spoken && labels.spoken].filter(Boolean).join(' · ')}</p>}
          {view.speaking && <button type="button" className="action secondary" onClick={() => session.current?.silenceAlert()}>{labels.silence}</button>}
          {view.voiceFailed && <p role="alert" className="notice small">{labels.voiceFailed}</p>}
          <Signal labels={labels} levels={view.levels} />
          {notice && <aside className="notice small"><strong>{noticeTitle}</strong><p>{noticeBody}</p></aside>}
        </section>
        <section className="feed" aria-label={labels.feed}>
          <div className="feed-title"><h2>{labels.feed}</h2><div className="line"/></div>
          {!view.cards.length && <div className="surface empty"><strong>{labels.wait}</strong><p>{labels.noSignal}</p></div>}
          {view.cards.map(card => {
            const playing = view.playing === card.id;
            return <article className={'surface card ' + card.kind} key={card.id} aria-labelledby={`heading-${card.id} time-${card.id}`}>
              <div className="card-top">
                <h3 id={'heading-' + card.id}>{ai ? labels.aiReport : card.kind === 'confirmed' ? labels.report : labels.review}</h3>
                <time id={'time-' + card.id} dateTime={new Date(card.time).toISOString()}>
                  {new Intl.DateTimeFormat(language === 'hi' ? 'hi-IN' : 'en-IN',
                    { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(card.time)}
                </time>
              </div>
              <blockquote className="excerpt" dir="auto" lang={excerptLanguage(card.text)}>{card.text}</blockquote>
              <p>{card.kind === 'confirmed' ? labels.timeOnly : labels.caution}</p>
              <div className="card-actions">
                <button className="secondary action" type="button" aria-describedby={'time-' + card.id}
                  aria-disabled={view.pendingReplay || phase === 'connecting'}
                  onClick={() => {
                    if (view.pendingReplay || phase === 'connecting') return;
                    if (playing) session.current?.pauseAudio();
                    else session.current?.replay(card.id);
                  }}>
                  {!playing && <span aria-hidden="true">▷ </span>}{playing ? labels.stopAudio : labels.replay}
                </button>
              </div>
            </article>;
          })}
        </section>
        <div className="bottom">
          {phase === 'replayPaused' && <button type="button" className="action primary" onClick={handleResume}>{labels.resume}</button>}
          <button ref={stopButton} className="action stop" type="button" onClick={handleStop}>{labels.stop}</button>
        </div>
      </>}
      {!practice && <footer><span className="dot"/>{ai ? (language === 'en' ? 'Identical AI alerts are quiet for 30 seconds.' : 'एक जैसी एआई सूचनाएँ 30 सेकंड तक नहीं दोहराई जातीं।') : labels.source}</footer>}
    </main>
  </div>;
}
