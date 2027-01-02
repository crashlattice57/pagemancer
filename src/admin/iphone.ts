/** Only an iPhone and an iPad know this style, and every browser there is Safari underneath. */
export const onIphone = (): boolean => !!globalThis.CSS?.supports?.('-webkit-touch-callout', 'none');

/**
 * An iPhone zooms in on a field with small letters when it is tapped, and stays there, so the buttons at the sides
 * end up off the screen. This setting stops that. Two fingers still zoom: an iPhone never lets a page forbid it.
 * Other phones do let it, so they are left alone.
 */
export function holdSize(page: Pick<Document, 'querySelector'> = document): void {
  const size = page.querySelector<HTMLMetaElement>('meta[name=viewport]');
  if (size && onIphone() && !/maximum-scale/.test(size.content)) size.content += ', maximum-scale=1';
}
