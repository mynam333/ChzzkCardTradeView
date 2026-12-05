import { getDbMode, getMysqlDb, getSqlDialect, getSqliteDb } from './db';

// A sold card can leave the live listings table. Its settlement still identifies the trading partners.
const sellerMarketStatsSql = `
  SELECT SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS active_listing_count,
         SUM(CASE WHEN status = 'PENDING' AND COALESCE(listing_type, 'fixed') = 'fixed' THEN 1 ELSE 0 END) AS active_fixed_listing_count,
         SUM(CASE WHEN status = 'PENDING' AND listing_type = 'auction' THEN 1 ELSE 0 END) AS active_auction_listing_count,
         SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END) AS sold_listing_count,
         COUNT(DISTINCT buyer_id) AS distinct_buyer_count
    FROM (
      SELECT status, listing_type, CASE WHEN status = 'SOLD' THEN buyer_id END AS buyer_id FROM market_listings WHERE seller_id = ?
      UNION ALL
      SELECT NULL, NULL, buyer_id FROM market_transaction_audit_logs WHERE seller_id = ? AND (event_type = 'sold' OR status = 'SOLD')
    ) sales`;

const buyerMarketStatsSql = `
  SELECT SUM(live_listing) AS bought_listing_count, COUNT(DISTINCT seller_id) AS distinct_seller_count
    FROM (
      SELECT 1 AS live_listing, seller_id FROM market_listings WHERE buyer_id = ? AND status = 'SOLD'
      UNION ALL
      SELECT 0 AS live_listing, seller_id FROM market_transaction_audit_logs WHERE buyer_id = ? AND (event_type = 'sold' OR status = 'SOLD')
    ) purchases`;

// Read with the old release quiesced, before canceling open listings or refunding points.
export const readLegacyAchievementSnapshot = async (userId: string) => {
  const get = (sql: string, ...params: string[]): any => getDbMode() === 'LOCAL_SQL'
    ? getSqliteDb().prepare(sql).get(...params) : getMysqlDb().get(sql, ...params);
  const sellerMarketStats = await get(sellerMarketStatsSql, userId, userId);
  const buyerMarketStats = await get(buyerMarketStatsSql, userId, userId);
  const activeBidStats = await get(`
      SELECT COUNT(DISTINCT ml.id) AS c
        FROM market_listings ml
        JOIN market_bids mb ON mb.listing_id = ml.id
       WHERE ml.status = 'PENDING'
         AND ml.listing_type = 'auction'
         AND mb.bidder_id = ?
    `, userId);
  const watchStats = await get('SELECT COUNT(*) AS c FROM market_watches WHERE user_id = ?', userId);
  const collation = getSqlDialect() === 'mysql' ? ' COLLATE utf8mb4_unicode_ci' : '';
  const assetStats = await get(`
      SELECT COALESCE(u.point, 0) + ROUND(COALESCE(SUM(
               CASE WHEN COALESCE(uc.is_hidden, 0) = 0
                    THEN COALESCE(s.base_value, 0) * (1 + COALESCE(uc.star, 0) * 0.8)
                    ELSE 0
                END
             ), 0)) AS total_asset
        FROM users u
        LEFT JOIN user_cards uc ON uc.user_id${collation} = u.id${collation}
        LEFT JOIN streamers s ON s.channel_id${collation} = uc.channel_id${collation}
       WHERE u.id = ?
       GROUP BY u.id
    `, userId);
  return {
    'user.total_asset': Number(assetStats?.total_asset || 0),
    'market.active_listing_count': Number(sellerMarketStats?.active_listing_count || 0),
    'market.active_fixed_listing_count': Number(sellerMarketStats?.active_fixed_listing_count || 0),
    'market.active_auction_listing_count': Number(sellerMarketStats?.active_auction_listing_count || 0),
    'market.sold_listing_count': Number(sellerMarketStats?.sold_listing_count || 0),
    'market.bought_listing_count': Number(buyerMarketStats?.bought_listing_count || 0),
    'market.distinct_buyer_count': Number(sellerMarketStats?.distinct_buyer_count || 0),
    'market.distinct_seller_count': Number(buyerMarketStats?.distinct_seller_count || 0),
    'market.active_bid_count': Number(activeBidStats?.c || 0),
    'market.watch_count': Number(watchStats?.c || 0),
  };
};
