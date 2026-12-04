import { FASTIFY_ROUTE_CONFIG_METADATA } from '@nestjs/platform-fastify/constants.js';

import { StoryGuideFilesController } from './story-guide-files.controller';

describe('StoryGuideFilesController', () => {
  it('sends a guide file as it is, so that a browser saves the packed file', () => {
    expect(Reflect.getMetadata(FASTIFY_ROUTE_CONFIG_METADATA, StoryGuideFilesController.prototype.file)).toEqual({ compress: false });
  });
});
