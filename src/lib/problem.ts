/** An expected failure. Its message is a plain sentence, safe to show. */
export class Problem extends Error {
  constructor(
    message: string,
    /** The server no longer accepts the key: the person must connect again. */
    readonly signedOut = false,
  ) {
    super(message);
    this.name = 'Problem';
  }
}

/** The server did not answer, or something in front of it says it is off. Trying later may work as it is. */
export class Unreachable extends Problem {}
