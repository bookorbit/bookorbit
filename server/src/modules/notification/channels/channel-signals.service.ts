import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';

/** A message was added that can go out now. */
export const CHANNEL_QUEUED = 'queued';
/** A channel was made, changed, paused or deleted. */
export const CHANNEL_CHANGED = 'changed';

/**
 * What the parts of this feature tell each other. The bell calls the dispatcher and the worker
 * writes to the bell, so the two never hold each other. In process only: another server notices
 * within the worker's tick and the dispatcher's cache time.
 */
@Injectable()
export class ChannelSignals extends EventEmitter {
  queued(): void {
    this.emit(CHANNEL_QUEUED);
  }

  changed(): void {
    this.emit(CHANNEL_CHANGED);
  }
}
