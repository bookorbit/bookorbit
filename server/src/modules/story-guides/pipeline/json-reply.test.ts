import { AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { askForJson, firstJsonObject, leadingJsonList, parseJsonReply } from './json-reply';
import { fakeStepContext } from './step-context.testing';

describe('firstJsonObject', () => {
  it('reads the first object, past prose and fences around it', () => {
    expect(firstJsonObject('Here it is:\n```json\n{"a": [1, {"b": "}"}]}\n```\nand {"c": 2}')).toEqual({ a: [1, { b: '}' }] });
  });

  it('keeps braces and escaped quotes inside strings', () => {
    expect(firstJsonObject('{"quote": "he said \\"{no}\\" twice"}')).toEqual({ quote: 'he said "{no}" twice' });
  });

  it('is null for no object, an unclosed one, or one that does not parse', () => {
    expect(firstJsonObject('no json here')).toBeNull();
    expect(firstJsonObject('{"a": 1')).toBeNull();
    expect(firstJsonObject('{a: 1}')).toBeNull();
  });
});

describe('parseJsonReply', () => {
  it('repairs trailing commas only when the reply does not parse as it is', () => {
    expect(parseJsonReply('{"groups": [{"ids": [9,], "from": 3,},]}')).toEqual({ groups: [{ ids: [9], from: 3 }] });
    expect(parseJsonReply('{"text": "a,]"}')).toEqual({ text: 'a,]' });
  });
});

describe('leadingJsonList', () => {
  it('reads a reply that is a list, past prose and a fence around it', () => {
    expect(leadingJsonList('[{"a": 1}, {"b": "]"}]')).toEqual([{ a: 1 }, { b: ']' }]);
    expect(leadingJsonList('Here it is:\n```json\n[1, 2]\n```')).toEqual([1, 2]);
    expect(leadingJsonList('[]')).toEqual([]);
  });

  it('repairs a trailing comma only when the list does not parse as it is', () => {
    expect(leadingJsonList('[{"a": 1,},]')).toEqual([{ a: 1 }]);
    expect(leadingJsonList('["a,]"]')).toEqual(['a,]']);
  });

  it('is null when an object comes first, or the list is unclosed, cut short or not JSON', () => {
    expect(leadingJsonList('{"items": [1]}')).toBeNull();
    expect(leadingJsonList('The object {"a": 1} and the list [2]')).toBeNull();
    expect(leadingJsonList('no list here')).toBeNull();
    expect(leadingJsonList('[{"a": 1}')).toBeNull();
    expect(leadingJsonList('The names are [Clara, Anatoly].')).toBeNull();
  });
});

describe('askForJson', () => {
  const request = { user: 'u', maxOutputTokens: 10, effort: 'medium' as const };
  const read = (answer: Record<string, unknown>) => (Array.isArray(answer.items) ? answer.items : null);

  it('asks once more after an answer it cannot read', async () => {
    const ctx = fakeStepContext({}, (_, index) => (index === 0 ? 'not json' : '{"items": [1]}'));
    await expect(askForJson(ctx, request, read)).resolves.toEqual([1]);
    expect(ctx.requests).toHaveLength(2);
  });

  it('leaves the unit out as invalid-json after two', async () => {
    const ctx = fakeStepContext({}, () => '{"other": true}');
    const error = await askForJson(ctx, request, read).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiUnitSkipped);
    expect(error).toMatchObject({ reason: 'invalid-json' });
    expect(ctx.requests).toHaveLength(2);
  });

  it('passes a client error on without asking again', async () => {
    const ctx = fakeStepContext({}, () => new Error('network'));
    await expect(askForJson(ctx, request, read)).rejects.toThrow('network');
    expect(ctx.requests).toHaveLength(1);
  });

  describe('with a list key', () => {
    it('reads a bare list as if it were wrapped, without asking again', async () => {
      const ctx = fakeStepContext({}, () => '[1, 2]');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([1, 2]);
      expect(ctx.requests).toHaveLength(1);
    });

    it('reads a bare empty list, which has no object in it', async () => {
      const ctx = fakeStepContext({}, () => '```json\n[]\n```');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([]);
    });

    it('leaves an answer the reader already takes alone', async () => {
      const ctx = fakeStepContext({}, () => '{"items": [1]} [2]');
      await expect(askForJson(ctx, request, read, 'items')).resolves.toEqual([1]);
    });

    it('still leaves the unit out when the reply is not a list or is wrapped under another key', async () => {
      for (const reply of ['{"other": [1]}', 'no json', '[1', 'Names: [a, b]']) {
        const ctx = fakeStepContext({}, () => reply);
        await expect(askForJson(ctx, request, read, 'items')).rejects.toMatchObject({ reason: 'invalid-json' });
        expect(ctx.requests).toHaveLength(2);
      }
    });

    it('does not read a bare list unless the step names its key', async () => {
      const ctx = fakeStepContext({}, () => '[1, 2]');
      await expect(askForJson(ctx, request, read)).rejects.toMatchObject({ reason: 'invalid-json' });
    });
  });
});
