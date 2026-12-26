import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { getDb } from '../../db/database.ts';
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  buildTrialBalance,
  computeSignedBalance,
  getJakartaDateRangeUtcBounds,
  isValidYmdDate,
  type AccountBalanceAggregate,
} from '../../lib/accounting.ts';
import { canViewIngredientCost, getJakartaDateIso, milliIdrToIdr } from '../../lib/masterData.ts';
import type {
  CashAccountType,
  CashFlowReport,
  GeneralLedgerEntry,
  GeneralLedgerReport,
  JournalSourceType,
  NormalBalance,
} from '../../types/financial.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

function resolveDateRange(query: Record<string, unknown>): { startDate: string; endDate: string } {
  const today = getJakartaDateIso();
  const defaultStart = `${today.slice(0, 7)}-01`;
  let startDate = isValidYmdDate(query['startDate']) ? query['startDate'] : defaultStart;
  let endDate = isValidYmdDate(query['endDate']) ? query['endDate'] : today;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }
  return { startDate, endDate };
}

function getAccountAggregates(db: DatabaseSync, startDate: string | null, endDate: string): AccountBalanceAggregate[] {
  const conds = ['je.entry_date <= ?'];
  const params: Array<string> = [endDate];
  if (startDate) {
    conds.push('je.entry_date >= ?');
    params.push(startDate);
  }
  const joinCond = conds.join(' AND ');

  const rows = db
    .prepare(
      `SELECT a.id AS account_id, a.code, a.name, a.account_type, a.normal_balance,
              COALESCE(SUM(CASE WHEN ${joinCond} THEN jl.debit_idr ELSE 0 END), 0) AS total_debit,
              COALESCE(SUM(CASE WHEN ${joinCond} THEN jl.credit_idr ELSE 0 END), 0) AS total_credit
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je ON je.id = jl.journal_id
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all(...params, ...params) as Array<{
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

// --- FINANCIAL REPORTS (reports.financial) ---

reportsRouter.get('/general-ledger', requirePermission('reports.financial'), (req, res) => {
  try {
    const db = getDb();
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
    const requestedAccId = Number(req.query['accountId'] ?? 0);

    const account = (
      Number.isInteger(requestedAccId) && requestedAccId > 0
        ? db.prepare('SELECT id, code, name, account_type, normal_balance FROM accounts WHERE id = ?').get(requestedAccId)
        : db.prepare('SELECT id, code, name, account_type, normal_balance FROM accounts ORDER BY code ASC LIMIT 1').get()
    ) as
      | {
          id: number;
          code: string;
          name: string;
          account_type: GeneralLedgerReport['account']['accountType'];
          normal_balance: NormalBalance;
        }
      | undefined;

    if (!account) {
      res.status(404).json({ error: 'Akun Chart of Accounts tidak ditemukan.' });
      return;
    }

    const openingRow = db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_idr), 0) AS d, COALESCE(SUM(jl.credit_idr), 0) AS c
         FROM journal_lines jl
         INNER JOIN journal_entries je ON je.id = jl.journal_id
         WHERE jl.account_id = ? AND je.entry_date < ?`,
      )
      .get(account.id, startDate) as { d: number; c: number };

    const openingBalanceIdr = computeSignedBalance(account.normal_balance, openingRow.d, openingRow.c);

    const lineRows = db
      .prepare(
        `SELECT je.id AS journal_id, je.journal_number, je.entry_date, je.source_type, je.source_ref,
                COALESCE(NULLIF(jl.description, ''), je.description) AS description,
                jl.debit_idr, jl.credit_idr, je.created_at
         FROM journal_lines jl
         INNER JOIN journal_entries je ON je.id = jl.journal_id
         WHERE jl.account_id = ? AND je.entry_date >= ? AND je.entry_date <= ?
         ORDER BY je.entry_date ASC, je.id ASC, jl.id ASC`,
      )
      .all(account.id, startDate, endDate) as Array<{
      journal_id: number;
      journal_number: string;
      entry_date: string;
      source_type: JournalSourceType;
      source_ref: string;
      description: string;
      debit_idr: number;
      credit_idr: number;
      created_at: string;
    }>;

    let running = openingBalanceIdr;
    let totalDebitIdr = 0;
    let totalCreditIdr = 0;

    const entries: GeneralLedgerEntry[] = lineRows.map((r) => {
      totalDebitIdr += r.debit_idr;
      totalCreditIdr += r.credit_idr;
      running += computeSignedBalance(account.normal_balance, r.debit_idr, r.credit_idr);
      return {
        journalId: r.journal_id,
        journalNumber: r.journal_number,
        entryDate: r.entry_date,
        sourceType: r.source_type,
        sourceRef: r.source_ref,
        description: r.description,
        debitIdr: r.debit_idr,
        creditIdr: r.credit_idr,
        runningBalanceIdr: running,
        createdAt: r.created_at,
      };
    });

    const report: GeneralLedgerReport = {
      startDate,
      endDate,
      account: {
        id: account.id,
        code: account.code,
        name: account.name,
        accountType: account.account_type,
        normalBalance: account.normal_balance,
      },
      openingBalanceIdr,
      totalDebitIdr,
      totalCreditIdr,
      closingBalanceIdr: running,
      entries,
    };

    res.json(report);
  } catch (error) {
    console.error('General ledger report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan Buku Besar.' });
  }
});

reportsRouter.get('/trial-balance', requirePermission('reports.financial'), (req, res) => {
  try {
    const db = getDb();
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
    const aggregates = getAccountAggregates(db, startDate, endDate);
    res.json(buildTrialBalance(startDate, endDate, aggregates));
  } catch (error) {
    console.error('Trial balance report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan Neraca Saldo.' });
  }
});

reportsRouter.get('/profit-loss', requirePermission('reports.financial'), (req, res) => {
  try {
    const db = getDb();
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
    const aggregates = getAccountAggregates(db, startDate, endDate);
    res.json(buildProfitAndLoss(startDate, endDate, aggregates));
  } catch (error) {
    console.error('Profit & Loss report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan Laba Rugi.' });
  }
});

reportsRouter.get('/balance-sheet', requirePermission('reports.financial'), (req, res) => {
  try {
    const db = getDb();
    const asOfDate = isValidYmdDate(req.query['endDate'])
      ? req.query['endDate']
      : isValidYmdDate(req.query['asOfDate'])
        ? req.query['asOfDate']
        : getJakartaDateIso();
    const aggregates = getAccountAggregates(db, null, asOfDate);
    res.json(buildBalanceSheet(asOfDate, aggregates));
  } catch (error) {
    console.error('Balance sheet report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan Neraca.' });
  }
});

reportsRouter.get('/cash-flow', requirePermission('reports.financial'), (req, res) => {
  try {
    const db = getDb();
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);

    const rows = db
      .prepare(
        `SELECT ca.id, ca.code, ca.name, ca.account_type, a.code AS coa_code,
                COALESCE(SUM(CASE WHEN je.entry_date < ? THEN jl.debit_idr - jl.credit_idr ELSE 0 END), 0) AS opening_bal,
                COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.debit_idr ELSE 0 END), 0) AS inflow,
                COALESCE(SUM(CASE WHEN je.entry_date >= ? AND je.entry_date <= ? THEN jl.credit_idr ELSE 0 END), 0) AS outflow
         FROM cash_accounts ca
         INNER JOIN accounts a ON a.id = ca.coa_account_id
         LEFT JOIN journal_lines jl ON jl.account_id = ca.coa_account_id
         LEFT JOIN journal_entries je ON je.id = jl.journal_id
         GROUP BY ca.id
         ORDER BY ca.is_default DESC, ca.code ASC`,
      )
      .all(startDate, startDate, endDate, startDate, endDate) as Array<{
      id: number;
      code: string;
      name: string;
      account_type: CashAccountType;
      coa_code: string;
      opening_bal: number;
      inflow: number;
      outflow: number;
    }>;

    let totalOpeningIdr = 0;
    let totalInflowIdr = 0;
    let totalOutflowIdr = 0;

    const accounts = rows.map((r) => {
      const netChangeIdr = r.inflow - r.outflow;
      const closingBalanceIdr = r.opening_bal + netChangeIdr;
      totalOpeningIdr += r.opening_bal;
      totalInflowIdr += r.inflow;
      totalOutflowIdr += r.outflow;
      return {
        cashAccountId: r.id,
        code: r.code,
        name: r.name,
        accountType: r.account_type,
        coaCode: r.coa_code,
        openingBalanceIdr: r.opening_bal,
        inflowIdr: r.inflow,
        outflowIdr: r.outflow,
        netChangeIdr,
        closingBalanceIdr,
      };
    });

    const report: CashFlowReport = {
      startDate,
      endDate,
      accounts,
      totalOpeningIdr,
      totalInflowIdr,
      totalOutflowIdr,
      totalNetChangeIdr: totalInflowIdr - totalOutflowIdr,
      totalClosingIdr: totalOpeningIdr + totalInflowIdr - totalOutflowIdr,
    };

    res.json(report);
  } catch (error) {
    console.error('Cash flow report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan Arus Kas.' });
  }
});

// --- OPERATIONAL REPORTS (reports.view) ---

reportsRouter.get('/sales-summary', requireAnyPermission(['reports.view', 'reports.financial']), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
    const { startUtcIso, endUtcIso } = getJakartaDateRangeUtcBounds(startDate, endDate);

    const canSeeAll =
      actor.permissions.includes('dashboard.full') ||
      actor.permissions.includes('pos.refund') ||
      actor.permissions.includes('reports.financial');
    const canSeeProfit =
      actor.permissions.includes('reports.financial') ||
      actor.permissions.includes('hpp.view') ||
      actor.permissions.includes('hpp.manage');

    const scopeClause = canSeeAll ? '' : 'AND s.cashier_id = ?';
    const scopeParams: Array<string | number> = canSeeAll ? [] : [actor.id];

    const salesTotalsRow = db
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

    const refundTotalsRow = db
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

    const byPaymentMethod = db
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
         ORDER BY total_idr DESC`,
      )
      .all(startUtcIso, endUtcIso, ...scopeParams, startUtcIso, endUtcIso, ...scopeParams) as Array<{
      method: string;
      tx_count: number;
      total_idr: number;
    }>;

    const topProducts = db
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
         LIMIT 20`,
      )
      .all(startUtcIso, endUtcIso, endUtcIso, ...scopeParams) as Array<{
      product_id: number;
      product_name: string;
      variant_name: string | null;
      qty_sold: number;
      revenue_idr: number;
    }>;

    const dailyRows = db
      .prepare(
        `SELECT date_ymd, SUM(tx_count) AS tx_count, SUM(net_rev_idr) AS revenue_idr
         FROM (
           SELECT date(s.created_at, '+7 hours') AS date_ymd,
                  1 AS tx_count,
                  MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) AS net_rev_idr
           FROM sales s
           WHERE s.created_at >= ? AND s.created_at < ? ${scopeClause}
           UNION ALL
           SELECT date(rf.created_at, '+7 hours') AS date_ymd,
                  0 AS tx_count,
                  -MAX(0, s.subtotal_idr - MIN(s.subtotal_idr, MAX(0, s.discount_idr))) AS net_rev_idr
           FROM refunds rf
           INNER JOIN sales s ON s.id = rf.sale_id
           WHERE rf.created_at >= ? AND rf.created_at < ? ${scopeClause}
         )
         GROUP BY date_ymd
         ORDER BY date_ymd ASC`,
      )
      .all(startUtcIso, endUtcIso, ...scopeParams, startUtcIso, endUtcIso, ...scopeParams) as Array<{
      date_ymd: string;
      tx_count: number;
      revenue_idr: number;
    }>;

    const shiftScope = canSeeAll ? '' : 'AND user_id = ?';
    const shifts = db
      .prepare(
        `SELECT id, session_code, user_name, status, opening_cash_idr, expected_cash_idr,
                actual_cash_idr, discrepancy_idr, opened_at, closed_at
         FROM cash_sessions
         WHERE opened_at < ? AND (closed_at IS NULL OR closed_at >= ?) ${shiftScope}
         ORDER BY id DESC
         LIMIT 50`,
      )
      .all(endUtcIso, startUtcIso, ...scopeParams) as Array<{
      id: number;
      session_code: string;
      user_name: string;
      status: string;
      opening_cash_idr: number;
      expected_cash_idr: number | null;
      actual_cash_idr: number | null;
      discrepancy_idr: number | null;
      opened_at: string;
      closed_at: string | null;
    }>;

    const taxIdr = salesTotalsRow.tax_idr - refundTotalsRow.refund_tax_idr;
    const serviceChargeIdr = salesTotalsRow.service_idr - refundTotalsRow.refund_service_idr;
    const netSalesIdr =
      salesTotalsRow.gross_subtotal - salesTotalsRow.discount_idr - refundTotalsRow.returns_idr;
    const grossReceiptsIdr = netSalesIdr + taxIdr + serviceChargeIdr;
    const netHppMilli = salesTotalsRow.hpp_milli - restoredHppRow.restored_hpp_milli;
    const roundedNetHpp = Number.isFinite(netHppMilli) ? Math.round(netHppMilli / 1000) : 0;
    const totalHppIdr = canSeeProfit ? (roundedNetHpp === 0 ? 0 : roundedNetHpp) : null;
    const grossProfitIdr = canSeeProfit && totalHppIdr !== null ? netSalesIdr - totalHppIdr : null;

    res.json({
      startDate,
      endDate,
      isPersonalScope: !canSeeAll,
      totals: {
        completedCount: salesTotalsRow.completed_cnt,
        voidedCount: refundTotalsRow.voided_cnt,
        refundedCount: refundTotalsRow.refunded_cnt,
        grossSubtotalIdr: salesTotalsRow.gross_subtotal,
        discountIdr: salesTotalsRow.discount_idr,
        taxIdr,
        serviceChargeIdr,
        returnsIdr: refundTotalsRow.returns_idr,
        netSalesIdr,
        grossReceiptsIdr,
        totalHppIdr,
        grossProfitIdr,
      },
      byPaymentMethod: byPaymentMethod.map((r) => ({
        method: r.method,
        txCount: r.tx_count,
        totalIdr: r.total_idr,
      })),
      topProducts: topProducts.map((r) => ({
        productId: r.product_id,
        productName: r.product_name,
        variantName: r.variant_name,
        qtySold: r.qty_sold,
        revenueIdr: r.revenue_idr,
      })),
      dailyTrend: dailyRows.map((r) => ({
        dateYmd: r.date_ymd,
        txCount: r.tx_count,
        revenueIdr: r.revenue_idr,
      })),
      shifts: shifts.map((s) => ({
        id: s.id,
        sessionCode: s.session_code,
        userName: s.user_name,
        status: s.status,
        openingCashIdr: s.opening_cash_idr,
        expectedCashIdr: s.expected_cash_idr,
        actualCashIdr: s.actual_cash_idr,
        discrepancyIdr: s.discrepancy_idr,
        openedAt: s.opened_at,
        closedAt: s.closed_at,
      })),
    });
  } catch (error) {
    console.error('Sales summary report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan penjualan.' });
  }
});

reportsRouter.get('/inventory-summary', requireAnyPermission(['reports.view', 'inventory.view', 'inventory.manage']), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
    const { startUtcIso, endUtcIso } = getJakartaDateRangeUtcBounds(startDate, endDate);
    const canSeeCost = canViewIngredientCost(req.authUser!.permissions);

    const ingRows = db
      .prepare(
        `SELECT i.id, i.sku, i.name, i.category, u.code AS base_unit_code,
                i.current_stock, i.minimum_stock, i.avg_cost_milli_idr
         FROM ingredients i
         INNER JOIN units u ON u.id = i.base_unit_id
         WHERE i.is_archived = 0
         ORDER BY i.category ASC, i.name ASC`,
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

    const items = ingRows.map((r) => {
      const isLow = r.current_stock <= r.minimum_stock;
      if (isLow) lowStockCount += 1;
      if (r.current_stock <= 0) outOfStockCount += 1;
      const valMilli = Math.round(r.current_stock * r.avg_cost_milli_idr);
      totalValMilli += valMilli;
      return {
        id: r.id,
        sku: r.sku,
        name: r.name,
        category: r.category,
        baseUnitCode: r.base_unit_code,
        currentStock: r.current_stock,
        minimumStock: r.minimum_stock,
        isLowStock: isLow,
        avgCostMilliIdr: canSeeCost ? r.avg_cost_milli_idr : null,
        stockValueIdr: canSeeCost ? milliIdrToIdr(valMilli) : null,
      };
    });

    const moveRows = db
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

    const movementCountInRange = moveRows.reduce((acc, r) => acc + r.cnt, 0);

    res.json({
      startDate,
      endDate,
      canViewCost: canSeeCost,
      totals: {
        activeIngredients: items.length,
        lowStockCount,
        outOfStockCount,
        totalValuationIdr: canSeeCost ? milliIdrToIdr(totalValMilli) : null,
        movementCountInRange,
      },
      items,
      movementsByType: moveRows.map((m) => ({
        movementType: m.movement_type,
        count: m.cnt,
        totalInBase: Math.round(m.in_qty * 1e6) / 1e6,
        totalOutBase: Math.round(m.out_qty * 1e6) / 1e6,
        totalCostIdr: canSeeCost ? milliIdrToIdr(m.cost_milli) : null,
      })),
    });
  } catch (error) {
    console.error('Inventory summary report failed:', error);
    res.status(500).json({ error: 'Gagal memuat laporan persediaan.' });
  }
});

reportsRouter.get(
  '/purchasing-summary',
  requireAnyPermission(['purchasing.view', 'purchasing.manage', 'reports.financial']),
  (req, res) => {
    try {
      const db = getDb();
      const { startDate, endDate } = resolveDateRange(req.query as Record<string, unknown>);
      const { startUtcIso, endUtcIso } = getJakartaDateRangeUtcBounds(startDate, endDate);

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
          `SELECT COUNT(*) AS gr_cnt, COALESCE(SUM(total_received_idr), 0) AS total_gr
           FROM goods_receipts
           WHERE created_at >= ? AND created_at < ?`,
        )
        .get(startUtcIso, endUtcIso) as { gr_cnt: number; total_gr: number };

      const bySupplier = db
        .prepare(
          `SELECT p.supplier_id, s.code AS supplier_code, p.supplier_name,
                  COUNT(*) AS po_count,
                  COALESCE(SUM(p.total_idr), 0) AS total_ordered,
                  COALESCE(SUM(p.paid_amount_idr), 0) AS total_paid
           FROM purchases p
           INNER JOIN suppliers s ON s.id = p.supplier_id
           WHERE p.status != 'cancelled' AND p.created_at >= ? AND p.created_at < ?
           GROUP BY p.supplier_id
           ORDER BY total_ordered DESC`,
        )
        .all(startUtcIso, endUtcIso) as Array<{
        supplier_id: number;
        supplier_code: string;
        supplier_name: string;
        po_count: number;
        total_ordered: number;
        total_paid: number;
      }>;

      const payableAggRow = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN COALESCE(gr.received_total, 0) > p.paid_amount_idr
               THEN COALESCE(gr.received_total, 0) - p.paid_amount_idr ELSE 0 END), 0) AS received_payable_idr,
             COALESCE(SUM(CASE WHEN p.paid_amount_idr > COALESCE(gr.received_total, 0)
               THEN p.paid_amount_idr - COALESCE(gr.received_total, 0) ELSE 0 END), 0) AS advance_paid_idr,
             COALESCE(SUM(CASE WHEN p.total_idr > COALESCE(gr.received_total, 0)
               THEN p.total_idr - COALESCE(gr.received_total, 0) ELSE 0 END), 0) AS committed_unreceived_idr
           FROM purchases p
           LEFT JOIN (
             SELECT purchase_id, SUM(total_received_idr) AS received_total
             FROM goods_receipts
             GROUP BY purchase_id
           ) gr ON gr.purchase_id = p.id
           WHERE p.status != 'cancelled'`,
        )
        .get() as {
        received_payable_idr: number;
        advance_paid_idr: number;
        committed_unreceived_idr: number;
      };

      const openPayables = db
        .prepare(
          `SELECT p.id, p.po_number, p.supplier_name, p.status, p.payment_status, p.total_idr, p.paid_amount_idr,
                  COALESCE(gr.received_total, 0) AS received_total_idr, p.created_at
           FROM purchases p
           LEFT JOIN (
             SELECT purchase_id, SUM(total_received_idr) AS received_total
             FROM goods_receipts
             GROUP BY purchase_id
           ) gr ON gr.purchase_id = p.id
           WHERE p.status != 'cancelled' AND COALESCE(gr.received_total, 0) > p.paid_amount_idr
           ORDER BY p.id DESC
           LIMIT 50`,
        )
        .all() as Array<{
        id: number;
        po_number: string;
        supplier_name: string;
        status: string;
        payment_status: string;
        total_idr: number;
        paid_amount_idr: number;
        received_total_idr: number;
        created_at: string;
      }>;

      res.json({
        startDate,
        endDate,
        totals: {
          poCount: poRow.po_cnt,
          totalPoValueIdr: poRow.total_po,
          totalPaidIdr: poRow.total_paid,
          totalOutstandingPayableIdr: payableAggRow.received_payable_idr,
          totalAdvancePaidIdr: payableAggRow.advance_paid_idr,
          totalCommittedUnreceivedIdr: payableAggRow.committed_unreceived_idr,
          receiptCount: grRow.gr_cnt,
          totalReceivedValueIdr: grRow.total_gr,
        },
        bySupplier: bySupplier.map((r) => ({
          supplierId: r.supplier_id,
          supplierCode: r.supplier_code,
          supplierName: r.supplier_name,
          poCount: r.po_count,
          totalOrderedIdr: r.total_ordered,
          totalPaidIdr: r.total_paid,
          outstandingIdr: Math.max(0, r.total_ordered - r.total_paid),
        })),
        openPayables: openPayables.map((p) => ({
          id: p.id,
          poNumber: p.po_number,
          supplierName: p.supplier_name,
          status: p.status,
          paymentStatus: p.payment_status,
          totalIdr: p.total_idr,
          receivedTotalIdr: p.received_total_idr,
          paidAmountIdr: p.paid_amount_idr,
          outstandingIdr: Math.max(0, p.received_total_idr - p.paid_amount_idr),
          createdAt: p.created_at,
        })),
      });
    } catch (error) {
      console.error('Purchasing summary report failed:', error);
      res.status(500).json({ error: 'Gagal memuat laporan purchasing.' });
    }
  },
);
