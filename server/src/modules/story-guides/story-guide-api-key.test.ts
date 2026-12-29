import { MetadataScanner } from '@nestjs/core';
import { METHOD_METADATA, MODULE_METADATA } from '@nestjs/common/constants';

import { ALLOW_API_KEY_KEY, INTERACTIVE_ONLY_KEY } from '../../common/decorators/api-key-policy.decorator';
import { BookGenerationController } from '../book-generation/book-generation.controller';
import { StoryEditsController } from '../story-edits/story-edits.controller';
import { StoryGuidesModule } from './story-guides.module';

type Handlers = Array<{ name: string; handler: object }>;

function routesOf(controller: new (...args: never[]) => unknown): Handlers {
  const prototype = controller.prototype as Record<string, unknown>;
  return new MetadataScanner()
    .getAllMethodNames(prototype)
    .map((name) => ({ name, handler: prototype[name] as object }))
    .filter(({ handler }) => typeof handler === 'function' && Reflect.getMetadata(METHOD_METADATA, handler) !== undefined);
}

describe('story guide routes and API keys', () => {
  const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, StoryGuidesModule) as Array<new (...args: never[]) => unknown>;

  it('finds the module controllers it is meant to cover', () => {
    expect(controllers.map((controller) => controller.name).sort()).toEqual([
      'StoryGuideContentController',
      'StoryGuideFixesController',
      'StoryGuidesAdminController',
      'StoryGuidesController',
    ]);
  });

  it.each([
    ['the story guides module', () => controllers],
    ['story edits', () => [StoryEditsController]],
  ])('closes every route of %s to API keys, with no handler opening one again', (_name, controllersOf) => {
    for (const controller of controllersOf()) {
      expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, controller), controller.name).toBe(true);
      for (const { name, handler } of routesOf(controller)) {
        expect(Reflect.getMetadata(ALLOW_API_KEY_KEY, handler), `${controller.name}.${name}`).toBeUndefined();
      }
    }
  });

  it('closes book generation to API keys, but for the read-aloud queue and the batch result', () => {
    expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, BookGenerationController)).toBe(true);
    const open = routesOf(BookGenerationController)
      .filter(({ handler }) => Reflect.getMetadata(ALLOW_API_KEY_KEY, handler) === true)
      .map(({ name }) => name)
      .sort();
    expect(open).toEqual(['queueReadAlouds', 'result']);
  });
});
