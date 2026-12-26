import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { getDb } from '../../db/database.ts';
import {
  buildProfitAndLoss,
  getJakartaDateRangeUtcBounds,
  type AccountBalanceAggregate,
} from '../../lib/accounting.ts';
import {
  buildHourlyAxis,
  computeAverageOrderValue,
  computeMarginPercent,
  computePeriodDeltaPercent,
  computeSharePercent,
  fillDailySeries,
  resolveAnalyticsPeriod,
} from '../../lib/analytics.ts';
import {
  canViewIngredientCost,
  getJakartaDayUtcBounds,
  milliIdrToIdr,
  roundQuantity,
} from '../../lib/masterData.ts';
import type {
  ActiveShiftSummary,
  AnalyticsResponse,
  CategorySalesRow,
  FinancialAnalyticsSection,
  InventoryAnalyticsSection,
  PaymentMethodShare,
  PurchasingAnalyticsSection,
  SalesAnalyticsSection,
  TopProductRow,
} from '../../types/analytics.ts';
import type { NormalBalance } from '../../types/financial.ts';
import { requireAuth, requirePermission, type AuthRequest } from '../authMiddleware.ts';

export const dashboardRouter = Router();

dashboardRouter.use(requireAuth);

function signedMilliToIdr(milli: number): number {
  if (!Number.isFinite(milli) || milli === 0) return 0;
  const rounded = Math.round(milli / 1000);
  return rounded === 0 ? 0 : rounded;
}

function getAccountAggregates(
  db: DatabaseSync,
  startDate: string,
  endDate: string,
): AccountBalanceAggregate[] {
  const rows = db
    .prepare(
      `SELECT a.id AS account_id, a.code, a.name, a.account_type, a.normal_balance,
              COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.debit_idr ELSE 0 END), 0) AS total_debit,
              COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.credit_idr ELSE 0 END), 0) AS total_credit
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je ON je.id = jl.journal_id
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all(startDate, endDate, startDate, endDate) as Array<{
    account_id: number;
    code: string;
    name: string;
    account_type: AccountBalanceAggregate['accountType'];
    normal_balance: NormalBalance;
    total_debit: number;
    total_credit: number;
  }>;

  return rows.map((r) => ({
    accountId: r.account_id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    normalBalance: r.normal_balance,
    totalDebitIdr: r.total_debit,
    totalCreditIdr: r.total_credit,
  }));
}

function querySalesTotals(
  db: DatabaseSync,
  startUtcIso: string,
  endUtcIso: string,
  cashierIdFilter: number | null,
): {
  completedCount: number;
  voidedCount: number;
  refundedCount: number;
  discountIdr: number;
  taxIdr: number;
  serviceChargeIdr: number;
  returnsIdr: number;
  netSalesIdr: number;
  grossReceiptsIdr: number;
  netHppMilli: number;
} {
  const scopeClause = cashierIdFilter !== null ? 'AND s.cashier_id = ?' : '';
  const scopeParams: Array<number> = cashierIdFilter !== null ? [cashierIdFilter] : [];

  const salesRow = db
    .prepare(
      `SELECT
         COUNT(
           CASE
             WHEN NOT EXISTS (
               SELECT 1 FROM refunds rf WHERE rf.sale_id = s.id AND rf.created_at < ?
             )
             THEN 1
           END
         ) AS completed_cnt,
         COALESCE(SUM(s.subtotal_idr), 0) AS gross_subtotal,
         COALESCE(SUM(MIN(s.subtotal_idr, MAX(0, s.discount_idr))), 0) AS discount_idr,
         COALESCE(SUM(s.tax_idr), 0) AS tax_idr,
         COALESCE(SUM(s.service_charge_idr), 0) AS service_idr,
         COALESCE(SUM(s.total_hpp_milli_idr), 0) AS hpp_milli
       FROM sales s
       WHERE s.created_at >= ? AND s.created_at < ? ${scopeClause}`,
    )
    .get(endUtcIso, startUtcIso, endUtcIso, ...scopeParams) as {
    completed_cnt: number;
    gross_subtotal: number;
    discount_idr: number;
    tax_idr: number;
    service_idr: number;
    hpp_milli: number;
  };

  const refundRow = db
    .prepare(
      `SELECT
         COUNT(CASE WHEN rf.refund_type = 'void' THEN 1 END) AS voided_cnt,
         COUNT(CASE WHEN rf.refund_type = 'refund' THEN 1 END) AS refunded_cnt,
         COALESCE(SUM(MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr)))), 0) AS returns_idr,
         COALESCE(SUM(s.tax_idr), 0) AS refund_tax_idr,
         COALESCE(SUM(s.service_charge_idr), 0) AS refund_service_idr
       FROM refunds rf
       INNER JOIN sales s ON s.id = rf.sale_id
       WHERE rf.created_at >= ? AND rf.created_at < ? ${scopeClause}`,
    )
    .get(startUtcIso, endUtcIso, ...scopeParams) as {
    voided_cnt: number;
    refunded_cnt: number;
    returns_idr: number;
    refund_tax_idr: number;
    refund_service_idr: number;
  };

  const restoredHppRow = db
    .prepare(
      `SELECT COALESCE(SUM(sm.total_cost_milli_idr), 0) AS restored_hpp_milli
       FROM stock_movements sm
       INNER JOIN sales s ON CAST(s.id AS TEXT) = sm.reference_id
       WHERE sm.movement_type = 'sale_reversal'
         AND sm.reference_type = 'sale_refund'
         AND sm.created_at >= ? AND sm.created_at < ? ${scopeClause}`,
    )
    .get(startUtcIso, endUtcIso, ...scopeParams) as {
    restored_hpp_milli: number;
  };

  const taxIdr = salesRow.tax_idr - refundRow.refund_tax_idr;
  const serviceChargeIdr = salesRow.service_idr - refundRow.refund_service_idr;
  const netSalesIdr = salesRow.gross_subtotal - salesRow.discount_idr - refundRow.returns_idr;
  const grossReceiptsIdr = netSalesIdr + taxIdr + serviceChargeIdr;

  return {
    completedCount: salesRow.completed_cnt,
    voidedCount: refundRow.voided_cnt,
    refundedCount: refundRow.refunded_cnt,
    discountIdr: salesRow.discount_idr,
    taxIdr,
    serviceChargeIdr,
    returnsIdr: refundRow.returns_idr,
    netSalesIdr,
    grossReceiptsIdr,
    netHppMilli: salesRow.hpp_milli - restoredHppRow.restored_hpp_milli,
  };
}

dashboardRouter.get('/foundation-summary', requirePermission('dashboard.view'), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const user = req.authUser!;

    const canSeeUsers = user.permissions.includes('users.view');
    const canSeeAudit = user.permissions.includes('audit.view');
    const canSeeProducts = user.permissions.includes('products.view') || user.permissions.includes('products.manage');
    const canSeeInventory =
      user.permissions.includes('inventory.view') ||
      user.permissions.includes('inventory.manage') ||
      user.permissions.includes('inventory.opname');
    const canSeeRecipes = user.permissions.includes('recipes.view') || user.permissions.includes('recipes.manage');
    const canSeeSuppliers =
      user.permissions.includes('purchasing.view') || user.permissions.includes('purchasing.manage');

    const totalUsers = canSeeUsers
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt
      : 0;
    const activeUsers = canSeeUsers
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get() as { cnt: number }).cnt
      : 0;
    const roleCount = (db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number }).cnt;
    const auditCount = canSeeAudit
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number }).cnt
      : 0;

    const productCount = canSeeProducts
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM products WHERE is_archived = 0').get() as { cnt: number }).cnt
      : 0;
    const categoryCount = canSeeProducts
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM categories WHERE is_active = 1').get() as { cnt: number }).cnt
      : 0;
    const ingredientCount = canSeeInventory
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM ingredients WHERE is_archived = 0').get() as { cnt: number }).cnt
      : 0;

    const canSeeAllPos =
      user.permissions.includes('dashboard.full') ||
      user.permissions.includes('reports.financial') ||
      user.permissions.includes('users.view') ||
      user.permissions.includes('pos.refund');
    const canSeeOwnPos = user.permissions.includes('pos.access') || user.permissions.includes('pos.shift');
    const canSeePos = canSeeAllPos || canSeeOwnPos;
    const isPersonalPosScope = !canSeeAllPos && canSeeOwnPos;
    const canSeeRevenue = canSeeAllPos || canSeeOwnPos;
    const canSeePurchasing =
      user.permissions.includes('purchasing.view') || user.permissions.includes('purchasing.manage');

    const supplierCount = canSeeSuppliers
      ? (db.prepare('SELECT COUNT(*) AS cnt FROM suppliers WHERE is_active = 1').get() as { cnt: number }).cnt
      : 0;
    const recipeCount = canSeeRecipes
      ? (
          db
            .prepare(
              `SELECT COUNT(*) AS cnt
               FROM recipes r
               INNER JOIN products p ON p.id = r.product_id
               WHERE r.is_active = 1 AND p.is_archived = 0`,
            )
            .get() as { cnt: number }
        ).cnt
      : 0;

    const { startUtcIso, endUtcIso } = getJakartaDayUtcBounds();
    const todaySalesRow = canSeeAllPos
      ? (db
          .prepare(
            `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_idr), 0) AS revenue
             FROM sales
             WHERE status = 'completed' AND created_at >= ? AND created_at < ?`,
          )
          .get(startUtcIso, endUtcIso) as { cnt: number; revenue: number })
      : canSeeOwnPos
        ? (db
            .prepare(
              `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_idr), 0) AS revenue
               FROM sales
               WHERE status = 'completed' AND cashier_id = ? AND created_at >= ? AND created_at < ?`,
            )
            .get(user.id, startUtcIso, endUtcIso) as { cnt: number; revenue: number })
        : { cnt: 0, revenue: 0 };

    const openShiftsCount = canSeeAllPos
      ? (db.prepare(`SELECT COUNT(*) AS cnt FROM cash_sessions WHERE status = 'open'`).get() as { cnt: number }).cnt
      : canSeeOwnPos
        ? (
            db
              .prepare(`SELECT COUNT(*) AS cnt FROM cash_sessions WHERE status = 'open' AND user_id = ?`)
              .get(user.id) as { cnt: number }
          ).cnt
        : 0;

    const lowStockCount = canSeeInventory
      ? (
          db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM ingredients
               WHERE is_archived = 0 AND (current_stock <= 0 OR (minimum_stock > 0 AND current_stock <= minimum_stock))`,
            )
            .get() as { cnt: number }
        ).cnt
      : 0;

    const todayMovementsCount = canSeeInventory
      ? (
          db
            .prepare(`SELECT COUNT(*) AS cnt FROM stock_movements WHERE created_at >= ? AND created_at < ?`)
            .get(startUtcIso, endUtcIso) as { cnt: number }
        ).cnt
      : 0;

    const pendingPoCount = canSeePurchasing
      ? (
          db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM purchases
               WHERE status IN ('draft', 'ordered', 'partial_received')`,
            )
            .get() as { cnt: number }
        ).cnt
      : 0;

    const settingsRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

    const recentLogs = canSeeAudit
      ? db
          .prepare(
            `SELECT id, actor_name, actor_role, action, entity_type, summary, created_at
             FROM audit_logs
             ORDER BY id DESC
             LIMIT 6`,
          )
          .all()
      : db
          .prepare(
            `SELECT id, actor_name, actor_role, action, entity_type, summary, created_at
             FROM audit_logs
             WHERE actor_id = ?
             ORDER BY id DESC
             LIMIT 6`,
          )
          .all(user.id);

    res.json({
      stats: {
        totalUsers,
        activeUsers,
        roleCount,
        auditCount,
        userPermissionCount: user.permissions.length,
        productCount,
        categoryCount,
        ingredientCount,
        supplierCount,
        recipeCount,
        todaySalesCount: todaySalesRow.cnt,
        todayRevenueIdr: canSeeRevenue && canSeePos ? todaySalesRow.revenue : null,
        isPersonalPosScope,
        openShiftsCount,
        lowStockCount,
        todayMovementsCount,
        pendingPoCount,
      },
      settings,
      recentLogs,
    });
  } catch (error) {
    console.error('Failed to load foundation dashboard summary:', error);
    res.status(500).json({ error: 'Gagal memuat ringkasan dashboard.' });
  }
});

dashboardRouter.get('/analytics', requirePermission('dashboard.view'), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;
    const perms = actor.permissions;

    const periodResult = resolveAnalyticsPeriod({
      preset: req.query['preset'],
      startDate: req.query['startDate'],
      endDate: req.query['endDate'],
    });
    if (!periodResult.ok) {
      res.status(400).json({ error: periodResult.error });
      return;
    }

    const period = periodResult.period;
    const { startUtcIso, endUtcIso } = getJakartaDateRangeUtcBounds(period.startDate, period.endDate);
    const { startUtcIso: prevStartUtcIso, endUtcIso: prevEndUtcIso } = getJakartaDateRangeUtcBounds(
      period.previousStartDate,
      period.previousEndDate,
    );

    const canViewFinancial = perms.includes('reports.financial');
    const canViewOutletSales =
      perms.includes('dashboard.full') || perms.includes('pos.refund') || canViewFinancial;
    const canViewOwnSales = perms.includes('pos.access') || perms.includes('pos.shift');
    const canViewSales = canViewOutletSales || canViewOwnSales;
    const isPersonalSalesScope = !canViewOutletSales && canViewOwnSales;
    const canViewProfit =
      canViewFinancial || perms.includes('hpp.view') || perms.includes('hpp.manage');
    const canViewInventory =
      perms.includes('inventory.manage') ||
      perms.includes('inventory.opname') ||
      perms.includes('dashboard.full') ||
      canViewFinancial;
    const canViewCost = canViewIngredientCost(perms);
    const canViewPurchasing =
      perms.includes('purchasing.view') || perms.includes('purchasing.manage') || canViewFinancial;

    const outletNameRow = db.prepare(`SELECT value FROM settings WHERE key = 'outlet_name'`).get() as
      | { value: string }
      | undefined;
    const outletName = outletNameRow?.value || 'Gavii';

    // --- 1. SALES ANALYTICS ---
    let sales: SalesAnalyticsSection | null = null;
    if (canViewSales) {
      const cashierFilter = canViewOutletSales ? null : actor.id;
      const scopeClause = cashierFilter !== null ? 'AND s.cashier_id = ?' : '';
      const scopeParams: Array<number> = cashierFilter !== null ? [cashierFilter] : [];

      const currTotals = querySalesTotals(db, startUtcIso, endUtcIso, cashierFilter);
      const prevTotals = querySalesTotals(db, prevStartUtcIso, prevEndUtcIso, cashierFilter);

      const currHppIdr = canViewProfit ? signedMilliToIdr(currTotals.netHppMilli) : null;
      const currGrossProfitIdr =
        canViewProfit && currHppIdr !== null ? currTotals.netSalesIdr - currHppIdr : null;
      const prevHppIdr = canViewProfit ? signedMilliToIdr(prevTotals.netHppMilli) : null;
      const prevGrossProfitIdr =
        canViewProfit && prevHppIdr !== null ? prevTotals.netSalesIdr - prevHppIdr : null;

      // Daily sales + refund + HPP series
      const dailyRaw = db
        .prepare(
          `SELECT date_ymd,
                  SUM(net_sales_idr) AS net_sales_idr,
                  SUM(gross_receipts_idr) AS gross_receipts_idr,
                  SUM(tx_count) AS tx_count,
                  SUM(returns_idr) AS returns_idr,
                  SUM(hpp_milli) AS hpp_milli
           FROM (
             SELECT date(s.created_at, '+7 hours') AS date_ymd,
                    MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) AS net_sales_idr,
                    (MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) + s.tax_idr + s.service_charge_idr) AS gross_receipts_idr,
                    CASE WHEN NOT EXISTS (SELECT 1 FROM refunds rf2 WHERE rf2.sale_id = s.id AND rf2.created_at < ?) THEN 1 ELSE 0 END AS tx_count,
                    0 AS returns_idr,
                    s.total_hpp_milli_idr AS hpp_milli
             FROM sales s
             WHERE s.created_at >= ? AND s.created_at < ? ${scopeClause}
             UNION ALL
             SELECT date(rf.created_at, '+7 hours') AS date_ymd,
                    -MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) AS net_sales_idr,
                    -(MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) + s.tax_idr + s.service_charge_idr) AS gross_receipts_idr,
                    0 AS tx_count,
                    MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) AS returns_idr,
                    0 AS hpp_milli
             FROM refunds rf
             INNER JOIN sales s ON s.id = rf.sale_id
             WHERE rf.created_at >= ? AND rf.created_at < ? ${scopeClause}
             UNION ALL
             SELECT date(sm.created_at, '+7 hours') AS date_ymd,
                    0 AS net_sales_idr,
                    0 AS gross_receipts_idr,
                    0 AS tx_count,
                    0 AS returns_idr,
                    -sm.total_cost_milli_idr AS hpp_milli
             FROM stock_movements sm
             INNER JOIN sales s ON CAST(s.id AS TEXT) = sm.reference_id
             WHERE sm.movement_type = 'sale_reversal'
               AND sm.reference_type = 'sale_refund'
               AND sm.created_at >= ? AND sm.created_at < ? ${scopeClause}
           )
           GROUP BY date_ymd
           ORDER BY date_ymd ASC`,
        )
        .all(
          endUtcIso,
          startUtcIso,
          endUtcIso,
          ...scopeParams,
          startUtcIso,
          endUtcIso,
          ...scopeParams,
          startUtcIso,
          endUtcIso,
          ...scopeParams,
        ) as Array<{
        date_ymd: string;
        net_sales_idr: number;
        gross_receipts_idr: number;
        tx_count: number;
        returns_idr: number;
        hpp_milli: number;
      }>;

      const dailySeries = fillDailySeries(
        period.startDate,
        period.endDate,
        dailyRaw.map((r) => {
          const hppIdr = canViewProfit ? signedMilliToIdr(r.hpp_milli) : null;
          return {
            dateYmd: r.date_ymd,
            netSalesIdr: r.net_sales_idr,
            grossReceiptsIdr: r.gross_receipts_idr,
            txCount: r.tx_count,
            returnsIdr: r.returns_idr,
            hppIdr,
            grossProfitIdr: canViewProfit && hppIdr !== null ? r.net_sales_idr - hppIdr : null,
          };
        }),
        (dateYmd) => ({
          dateYmd,
          netSalesIdr: 0,
          grossReceiptsIdr: 0,
          txCount: 0,
          returnsIdr: 0,
          hppIdr: canViewProfit ? 0 : null,
          grossProfitIdr: canViewProfit ? 0 : null,
        }),
      );

      // Hourly peak series (0..23 WIB) of non-refunded sales in period
      const hourlyRaw = db
        .prepare(
          `SELECT CAST(strftime('%H', s.created_at, '+7 hours') AS INTEGER) AS hour_wib,
                  COUNT(*) AS tx_count,
                  COALESCE(SUM(MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr)))), 0) AS net_sales_idr
           FROM sales s
           WHERE s.created_at >= ? AND s.created_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM refunds rf WHERE rf.sale_id = s.id AND rf.created_at < ?
             ) ${scopeClause}
           GROUP BY hour_wib
           ORDER BY hour_wib ASC`,
        )
        .all(startUtcIso, endUtcIso, endUtcIso, ...scopeParams) as Array<{
        hour_wib: number;
        tx_count: number;
        net_sales_idr: number;
      }>;

      const hourlySeries = buildHourlyAxis(
        hourlyRaw.map((r) => ({
          hour: r.hour_wib,
          label: `${String(r.hour_wib).padStart(2, '0')}:00`,
          txCount: r.tx_count,
          netSalesIdr: r.net_sales_idr,
        })),
        (hour, label) => ({ hour, label, txCount: 0, netSalesIdr: 0 }),
      );

      // Payment method composition
      const payRows = db
        .prepare(
          `SELECT method, SUM(tx_count) AS tx_count, SUM(delta_idr) AS total_idr
           FROM (
             SELECT p.method AS method, 1 AS tx_count, p.amount_idr AS delta_idr
             FROM payments p
             INNER JOIN sales s ON s.id = p.sale_id
             WHERE p.paid_at >= ? AND p.paid_at < ? ${scopeClause}
             UNION ALL
             SELECT rf.method AS method, 0 AS tx_count, -rf.amount_idr AS delta_idr
             FROM refunds rf
             INNER JOIN sales s ON s.id = rf.sale_id
             WHERE rf.created_at >= ? AND rf.created_at < ? ${scopeClause}
           )
           GROUP BY method
           HAVING SUM(tx_count) > 0 OR SUM(delta_idr) != 0
           ORDER BY total_idr DESC`,
        )
        .all(startUtcIso, endUtcIso, ...scopeParams, startUtcIso, endUtcIso, ...scopeParams) as Array<{
        method: string;
        tx_count: number;
        total_idr: number;
      }>;
      const totalPositivePay = payRows.reduce((acc, r) => acc + Math.max(0, r.total_idr), 0);
      const byPaymentMethod: PaymentMethodShare[] = payRows.map((r) => ({
        method: r.method,
        txCount: r.tx_count,
        totalIdr: r.total_idr,
        sharePct: computeSharePercent(Math.max(0, r.total_idr), totalPositivePay),
      }));

      // Category breakdown
      const catRows = db
        .prepare(
          `SELECT COALESCE(c.name, 'Tanpa Kategori') AS category_name,
                  SUM(si.quantity) AS qty_sold,
                  SUM(si.line_total_idr) AS revenue_idr
           FROM sale_items si
           INNER JOIN sales s ON s.id = si.sale_id
           LEFT JOIN products p ON p.id = si.product_id
           LEFT JOIN categories c ON c.id = p.category_id
           WHERE s.created_at >= ? AND s.created_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM refunds rf WHERE rf.sale_id = s.id AND rf.created_at < ?
             ) ${scopeClause}
           GROUP BY COALESCE(c.name, 'Tanpa Kategori')
           ORDER BY revenue_idr DESC
           LIMIT 8`,
        )
        .all(startUtcIso, endUtcIso, endUtcIso, ...scopeParams) as Array<{
        category_name: string;
        qty_sold: number;
        revenue_idr: number;
      }>;
      const totalCatRev = catRows.reduce((acc, r) => acc + Math.max(0, r.revenue_idr), 0);
      const byCategory: CategorySalesRow[] = catRows.map((r) => ({
        categoryName: r.category_name,
        qtySold: r.qty_sold,
        revenueIdr: r.revenue_idr,
        sharePct: computeSharePercent(r.revenue_idr, totalCatRev),
      }));

      // Top 8 products
      const prodRows = db
        .prepare(
          `SELECT si.product_id, si.product_name, si.variant_name,
                  SUM(si.quantity) AS qty_sold,
                  SUM(si.line_total_idr) AS revenue_idr
           FROM sale_items si
           INNER JOIN sales s ON s.id = si.sale_id
           WHERE s.created_at >= ? AND s.created_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM refunds rf WHERE rf.sale_id = s.id AND rf.created_at < ?
             ) ${scopeClause}
           GROUP BY si.product_id, si.variant_id
           ORDER BY revenue_idr DESC
           LIMIT 8`,
        )
        .all(startUtcIso, endUtcIso, endUtcIso, ...scopeParams) as Array<{
        product_id: number;
        product_name: string;
        variant_name: string | null;
        qty_sold: number;
        revenue_idr: number;
      }>;
      const totalProdRev = db
        .prepare(
          `SELECT COALESCE(SUM(si.line_total_idr), 0) AS total_rev
           FROM sale_items si
           INNER JOIN sales s ON s.id = si.sale_id
           WHERE s.created_at >= ? AND s.created_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM refunds rf WHERE rf.sale_id = s.id AND rf.created_at < ?
             ) ${scopeClause}`,
        )
        .get(startUtcIso, endUtcIso, endUtcIso, ...scopeParams) as { total_rev: number };
      const topProducts: TopProductRow[] = prodRows.map((r) => ({
        productId: r.product_id,
        productName: r.product_name,
        variantName: r.variant_name,
        qtySold: r.qty_sold,
        revenueIdr: r.revenue_idr,
        sharePct: computeSharePercent(r.revenue_idr, totalProdRev.total_rev),
      }));

      // Shift summary
      const shiftScope = cashierFilter !== null ? 'WHERE user_id = ?' : '';
      const openShiftCount = (
        db
          .prepare(
            cashierFilter !== null
              ? `SELECT COUNT(*) AS cnt FROM cash_sessions WHERE status = 'open' AND user_id = ?`
              : `SELECT COUNT(*) AS cnt FROM cash_sessions WHERE status = 'open'`,
          )
          .get(...scopeParams) as { cnt: number }
      ).cnt;
      const latestShift = db
        .prepare(
          `SELECT session_code, user_name, status, opened_at, opening_cash_idr, expected_cash_idr, discrepancy_idr
           FROM cash_sessions
           ${shiftScope}
           ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, id DESC
           LIMIT 1`,
        )
        .get(...scopeParams) as
        | {
            session_code: string;
            user_name: string;
            status: string;
            opened_at: string;
            opening_cash_idr: number;
            expected_cash_idr: number | null;
            discrepancy_idr: number | null;
          }
        | undefined;

      const shiftSummary: ActiveShiftSummary = {
        openCount: openShiftCount,
        latestShiftCode: latestShift?.session_code ?? null,
        latestShiftUser: latestShift?.user_name ?? null,
        latestShiftStatus: latestShift?.status ?? null,
        latestOpenedAt: latestShift?.opened_at ?? null,
        latestOpeningCashIdr: latestShift?.opening_cash_idr ?? null,
        latestExpectedCashIdr: latestShift?.expected_cash_idr ?? null,
        latestDiscrepancyIdr: latestShift?.discrepancy_idr ?? null,
      };

      sales = {
        totals: {
          netSalesIdr: currTotals.netSalesIdr,
          prevNetSalesIdr: prevTotals.netSalesIdr,
          netSalesDeltaPct: computePeriodDeltaPercent(currTotals.netSalesIdr, prevTotals.netSalesIdr),
          grossReceiptsIdr: currTotals.grossReceiptsIdr,
          returnsIdr: currTotals.returnsIdr,
          discountIdr: currTotals.discountIdr,
          taxIdr: currTotals.taxIdr,
          serviceChargeIdr: currTotals.serviceChargeIdr,
          completedCount: currTotals.completedCount,
          prevCompletedCount: prevTotals.completedCount,
          completedDeltaPct: computePeriodDeltaPercent(currTotals.completedCount, prevTotals.completedCount),
          voidedCount: currTotals.voidedCount,
          refundedCount: currTotals.refundedCount,
          avgOrderValueIdr: computeAverageOrderValue(currTotals.netSalesIdr, currTotals.completedCount),
          totalHppIdr: currHppIdr,
          grossProfitIdr: currGrossProfitIdr,
          prevGrossProfitIdr: prevGrossProfitIdr,
          grossProfitDeltaPct:
            currGrossProfitIdr !== null && prevGrossProfitIdr !== null
              ? computePeriodDeltaPercent(currGrossProfitIdr, prevGrossProfitIdr)
              : null,
          grossMarginPct:
            currGrossProfitIdr !== null
              ? computeMarginPercent(currGrossProfitIdr, currTotals.netSalesIdr)
              : null,
        },
        dailySeries,
        hourlySeries,
        byPaymentMethod,
        byCategory,
        topProducts,
        shiftSummary,
      };
    }

    // --- 2. INVENTORY ANALYTICS ---
    let inventory: InventoryAnalyticsSection | null = null;
    if (canViewInventory) {
      const ingRows = db
        .prepare(
          `SELECT i.id, i.sku, i.name, i.category, u.code AS base_unit_code,
                  i.current_stock, i.minimum_stock, i.avg_cost_milli_idr
           FROM ingredients i
           INNER JOIN units u ON u.id = i.base_unit_id
           WHERE i.is_archived = 0
           ORDER BY i.name ASC`,
        )
        .all() as Array<{
        id: number;
        sku: string;
        name: string;
        category: string;
        base_unit_code: string;
        current_stock: number;
        minimum_stock: number;
        avg_cost_milli_idr: number;
      }>;

      let lowStockCount = 0;
      let outOfStockCount = 0;
      let totalValMilli = 0;
      const lowStockAll = [];

      for (const r of ingRows) {
        const isOut = r.current_stock <= 0;
        const isLow = isOut || (r.minimum_stock > 0 && r.current_stock <= r.minimum_stock);
        if (isOut) outOfStockCount += 1;
        if (isLow) {
          lowStockCount += 1;
          lowStockAll.push({
            id: r.id,
            sku: r.sku,
            name: r.name,
            category: r.category,
            baseUnitCode: r.base_unit_code,
            currentStock: roundQuantity(r.current_stock, 3),
            minimumStock: roundQuantity(r.minimum_stock, 3),
            isOutOfStock: isOut,
            shortageQty: roundQuantity(Math.max(0, r.minimum_stock - r.current_stock), 3),
          });
        }
        totalValMilli += Math.round(r.current_stock * r.avg_cost_milli_idr);
      }

      lowStockAll.sort((a, b) => {
        if (a.isOutOfStock !== b.isOutOfStock) return a.isOutOfStock ? -1 : 1;
        return b.shortageQty - a.shortageQty;
      });

      const moveDailyRaw = db
        .prepare(
          `SELECT date(created_at, '+7 hours') AS date_ymd,
                  SUM(CASE WHEN quantity_delta_base > 0 THEN 1 ELSE 0 END) AS in_cnt,
                  SUM(CASE WHEN quantity_delta_base < 0 AND movement_type != 'sale_deduction' THEN 1 ELSE 0 END) AS out_cnt,
                  SUM(CASE WHEN movement_type = 'sale_deduction' THEN 1 ELSE 0 END) AS sale_ded_cnt
           FROM stock_movements
           WHERE created_at >= ? AND created_at < ?
           GROUP BY date_ymd
           ORDER BY date_ymd ASC`,
        )
        .all(startUtcIso, endUtcIso) as Array<{
        date_ymd: string;
        in_cnt: number;
        out_cnt: number;
        sale_ded_cnt: number;
      }>;

      const dailyMovementSeries = fillDailySeries(
        period.startDate,
        period.endDate,
        moveDailyRaw.map((r) => ({
          dateYmd: r.date_ymd,
          inCount: r.in_cnt,
          outCount: r.out_cnt,
          saleDeductionCount: r.sale_ded_cnt,
        })),
        (dateYmd) => ({ dateYmd, inCount: 0, outCount: 0, saleDeductionCount: 0 }),
      );

      const moveTypeRaw = db
        .prepare(
          `SELECT movement_type,
                  COUNT(*) AS cnt,
                  COALESCE(SUM(CASE WHEN quantity_delta_base > 0 THEN quantity_delta_base ELSE 0 END), 0) AS in_qty,
                  COALESCE(SUM(CASE WHEN quantity_delta_base < 0 THEN ABS(quantity_delta_base) ELSE 0 END), 0) AS out_qty,
                  COALESCE(SUM(total_cost_milli_idr), 0) AS cost_milli
           FROM stock_movements
           WHERE created_at >= ? AND created_at < ?
           GROUP BY movement_type
           ORDER BY cnt DESC`,
        )
        .all(startUtcIso, endUtcIso) as Array<{
        movement_type: string;
        cnt: number;
        in_qty: number;
        out_qty: number;
        cost_milli: number;
      }>;

      const movementCountInRange = moveTypeRaw.reduce((acc, r) => acc + r.cnt, 0);

      const opnameCountRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM stock_opnames WHERE created_at >= ? AND created_at < ?`)
        .get(startUtcIso, endUtcIso) as { cnt: number };

      const topConsumedRaw = db
        .prepare(
          `SELECT sm.ingredient_id, i.sku, i.name, u.code AS base_unit_code,
                  COUNT(*) AS usage_cnt,
                  COALESCE(SUM(ABS(sm.quantity_delta_base)), 0) AS consumed_qty,
                  COALESCE(SUM(sm.total_cost_milli_idr), 0) AS cost_milli
           FROM stock_movements sm
           INNER JOIN ingredients i ON i.id = sm.ingredient_id
           INNER JOIN units u ON u.id = i.base_unit_id
           WHERE sm.movement_type = 'sale_deduction'
             AND sm.created_at >= ? AND sm.created_at < ?
           GROUP BY sm.ingredient_id
           ORDER BY cost_milli DESC, consumed_qty DESC
           LIMIT 8`,
        )
        .all(startUtcIso, endUtcIso) as Array<{
        ingredient_id: number;
        sku: string;
        name: string;
        base_unit_code: string;
        usage_cnt: number;
        consumed_qty: number;
        cost_milli: number;
      }>;

      inventory = {
        totals: {
          activeIngredients: ingRows.length,
          lowStockCount,
          outOfStockCount,
          totalValuationIdr: canViewCost ? milliIdrToIdr(totalValMilli) : null,
          movementCountInRange,
          opnameCountInRange: opnameCountRow.cnt,
        },
        lowStockItems: lowStockAll.slice(0, 10),
        dailyMovementSeries,
        movementsByType: moveTypeRaw.map((m) => ({
          movementType: m.movement_type,
          count: m.cnt,
          totalInBase: roundQuantity(m.in_qty, 3),
          totalOutBase: roundQuantity(m.out_qty, 3),
          totalCostIdr: canViewCost ? milliIdrToIdr(m.cost_milli) : null,
        })),
        topConsumedIngredients: topConsumedRaw.map((c) => ({
          ingredientId: c.ingredient_id,
          sku: c.sku,
          name: c.name,
          baseUnitCode: c.base_unit_code,
          consumedQtyBase: roundQuantity(c.consumed_qty, 3),
          totalCostIdr: canViewCost ? milliIdrToIdr(c.cost_milli) : null,
          usageCount: c.usage_cnt,
        })),
      };
    }

    // --- 3. PURCHASING ANALYTICS ---
    let purchasing: PurchasingAnalyticsSection | null = null;
    if (canViewPurchasing) {
      const poRow = db
        .prepare(
          `SELECT COUNT(*) AS po_cnt,
                  COALESCE(SUM(total_idr), 0) AS total_po,
                  COALESCE(SUM(paid_amount_idr), 0) AS total_paid
           FROM purchases
           WHERE status != 'cancelled' AND created_at >= ? AND created_at < ?`,
        )
        .get(startUtcIso, endUtcIso) as { po_cnt: number; total_po: number; total_paid: number };

      const grRow = db
        .prepare(
          `SELECT COALESCE(SUM(total_received_idr), 0) AS total_gr
           FROM goods_receipts
           WHERE created_at >= ? AND created_at < ?`,
        )
        .get(startUtcIso, endUtcIso) as { total_gr: number };

      const pendingPoCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM purchases WHERE status IN ('draft', 'ordered', 'partial_received')`,
          )
          .get() as { cnt: number }
      ).cnt;

      const payableRow = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN COALESCE(gr.received_total, 0) > p.paid_amount_idr
               THEN COALESCE(gr.received_total, 0) - p.paid_amount_idr ELSE 0 END), 0) AS received_payable_idr,
             COALESCE(SUM(CASE WHEN p.paid_amount_idr > COALESCE(gr.received_total, 0)
               THEN p.paid_amount_idr - COALESCE(gr.received_total, 0) ELSE 0 END), 0) AS advance_paid_idr
           FROM purchases p
           LEFT JOIN (
             SELECT purchase_id, SUM(total_received_idr) AS received_total
             FROM goods_receipts
             GROUP BY purchase_id
           ) gr ON gr.purchase_id = p.id
           WHERE p.status != 'cancelled'`,
        )
        .get() as { received_payable_idr: number; advance_paid_idr: number };

      const supplierRaw = db
        .prepare(
          `SELECT p.supplier_id, s.code AS supplier_code, p.supplier_name,
                  COUNT(*) AS po_count,
                  COALESCE(SUM(p.total_idr), 0) AS total_ordered,
                  COALESCE(SUM(p.paid_amount_idr), 0) AS total_paid
           FROM purchases p
           INNER JOIN suppliers s ON s.id = p.supplier_id
           WHERE p.status != 'cancelled' AND p.created_at >= ? AND p.created_at < ?
           GROUP BY p.supplier_id
           ORDER BY total_ordered DESC
           LIMIT 6`,
        )
        .all(startUtcIso, endUtcIso) as Array<{
        supplier_id: number;
        supplier_code: string;
        supplier_name: string;
        po_count: number;
        total_ordered: number;
        total_paid: number;
      }>;

      const totalSupOrd = supplierRaw.reduce((acc, r) => acc + Math.max(0, r.total_ordered), 0);

      purchasing = {
        totals: {
          poCount: poRow.po_cnt,
          totalPoValueIdr: poRow.total_po,
          totalReceivedValueIdr: grRow.total_gr,
          totalPaidIdr: poRow.total_paid,
          totalOutstandingPayableIdr: payableRow.received_payable_idr,
          totalAdvancePaidIdr: payableRow.advance_paid_idr,
          pendingPoCount,
        },
        bySupplier: supplierRaw.map((r) => ({
          supplierId: r.supplier_id,
          supplierCode: r.supplier_code,
          supplierName: r.supplier_name,
          poCount: r.po_count,
          totalOrderedIdr: r.total_ordered,
          totalPaidIdr: r.total_paid,
          sharePct: computeSharePercent(r.total_ordered, totalSupOrd),
        })),
      };
    }

    // --- 4. FINANCIAL ANALYTICS (reports.financial ONLY) ---
    let financial: FinancialAnalyticsSection | null = null;
    if (canViewFinancial) {
      const currPnl = buildProfitAndLoss(
        period.startDate,
        period.endDate,
        getAccountAggregates(db, period.startDate, period.endDate),
      );
      const prevPnl = buildProfitAndLoss(
        period.previousStartDate,
        period.previousEndDate,
        getAccountAggregates(db, period.previousStartDate, period.previousEndDate),
      );

      const glDailyRaw = db
        .prepare(
          `SELECT je.entry_date AS date_ymd,
                  COALESCE(SUM(CASE WHEN a.account_type = 'revenue'
                    THEN jl.credit_idr - jl.debit_idr
                    ELSE 0 END), 0) AS revenue_idr,
                  COALESCE(SUM(CASE WHEN a.account_type = 'cogs'
                    THEN jl.debit_idr - jl.credit_idr
                    ELSE 0 END), 0) AS cogs_idr,
                  COALESCE(SUM(CASE WHEN a.account_type = 'expense'
                    THEN jl.debit_idr - jl.credit_idr
                    ELSE 0 END), 0) AS expense_idr
           FROM journal_lines jl
           INNER JOIN journal_entries je ON je.id = jl.journal_id
           INNER JOIN accounts a ON a.id = jl.account_id
           WHERE je.entry_date >= ? AND je.entry_date <= ?
             AND a.account_type IN ('revenue', 'cogs', 'expense')
           GROUP BY je.entry_date
           ORDER BY je.entry_date ASC`,
        )
        .all(period.startDate, period.endDate) as Array<{
        date_ymd: string;
        revenue_idr: number;
        cogs_idr: number;
        expense_idr: number;
      }>;

      const dailySeries = fillDailySeries(
        period.startDate,
        period.endDate,
        glDailyRaw.map((r) => ({
          dateYmd: r.date_ymd,
          revenueIdr: r.revenue_idr,
          cogsIdr: r.cogs_idr,
          expenseIdr: r.expense_idr,
          netProfitIdr: r.revenue_idr - r.cogs_idr - r.expense_idr,
        })),
        (dateYmd) => ({ dateYmd, revenueIdr: 0, cogsIdr: 0, expenseIdr: 0, netProfitIdr: 0 }),
      );

      const totalPosExp = currPnl.expenseLines.reduce((acc, e) => acc + Math.max(0, e.amountIdr), 0);
      const expensesByAccount = [...currPnl.expenseLines]
        .filter((e) => e.amountIdr !== 0)
        .sort((a, b) => b.amountIdr - a.amountIdr)
        .slice(0, 8)
        .map((e) => ({
          accountId: e.accountId,
          code: e.code,
          name: e.name,
          amountIdr: e.amountIdr,
          sharePct: computeSharePercent(Math.max(0, e.amountIdr), totalPosExp),
        }));

      const cashRows = db
        .prepare(
          `SELECT ca.id, ca.code, ca.name, ca.account_type, a.code AS coa_code,
                  COALESCE(SUM(CASE WHEN je.entry_date <= ? THEN jl.debit_idr - jl.credit_idr ELSE 0 END), 0) AS bal_idr,
                  COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.debit_idr ELSE 0 END), 0) AS inflow_idr,
                  COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.credit_idr ELSE 0 END), 0) AS outflow_idr
           FROM cash_accounts ca
           INNER JOIN accounts a ON a.id = ca.coa_account_id
           LEFT JOIN journal_lines jl ON jl.account_id = ca.coa_account_id
           LEFT JOIN journal_entries je ON je.id = jl.journal_id
           WHERE ca.is_active = 1
           GROUP BY ca.id
           ORDER BY bal_idr DESC, ca.code ASC`,
        )
        .all(period.endDate, period.startDate, period.endDate, period.startDate, period.endDate) as Array<{
        id: number;
        code: string;
        name: string;
        account_type: string;
        coa_code: string;
        bal_idr: number;
        inflow_idr: number;
        outflow_idr: number;
      }>;

      const totalCashBalanceIdr = cashRows.reduce((acc, r) => acc + r.bal_idr, 0);
      const totalPositiveCash = cashRows.reduce((acc, r) => acc + Math.max(0, r.bal_idr), 0);
      const totalInflowIdr = cashRows.reduce((acc, r) => acc + r.inflow_idr, 0);
      const totalOutflowIdr = cashRows.reduce((acc, r) => acc + r.outflow_idr, 0);

      financial = {
        totals: {
          netRevenueIdr: currPnl.netRevenueIdr,
          prevNetRevenueIdr: prevPnl.netRevenueIdr,
          revenueDeltaPct: computePeriodDeltaPercent(currPnl.netRevenueIdr, prevPnl.netRevenueIdr),
          totalCogsIdr: currPnl.totalCogsIdr,
          grossProfitIdr: currPnl.grossProfitIdr,
          grossMarginPct: computeMarginPercent(currPnl.grossProfitIdr, currPnl.netRevenueIdr),
          totalExpensesIdr: currPnl.totalExpensesIdr,
          netProfitIdr: currPnl.netProfitIdr,
          prevNetProfitIdr: prevPnl.netProfitIdr,
          netProfitDeltaPct: computePeriodDeltaPercent(currPnl.netProfitIdr, prevPnl.netProfitIdr),
          netMarginPct: computeMarginPercent(currPnl.netProfitIdr, currPnl.netRevenueIdr),
          totalCashBalanceIdr,
          totalInflowIdr,
          totalOutflowIdr,
        },
        dailySeries,
        expensesByAccount,
        cashBalances: cashRows.map((r) => ({
          cashAccountId: r.id,
          code: r.code,
          name: r.name,
          accountType: r.account_type,
          coaCode: r.coa_code,
          balanceIdr: r.bal_idr,
          sharePct: computeSharePercent(Math.max(0, r.bal_idr), totalPositiveCash),
        })),
      };
    }

    const payload: AnalyticsResponse = {
      outletName,
      period,
      scope: {
        roleLabel:
          actor.roles && actor.roles.length > 1
            ? actor.roles.map((r) => r.name).join(' + ')
            : actor.roleName,
        isPersonalSalesScope,
        canViewSales,
        canViewOutletSales,
        canViewProfit,
        canViewFinancial,
        canViewInventory,
        canViewCost,
        canViewPurchasing,
      },
      sales,
      inventory,
      purchasing,
      financial,
    };

    res.json(payload);
  } catch (error) {
    console.error('Failed to load dashboard analytics:', error);
    res.status(500).json({ error: 'Gagal memuat data analitik dashboard.' });
  }
});

