import { memo } from 'react';

/** Lines in a square of 20. */
const DRAWN = {
  back: 'M12.5 4.5L7 10l5.500 5.500', forward: 'M7.500 4.500L13 10l-5.500 5.500', up: 'M10 13.500V4M6 7.800L10 4l4 3.800M4 13v2.500h12V13', down: 'M10 4v9.500M6 9.700l4 3.800 4-3.800M4 13.500V16h12v-2.500', tick: 'M4.500 10.500l3.500 3.500 7.500-8', close: 'M6 6l8 8M14 6l-8 8',
  fold: 'M3 6.200A1.700 1.700 0 0 1 4.700 4.500h3l1.700 2h5.900A1.700 1.700 0 0 1 17 8.200v5.600a1.700 1.700 0 0 1-1.700 1.700H4.700A1.700 1.700 0 0 1 3 13.800ZM10 9v4M8 11h4', move: 'M3 6.200A1.700 1.700 0 0 1 4.700 4.500h3l1.700 2h5.900A1.700 1.700 0 0 1 17 8.200v5.600a1.700 1.700 0 0 1-1.700 1.700H4.700A1.700 1.700 0 0 1 3 13.800ZM7.500 11h5M10.500 9l2 2-2 2', open: 'M3 6.200A1.700 1.700 0 0 1 4.700 4.500h3l1.700 2h5.900A1.700 1.700 0 0 1 17 8.200v5.600a1.700 1.700 0 0 1-1.700 1.700H4.700A1.700 1.700 0 0 1 3 13.800Z',
  terminal: 'M4.500 6l4 4-4 4M10.500 14.500h5', dots: 'M5 10h.01M10 10h.01M15 10h.01', pen: 'M4 16l.8-3.200L13 4.600l2.400 2.400-8.200 8.200ZM11.500 6.100l2.400 2.400', bin: 'M4.500 6h11M8 6V4.300h4V6M6 6l.7 10h6.600L14 6', rows: 'M4 6h12M4 10h12M4 14h12', tiles: 'M4.500 4.500h4v4h-4ZM11.500 4.500h4v4h-4ZM4.500 11.500h4v4h-4ZM11.500 11.500h4v4h-4Z',
  hide: 'M4.500 7.500L10 13l5.500-5.500', full: 'M11.500 4H16v4.500M8.500 16H4v-4.500', unfull: 'M8.500 4v4.500H4M11.500 16v-4.500H16',
  home: 'M4 9.500L10 4.500l6 5V16H4Z', desktop: 'M3.500 5h13v8.500h-13ZM8 16h4', documents: 'M6 3.500h5.500L15 7v9.500H6ZM11.500 3.500V7H15', downloads: 'M10 4v9.500M6 9.700l4 3.800 4-3.800M4 13.500V16h12v-2.500', pictures: 'M3.500 5h13v10.500h-13ZM5 14l3.500-4 2.500 2.500 1.500-1.500 2.500 3', movies: 'M3.500 5.500h13v9h-13ZM8.500 8l3.500 2-3.500 2Z',
  star: 'M10 3.300l2.100 4.300 4.700.7-3.400 3.300.8 4.700L10 14.100l-4.200 2.200.8-4.700L3.200 8.300l4.700-.7Z', higher: 'M10 16V4.500M5.500 9L10 4.500 14.500 9', lower: 'M10 4v11.500M5.500 11l4.500 4.500 4.500-4.500',
  chip: 'M6 6h8v8H6ZM8.500 3v3M11.500 3v3M8.500 14v3M11.500 14v3M3 8.500h3M3 11.500h3M14 8.500h3M14 11.500h3', memory: 'M3 6.500h14v7H3ZM6.500 9v2M10 9v2M13.500 9v2M5.500 13.500V16M10 13.500V16M14.500 13.500V16', battery: 'M3 7h12v6.500H3ZM17 9v2.500', traffic: 'M7 16V4.500M4 7.500l3-3 3 3M13 4v11.500M10 12.500l3 3 3-3', plug: 'M7.500 3.500v4M12.500 3.500v4M5.500 7.500h9V10a4.500 4.500 0 0 1-9 0ZM10 14.500V17',
  alert: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 6.500v4.200M10 13.500h.01', leap: 'M4 15.500V12a4 4 0 0 1 4-4h7.500M12 4.500L15.500 8 12 11.500',
  less: 'M5 10h10', more: 'M5 10h10M10 5v10', play: 'M6.500 4.500l9 5.500-9 5.500Z', pause: 'M7 5v10M13 5v10', sound: 'M4 8v4h2.500L10 15V5L6.500 8ZM13 7.500a3.500 3.500 0 0 1 0 5M15 5.500a6.300 6.300 0 0 1 0 9', silent: 'M4 8v4h2.500L10 15V5L6.500 8ZM13 8l4 4M17 8l-4 4',
  book: 'M10 5.500C8.500 4.300 6 4 3 4.200v11c3-.2 5.500.1 7 1.300 1.500-1.200 4-1.500 7-1.300v-11C14 4 11.500 4.300 10 5.500ZM10 5.500v11', find: 'M9 14.500a5.500 5.500 0 1 0 0-11 5.500 5.500 0 0 0 0 11ZM13 13l4 4', sheet: 'M5 3h7l3.500 3.500V17H5ZM8 9.500h5M8 13h5', help: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM8 8.200a2 2 0 1 1 2.800 1.900c-.6.3-.8.6-.8 1.300M10 13.800h.01',
  heading: 'M5 4v12M15 4v12M5 10h10', bold: 'M6 4h5a3 3 0 0 1 0 6H6ZM6 10h6a3 3 0 0 1 0 6H6Z', bullets: 'M8 5h9M8 10h9M8 15h9M3.500 5h.01M3.500 10h.01M3.500 15h.01', check: 'M3.500 3.500h13v13h-13ZM7 10l2.200 2.200L13.500 8', link: 'M8.500 11.500a3 3 0 0 0 4.200 0l2.600-2.600a3 3 0 0 0-4.200-4.200L10 5.800M11.500 8.500a3 3 0 0 0-4.200 0l-2.600 2.600a3 3 0 0 0 4.200 4.200L10 14.200', undo: 'M7 5L3.500 8.500 7 12M4 8.500h8a4 4 0 0 1 0 8H9',
  code: 'M6.500 6L2.500 10l4 4M13.500 6l4 4-4 4M11.300 4.500l-2.600 11', branch: 'M6 7v6M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM14 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM14 9c0 3-4 2.500-7 4', stop: 'M5.500 5.500h9v9h-9Z', again: 'M15.500 7A6.300 6.300 0 1 0 16.300 11M16 3.500V7.300h-3.800', copy: 'M7 7h9v9.500H7ZM13 7V3.500H4V13h3', redo: 'M13 5l3.500 3.500L13 12M16 8.500H8a4 4 0 0 0 0 8h3',
  layers: 'M10 3l7 3.700-7 3.700-7-3.700ZM3 10.200l7 3.700 7-3.700M3 13.500l7 3.700 7-3.700', box: 'M3.5 6.5L10 3l6.5 3.500v7L10 17l-6.500-3.500ZM3.500 6.500L10 10l6.500-3.500M10 10v7', broom: 'M15.500 3.500L10.300 8.700M7.300 7.700l5 5c-1 2.600-3 3.900-6.300 4.300L3 14c.4-3.300 1.700-5.300 4.300-6.300ZM5.200 11.200l3.600 3.600',
  music: 'M8 14.500V5.500l7-1.500v9M8 14.500a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM15 13a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z', cloud: 'M6.500 15a3 3 0 0 1-.3-6 4 4 0 0 1 7.700-.6A3.300 3.300 0 0 1 14 15Z', drive: 'M4 11.500L6 5h8l2 6.500V15H4ZM4 11.500h12M13 13.300h.01', computer: 'M4 11.500L6 5h8l2 6.500V15H4ZM4 11.500h12M13 13.300h.01',
};
export type Drawn = keyof typeof DRAWN;
export const Draw = ({ it }: { it: Drawn }) => <svg viewBox="0 0 20 20" aria-hidden="true" className={it === 'dots' ? 'dots' : undefined}><path d={DRAWN[it]} /></svg>;
const COLORS: [string, RegExp][] = [
  ['#3f9793', /^(jpe?g|png|gif|webp|heic|svg|tiff?|raw|dng|psd|ico|avif)$/], ['#8b6fe0', /^(mov|mp4|m4v|mkv|avi|webm)$/], ['#d9669f', /^(mp3|m4a|wav|aac|flac|aiff?|ogg)$/], ['#d9505f', /^pdf$/], ['#4f9455', /^(csv|xlsx?|numbers|tsv)$/],
  ['#4680d2', /^(docx?|pages|key|pptx?|rtf|odt)$/], ['#a67c3d', /^(zip|gz|tgz|tar|rar|7z|dmg|pkg|iso)$/],
];
export const FolderColour = () => <svg className="defs" aria-hidden="true"><linearGradient id="folder-front" x2="0" y2="1"><stop stopColor="#ffb98f" /><stop offset="1" stopColor="#ff8d50" /></linearGradient></svg>;
/** A folder, or a sheet with the end of the name on it. Their colour has to be somewhere on the page: see FolderColour. */
export const Picture = memo(function Picture({ name, folder }: { name: string; folder: boolean }) {
  if (folder) return <svg className="kind" viewBox="0 0 48 48" aria-hidden="true"><path d="M5 14a4 4 0 0 1 4-4h9a4 4 0 0 1 3 1.400L23.500 14H39a4 4 0 0 1 4 4v14H5Z" fill="#c9602c" /><rect x="5" y="17.500" width="38" height="22" rx="4.200" fill="url(#folder-front)" /></svg>;
  const ext = /[^.]\.(\w{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  return (
    <svg className="kind" viewBox="0 0 48 48" aria-hidden="true">
      <path d="M11 9a4 4 0 0 1 4-4h13l9 9v25a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4Z" fill="#fbf6f3" /><path d="M28 5l9 9h-6a3 3 0 0 1-3-3Z" fill="#d9cfd8" />
      {ext && <><rect x="7" y="23" width={ext.length > 4 ? 29 : 25} height="12.500" rx="3.200" fill={COLORS.find(([, which]) => which.test(ext))?.[0] ?? '#737c91'} /><text x={ext.length > 4 ? 21.5 : 19.5} y={ext.length > 3 ? 31.9 : 32.4} fontSize={ext.length > 3 ? 7.6 : 9} fontWeight="750" textAnchor="middle" fill="#fff">{ext.toUpperCase()}</text></>}
    </svg>
  );
});
