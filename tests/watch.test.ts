import { describe, expect, it } from 'vitest';
import { parseWatch } from '../src/domain/watch-profile';
import { createWatchMatcher } from '../src/domain/watch';
import type { FinalResult, Mode, WatchInput } from '../src/shared/protocol';

const phrase: WatchInput = { kind: 'phrase', cue: 'Group B now boarding' };
const contextual: WatchInput = { kind: 'context-id', cue: '47', context: 'now serving' };

function final(text: string, startMs = 0, id = String(startMs), epoch = 'current'): FinalResult {
  const words = text.match(/[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu) ?? [];
  const tokens = words.map((text, index) => ({
    text, startMs: startMs + index * 200, endMs: startMs + (index + 1) * 200, confidence: 0.98,
  }));
  return { id, epoch, text, startMs, endMs: tokens.at(-1)?.endMs ?? startMs, tokens };
}

function watch(input: WatchInput = contextual, mode: Mode = 'en-IN') {
  const profile = parseWatch(input, mode);
  if (!profile) throw new Error('valid fixture watch rejected');
  return createWatchMatcher(profile, 'current');
}

describe('parseWatch', () => {
  it('preserves original cue, mode, contextual tokens, prefix and leading zero', () => {
    expect(parseWatch(phrase, 'en-IN')).toMatchObject({
      kind: 'phrase', cue: 'Group B now boarding', mode: 'en-IN', cueTokens: ['group', 'b', 'now', 'boarding'],
    });
    expect(parseWatch({ ...contextual, cue: '6E ०२१४' }, 'multi')).toMatchObject({
      kind: 'context-id', cue: '6E ०२१४', context: 'now serving', mode: 'multi',
      cueTokens: ['6e0214'], contextTokens: ['now', 'serving'],
    });
  });

  it.each([
    null, [], { kind: 'phrase', cue: '47' }, { kind: 'phrase', cue: '47 48' },
    { kind: 'phrase', cue: '!!!' }, { kind: 'phrase', cue: 'hello' },
    { kind: 'phrase', cue: 'one two three four five six seven eight nine' },
    { kind: 'phrase', cue: 'x '.repeat(40) + 'x' },
    { ...contextual, cue: '4' }, { ...contextual, cue: '0123456789012' },
    { ...contextual, cue: '47#4' }, { ...contextual, context: '!' }, { ...contextual, context: 'serving' },
    { ...contextual, context: 'now now' }, { ...contextual, context: '47 48' },
    { ...contextual, context: 'now serving 48' }, { ...contextual, context: 'boarding group B' },
    { ...contextual, context: 'now serving forty eight' },
    { ...contextual, cue: 'BB' }, { ...contextual, cue: 'ＶＩＰ' },
    { ...contextual, context: 'now serving group BB' }, { ...contextual, context: 'now serving code zz' },
    { ...contextual, cue: '④⑦' }, { ...contextual, cue: '4⁷' },
    { ...phrase, cue: 'Group B boarding only when called' },
    { ...phrase, cue: 'Group B boards once seats open' },
    { ...phrase, cue: 'The sign reads Group B now boarding' },
    { ...phrase, cue: 'Group B boards WHEN seats open' },
    { ...phrase, cue: "Group B isn't boarding" }, { ...phrase, cue: 'Group B now boarding?' },
    { ...phrase, cue: "'Group B now boarding'" }, { ...phrase, cue: 'Is Group B now boarding' },
    { ...contextual, context: 'now ' + 's'.repeat(77) }, { kind: 'context-id', cue: '47' },
  ])('rejects invalid or unsupported input %j', (input) => {
    expect(parseWatch(input, 'en-IN')).toBeNull();
  });
});

describe('scope and exact words', () => {
  it('uses original matched words and returns only a clip-dependent candidate', () => {
    expect(watch(phrase).accept(final('  GROUP B, now boarding.  '))).toEqual({
      status: 'candidate', reason: expect.any(String), utterance: 'GROUP B, now boarding', span: [0, 800],
    });
  });

  it.each(['Group D now boarding.', 'Group BB now boarding.', 'Group B now boarding?',
    'Is Group B now boarding', 'Group B isn’t now boarding', '“Group B now boarding”',
    'If Group B now boarding wait', 'Group B now boarding, not Group B', 'Group B now boarding Group D',
    'Group B. Now boarding'])('fails quiet on unsafe phrase scope: %s', (line) => {
    expect(watch(phrase).accept(final(line)).status).toBe('silence');
  });

  it.each(['Now serving 47', '47 is now serving', 'Now serving the next number 47',
    'Now serving ४७', 'Now serving four seven', 'Now serving forty-seven',
    'Now serving with the next number is code 47'])('accepts closed ID context: %s', (line) => {
    expect(watch().accept(final(line)).status).toBe('candidate');
  });

  it('supports exact Hindi context, declared Hindi fillers, and Devanagari digits', () => {
    expect(watch({ ...contextual, context: 'अभी बुला' }, 'hi-IN').accept(final('अभी बुला नंबर ४७।')).status)
      .toBe('candidate');
    expect(watch({ ...contextual, context: 'अभी बुला' }, 'hi-IN').accept(final('अभी बुला नंबर चार सात।')).status)
      .toBe('candidate');
  });

  it.each(['counter 47 is closed', 'now serving 147', 'now serving 470000', 'now serving 047', '47',
    '47 is closed now serving 48', 'counter 47; now serving', '47 now serving 48',
    'now serving 48 not 47', 'now serving 47?', 'now serving not 47', 'if now serving 47',
    'now serving 47 and not 48', 'now serving counter 47', 'now serving number 48 and 47',
    'now serving the next number is the next number 47', 'now serving four seven zero',
    'now serving one forty seven', 'now serving ４７８', 'now serving -47', 'now serving - 47',
    'now serving-47', 'now serving 47-now serving', 'now serving 47.0', 'now serving 47/48',
    'now serving ④⑦', 'now serving 4⁷', 'now serving fᵒur seven', 'now serving 48 47'])('fails quiet on unsafe ID scope: %s', (line) => {
    expect(watch().accept(final(line)).status).toBe('silence');
  });

  it('requires separate timing for separate phrase/context words, but allows a single compound contextual ID', () => {
    const phraseResult = final('Group B now-boarding');
    phraseResult.tokens.splice(2, 2, { text: 'now-boarding', startMs: 400, endMs: 800, confidence: 0.98 });
    expect(watch(phrase).accept(phraseResult).status).toBe('silence');
    const contextResult = final('now-serving 47');
    contextResult.tokens.splice(0, 2, { text: 'now-serving', startMs: 0, endMs: 400, confidence: 0.98 });
    expect(watch().accept(contextResult).status).toBe('silence');
    const compoundId = final('now serving forty-seven');
    compoundId.tokens.splice(2, 2, { text: 'forty-seven', startMs: 400, endMs: 800, confidence: 0.98 });
    expect(watch().accept(compoundId).status).toBe('candidate');
  });

  it.each(['Group B boarding only when called', 'Group B boards once seats open', 'The sign reads Group B now boarding'])
    ('rejects unsupported scope even with a preconstructed profile: %s', (cue) => {
      const listener = createWatchMatcher({
        kind: 'phrase', mode: 'en-IN', cue, cueTokens: cue.toLowerCase().split(' '),
      }, 'current');
      expect(listener.accept(final(cue)).status).toBe('silence');
    });

  it('never treats a labelled competing letter cue as contextual evidence, even with a preconstructed profile', () => {
    const listener = createWatchMatcher({
      kind: 'context-id', mode: 'en-IN', cue: '47', cueTokens: ['47'],
      context: 'now serving group BB', contextTokens: ['now', 'serving', 'group', 'bb'],
    }, 'current');
    expect(listener.accept(final('now serving group BB 47')).status).toBe('silence');
  });

  it('never drops a typed prefix or leading zero, nor changes digit order', () => {
    const input = { ...contextual, cue: '6E 0214' };
    for (const line of ['Now serving 0214', 'Now serving 6E 214', 'Now serving 6E 0241']) {
      expect(watch(input).accept(final(line)).status).toBe('silence');
    }
    expect(watch(input).accept(final('Now serving 6E 0214')).status).toBe('candidate');
    expect(watch(input).accept(final('Now serving 6Е 0214')).status).toBe('silence'); // Cyrillic Е
    expect(watch(input).accept(final('Now serving -6E 0214')).status).toBe('silence');
    expect(watch({ ...contextual, cue: '047' }).accept(final('Now serving zero four seven')).status).toBe('candidate');
  });
});

describe('timed evidence and epoch boundaries', () => {
  it('requires threshold confidence on every relevant word and validates the timed transcript', () => {
    const weakId = final('now serving 47');
    weakId.tokens[2].confidence = 0.89;
    expect(watch().accept(weakId).status).toBe('review');
    const weakContext = final('now serving 47');
    weakContext.tokens[0].confidence = 0.84;
    expect(watch().accept(weakContext).status).toBe('review');
    const atFloor = final('now serving 47');
    atFloor.tokens[2].confidence = 0.90;
    atFloor.tokens[0].confidence = 0.85;
    expect(watch().accept(atFloor).status).toBe('candidate');
    const missing = final('now serving 47');
    missing.tokens.splice(1, 1);
    expect(watch().accept(missing).status).toBe('silence');
    const overlap = final('now serving 47');
    overlap.tokens[2].startMs -= 1;
    expect(watch().accept(overlap).status).toBe('silence');
    const contradicted = final('now serving 47');
    contradicted.text = 'now serving 48';
    expect(watch().accept(contradicted).status).toBe('silence');
    const invalidConfidence = final('now serving 47');
    invalidConfidence.tokens[2].confidence = Number.NaN;
    expect(watch().accept(invalidConfidence).status).toBe('silence');
  });

  it.each(['④⑦', '4⁷'])('rejects a disguised raw timed ID %s against decimal display text', (timedId) => {
    const result = final('now serving 47');
    result.tokens[2].text = timedId;
    expect(watch().accept(result).status).toBe('silence');
  });

  it('checks timed ID spelling from the original tokens but accepts supported display/provider script differences', () => {
    const disguisedAlias = final('now serving four seven');
    disguisedAlias.tokens[2].text = 'fᵒur';
    expect(watch().accept(disguisedAlias).status).toBe('silence');
    const supportedNumeric = final('now serving 47');
    supportedNumeric.tokens[2].text = '४７';
    expect(watch().accept(supportedNumeric).status).toBe('candidate');
    const disguisedPrefix = final('now serving A47');
    disguisedPrefix.tokens[2].text = 'ᴬ47';
    expect(watch({ ...contextual, cue: 'A47' }).accept(disguisedPrefix).status).toBe('silence');
  });

  it('never joins finals: an adjacent decoy can be an unrelated clause or different speaker', () => {
    const listener = watch();
    expect(listener.accept(final('now serving', 0)).status).toBe('silence');
    expect(listener.accept(final('now serving 47', 200, 'old-id', 'old')).status).toBe('silence');
    expect(listener.accept(final('number 47', 500)).status).toBe('silence');
    expect(listener.accept(final('now serving 47', 1000)).status).toBe('candidate');
  });

  it('does not stitch phrase, spoken ID or three-final fragments', () => {
    const listener = watch(phrase);
    expect(listener.accept(final('Group B')).status).toBe('silence');
    expect(listener.accept(final('now boarding', 450)).status).toBe('silence');
    const id = watch();
    expect(id.accept(final('now serving four')).status).toBe('silence');
    expect(id.accept(final('seven', 650)).status).toBe('silence');
    const three = watch();
    expect(three.accept(final('now')).status).toBe('silence');
    expect(three.accept(final('serving', 250)).status).toBe('silence');
    expect(three.accept(final('47', 500)).status).toBe('silence');
  });

  it('does not stitch the reverse contextual pattern', () => {
    const listener = watch();
    expect(listener.accept(final('47 is now')).status).toBe('silence');
    expect(listener.accept(final('serving.', 850)).status).toBe('silence');
    const ended = watch();
    expect(ended.accept(final('47.')).status).toBe('silence');
    expect(ended.accept(final('now serving', 300)).status).toBe('silence');
  });

  it('rejects overlong evidence and excessive timing gaps inside a final', () => {
    const wideGap = final('now serving 47');
    wideGap.tokens[2].startMs += 1201;
    wideGap.tokens[2].endMs = wideGap.endMs += 1201;
    expect(watch().accept(wideGap).status).toBe('silence');
    const wideEvidence = final('now serving 47');
    wideEvidence.tokens[2].endMs = wideEvidence.endMs = 12_001;
    expect(watch().accept(wideEvidence).status).toBe('silence');
  });

  it('invalid, intervening and duplicate finals cannot create attribution', () => {
    const first = final('now serving');
    for (const interruption of [first, final('something else', 400), { ...final('unsupported', 400), tokens: [] }]) {
      const listener = watch();
      listener.accept(first);
      expect(listener.accept(interruption).status).toBe('silence');
      expect(listener.accept(final('47', 1000)).status).toBe('silence');
    }
  });

  it('does not carry a fragment on evidence gap or epoch reset; fresh IDs can still produce candidates', () => {
    const listener = watch();
    listener.accept(final('now serving'));
    listener.clearPending();
    expect(listener.accept(final('47', 500)).status).toBe('silence');
    listener.accept(final('now serving', 800));
    listener.resetEpoch('resumed');
    expect(listener.accept(final('47', 1300, 'tail', 'resumed')).status).toBe('silence');
    const first = final('now serving 47', 2000, 'same', 'resumed');
    expect(listener.accept(first).status).toBe('candidate');
    expect(listener.accept(first).status).toBe('silence');
    expect(listener.accept(final('now serving 47', 3000, 'fresh', 'resumed')).status).toBe('candidate');
  });
});
