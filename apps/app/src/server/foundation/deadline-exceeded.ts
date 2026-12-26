// The error of work that did not end before the deadline of its request.

export class DeadlineExceeded extends Error {
  override readonly name = "DeadlineExceeded";

  constructor() {
    super("The request ran out of time");
  }
}
