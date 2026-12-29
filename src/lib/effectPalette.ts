// Every kind of drawing Natively uses, in one small picture nobody sees.
//
// The graphics process builds a small program for each new kind of drawing (whenDrawn.ts).
// On a Mac that takes 110 ms each the first time, and it waits for them at the end of every
// piece of the page it draws: 154 programs in about 45 pieces, 5.2 s in which nothing on the
// screen moves, more than half of it with a single one being built. Asked for in one piece
// they are built nine at a time, 17 to 27 ms each (M4, 2026-12-29).
//
// So on the first start on a computer the picture below is drawn under the resting logo. It
// holds what the launcher is drawn with, and what comes later: the overlay, Plans, notices,
// cards, snow. What it leaves out is built when it is first needed, as before.
//
// A program belongs to a shape (rectangle, round corners, path, text), a colour source (plain,
// gradient of up to 4 or up to 8 stops, picture, photo), a way of laying it over what is there,
// a clip, and the kind of picture it is drawn into. Sizes and colours do not matter, with one
// exception: a blur is drawn by one of six programs, by its size (blurKernel).

import { drawGlassOnce } from '../components/glass/glassProgram.ts';
import { whenDrawn, type WhenDrawnOptions } from './whenDrawn.ts';

/** Blurs in CSS px. Between them they need every blur program, on a 1x and on a 2x display. */
export const PALETTE_BLURS = [0.15, 0.3, 0.5, 1, 1.75, 3.5, 8];

/** Which of Skia's blur programs draws a blur of this many device pixels (its BlurUtils.h). */
export function blurKernel(sigma: number): string {
  // More than 4 is drawn smaller first, then blurred by up to 4.
  const radius = Math.ceil(3 * Math.min(sigma, 4));
  const area = (2 * radius + 1) ** 2;
  if (area <= 28) return `2D ${[4, 8, 12, 16, 20, 28].find((n) => area <= n)}`;
  return `1D ${[4, 8, 12, 16, 20, 28].find((n) => radius + 1 <= n)}`;
}

/** Small enough to be drawn in one piece: Chromium waits for the programs of each piece at its end. */
export const SHEET_PX = { width: 400, height: 200 };

/** One drawing and the room it needs, in CSS px. */
type Cell = [html: string, width?: number, height?: number];

const LINE = 'linear-gradient(90deg,#345,#89a)';
const LINE_8 = 'linear-gradient(90deg,#345,#456 20%,#567 40%,#678 60%,#789 80%,#89a)';
const SPOT = 'radial-gradient(circle,#89a,#345)';
// A gradient that is repeated, or stands in an SVG picture, is drawn without the change of colour space.
const TILE = '8px 8px';
const svgUrl = (inside: string) => `url('data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16">${inside}</svg>`).replace(/'/g, '%27')}')`;
const NOISE = svgUrl('<filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".8"/></filter><rect width="24" height="16" filter="url(#n)"/>');
const GREY_NOISE = svgUrl('<filter id="g"><feTurbulence type="fractalNoise" baseFrequency=".8"/><feColorMatrix type="saturate" values="0"/></filter><rect width="24" height="16" filter="url(#g)"/>');
const STOPS = '<stop stop-color="#89a"/><stop offset="1" stop-color="#345"/>', STOPS_8 = '<stop stop-color="#89a"/><stop offset=".2" stop-color="#789"/><stop offset=".4" stop-color="#678"/><stop offset=".6" stop-color="#567"/><stop offset="1" stop-color="#345"/>';
const STOPS_10 = Array.from({ length: 10 }, (_, i) => `<stop offset="${i / 10}" stop-color="#${3 + i % 5}${4 + i % 5}${5 + i % 5}"/>`).join('');
const DRAWN = svgUrl(`<defs><radialGradient id="r">${STOPS}</radialGradient><linearGradient id="l">${STOPS}</linearGradient><linearGradient id="m">${STOPS_8}</linearGradient></defs><rect width="24" height="16" fill="url(#r)"/><rect width="20" height="12" rx="5" fill="url(#r)" opacity=".5"/><rect width="16" height="9" rx="4" fill="url(#l)"/><rect width="12" height="8" rx="3" fill="url(#m)"/>`);
/** A logo in long gradients (Gmail's): a round shape, and one with a dent, which is filled in two steps. */
const LOGO = '<svg width="14" height="14" viewBox="0 0 24 24"><path fill="url(#fx-m)" d="M14 2h8v14a4 4 0 0 1-4 4h-4z"/><path fill="url(#fx-w)" d="M2 4q2-4 5 0l5 6 5-6q3-4 5 0L12 20z"/></svg>';
const ROUND = 'border-radius:5px;';

const box = (style: string, inside = '') => `<i style="${style}">${inside}</i>`;
const clipped = (inside: string) => box(`${ROUND}overflow:hidden`, inside);
/** Reaches over one corner of the round clip around it, so that the clip is drawn and not only the shape cut to size. */
const OVER = 'inset:3px -6px -6px 3px;';
const text = (style = '') => `<b style="color:#89a;${style}">Ag</b>`;

/** A half transparent group that lies in a round clip a little smaller than itself. */
const GROUP = clipped(box('inset:-4px', box(`${ROUND}overflow:hidden;opacity:.6`, box('inset:-3px;background:#456') + box('inset:2px;background:#345'))));
const GROUP_IN_TWO = clipped(box('inset:2px -4px', GROUP));

/** A masked band with noise on it, the head of a price card: between two pixels, or turned, which makes it a drawing with four samples. */
const band = (transform: string) => box(`transform:${transform};overflow:hidden;background:${LINE};mask-image:linear-gradient(180deg,#000 45%,transparent)`, box(`background:${NOISE};mix-blend-mode:overlay;opacity:.28`));

const FAINT_SPOT = `${OVER}border-radius:50%;opacity:.5;background:${SPOT}`;

/** A shadow beside its box. */
const BESIDE = '<div style="position:absolute;width:20px;height:12px;box-shadow:24px 0 2px #000"></div>';

/** What is drawn into the page itself with one sample per pixel. No curve among them, and no shadow in a clip: one would turn the whole sheet to four samples. */
function flat({ photo, picture }: Pictures): Cell[] {
  const image = `background:url(${picture}) 0/20px;`, tile = (g: string) => `background:${g} 0/${TILE};`, noise = `background:${NOISE};opacity:.4;mix-blend-mode:overlay;`;
  return [
    [box(`background:${GREY_NOISE}`)], [GROUP_IN_TWO], [band('translate(.3px,.4px)')], [box(`background:${LINE_8}`)], [clipped(box(`${ROUND}background:${SPOT};${OVER}`))], [box('border-radius:2px;box-shadow:0 4px 12px #000'), 100, 60],
    ...['background:#456;', `background:${LINE};`, image, `background:url(${photo}) 0/20px;`, tile(LINE)].flatMap((f): Cell[] => [[box(f)], [box(ROUND + f)]]),
    ...[LINE_8, SPOT].flatMap((g): Cell[] => [[box(`${ROUND}background:${g}`)], [box(tile(g))]]),
    [box(`${ROUND}${image}opacity:.5`)], [box(`${tile(LINE)}opacity:.5`)], [box(`${ROUND}background:${DRAWN}`)],
    [box(`background:${NOISE}`)], [clipped(box(`${noise}inset:-1px`))], [clipped(box(noise + OVER))],
    [clipped(box(`${ROUND}background:#456;${OVER}`))], [clipped(box(`${ROUND}background:${LINE};${OVER}`))], [clipped(box(`${ROUND}${image}${OVER}`))], [clipped(box(`${ROUND}${image}${OVER}opacity:.5`))], [clipped(box(`background:#456;${OVER}`))], [clipped(box(`background:${LINE};${OVER}`))], [clipped(box(`${image}${OVER}opacity:.5`))],
    [text()], [clipped(text())], [clipped(`<img src="${picture}" width="20" height="12" style="opacity:.5">`)], [clipped(`<img src="${photo}" width="20" height="12" style="transform:rotate(3deg)">`)],
    [`<img src="${photo}" width="16" height="8" style="transform:translate(.3px,.4px)">`], [clipped(box(FAINT_SPOT))], [box('filter:brightness(1.1) blur(3px)', box(image)), 60, 30],
    // A card is squeezed one way while it pours: a small blur then spreads less in one direction than in the other.
    [box('transform:scale(1,.6);filter:blur(.25px)', box('right:20px;background:#456') + box(`${image}left:22px`)), 40, 20], [box('transform:scale(1,.6)', box('border-radius:50%;box-shadow:0 1px .5px #000;background:#456')), 8, 8],
    // Hairline shadows inside a tiny box: their masks fill their picture as well.
    [box('border-radius:1.5px;box-shadow:inset 0 0 .5px #000'), 6, 6], [box('border-radius:1px;box-shadow:inset 0 0 .15px #000'), 4, 4],
    // Shadows: of a large even shape without a picture in between, of the others as a blurred mask. Under a box that can be seen through, the box is cut out of its shadow.
    ...PALETTE_BLURS.map((px): Cell => [box(`${ROUND}box-shadow:0 1px ${2 * px}px #000`)]),
    ...[0.5, 1, 1.75].map((px): Cell => [box(`${ROUND}box-shadow:0 0 ${2 * px}px #000`), 32 - 6 * px, 16 - 6 * px]), [box(`${ROUND}box-shadow:0 0 7px #000`), 43, 11],
    [box('box-shadow:0 1px 4px #000')], [box(`${ROUND}background:#456;box-shadow:0 1px 4px #000`)], [box(`${ROUND}box-shadow:inset 0 1px 4px #000`)], [box('box-shadow:inset 0 1px 4px #000')],
    [box(`${ROUND}box-shadow:0 1px 2px #000,0 4px 12px #000,inset 0 1px 2px #fff`), 60, 30],
    // At this size the mask fills its picture to the edge, and is read by a simpler program.
    ...[2, 3, 4].map((px): Cell => [box(`${ROUND}box-shadow:0 0 ${px}px #000`), 31, 15]),
    [box('border-radius:2px;box-shadow:0 1px 2px #000'), 44, 24], [box('border-radius:2px;background:#456;box-shadow:0 1px 2px #000'), 44, 24],
    // Nearly gone, as when the results of the search field close.
    [box('border-radius:3px;background:#456;box-shadow:0 .2px .5px #000')],
    // Beside its box nothing is cut out of it.
    [BESIDE, 46], [box('border-radius:2px;background:#456;box-shadow:0 1px 8px #000'), 120, 60],
    // Rims and fades: a second picture cut out of the first.
    ...['exclude', 'intersect'].flatMap((how) => ['linear-gradient(#000 0 0)', LINE_8, `${LINE} 0/${TILE}`, `${LINE_8} 0/${TILE}`, DRAWN].map((m): Cell => [box(`${ROUND}background:#456;padding:1px;mask:${m},linear-gradient(#000 0 0) content-box;mask-composite:${how}`)])),
    ...['exclude', 'intersect'].map((how): Cell => [box(`background:#456;padding:1px;mask:${LINE},linear-gradient(#000 0 0) content-box;mask-composite:${how}`)]),
    [box(`background:#456;mask-image:${LINE}`)], [box(`${ROUND}opacity:.5;${image}mix-blend-mode:soft-light`)],
    [box('filter:brightness(1.1)', box(image))], [box('filter:saturate(1.2) brightness(.9)', box(image))],
  ];
}

/** What is drawn into the page where a curve is near: with four samples per pixel, by other programs. */
function curved({ photo, picture }: Pictures): Cell[] {
  const icon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#89a" stroke-width="2"><path d="M4 12a8 8 0 1 0 16 0"/><path d="M12 3v9" stroke-linecap="round"/><circle cx="12" cy="17" r="2" fill="#89a"/></svg>';
  const image = `background:url(${picture}) 0/20px;`, tile = (g: string) => `background:${g} 0/${TILE};`;
  return [
    [band('rotate(3deg)'), 60, 30], [`<img src="${picture}" width="60" height="30" style="transform:translate(.3px,.4px)">`, 61, 31],
    [clipped(box(`${ROUND}background:${LINE};${OVER}`)), 60, 30], [clipped(box(`${image}${OVER}mix-blend-mode:overlay;opacity:.3`)), 60, 30],
    [box(`${ROUND}box-shadow:inset 0 2px 60px #000`), 60, 30], [GROUP_IN_TWO], [box(`${ROUND}background:${svgUrl('<rect width="24" height="16" fill="#89a"/>')} center/cover;opacity:.5`)],
    [icon], [clipped(icon)], [LOGO], [text()], [clipped(text())],
    ...['background:#456;', `background:${LINE};`, image, `background:url(${photo}) 0/20px;`, tile(LINE)].flatMap((f): Cell[] => [[box(f)], [box(ROUND + f)]]),
    [box(`${ROUND}background:${SPOT}`)], [box(`${ROUND}background:${SPOT};opacity:.5`)], [box(`${ROUND}${image}opacity:.5`)], [box(`${image}opacity:.5`)], [box(`${ROUND}${tile(LINE)}opacity:.5`)],
    [clipped(box(`${ROUND}background:#456;${OVER}`))], [clipped(box(`${ROUND}background:${SPOT};${OVER}`))], [clipped(box(`${ROUND}background:${SPOT};${OVER}opacity:.5`))], [clipped(box(`${ROUND}${image}${OVER}opacity:.5`))],
    [clipped(box(`background:#456;${OVER}`))], [clipped(box(`background:${SPOT};${OVER}`))], [clipped(box(`background:${LINE};${OVER}`))], [clipped(box(`${image}${OVER}opacity:.5`))], [clipped(box(`${image}${OVER}`))],
    [BESIDE, 46], [box('border-radius:6px 2px;box-shadow:0 1px 4px #000')], [box('border-radius:3px 2px;box-shadow:0 0 1px #000'), 31, 15], [clipped(box(`${ROUND}inset:3px;box-shadow:0 1px 4px #000`))], [box(`${ROUND}box-shadow:inset 0 1px 4px #000`)],
    [clipped(box('border-radius:2px;inset:3px;box-shadow:0 1px 2px #000')), 44, 24], [box('border-radius:2px;background:#456;box-shadow:0 1px 2px #000'), 44, 24],
    [`<img src="${picture}" width="16" height="10">`], [clipped(`<img src="${picture}" width="20" height="12" style="opacity:.5">`)],
    [box(`${ROUND}border:1px solid rgba(255,255,255,.1);background:#345`)], [box('border-radius:6px 2px;overflow:hidden', box(`background:${LINE}`))],
    [box('filter:brightness(1.1)', box(image))],
  ];
}

// A curve of many parts over a large area is filled another way than an icon.
const WAVE = `M0 60${Array.from({ length: 60 }, (_, i) => `q3.3 ${i % 2 ? 40 : -40} 6.6 0`).join('')}V300H0Z`;
const drawing = (inside: string) => `<svg style="position:absolute;inset:0" width="100%" height="100%" viewBox="0 0 400 300" preserveAspectRatio="none">${inside}</svg>`;
const CLIPPED_WAVE = `<div style="position:absolute;inset:4px;border-radius:20px;overflow:hidden">${drawing(`<path d="${WAVE}" fill="#345"/><path d="${WAVE}" fill="url(#fx-l)"/>`)}</div>`;
const HOLED = `<path fill-rule="evenodd" d="${WAVE}M60 90H340V250H60Z" fill="#345"/>`;
const PATHS = drawing(`<defs><linearGradient id="fx-l">${STOPS}</linearGradient><linearGradient id="fx-m">${STOPS_8}</linearGradient><linearGradient id="fx-w">${STOPS_10}</linearGradient></defs>`
  + '<path d="M0 0C120 300 280 -40 400 300" fill="none" stroke="#456" stroke-width="3"/><path d="M0 300C120 0 280 340 400 0" fill="none" stroke="url(#fx-l)" stroke-width="3"/>'
  + `<path d="${WAVE}" fill="#345"/><path d="${WAVE}" fill="url(#fx-l)"/><path d="${WAVE}" fill="url(#fx-m)"/>${HOLED}<path d="M200 10L390 290H10Z" fill="url(#fx-l)"/>`)
  + CLIPPED_WAVE;

/** Refraction as GlassSurface.tsx does it: each colour is bent by a map, then the three are put together again. The map is as large as the drawing that holds the filter. */
const BEND = '<svg style="position:absolute;inset:0;width:100%;height:100%;opacity:0"><filter id="fx-bend" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%"><feImage x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map"></feImage>'
  + ['1 0 0', '0 1 0', '0 0 1'].map((rgb, i) => { const [r, g, b] = rgb.split(' '); return `<feDisplacementMap in="SourceGraphic" in2="map" scale="-64" xChannelSelector="R" yChannelSelector="B" result="d${i}"></feDisplacementMap><feColorMatrix in="d${i}" type="matrix" values="${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 1 0" result="c${i}"></feColorMatrix>`; }).join('')
  + '<feBlend in="c0" in2="c1" mode="screen" result="two"></feBlend><feBlend in="two" in2="c2" mode="screen" result="all"></feBlend><feGaussianBlur in="all" stdDeviation="1"></feGaussianBlur></filter></svg>';
/** Put in once the glass has been drawn without it: a map that comes before that is not there in time, and nothing asks for it again. */
const BEND_MAP = `data:image/svg+xml,${encodeURIComponent('<svg viewBox="0 0 60 30" xmlns="http://www.w3.org/2000/svg"><rect width="60" height="30"/><rect width="60" height="30" rx="5" fill="#80f"/><rect x="4" y="4" width="52" height="22" rx="5" fill="#888"/></svg>')}`;

/** What is drawn once more over what is there already: a hovered row, a counting clock. */
function again({ photo, picture }: Pictures): Cell[] {
  const image = `background:url(${picture}) 0/20px;`;
  return [
    ['<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#89a" stroke-width="2"><path d="M4 12a8 8 0 1 0 16 0"/></svg>'], [LOGO], [text()], [box('background:#456')], [box(`${ROUND}background:#456`)],
    [box(`background:${LINE}`)], [box(`${ROUND}background:${LINE}`)], [box(`${ROUND}background:${SPOT}`)], [box(`${ROUND}background:${SPOT};opacity:.5`)], [clipped(box(`background:${SPOT};${OVER}`))],
    [clipped(box(FAINT_SPOT))], [box(`${ROUND}background:url(${photo}) 0/20px`)], [clipped(text('position:absolute;left:-3px;top:-3px'))],
    ['<svg width="20" height="12"><path d="M2 2L18 3L12 10Z" fill="url(#fx-l)"/><path d="M2 10q5 -8 14 -1" fill="none" stroke="url(#fx-l)" stroke-width="2"/></svg>'],
    [box(`background:url(${photo}) 0/20px`)], [box(`background:${LINE} 0/${TILE}`)], [box(`${image}opacity:.5`)], [box(`${ROUND}${image}opacity:.5`)], [clipped(box(`${ROUND}background:#456;${OVER}`))], [clipped(box(image + OVER))], [GROUP],
    [box('filter:brightness(1.1)', box(image))], [box(`${ROUND}border:1px solid rgba(255,255,255,.1);background:#345`)], [clipped(box(`${ROUND}inset:3px;box-shadow:0 1px 4px #000`))],
    [clipped(box('border-radius:2px;inset:3px;box-shadow:0 1px 2px #000')), 44, 24], [box('border-radius:2px;background:#456;box-shadow:0 1px 2px #000'), 44, 24], [BESIDE, 46],
  ];
}

/** What Chromium puts together out of finished pictures: layers that move, fade, are blurred, cut or lie on glass. */
function layers({ picture }: Pictures): Cell[] {
  const PICTURE = `<i style="background:url(${picture}) 0/20px"></i>`, PLAIN = '<i style="background:#456"></i>';
  const layer = (style: string, inside = PICTURE) => `<div style="position:absolute;inset:0;will-change:transform;${style}">${inside}</div>`;
  const turned = 'transform:rotate(3deg);', round = `${ROUND}overflow:hidden;`;
  const glass = (filter: string, more = '') => `<div style="position:absolute;inset:0;${ROUND}${more}backdrop-filter:${filter};background:rgba(60,70,90,.4)"></div>`;
  const out: Cell[] = [];
  // A picture that fills its texture to the edge is read by a simpler program than one that does not.
  for (const [w, h] of [[20, 12], [32, 16]]) {
    const add = (...cells: string[]) => out.push(...cells.map((c): Cell => [c, w, h]));
    for (const t of ['', turned]) {
      add(layer(t), layer(t, PLAIN), layer(`${t}opacity:.5`), layer(`${t}opacity:.5`, PICTURE + layer('inset:3px')));
      add(layer(`${t}${round}`, layer('inset:-2px')), layer(round, layer(t + OVER)), layer(round, layer(`${t}${OVER}opacity:.5`)), layer(`${t}${round}opacity:.5`, layer(OVER) + layer('inset:4px')));
      add(layer(`${t || 'transform:scale(1.07);'}mask-image:${LINE}`, layer('')), layer(`will-change:transform,filter;${t}opacity:.5;filter:blur(1.75px)`));
    }
    for (const px of PALETTE_BLURS) add(layer(`will-change:transform,filter;filter:blur(${px}px)`), glass(`blur(${px}px)`));
    add(glass('blur(8px) saturate(1.6)'), glass('blur(8px)', `opacity:.6;mask-image:${LINE};`), glass('blur(8px)', `mask-image:${LINE};`));
    add(layer('filter:brightness(1.05)'), layer('filter:saturate(1.2) brightness(.9)'), layer('transform:scale(.97);filter:saturate(1.2) brightness(.9)'), layer('opacity:.5;filter:saturate(1.2) brightness(.9)'), layer('filter:drop-shadow(0 1px 2px #000)'), ...['soft-light', 'overlay', 'screen'].map((mode) => layer(`opacity:.5;mix-blend-mode:${mode}`, layer(''))));
  }
  out.push([layer('transform:scale(.97);filter:drop-shadow(0 1px 0 #000)'), 24, 14]);
  // A layer higher than a piece of the page (a quarter of the window) does not fill its last picture. Its lower edge is what shows.
  const TALL = 'inset:-700px 6px 4px 3px;';
  for (const t of ['transform:scale(.97);', turned]) out.push([layer(round, layer(t + TALL)), 20, 12], [layer(round, layer(`${t}${TALL}opacity:.5`)), 20, 12]);
  // Its upper edge does: the first picture is full.
  const LONG = 'inset:0 0 -700px 0;', cut = (inside: string) => box('overflow:hidden', inside);
  out.push([cut(layer(`transform:scale(.97);${LONG}mask-image:${LINE}`, layer(''))), 20, 12], [cut(layer(`transform:translate(.3px,.4px);${LONG}filter:saturate(1.2) brightness(.9)`)), 32, 16]);
  // A shadow that fades at the edge of a round clip, and glass that fades and shrinks as one.
  out.push([clipped(layer('will-change:transform,opacity;inset:2px -5px;opacity:.5;filter:drop-shadow(0 1px 0 #000)')), 20, 12]);
  for (const [w, h] of [[20, 12], [32, 16]]) out.push([layer('will-change:transform,opacity;transform:scale(.97);opacity:.5', glass('blur(8px) saturate(1.6)') + (w > 20 ? glass('blur(3.5px)', 'inset:2px;') : '')), w, h]);
  out.push([clipped(layer('will-change:transform,opacity;opacity:.5;background:#345;filter:drop-shadow(0 1px 0 #000)', PICTURE + layer('inset:4px'))), 20, 12]);
  // The glow under the pointer in a glass button.
  out.push([`<div style="position:absolute;inset:0;border-radius:99px;overflow:hidden;backdrop-filter:blur(8px);background:rgba(60,70,90,.4)">${box(`will-change:opacity;opacity:.5;border-radius:inherit;background:${SPOT}`)}</div>`, 20, 12]);
  out.push([layer('transform:scale(.97)') + layer('mix-blend-mode:plus-lighter;opacity:.5', layer('transform:scale(.97)')), 20, 12]);
  // The cut edge of a strip of a card, which is a canvas (useGenieCard.ts), at its real size: a small canvas gets no picture of its own.
  out.push([cut(layer(turned, '<canvas class="fx-strip" width="1200" height="20" style="position:absolute;left:0;top:-4px;width:60px;height:10px"></canvas>')), 20, 12]);
  // The last step of a slide, next to nothing away from its place, on one side of a round frame in a round frame (a tab of Settings).
  for (const y of [0.0002, -0.0002]) out.push([layer(round, layer(`${round}inset:2px;`, layer(`inset:5px 0 0 0;transform:translateY(${y}px)`))), 32, 16]);
  out.push([layer('inset:2px;transform:translateY(0.0002px);opacity:.5'), 32, 16]);
  // The same while it fades: the results of the search field. And one of its rows, plain and growing.
  out.push([layer(round, layer(`${round}inset:2px;`, layer('inset:5px 0 0 0;transform:translateY(-0.0002px);opacity:.5'))), 32, 16], [layer(round, layer(`transform:scale(.97);${OVER}`, PLAIN)), 20, 12]);
  // A block that sharpens as it arrives, a hair before its place and a step before that.
  for (const y of [0.001, 0.1]) out.push([layer(`will-change:transform,opacity,filter;opacity:.5;transform:translateY(${y}px);filter:blur(.005px)`), 32, 16]);
  // The glow in the banner while the page around it slides and fades.
  out.push([clipped(layer(`will-change:transform,opacity,filter;${OVER}${turned}opacity:.5;filter:blur(1px)`)), 20, 12]);
  // The refracting glass over notes and in the guide (GlassSurface.tsx).
  const bend = (at = '') => `<div style="position:absolute;inset:0;${ROUND}overflow:hidden;backdrop-filter:url(#fx-bend) saturate(1.3);${at}"></div>`;
  out.push([BEND + bend(), 20, 12], [bend('transform:scale(.97);will-change:transform'), 20, 12]);
  // The launcher as it starts to land: a little smaller, glass and all.
  for (const inside of [glass('blur(8px) saturate(1.6)'), glass('blur(12px) saturate(1.6) brightness(1.1)'), layer('opacity:.5;mix-blend-mode:soft-light')]) out.push([layer('transform:scale(.97);', PLAIN + inside), 41, 23]);
  return out;
}

/** Puts the cells side by side, row under row, the tall ones first. */
function rows(cells: Cell[]): string {
  let x = 3, y = 3, tall = 0;
  return [...cells].sort((a, b) => (b[2] ?? 12) - (a[2] ?? 12)).map(([html, w = 20, h = 12]) => {
    if (x + w + 3 > SHEET_PX.width) { x = 3; y += tall + 5; tall = 0; }
    const at = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    x += w + 5;
    tall = Math.max(tall, h);
    return `<div style="position:absolute;${at}">${html}</div>`;
  }).join('');
}

export interface Pictures {
  /** A JPEG: photos are drawn from their own three planes. */
  photo: string;
  /** Any picture with a transparent ground. */
  picture: string;
  /** Any film: its first picture is drawn, it never plays. */
  film?: string;
}

const SIZE = `width:${SHEET_PX.width}px;height:${SHEET_PX.height}px`;
const SHEET = `position:absolute;left:0;top:0;${SIZE};contain:strict;will-change:transform;`;

/**
 * A film is laid down by Chromium itself, from its own planes: filling a round frame, over a corner of one, and clear
 * of any. touch() makes it half transparent and full again. A sheet of their own, over the others, because a film that
 * is covered is left out; and a faint one, so that it is put together on its own, as the launcher is: outside of that a
 * full film goes to the screen by itself, by no program.
 */
function films(film: string): string {
  const still = `<video src="${film}" preload="auto" muted playsinline style="position:absolute;left:0;top:0;width:100%;height:100%;object-fit:fill"></video>`;
  const cells = [clipped(still), clipped(box(OVER, still)), still].map((inside, i) => `<div style="position:absolute;left:${270 + 42 * i}px;top:174px;width:32px;height:16px">${inside}</div>`);
  return `<div style="${SHEET}opacity:.99">${cells.join('')}</div>`;
}

export function paletteMarkup(pictures: Pictures): string {
  const sheet = (inside: string) => `<div style="${SHEET}">${inside}</div>`;
  const canvas = (card: string) => `<canvas layoutsubtree width="${SHEET_PX.width}" height="${SHEET_PX.height}" style="${SHEET}"><div style="position:relative;${SIZE}">${card}</div></canvas>`;
  return '<div class="fx-palette" aria-hidden="true" inert style="position:fixed;left:0;top:0;' + SIZE + ';overflow:hidden;pointer-events:none;font:10px sans-serif">'
    + '<style>.fx-palette i{position:absolute;inset:0;font-style:normal}</style>'
    + sheet(rows(flat(pictures)))
    // A curve makes Chromium draw the whole piece with four samples, by other programs.
    + sheet(PATHS + rows(curved(pictures)))
    + sheet('<div class="fx-touch" style="position:absolute;inset:0 0 4px 0;background:#234"></div>' + drawing(`${HOLED}<path d="${WAVE}" fill="url(#fx-l)"/><path d="M10 10C200 200 210 0 390 290Q100 280 10 10Z" fill="#345"/>`) + CLIPPED_WAVE + rows(again(pictures)))
    + sheet(rows(layers(pictures)))
    // Cards are drawn into a canvas as they lie on the page (cardPicture.ts), with a photo in round corners.
    // With a large curve in it all of a canvas is drawn with four samples, so there is one without.
    + canvas(`<img src="${pictures.photo}" width="40" height="24" style="border-radius:6px">${['exclude', 'intersect'].flatMap((how) => [LINE, LINE_8].map((g, i) => `<b style="position:absolute;left:${44 + 24 * i}px;top:0;width:20px;height:12px;${ROUND}background:#456;padding:1px;mask:${g},linear-gradient(#000 0 0) content-box;mask-composite:${how}"></b>`)).join('')}`)
    + canvas(`<b style="position:absolute;width:40px;height:24px;border-radius:6px;background:url(${pictures.photo}) center/cover"></b><b style="position:absolute;left:50px;width:40px;height:24px;border-radius:6px;overflow:hidden"><b style="position:absolute;${OVER}border-radius:4px;background:url(${pictures.photo}) center/cover"></b></b><b style="position:absolute;left:100px;width:40px;height:24px;border-radius:6px;overflow:hidden"><b style="position:absolute;${OVER}background:${LINE}"></b></b><b style="position:absolute;left:150px">${LOGO}</b>${drawing(`<path d="${WAVE}" fill="#345"/>`)}`)
    + (pictures.film ? films(pictures.film) : '')
    + '</div>';
}

type ElementContext = CanvasRenderingContext2D & { drawElementImage?: (element: Element, x: number, y: number) => void };

/** What the winter scene and the cards draw on a canvas: light added to light, gradients in the canvas's own colours, pictures. */
function drawCanvas(palette: HTMLElement, afresh: boolean): void {
  const strip = palette.querySelector('.fx-strip') as HTMLCanvasElement | null, cut = strip?.getContext('2d');
  if (strip && cut) { cut.fillStyle = afresh ? '#456' : '#467'; cut.fillRect(0, 0, strip.width, strip.height); }
  const [plain, x] = [...palette.querySelectorAll('canvas:not(.fx-strip)')].map((c) => (c as HTMLCanvasElement).getContext('2d') as ElementContext | null);
  if (!plain || !x) return;
  const card = (on: ElementContext) => { try { if (on.canvas.firstElementChild) on.drawElementImage?.(on.canvas.firstElementChild, 0, 0); } catch { /* not laid out yet */ } };
  const line = x.createLinearGradient(0, 0, 400, 0), spot = x.createRadialGradient(60, 60, 0, 60, 60, 50);
  for (const g of [line, spot]) { g.addColorStop(0, '#89a'); g.addColorStop(1, 'rgba(50,60,80,0)'); }
  const circle = (cx: number, on: ElementContext = x) => { on.beginPath(); on.arc(cx, 60, 40, 0, 7); on.fill(); };
  if (afresh) { plain.clearRect(0, 0, SHEET_PX.width, SHEET_PX.height); card(plain); plain.fillStyle = spot; circle(60, plain); }
  const leaf = () => { x.beginPath(); x.moveTo(200, 10); x.quadraticCurveTo(380, 90, 200, 180); x.quadraticCurveTo(20, 90, 200, 10); x.fill(); };
  // A cleared canvas is drawn by other programs than one that is added to.
  if (afresh) {
    x.clearRect(0, 0, SHEET_PX.width, SHEET_PX.height);
    card(x);
    x.fillStyle = line; x.fillRect(0, 0, 400, 200); leaf(); circle(300); x.fill(new Path2D(WAVE));
    x.fillStyle = spot; circle(60);
    x.fillStyle = 'rgba(80,90,120,.5)'; circle(160); leaf();
    x.globalCompositeOperation = 'lighter'; circle(200); leaf();
    x.fillStyle = spot; circle(60); x.fillRect(20, 20, 60, 60);
    x.strokeStyle = '#89a'; x.beginPath(); x.moveTo(10, 10); x.quadraticCurveTo(60, 80, 120, 20); x.stroke();
    x.globalCompositeOperation = 'source-over';
  }
  leaf(); // with a curve in it, pictures are drawn with four samples as well
  for (const picture of palette.querySelectorAll('img')) {
    if (!picture.complete || !picture.naturalWidth) continue;
    const photo = picture.src.includes('.jpg');
    if (photo && !afresh) continue;
    x.drawImage(picture, 20, 100, 40, 24);
    if (photo) continue;
    x.save(); x.globalAlpha = 0.5; x.drawImage(picture, 20, 130, 40, 24); x.rotate(0.1); x.drawImage(picture, 140, 100, 40, 24); x.restore();
  }
}

/** Puts the picture on the page, under the splash. `touch`: part of it is drawn again, over what is there. */
export function putUpPalette(pictures: Pictures, under: HTMLElement = document.body): { touch: () => void; remove: () => void } {
  const holder = document.createElement('div');
  holder.innerHTML = paletteMarkup(pictures);
  const palette = holder.firstElementChild as HTMLElement;
  under.append(palette);
  let turn = false, bent = false;
  return {
    // The canvas waits for the first of these as well: by then its pictures are there.
    touch() { turn = !turn; (palette.querySelector('.fx-touch') as HTMLElement).style.background = turn ? '#235' : '#234'; for (const film of palette.querySelectorAll('video')) film.style.opacity = turn ? '.5' : '1'; drawCanvas(palette, turn); if (!bent) { bent = true; palette.querySelector('feImage')?.setAttribute('href', BEND_MAP); } },
    remove() { for (const film of palette.querySelectorAll('video')) { film.removeAttribute('src'); film.load(); } palette.remove(); },
  };
}

/** How often a part is drawn again: twice in the calm that ends the wait. */
const TOUCH_FRAMES = 6;

/** By frames and not by a clock: while the graphics process stands still nothing is drawn, and a change that is taken back meanwhile never is. */
export function touchByFrames(touch: () => void): () => void {
  let n = 0, raf = 0;
  const beat = () => { raf = requestAnimationFrame(beat); if (++n % TOUCH_FRAMES === 0) touch(); };
  raf = requestAnimationFrame(beat);
  return () => cancelAnimationFrame(raf);
}

/**
 * Draws the picture and takes it away again, then calls `done`: true when all of it was drawn, false when
 * that took too long. Whatever lies over it has to stand still in the meantime. Returns a cancel.
 * Last comes the glass behind the plans: it is WebGL, which no picture of page elements asks for.
 */
export function drawPalette(pictures: Pictures, done: (whole: boolean) => void, { under, capMs, drawn = whenDrawn, glass = () => drawGlassOnce('aurora'), ...wait }: WhenDrawnOptions & { capMs?: number; under?: HTMLElement; drawn?: typeof whenDrawn; glass?: () => void } = {}): () => void {
  const palette = putUpPalette(pictures, under);
  const leave = touchByFrames(palette.touch);
  const end = () => { leave(); palette.remove(); };
  const cancel = drawn((whole) => { end(); if (whole) glass(); done(whole); }, capMs, { still: true, ...wait });
  return () => { cancel(); end(); };
}
