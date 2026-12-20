import type { FinalResult, Token, WatchDecision, WatchProfile } from '../shared/protocol';
import { canonicalId, digitsAreLiteral, EN_DIGITS, EN_TEENS, EN_TENS, hasLabelledLetterCode, HI_DIGITS, unsafeScope, wordsOf } from './watch-profile';

export type { WatchDecision } from '../shared/protocol';

const GAP_MS = 1_200;
const WINDOW_MS = 12_000;
const SESSION_MS = 600_000;
const MAX_IDS = 4096;
const EN_FILLER = new Set(['the', 'next', 'number', 'is', 'with', 'code', 'please']);
const HI_FILLER = new Set(['नंबर', 'नम्बर', 'संख्या', 'अगला', 'अगली', 'है', 'कृपया']);
type Word = ReturnType<typeof wordsOf>[number] & { token: Token };
type Segment = { text: string; words: Word[] };

function quiet(reason: string): WatchDecision {
  return { status: 'silence', reason };
}

function segmentOf(final: FinalResult): Segment | null {
  if (typeof final.text !== 'string' || final.text.length > 600 || !Array.isArray(final.tokens) ||
      !final.tokens.length || final.tokens.length > 100 || !Number.isInteger(final.startMs) ||
      !Number.isInteger(final.endMs) || final.startMs < 0 || final.endMs > SESSION_MS ||
      final.endMs <= final.startMs || final.endMs - final.startMs > WINDOW_MS ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(final.text)) return null;

  const lexical = wordsOf(final.text);
  if (!lexical.length || lexical.length > 100 || !digitsAreLiteral(final.text) || unsafeScope(final.text, lexical)) return null;
  const leading = final.text.slice(0, lexical[0].start).normalize('NFKC');
  const trailing = final.text.slice(lexical.at(-1)!.end).normalize('NFKC');
  if (!/^ *$/u.test(leading) || !/^ *[.!।॥]? *$/u.test(trailing)) return null;
  const words: Word[] = [];
  let lastEnd = final.startMs;
  for (const token of final.tokens) {
    if (!token || typeof token.text !== 'string' || token.text.length > 80 || !digitsAreLiteral(token.text) || !Number.isInteger(token.startMs) ||
        !Number.isInteger(token.endMs) || token.startMs < lastEnd || token.startMs - lastEnd > GAP_MS ||
        token.endMs <= token.startMs || token.endMs > final.endMs || (token.confidence !== null &&
          (typeof token.confidence !== 'number' || !Number.isFinite(token.confidence) ||
            token.confidence < 0 || token.confidence > 1))) return null;
    const pieces = wordsOf(token.text);
    // One provider pronunciation may represent one hyphenated word, not a phrase
    // whose individual token timing is unknown.
    if (pieces.length < 1 || pieces.length > 2 || pieces[0].start !== 0 ||
        pieces.at(-1)!.end !== token.text.length || (pieces.length === 2 &&
          !/^[-‐‑]$/u.test(token.text.slice(pieces[0].end, pieces[1].start).normalize('NFKC')))) return null;
    for (const { word } of pieces) {
      const original = lexical[words.length];
      if (original?.word !== word) return null;
      if (words.length) {
        const separator = final.text.slice(words.at(-1)!.end, original.start).normalize('NFKC');
        if (!/^(?: +| *, *|[-‐‑])$/u.test(separator)) return null;
      }
      words.push({ ...original, token });
    }
    lastEnd = token.endMs;
  }
  if (words.length !== lexical.length || words[0].token.startMs !== final.startMs || final.endMs !== lastEnd) return null;
  return { text: final.text, words };
}

function digitWord(word: string, mode: WatchProfile['mode']): number {
  const en = mode === 'hi-IN' ? -1 : EN_DIGITS.indexOf(word);
  return en >= 0 || mode === 'en-IN' ? en : HI_DIGITS.indexOf(word);
}

function readId(raw: string, parts: readonly string[], expected: string, mode: WatchProfile['mode']): boolean {
  if (canonicalId(raw) === expected) return true;
  if (!/^\d+$/u.test(expected) || !/^[A-Za-zＡ-Ｚａ-ｚ\u0900-\u097F \-‐‑]+$/u.test(raw)) return false;
  const digits = parts.map((word) => digitWord(word, mode));
  if (digits.every((digit) => digit >= 0)) return digits.join('') === expected;
  if (mode === 'hi-IN' || parts.length > 2) return false;
  // Only unambiguous spoken English cardinals up to 99. A longer sequence
  // such as "one forty seven" cannot collapse to the final two words.
  const teen = EN_TEENS.indexOf(parts[0]);
  if (teen >= 0) return parts.length === 1 && String(teen + 10) === expected;
  const tens = EN_TENS.indexOf(parts[0]);
  const unit = parts.length === 1 ? 0 : EN_DIGITS.indexOf(parts[1]);
  return tens >= 0 && (parts.length === 1 || unit > 0) && String((tens + 2) * 10 + unit) === expected;
}

function equalAt(words: Word[], from: number, pattern: readonly string[]): boolean {
  return pattern.every((word, index) => words[from + index]?.word === word);
}

function filler(word: string, mode: WatchProfile['mode']): boolean {
  return (mode !== 'hi-IN' && EN_FILLER.has(word)) || (mode !== 'en-IN' && HI_FILLER.has(word));
}

function allFillers(words: Word[], from: number, to: number, mode: WatchProfile['mode'], id: string): boolean {
  return to >= from && to - from <= 6 && words.slice(from, to).every(({ word }) => word !== id && filler(word, mode));
}

function distinctTimingExceptId(words: Word[], fromId = -1, toId = -1): boolean {
  return words.every(({ token }, index) => index === 0 || words[index - 1].token !== token ||
    (index > fromId && index < toId));
}

function decision(segment: Segment, fromId = -1, toId = -1): WatchDecision {
  const { text, words } = segment;
  const first = words[0];
  const last = words.at(-1)!;
  const strong = words.every(({ token }, index) => typeof token.confidence === 'number' &&
    Number.isFinite(token.confidence) && token.confidence <= 1 &&
    token.confidence >= (index >= fromId && index < toId ? 0.90 : 0.85));
  return {
    status: strong ? 'candidate' : 'review',
    reason: strong ? 'exact-timed-watch' : 'weak-watch-evidence',
    utterance: text.slice(first.start, last.end),
    span: [first.token.startMs, last.token.endMs],
  };
}

// Fail closed: the entire contiguous evidence must be the declared pattern.
// We cannot infer clause or speaker ownership from punctuation/co-occurrence.
function match(profile: WatchProfile, segment: Segment): WatchDecision | null {
  const { words, text } = segment;
  const n = words.length;
  if (profile.kind === 'phrase') {
    return n === profile.cueTokens.length && equalAt(words, 0, profile.cueTokens) && distinctTimingExceptId(words)
      ? decision(segment) : null;
  }

  if (/[,，]/u.test(text.normalize('NFKC')) || hasLabelledLetterCode(words.map(({ word }) => word))) return null;
  const context = profile.contextTokens;
  const key = profile.cueTokens[0];
  const spaceAt = (index: number) => index === 0 || index === n ||
    /^ +$/u.test(text.slice(words[index - 1].end, words[index].start).normalize('NFKC'));
  const idAt = (from: number, to: number) => {
    if (to <= from || to - from > 12 || !spaceAt(from) || !spaceAt(to) ||
        !distinctTimingExceptId(words, from, to)) return false;
    const idWords = words.slice(from, to);
    const parts = idWords.map(({ word }) => word);
    const displayed = text.slice(words[from].start, words[to - 1].end);
    const timed = [...new Set(idWords.map(({ token }) => token))].map(({ text }) => text).join(' ');
    return readId(displayed, parts, key, profile.mode) && readId(timed, parts, key, profile.mode);
  };
  const matches: [number, number][] = [];
  for (let gap = 0; gap <= 6; gap++) {
    const after = context.length + gap;
    if (after < n && equalAt(words, 0, context) && allFillers(words, context.length, after, profile.mode, key) && idAt(after, n)) {
      matches.push([after, n]);
    }
    const before = n - context.length - gap;
    if (before > 0 && equalAt(words, n - context.length, context) &&
        allFillers(words, before, n - context.length, profile.mode, key) && idAt(0, before)) {
      matches.push([0, before]);
    }
  }
  return matches.length === 1 ? decision(segment, ...matches[0]) : null;
}

export function createWatchMatcher(profile: WatchProfile, initialEpoch: string) {
  let epoch = initialEpoch;
  let lastEnd = -1;
  const seen = new Set<string>();
  return {
    accept(final: FinalResult): WatchDecision {
      if (final.epoch !== epoch) return quiet('wrong-epoch');
      if (typeof final.id !== 'string' || !final.id || final.id.length > 128 || seen.has(final.id)) {
        return quiet('invalid-or-duplicate-result-id');
      }
      if (seen.size >= MAX_IDS) return quiet('result-budget-exhausted');
      seen.add(final.id);
      const current = segmentOf(final);
      if (!current || final.startMs < lastEnd) return quiet('invalid-or-stale-timing');
      lastEnd = final.endMs;

      // FinalResult has no speaker or cross-result clause provenance. Gap alone
      // does not justify linking evidence to text from a different final.
      return match(profile, current) ?? quiet('no-exact-watch');
    },
    clearPending(): void { /* No text survives a final. Kept for gateway evidence-gap handling. */ },
    resetEpoch(nextEpoch: string): void {
      if (nextEpoch !== epoch) {
        epoch = nextEpoch;
        lastEnd = -1;
        seen.clear();
      }
    },
  };
}
