// `message` is shown to people as it is, so it is always a plain sentence.
export class LastGoodTakeError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'LastGoodTakeError'
    this.code = code
    Object.assign(this, details)
  }
}
