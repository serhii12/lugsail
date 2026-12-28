// Ends a command that a person runs. The message is a sentence for the person, and never holds a secret.
export class Stop extends Error {
  override readonly name = "Stop";
}
