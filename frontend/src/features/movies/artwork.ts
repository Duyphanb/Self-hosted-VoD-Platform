import { isCanonicalUuid } from '../../lib/uuid';

const variants: Record<string, [number, number, number]> = {
  p192: [192, 288, 36], p384: [384, 576, 80], p576: [576, 864, 144],
  w320: [320, 180, 40], w640: [640, 360, 100], w960: [960, 540, 180],
  w1440: [1440, 810, 300], w1920: [1920, 1080, 450]
};

export interface Grant {
  ownerType: 'title' | 'episode';
  ownerId: string;
  kind: 'poster' | 'backdrop' | 'frame';
  version: string;
}

export interface Variant {
  id: string;
  width: number;
  byteLength: number;
  cap: number;
  path: string;
}

export interface Artwork {
  grant: Grant;
  variants: Variant[];
}

export function decodeArt(
  raw: unknown, ownerId: string, kind: Grant['kind'], scope: 'viewer' | 'admin' = 'viewer'
): Artwork | null {
  if (scope === 'admin' && kind === 'frame') return null;
  if (!raw || typeof raw !== 'object' || !isCanonicalUuid(ownerId)) return null;
  const { version, variants: list } = raw as Record<string, unknown>;
  if (!isCanonicalUuid(version) || !Array.isArray(list) || !list.length || list.length > 5) return null;
  const ownerType = kind === 'frame' ? 'episode' : 'title';
  const sizes: Variant[] = [];
  for (const item of list) {
    if (!item || typeof item.id !== 'string' || !Object.prototype.hasOwnProperty.call(variants, item.id)) return null;
    const [width, height, kib] = variants[item.id];
    const prefix = scope === 'admin' ? '/admin' : '';
    const path = `${prefix}/${ownerType}s/${ownerId}/images/${kind}/${version}/${item.id}`;
    if ((kind === 'poster') !== item.id.startsWith('p') || (kind === 'frame' && width > 960)
      || item.width !== width || item.height !== height || item.path !== path
      || !Number.isSafeInteger(item.byteLength) || item.byteLength < 1 || item.byteLength > kib * 1024
      || width <= (sizes.at(-1)?.width ?? 0)) return null;
    sizes.push({ id: item.id, path, width, cap: kib * 1024, byteLength: item.byteLength });
  }
  if (sizes[0].id !== (kind === 'poster' ? 'p192' : 'w320')) return null;
  return { grant: { ownerType, ownerId, kind, version }, variants: sizes };
}

export function choose(art: Artwork, width: number, height: number, dpr: number): Variant {
  const cover = art.grant.kind === 'backdrop' ? Math.max(width, height * 16 / 9) : width;
  const target = Math.ceil(cover * Math.min(2, dpr));
  return art.variants.find(size => size.width >= target) ?? art.variants[art.variants.length - 1];
}
