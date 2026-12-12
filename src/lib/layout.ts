export type TileStyle = Record<string, string | number>;

/**
 * Where each tile sits on the stage, as absolute positions. `self` is your own preview; with one
 * other person it shrinks to a picture-in-picture over theirs, otherwise everyone gets a cell.
 */
export function stageLayout(others: string[], previewAspect: number): { self: TileStyle; tiles: Record<string, TileStyle> } {
  if (others.length === 1) {
    return {
      self: { right: 12, bottom: 12, width: '28%', minWidth: 150, maxWidth: 300, aspectRatio: previewAspect, zIndex: 2 },
      tiles: { [others[0]]: cell(0, 0, 100, 100) },
    };
  }
  const ids = [...others, 'self'];
  const columns = ids.length <= 1 ? 1 : ids.length <= 4 ? 2 : 3;
  const rows = Math.ceil(ids.length / columns);
  const width = 100 / columns;
  const height = 100 / rows;
  const tiles: Record<string, TileStyle> = {};
  ids.forEach((id, index) => {
    const row = Math.floor(index / columns);
    const inRow = row === rows - 1 ? ids.length - row * columns : columns;
    const offset = ((columns - inRow) * width) / 2;
    tiles[id] = cell(offset + (index % columns) * width, row * height, width, height);
  });
  const { self, ...rest } = tiles;
  return { self, tiles: rest };
}

function cell(left: number, top: number, width: number, height: number): TileStyle {
  return { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`, padding: 6 };
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

const AVATAR_COLORS = ['bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-sky-500', 'bg-fuchsia-500'];

export function avatarColor(seed: string) {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  const h = Math.floor(m / 60);
  return h ? `${h}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

const ADJECTIVES = ['amber', 'brisk', 'calm', 'cosmic', 'golden', 'lucky', 'mellow', 'nimble', 'quiet', 'sunny', 'swift', 'velvet'];
const NOUNS = ['otter', 'falcon', 'harbor', 'maple', 'comet', 'lagoon', 'meadow', 'panda', 'pebble', 'river', 'summit', 'willow'];

export function randomRoomName() {
  const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)];
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}-${Math.floor(Math.random() * 90 + 10)}`;
}
