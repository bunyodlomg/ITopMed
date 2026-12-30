/** Typed straight quotes around a name ("X") as printed ones (“X”); a single mark stays as typed. */
export const printedQuotes = (s: string) => s.replace(/"([^"]+)"/g, "“$1”");
