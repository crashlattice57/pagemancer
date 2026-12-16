/** The product's name and mark, kept in one place. */
export const PRODUCT = 'Pagemancer';

/**
 * The mark as an SVG document: a tilted wizard's hat over a line of text and its cursor.
 * `id` keeps the gradient apart when several are on one page.
 */
export function markSvg(id = 'pm'): string {
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><defs><linearGradient id='${id}' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#7c3aed'/><stop offset='.55' stop-color='#4f46e5'/><stop offset='1' stop-color='#2563eb'/></linearGradient></defs><rect width='24' height='24' rx='6.5' fill='url(#${id})'/><g transform='rotate(-10 12 12) translate(0 -1.6)'><path d='M7.1 16.700C7.900 12.500 9.500 8.700 12.500 6.300c1.300-1.050 3.100-1.900 4.900-1.300-1.250.4-2.050 1.300-2.350 2.500 1.200 2.500 1.900 5.700 2 9.200z' fill='#fff'/><ellipse cx='12' cy='17.400' rx='8.100' ry='2.200' fill='#fff'/><path d='M7.500 15.300c2.900 1.150 6.300 1.150 9.500 0l-.15-1.900c-3 1.050-6.100 1.050-8.900 0z' fill='#fbbf24'/></g><path d='M6.200 20.600h8.200' stroke='#fff' stroke-width='1.300' stroke-linecap='round' opacity='.55'/><path class='cur' d='M16.300 19.300v2.600' stroke='#fde68a' stroke-width='1.300' stroke-linecap='round'/><path class='tw' d='M19.300 4l.66 1.540 1.540.66-1.540.66-.66 1.540-.66-1.540-1.540-.66 1.540-.66z' fill='#fde68a'/></svg>`;
}
