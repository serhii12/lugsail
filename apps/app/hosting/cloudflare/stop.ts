// The message never holds a secret.
export class Stop extends Error {
  override readonly name = "Stop";
}
