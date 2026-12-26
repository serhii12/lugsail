// Numbers, money, dates and lists, written the way a language writes them.

export interface Format {
  readonly number: (value: number, options?: Intl.NumberFormatOptions) => string;
  // The amount in whole units, such as 12.5 dollars, and the currency of the payment.
  readonly money: (amount: number, currency: string) => string;
  readonly date: (value: Date, options?: Intl.DateTimeFormatOptions) => string;
  readonly list: (items: ReadonlyArray<string>) => string;
}

const knownTimeZone = (timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
};

// Without a time zone, or with one that does not exist, dates are in UTC.
export const formatFor = (language: string, timeZone = "UTC"): Format => ({
  number: (value, options) => new Intl.NumberFormat(language, options).format(value),
  money: (amount, currency) =>
    new Intl.NumberFormat(language, { style: "currency", currency }).format(amount),
  date: (value, options = { dateStyle: "long" }) =>
    new Intl.DateTimeFormat(language, {
      ...options,
      timeZone: knownTimeZone(options.timeZone ?? timeZone),
    }).format(value),
  list: (items) => new Intl.ListFormat(language).format(items),
});
