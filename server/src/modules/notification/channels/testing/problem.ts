import { InvalidDestinationError } from '../channel-adapter';

/** As `checked` calls an adapter: what it throws at once is a rejection too. */
export const called = <T>(run: () => T | Promise<T>): Promise<T> => Promise.resolve().then(run);

/** Which setting was refused, and as what. Null when none was. */
export async function problem(run: () => unknown): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (!(error instanceof InvalidDestinationError)) throw error;
    return `${error.errorCode} ${error.field}`;
  }
}
