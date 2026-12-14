import { getDbMode, getMysqlDb, getSqliteDb, getSupabaseClient } from './db';
import { parseStickerPack, type StickerDefinition } from './stickerPack';

type Placement = {
  item_id: number;
  sticker_id: string;
  copy_no: number;
  x: number;
  y: number;
  size: number;
  rotation: number;
};

type StoredPlacement = Placement & { card_id: number };
type DecoratedSticker = Placement & Omit<StickerDefinition, 'id'>;
type PackRow = { item_id: number; quantity: number; name: string; style_json: unknown };
type Pack = Omit<PackRow, 'style_json'> & { stickers: StickerDefinition[] };
type Conflict = 'STALE_LAYOUT' | 'STICKER_IN_USE' | 'STICKER_NOT_OWNED';
export type StickerSaveResult = { ok: true; stickers: DecoratedSticker[] }
  | { ok: false; reason: 'INVALID_LAYOUT' | 'CARD_NOT_FOUND' | Conflict };

const isId = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const inRange = (value: number, min: number, max: number) =>
  Number.isFinite(value) && value >= min && value <= max;

// The sheet copy number pairs one sticker of each kind with each purchased pack.
// Keep this field order identical on reads and writes for the compare-and-swap check.
const placement = (row: Placement): Placement => ({
  item_id: Number(row.item_id), sticker_id: row.sticker_id, copy_no: Number(row.copy_no),
  x: Number(row.x), y: Number(row.y), size: Number(row.size), rotation: Number(row.rotation)
});

const parseLayout = (input: unknown): Placement[] | null => {
  if (!Array.isArray(input) || input.length > 24) return null;
  const seen = new Set<string>();
  const layout: Placement[] = [];
  for (const row of input) {
    if (!row || !isId(row.item_id) || !isId(row.copy_no)
      || typeof row.sticker_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(row.sticker_id)
      || !inRange(row.x, 0, 100) || !inRange(row.y, 0, 100)
      || !inRange(row.size, 6, 80) || !inRange(row.rotation, -180, 180)) return null;
    const identity = [row.item_id, row.sticker_id, row.copy_no].join(':');
    if (seen.has(identity)) return null;
    seen.add(identity);
    layout.push(placement(row));
  }
  return layout;
};

const PACKS_SQL = `
  SELECT c.item_id, c.quantity, i.name, i.style_json
    FROM user_cosmetics c JOIN shop_items i ON i.id = c.item_id
   WHERE c.user_id = ? AND c.quantity > 0 AND i.type = 'sticker_pack'
   ORDER BY c.item_id`;
const READ_SQL = `
  SELECT card_id, item_id, sticker_id, copy_no, x, y, size, rotation
    FROM card_stickers WHERE user_id = ?`;
const READ_CARD_SQL = READ_SQL + ' AND card_id = ? ORDER BY layer';
const OWN_CARD_SQL = 'SELECT id FROM user_cards WHERE user_id = ? AND id = ?';
const REMOVE_SQL = 'DELETE FROM card_stickers WHERE user_id = ? AND card_id = ?';

const packFromRow = (row: PackRow): Pack => ({
  item_id: Number(row.item_id), quantity: Number(row.quantity), name: row.name,
  stickers: parseStickerPack(row.style_json)
});

const readPacks = async (userId: string): Promise<Pack[]> => {
  if (getDbMode() === 'SUPABASE') {
    const packs: Pack[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await getSupabaseClient().from('user_cosmetics')
        .select('item_id,quantity,item:shop_items!inner(name,style_json)')
        .eq('user_id', userId).eq('item.type', 'sticker_pack').gt('quantity', 0)
        .order('item_id').range(offset, offset + 499);
      if (error) throw error;
      const rows = data || [];
      for (const row of rows) {
        const item = Array.isArray(row.item) ? row.item[0] : row.item;
        packs.push(packFromRow({ item_id: row.item_id, quantity: row.quantity, ...item }));
      }
      if (rows.length < 500) return packs;
    }
  }
  const rows = getDbMode() === 'MYSQL' ? await getMysqlDb().all<PackRow>(PACKS_SQL, userId)
    : getSqliteDb().prepare(PACKS_SQL).all(userId) as PackRow[];
  return rows.map(packFromRow);
};

const readPlacements = async (userId: string, cardId?: number): Promise<StoredPlacement[]> => {
  if (getDbMode() === 'SUPABASE') {
    const placements: StoredPlacement[] = [];
    for (let offset = 0; ; offset += 500) {
      const query = getSupabaseClient().from('card_stickers')
        .select('card_id,item_id,sticker_id,copy_no,x,y,size,rotation')
        .eq('user_id', userId).order('card_id').order('layer').range(offset, offset + 499);
      if (cardId !== undefined) query.eq('card_id', cardId);
      const { data, error } = await query;
      if (error) throw error;
      placements.push(...(data || []));
      if (!data || data.length < 500) return placements;
    }
  }
  const sql = cardId === undefined ? READ_SQL + ' ORDER BY card_id, layer' : READ_CARD_SQL;
  const args = cardId === undefined ? [userId] : [userId, cardId];
  if (getDbMode() === 'MYSQL') return getMysqlDb().all<StoredPlacement>(sql, ...args);
  return getSqliteDb().prepare(sql).all(...args) as StoredPlacement[];
};

export const getStickerDrawer = async (userId: string) => {
  const [packs, rows] = await Promise.all([readPacks(userId), readPlacements(userId)]);
  const used = rows.map(row => ({
    card_id: Number(row.card_id), item_id: Number(row.item_id),
    sticker_id: row.sticker_id, copy_no: Number(row.copy_no)
  }));
  return { packs, used };
};

const decorate = (row: Placement, packs: Map<number, Pack>): DecoratedSticker | null => {
  const pack = packs.get(Number(row.item_id));
  const sticker = pack?.stickers.find(s => s.id === row.sticker_id);
  if (!pack || !sticker || row.copy_no > pack.quantity) return null;
  const { id: _id, ...artwork } = sticker;
  return { ...placement(row), ...artwork };
};

// Read placements once per inventory, then resolve each owned pack's artwork once.
// Plain inventories need no catalog query and retain the original wire shape.
export const getStickersByCard = async (userId: string, cardId?: number) => {
  const rows = await readPlacements(userId, cardId);
  const byCard = new Map<number, DecoratedSticker[]>();
  if (!rows.length) return byCard;
  const packs = new Map((await readPacks(userId)).map(p => [p.item_id, p]));
  for (const row of rows) {
    const sticker = decorate(row, packs);
    if (!sticker) continue;
    const id = Number(row.card_id);
    const stickers = byCard.get(id) || [];
    stickers.push(sticker);
    byCard.set(id, stickers);
  }
  return byCard;
};

const validateChange = (current: Placement[], expected: Placement[], next: Placement[], rows: PackRow[]): StickerSaveResult => {
  const before = JSON.stringify(current.map(placement));
  if (before !== JSON.stringify(expected) && before !== JSON.stringify(next)) return { ok: false, reason: 'STALE_LAYOUT' };
  const packs = new Map(rows.map(packFromRow).map(p => [p.item_id, p]));
  const stickers: DecoratedSticker[] = [];
  for (const row of next) {
    const sticker = decorate(row, packs);
    if (!sticker) return { ok: false, reason: 'STICKER_NOT_OWNED' };
    stickers.push(sticker);
  }
  return { ok: true, stickers };
};

export const saveCardStickers = async (
  userId: string, cardId: number, submitted: unknown, previous: unknown
): Promise<StickerSaveResult> => {
  const next = parseLayout(submitted);
  const expected = parseLayout(previous);
  if (!isId(cardId) || !next || !expected) return { ok: false, reason: 'INVALID_LAYOUT' };

  if (getDbMode() === 'SUPABASE') {
    const { data, error } = await getSupabaseClient().rpc('save_card_stickers', {
      p_user_id: userId, p_card_id: cardId, p_stickers: next, p_expected: expected
    });
    if (error) throw error;
    if (data !== 'OK') return { ok: false, reason: data };
    const layout = await getStickersByCard(userId, cardId);
    return { ok: true, stickers: layout.get(cardId) || [] };
  }

  const insertSql = `INSERT INTO card_stickers (user_id,card_id,layer,item_id,sticker_id,copy_no,x,y,size,rotation)
      VALUES ${next.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',')}`;
  const args = next.flatMap((s, layer) => [
    userId, cardId, layer, s.item_id, s.sticker_id, s.copy_no, s.x, s.y, s.size, s.rotation
  ]);
  try {
    if (getDbMode() === 'LOCAL_SQL') {
      const db = getSqliteDb();
      const save = db.transaction((): StickerSaveResult => {
        if (!db.prepare(OWN_CARD_SQL).get(userId, cardId)) return { ok: false, reason: 'CARD_NOT_FOUND' };
        const current = db.prepare(READ_CARD_SQL).all(userId, cardId) as Placement[];
        const packs = next.length ? db.prepare(PACKS_SQL).all(userId) as PackRow[] : [];
        const result = validateChange(current, expected, next, packs);
        if (!result.ok) return result;
        db.prepare(REMOVE_SQL).run(userId, cardId);
        if (next.length) db.prepare(insertSql).run(...args);
        return result;
      });
      return save.immediate();
    }

    return await getMysqlDb().transaction(async (tx): Promise<StickerSaveResult> => {
      // Keep the same lock order as sale and fusion, including across API processes.
      await tx.get('SELECT id FROM users WHERE id = ? FOR UPDATE', userId);
      if (!await tx.get(OWN_CARD_SQL + ' FOR UPDATE', userId, cardId)) return { ok: false, reason: 'CARD_NOT_FOUND' };
      const current = await tx.all<Placement>(READ_CARD_SQL, userId, cardId);
      const packs = next.length ? await tx.all<PackRow>(PACKS_SQL, userId) : [];
      const result = validateChange(current, expected, next, packs);
      if (!result.ok) return result;
      await tx.run(REMOVE_SQL, userId, cardId);
      if (next.length) await tx.run(insertSql, ...args);
      return result;
    });
  } catch (error: any) {
    // The unique physical copy constraint arbitrates simultaneous edits on other cards.
    // Catch only after rolling back, so a conflict never discards the old layout.
    if (['23505', 'ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_PRIMARYKEY', 'SQLITE_CONSTRAINT_UNIQUE'].includes(error?.code)) {
      return { ok: false, reason: 'STICKER_IN_USE' };
    }
    throw error;
  }
};
