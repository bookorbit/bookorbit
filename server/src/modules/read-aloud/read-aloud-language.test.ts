import { languageSubtagOf, READ_ALOUD_LANGUAGES, READ_ALOUD_QUARTZNET_LANGUAGES, readAloudModelFor, readAloudWorkerModels } from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

describe('languageSubtagOf', () => {
  it.each([
    ['English', 'en'],
    ['english', 'en'],
    ['en', 'en'],
    ['en-US', 'en'],
    ['eng', 'en'],
    ['ja-jp', 'ja'],
    ['Spanish', 'es'],
    ['español', 'es'],
    ['Deutsch', 'de'],
    ['ger', 'de'],
  ])('reads %s as %s', (value, code) => {
    expect(languageSubtagOf(value)).toBe(code);
  });

  it('names nothing for empty, undetermined and unrecognised values', () => {
    for (const value of [null, undefined, '', '  ', 'und', 'UND', 'mul', 'zxx', 'Klingon', 'not a language']) {
      expect(languageSubtagOf(value)).toBeNull();
    }
  });

  it('matches names of languages the request list does not offer when asked to', () => {
    expect(languageSubtagOf('Faroese')).toBeNull();
    expect(languageSubtagOf('Faroese', READ_ALOUD_QUARTZNET_LANGUAGES)).toBe('fo');
    expect(languageSubtagOf('Kazakh', READ_ALOUD_QUARTZNET_LANGUAGES)).toBe('kk');
  });
});

describe('readAloudModelFor', () => {
  it.each([
    ['en-US', 'quartznet15x5'],
    ['zh-Hant', 'quartznet15x5'],
    ['kk', 'quartznet15x5'],
    ['nl-NL', 'mms'],
    ['nb-NO', 'mms'],
    ['fil', 'mms'],
    ['not a tag', 'mms'],
  ])('aligns %s with %s', (language, model) => {
    expect(readAloudModelFor(language)).toBe(model);
  });

  it('reads Norwegian Bokmal and Filipino metadata as languages MMS is offered for', () => {
    for (const [value, code] of [
      ['Norwegian Bokmål', 'nb'],
      ['nb-NO', 'nb'],
      ['Filipino', 'fil'],
      ['tl', 'fil'],
      ['Dutch', 'nl'],
    ]) {
      expect(languageSubtagOf(value, READ_ALOUD_LANGUAGES)).toBe(code);
    }
  });
});

describe('readAloudWorkerModels', () => {
  it('treats a worker that reports no models, or nonsense, as QuartzNet only', () => {
    expect(readAloudWorkerModels({})).toEqual(['quartznet15x5']);
    expect(readAloudWorkerModels({ models: 'mms' as never })).toEqual(['quartznet15x5']);
    expect(readAloudWorkerModels({ models: ['quartznet15x5', 'mms', 'whisper' as never] })).toEqual(['quartznet15x5', 'mms']);
  });
});
