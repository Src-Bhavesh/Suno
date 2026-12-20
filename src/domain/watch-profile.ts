import type { ListenProfile, Mode, WatchProfile } from '../shared/protocol';

export type { WatchInput, WatchProfile } from '../shared/protocol';

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const MAX_INPUT = 80;
const ASCII_OR_WIDTH = /^[A-Za-z0-9Ａ-Ｚａ-ｚ０-９०-९٠-٩۰-۹]$/u;
const SUPPORTED_DECIMAL = /^[0-9０-９०-९٠-٩۰-۹]$/u;
export const EN_DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
export const HI_DIGITS = ['शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ'];
export const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
export const EN_TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER_WORDS = new Set([...EN_DIGITS, ...HI_DIGITS, ...EN_TEENS, ...EN_TENS,
  'hundred', 'thousand', 'million', 'पांच', 'छः', 'दस', 'ग्यारह', 'बीस', 'तीस', 'चालीस',
  'पचास', 'साठ', 'सत्तर', 'अस्सी', 'नब्बे', 'सौ', 'हजार', 'हज़ार']);
const RISK_WORDS = new Set(['not', 'no', 'never', 'if', 'unless', 'whether', 'when', 'until', 'assuming',
  'once', 'otherwise', 'said', 'says', 'say', 'read', 'reads', 'states', 'stated', 'reports', 'reported',
  'mentions', 'mentioned', 'announced', 'posted', 'displays', 'displayed', 'quoted', 'quote',
  'correction', 'instead', 'cancelled', 'canceled',
  'नहीं', 'नही', 'मत', 'अगर', 'यदि', 'क्या', 'कहा', 'सुधार', 'बल्कि', 'जब', 'वरना', 'बशर्ते']);
const QUESTION_OPENERS = new Set(['is', 'are', 'was', 'were', 'will', 'can', 'could', 'would', 'should',
  'do', 'does', 'did', 'who', 'what', 'when', 'where', 'why', 'how']);
const CONDITIONAL_PHRASES = [
  ['subject', 'to'], ['in', 'case'], ['as', 'long', 'as'], ['only', 'after'], ['provided', 'that'],
];

const CODE_LABELS = new Set(['group', 'code', 'number', 'token', 'queue', 'line', 'row', 'section', 'zone',
  'window', 'counter', 'desk', 'ticket', 'badge', 'gate', 'table', 'team', 'ग्रुप', 'समूह', 'कोड', 'नंबर', 'नम्बर']);
const LABEL_CONNECTIVES = new Set(['the', 'next', 'number', 'is', 'with', 'code', 'please', 'now', 'है', 'अभी', 'कृपया']);

export function hasLabelledLetterCode(words: readonly string[]): boolean {
  return words.some((word, index) => {
    const next = words[index + 1];
    return CODE_LABELS.has(word) && !!next && /^[a-z]{1,12}$/u.test(next) &&
      !LABEL_CONNECTIVES.has(next) && !NUMBER_WORDS.has(next);
  });
}

export function unsafeScope(text: string, words: readonly { word: string }[]): boolean {
  return /[?'‘’"“”«»‹›「」『』]/u.test(text.normalize('NFKC').replace(WORD, '')) ||
    QUESTION_OPENERS.has(words[0]?.word) ||
    words.some(({ word }, index) => RISK_WORDS.has(word) || word.endsWith("n't") ||
      CONDITIONAL_PHRASES.some((part) => part.every((item, offset) => item === words[index + offset]?.word)));
}

export function digitsAreLiteral(text: string): boolean {
  // Compatibility folding is not allowed to invent digits from circled, raised,
  // fractional or other numeric-lookalike characters.
  return Array.from(text).every((char) =>
    !/[\p{N}]/u.test(char.normalize('NFKC')) || SUPPORTED_DECIMAL.test(char));
}

export function wordsOf(text: string) {
  return Array.from(text.matchAll(WORD), (match) => ({
    word: match[0].normalize('NFKC').toLowerCase().replaceAll('’', "'")
      .replace(/[०-९٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - (digit >= '०' ? 0x966 : digit >= '۰' ? 0x6f0 : 0x660))),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function phraseTokens(value: string): string[] | null {
  const words = wordsOf(value);
  // Reject wordless/numeric-only cues, unsupported punctuation and controls.
  if (words.length < 2 || words.length > 8 || !words.some(({ word }) => /\p{L}/u.test(word)) ||
      !digitsAreLiteral(value) || unsafeScope(value, words) ||
      !/^[\p{L}\p{M}\p{N}'’ ,.!।॥\-]+$/u.test(value.normalize('NFKC')) ||
      words.some(({ word }) => !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}']*$/u.test(word))) return null;
  return words.map(({ word }) => word);
}

export function canonicalId(value: string): string | null {
  const atoms = wordsOf(value);
  if (atoms.length < 1 || atoms.length > 2 ||
      atoms.some(({ word, start, end }) => !/^[a-z0-9]+$/u.test(word) ||
        !Array.from(value.slice(start, end)).every((char) => ASCII_OR_WIDTH.test(char))) ||
      value.slice(0, atoms[0].start).trim() || value.slice(atoms.at(-1)!.end).trim()) return null;
  if (atoms.length === 2) {
    const separator = value.slice(atoms[0].end, atoms[1].start).normalize('NFKC');
    if (!/^ *-? *$/u.test(separator) || !/[a-z]$/u.test(atoms[0].word) || !/^\d+$/u.test(atoms[1].word)) return null;
  }
  const key = atoms.map(({ word }) => word).join('');
  return key.length >= 2 && key.length <= 12 && /\d/u.test(key) ? key : null;
}

function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_INPUT &&
    value.normalize('NFKC').length <= MAX_INPUT && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
}

export function parseWatch(input: unknown, mode: Mode): WatchProfile | null {
  if (mode !== 'en-IN' && mode !== 'hi-IN' && mode !== 'multi') return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { kind, cue, context } = input as Record<string, unknown>;
  if (!boundedText(cue)) return null;
  if (kind === 'phrase') {
    if (Object.keys(input).length !== 2 || !Object.hasOwn(input, 'kind') || !Object.hasOwn(input, 'cue')) return null;
    const cueTokens = phraseTokens(cue);
    return cueTokens ? { kind, cue, mode, cueTokens } : null;
  }
  if (kind !== 'context-id' || Object.keys(input).length !== 3 || !Object.hasOwn(input, 'kind') ||
      !Object.hasOwn(input, 'cue') || !Object.hasOwn(input, 'context') || !boundedText(context)) return null;
  const id = canonicalId(cue);
  const contextTokens = phraseTokens(context);
  if (!id || !contextTokens || new Set(contextTokens).size !== contextTokens.length || hasLabelledLetterCode(contextTokens) ||
      contextTokens.some((word) => word === id || /[\p{N}]/u.test(word) ||
        /^[a-z]$/u.test(word) || NUMBER_WORDS.has(word))) return null;
  return { kind, cue, mode, cueTokens: [id], context, contextTokens };
}

export function parseListener(input: unknown, mode: Mode): ListenProfile | null {
  if (input && typeof input === 'object' && !Array.isArray(input) && 'kind' in input &&
      input.kind === 'important' && Object.keys(input).length === 1) return { kind: 'important', mode };
  return parseWatch(input, mode);
}
