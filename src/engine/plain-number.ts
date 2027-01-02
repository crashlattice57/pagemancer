/** A number the way code writes it, from the way a person types it: "1,250" is 1250. Null when it is not one. */
export function plainNumber(text: string): string | null {
  const digits = text.trim().replace(/^[$€£]\s*/, '').replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
  return /^(?:0|[1-9]\d{0,14})(?:\.\d{1,10})?$/.test(digits) ? digits : null;
}

/** A new number, shown the way the page showed the old one: "1,250" becomes "1,300", and "24.50" becomes "26.00". */
export function numberLike(shown: string, text: string): string {
  const digits = plainNumber(text);
  if (digits === null) return text.trim();
  const [whole, part = ''] = digits.split('.');
  const places = shown.split('.')[1]?.length ?? 0;
  const plain = /^\d{4,}/.test(shown);
  return (plain ? whole : whole.replace(/\B(?=(?:\d{3})+$)/g, ',')) + (places || part ? '.' + part.padEnd(places, '0') : '');
}
