import { Logger } from '@nestjs/common';

import { BookChangesService } from './book-changes.service';

describe('BookChangesService', () => {
  it('tells every listener until it stops', () => {
    const changes = new BookChangesService();
    const first = vi.fn();
    const second = vi.fn();
    const stop = changes.listen(first);
    changes.listen(second);

    changes.notify({ bookIds: [1] });
    stop();
    changes.notify({ userId: 2 });

    expect(first).toHaveBeenCalledExactlyOnceWith({ bookIds: [1] });
    expect(second.mock.calls).toEqual([[{ bookIds: [1] }], [{ userId: 2 }]]);
  });

  it('keeps a failing listener away from the writer and the other listeners', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const changes = new BookChangesService();
    const healthy = vi.fn();
    changes.listen(() => {
      throw new Error('boom');
    });
    changes.listen(healthy);

    expect(() => changes.notify({ everyone: true })).not.toThrow();
    expect(healthy).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
