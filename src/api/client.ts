import type { PermissionCode, RoleCode } from '../lib/rbac.ts';
import type { AnalyticsPreset, AnalyticsResponse } from '../types/analytics.ts';
import type {
  AuditLogItem,
  AuthUser,
  FoundationSummary,
  ManagedUser,
  PermissionItem,
  RoleItem,
} from '../types/foundation.ts';
import type {
  CategoryItem,
  IngredientItem,
  ModifierItem,
  ProductItem,
  ProductPriceHistoryItem,
  RecipeItem,
  SupplierItem,
  UnitCategory,
  UnitConversionItem,
  UnitItem,
} from '../types/masterData.ts';
import type {
  CashSessionItem,
  CostHistoryItem,
  GoodsReceiptItem,
  PaymentMethod,
  PosCashAccountOption,
  PosCatalogCategory,
  PosCatalogProduct,
  PosSettingsConfig,
  PurchaseOrderItem,
  SaleTransactionItem,
  StockMovementItem,
  StockOpnameItem,
} from '../types/coreOps.ts';
import type {
  AccountItem,
  AccountType,
  BalanceSheetReport,
  CashAccountItem,
  CashAccountType,
  CashFlowReport,
  GeneralLedgerReport,
  HppProductOverviewItem,
  HppSnapshotItem,
  InventorySummaryReport,
  JournalEntryItem,
  NormalBalance,
  ProfitLossReport,
  PurchasingSummaryReport,
  SalesSummaryReport,
  TrialBalanceReport,
} from '../types/financial.ts';

// Optional Bearer fallback kept strictly in JS memory (primary persistence uses HttpOnly Partitioned cookie)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

async function apiRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'GaviiApp');
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });
  const contentType = response.headers.get('content-type') ?? '';

  if (!response.ok) {
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as { error?: string };
      throw new Error(payload.error || `Permintaan gagal (${response.status})`);
    }
    throw new Error(`Permintaan gagal (${response.status})`);
  }

  return (await response.json()) as T;
}

export const api = {
  getBootstrapStatus: () => apiRequest<{ needsOwnerSetup: boolean }>('/api/auth/bootstrap-status'),

  setupOwner: (payload: { fullName: string; username: string; email: string; password: string }) =>
    apiRequest<{ token: string; expiresAt: string; user: AuthUser }>('/api/auth/setup-owner', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { identifier: string; password: string }) =>
    apiRequest<{ token: string; expiresAt: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    apiRequest<{ message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => apiRequest<{ success: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => apiRequest<{ user: AuthUser }>('/api/auth/me'),

  getFoundationSummary: () => apiRequest<FoundationSummary>('/api/dashboard/foundation-summary'),

  getDashboardAnalytics: (params?: {
    preset?: AnalyticsPreset;
    startDate?: string;
    endDate?: string;
  }) => {
    const query = new URLSearchParams();
    if (params?.preset) query.set('preset', params.preset);
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    const qs = query.toString();
    return apiRequest<AnalyticsResponse>(`/api/dashboard/analytics${qs ? `?${qs}` : ''}`);
  },

  getRolesAndPermissions: () =>
    apiRequest<{
      roles: RoleItem[];
      permissions: PermissionItem[];
      defaultPermissionsByRole: Record<RoleCode, PermissionCode[]>;
    }>('/api/users/roles'),

  getUsers: () => apiRequest<{ users: ManagedUser[] }>('/api/users'),

  createUser: (payload: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    roleCode: RoleCode;
    roleCodes?: RoleCode[];
  }) =>
    apiRequest<{ id: number; message: string }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (
    userId: number,
    payload: {
      fullName?: string;
      roleCode?: RoleCode;
      roleCodes?: RoleCode[];
      isActive?: boolean;
      newPassword?: string;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateUserPermissions: (
    userId: number,
    overrides: Array<{ permissionCode: PermissionCode; granted: boolean }>,
  ) =>
    apiRequest<{ message: string }>(`/api/users/${userId}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({ overrides }),
    }),

  getAuditLogs: (params?: {
    search?: string;
    entityType?: string;
    page?: number;
    pageSize?: number;
    sortBy?: 'created_at' | 'actor_name' | 'action' | 'entity_type';
    sortDir?: 'asc' | 'desc';
  }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.entityType && params.entityType !== 'all') query.set('entityType', params.entityType);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    if (params?.sortBy) query.set('sortBy', params.sortBy);
    if (params?.sortDir) query.set('sortDir', params.sortDir);
    const qs = query.toString();
    return apiRequest<{
      logs: AuditLogItem[];
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/audit-logs${qs ? `?${qs}` : ''}`);
  },

  getSettings: () =>
    apiRequest<{
      settings: Record<string, string>;
      details: Array<{ key: string; value: string; description: string; updated_at: string }>;
    }>('/api/settings'),

  updateSettings: (settings: Record<string, string>) =>
    apiRequest<{ message: string }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ settings }),
    }),

  verifyDatabaseBackup: () =>
    apiRequest<{
      ok: boolean;
      details: string;
      checkedAt: string;
      stats: {
        users: number;
        roles: number;
        auditLogs: number;
        products?: number;
        ingredients?: number;
        sales?: number;
        purchases?: number;
        accounts?: number;
        cashAccounts?: number;
        journalEntries?: number;
        hppSnapshots?: number;
        doubleEntryOk?: boolean;
        doubleEntryDetails?: string;
      };
    }>('/api/settings/backup-verify', { method: 'POST' }),

  downloadBackupBlob: async (): Promise<{ blob: Blob; filename: string }> => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'GaviiApp');
    if (inMemoryToken) {
      headers.set('Authorization', `Bearer ${inMemoryToken}`);
    }
    const response = await fetch('/api/settings/backup-download', {
      credentials: 'include',
      headers,
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(payload.error || 'Gagal mengunduh file backup.');
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] ?? `gavii-backup-${new Date().toISOString().slice(0, 10)}.db`;
    return { blob: await response.blob(), filename };
  },

  restoreDatabaseBackup: (payload: { fileBase64: string; fileName: string }) =>
    apiRequest<{
      message: string;
      restoredUsers: number;
      restoredAuditLogs: number;
      restoredProducts?: number;
      restoredIngredients?: number;
      restoredSales?: number;
      restoredPurchases?: number;
      restoredAccounts?: number;
      restoredCashAccounts?: number;
      restoredJournalEntries?: number;
      restoredHppSnapshots?: number;
      doubleEntryOk?: boolean;
      preRestoreBackupFile: string | null;
      sessionStillValid: boolean;
    }>('/api/settings/backup-restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Phase 2: Master Data ---
  getCategories: () => apiRequest<{ categories: CategoryItem[] }>('/api/master/categories'),
  createCategory: (payload: { name: string; description?: string; sortOrder?: number }) =>
    apiRequest<{ id: number; message: string }>('/api/master/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCategory: (
    id: number,
    payload: { name?: string; description?: string; sortOrder?: number; isActive?: boolean },
  ) =>
    apiRequest<{ message: string }>(`/api/master/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getModifiers: () => apiRequest<{ modifiers: ModifierItem[] }>('/api/master/modifiers'),
  createModifier: (payload: { name: string; groupName: string; priceDeltaIdr: number }) =>
    apiRequest<{ id: number; message: string }>('/api/master/modifiers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateModifier: (
    id: number,
    payload: {
      name?: string;
      groupName?: string;
      priceDeltaIdr?: number;
      isAvailable?: boolean;
      isArchived?: boolean;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/master/modifiers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getProducts: () => apiRequest<{ products: ProductItem[] }>('/api/master/products'),
  createProduct: (payload: {
    categoryId: number;
    sku: string;
    name: string;
    description?: string;
    sellingPriceIdr: number;
    isAvailable: boolean;
    hasVariants: boolean;
    variants?: Array<{ name: string; sku: string; priceIdr: number; isAvailable?: boolean }>;
    modifierIds?: number[];
  }) =>
    apiRequest<{ id: number; message: string }>('/api/master/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProduct: (
    id: number,
    payload: {
      categoryId?: number;
      sku?: string;
      name?: string;
      description?: string;
      sellingPriceIdr?: number;
      isAvailable?: boolean;
      isArchived?: boolean;
      hasVariants?: boolean;
      variants?: Array<{
        id?: number;
        name: string;
        sku: string;
        priceIdr: number;
        isAvailable?: boolean;
        isArchived?: boolean;
      }>;
      modifierIds?: number[];
      changeReason?: string;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/master/products/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getProductPriceHistory: (productId?: number, limit = 200) => {
    const params = new URLSearchParams();
    if (productId) params.set('productId', String(productId));
    if (limit) params.set('limit', String(limit));
    const qs = params.toString();
    return apiRequest<{ histories: ProductPriceHistoryItem[] }>(
      `/api/master/products/price-history${qs ? `?${qs}` : ''}`,
    );
  },

  getUnits: () => apiRequest<{ units: UnitItem[] }>('/api/master/units'),
  createUnit: (payload: { code: string; name: string; category: UnitCategory; isBase?: boolean }) =>
    apiRequest<{ id: number; message: string }>('/api/master/units', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUnit: (id: number, payload: { name?: string; isActive?: boolean }) =>
    apiRequest<{ message: string }>(`/api/master/units/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getUnitConversions: () => apiRequest<{ conversions: UnitConversionItem[] }>('/api/master/unit-conversions'),
  createUnitConversion: (payload: { fromUnitId: number; toUnitId: number; multiplier: number }) =>
    apiRequest<{ id: number; message: string }>('/api/master/unit-conversions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUnitConversion: (id: number, payload: { multiplier?: number; isActive?: boolean }) =>
    apiRequest<{ message: string; updatedRecipeItemsCount?: number }>(`/api/master/unit-conversions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getIngredients: () => apiRequest<{ ingredients: IngredientItem[] }>('/api/master/ingredients'),
  createIngredient: (payload: {
    sku: string;
    name: string;
    category: string;
    baseUnitId: number;
    minimumStock: number;
    referenceCostIdr?: number;
  }) =>
    apiRequest<{ id: number; message: string }>('/api/master/ingredients', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateIngredient: (
    id: number,
    payload: {
      sku?: string;
      name?: string;
      category?: string;
      baseUnitId?: number;
      minimumStock?: number;
      referenceCostIdr?: number;
      isArchived?: boolean;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/master/ingredients/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getSuppliers: () => apiRequest<{ suppliers: SupplierItem[] }>('/api/master/suppliers'),
  createSupplier: (payload: {
    code: string;
    name: string;
    contactPerson?: string;
    phone?: string;
    email?: string;
    address?: string;
    paymentTerms?: string;
    notes?: string;
  }) =>
    apiRequest<{ id: number; message: string }>('/api/master/suppliers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSupplier: (
    id: number,
    payload: {
      code?: string;
      name?: string;
      contactPerson?: string;
      phone?: string;
      email?: string;
      address?: string;
      paymentTerms?: string;
      notes?: string;
      isActive?: boolean;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/master/suppliers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getRecipes: () => apiRequest<{ recipes: RecipeItem[] }>('/api/master/recipes'),
  createRecipeVersion: (payload: {
    productId: number;
    variantId: number | null;
    name?: string;
    notes?: string;
    effectiveFrom: string;
    versionNotes?: string;
    items: Array<{ ingredientId: number; quantity: number; unitId: number; notes?: string }>;
  }) =>
    apiRequest<{ recipeId: number; versionId: number; versionNumber: number; status: string; message: string }>(
      '/api/master/recipes',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  updateRecipeStatus: (id: number, payload: { isActive?: boolean; activateVersionId?: number }) =>
    apiRequest<{ message: string }>(`/api/master/recipes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // --- Phase 3: Core Operations ---
  getPosCatalog: () =>
    apiRequest<{
      settings: PosSettingsConfig;
      cashAccounts: PosCashAccountOption[];
      categories: PosCatalogCategory[];
      products: PosCatalogProduct[];
    }>('/api/pos/catalog'),

  getCurrentShift: () => apiRequest<{ shift: CashSessionItem | null }>('/api/pos/shifts/current'),
  getShifts: () => apiRequest<{ shifts: CashSessionItem[] }>('/api/pos/shifts'),
  openShift: (payload: { openingCashIdr: number; notes?: string }) =>
    apiRequest<{ shift: CashSessionItem; message: string }>('/api/pos/shifts/open', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  closeShift: (
    shiftId: number,
    payload: { actualCashIdr: number; discrepancyReason?: string; notes?: string },
  ) =>
    apiRequest<{ shift: CashSessionItem; message: string }>(`/api/pos/shifts/${shiftId}/close`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSales: (params?: {
    search?: string;
    status?: string;
    method?: string;
    sessionId?: number;
    page?: number;
    pageSize?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.status && params.status !== 'all') query.set('status', params.status);
    if (params?.method && params.method !== 'all') query.set('method', params.method);
    if (params?.sessionId) query.set('sessionId', String(params.sessionId));
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return apiRequest<{
      sales: SaleTransactionItem[];
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/pos/sales${qs ? `?${qs}` : ''}`);
  },
  getSaleById: (id: number) => apiRequest<{ sale: SaleTransactionItem }>(`/api/pos/sales/${id}`),
  createSale: (payload: {
    clientRequestId: string;
    cashSessionId?: number;
    items: Array<{
      productId: number;
      variantId: number | null;
      modifierIds: number[];
      quantity: number;
      notes?: string;
    }>;
    discountIdr: number;
    paymentMethod: PaymentMethod;
    cashAccountId?: number;
    cashReceivedIdr?: number;
    referenceCode?: string;
    customerName?: string;
    notes?: string;
  }) =>
    apiRequest<{ sale: SaleTransactionItem; duplicatePrevented: boolean; message: string }>(
      '/api/pos/sales',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  voidOrRefundSale: (
    saleId: number,
    payload: {
      refundType: 'void' | 'refund';
      reason: string;
      method?: PaymentMethod;
      cashAccountId?: number;
      restoreStock?: boolean;
    },
  ) =>
    apiRequest<{ sale: SaleTransactionItem; message: string }>(`/api/pos/sales/${saleId}/void-refund`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getStockMovements: (params?: {
    ingredientId?: number;
    movementType?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.ingredientId) query.set('ingredientId', String(params.ingredientId));
    if (params?.movementType && params.movementType !== 'all') query.set('movementType', params.movementType);
    if (params?.search) query.set('search', params.search);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return apiRequest<{
      movements: StockMovementItem[];
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/inventory/movements${qs ? `?${qs}` : ''}`);
  },
  createStockMovement: (payload: {
    ingredientId: number;
    movementType: 'initial' | 'usage' | 'adjustment_in' | 'adjustment_out';
    quantity: number;
    unitId?: number;
    unitCostIdr?: number;
    notes: string;
  }) =>
    apiRequest<{ message: string }>('/api/inventory/movements', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getStockOpnames: () => apiRequest<{ opnames: StockOpnameItem[] }>('/api/inventory/opnames'),
  createStockOpname: (payload: {
    notes?: string;
    items: Array<{ ingredientId: number; physicalStock: number; reason?: string }>;
  }) =>
    apiRequest<{ opname: { id: number; opnameNumber: string }; message: string }>('/api/inventory/opnames', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPurchaseOrders: (params?: { search?: string; status?: string }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.status && params.status !== 'all') query.set('status', params.status);
    const qs = query.toString();
    return apiRequest<{ orders: PurchaseOrderItem[] }>(`/api/purchasing/orders${qs ? `?${qs}` : ''}`);
  },
  createPurchaseOrder: (payload: {
    supplierId: number;
    status: 'draft' | 'ordered';
    discountIdr?: number;
    extraCostIdr?: number;
    paidAmountIdr?: number;
    cashAccountId?: number;
    expectedDate?: string;
    notes?: string;
    items: Array<{
      ingredientId: number;
      quantityOrdered: number;
      unitId: number;
      unitPriceIdr: number;
      notes?: string;
    }>;
  }) =>
    apiRequest<{ order: PurchaseOrderItem; message: string }>('/api/purchasing/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePurchaseOrder: (id: number, payload: { status?: 'ordered' | 'cancelled'; notes?: string }) =>
    apiRequest<{ order: PurchaseOrderItem; message: string }>(`/api/purchasing/orders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updatePurchasePayment: (
    id: number,
    payload: { paidAmountIdr?: number; addPaymentIdr?: number; cashAccountId?: number },
  ) =>
    apiRequest<{ order: PurchaseOrderItem; message: string }>(`/api/purchasing/orders/${id}/payment`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  receivePurchaseOrder: (
    id: number,
    payload: {
      items: Array<{ purchaseItemId: number; quantityReceived: number }>;
      discountIdr?: number;
      extraCostIdr?: number;
      notes?: string;
    },
  ) =>
    apiRequest<{ receiptNumber: string; order: PurchaseOrderItem; message: string }>(
      `/api/purchasing/orders/${id}/receive`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  getGoodsReceipts: () => apiRequest<{ receipts: GoodsReceiptItem[] }>('/api/purchasing/receipts'),
  getCostHistories: (ingredientId?: number) => {
    const qs = ingredientId ? `?ingredientId=${ingredientId}` : '';
    return apiRequest<{ histories: CostHistoryItem[] }>(`/api/purchasing/cost-history${qs}`);
  },

  // --- Phase 4: Financial System (HPP, CoA, Journals, Reports) ---
  getHppOverview: () =>
    apiRequest<{
      items: HppProductOverviewItem[];
      summary: {
        totalItems: number;
        withRecipeCount: number;
        missingRecipeCount: number;
        lowMarginCount: number;
        zeroCostWarningCount: number;
        averageMarginPercent: number;
      };
    }>('/api/hpp/overview'),
  getHppSnapshots: (params?: { productId?: number; page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.productId) query.set('productId', String(params.productId));
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return apiRequest<{
      snapshots: HppSnapshotItem[];
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/hpp/snapshots${qs ? `?${qs}` : ''}`);
  },
  createHppSnapshot: (payload: {
    mode?: 'single' | 'all';
    productId?: number;
    variantId?: number | null;
    notes?: string;
  }) =>
    apiRequest<{ count: number; codes: string[]; message: string }>('/api/hpp/snapshots', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAccounts: () => apiRequest<{ accounts: AccountItem[] }>('/api/finance/accounts'),
  createAccount: (payload: {
    code: string;
    name: string;
    accountType: AccountType;
    normalBalance?: NormalBalance;
    description?: string;
  }) =>
    apiRequest<{ id: number; message: string }>('/api/finance/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAccount: (id: number, payload: { name?: string; description?: string; isActive?: boolean }) =>
    apiRequest<{ message: string }>(`/api/finance/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getCashAccounts: () => apiRequest<{ cashAccounts: CashAccountItem[] }>('/api/finance/cash-accounts'),
  createCashAccount: (payload: {
    code: string;
    name: string;
    accountType: CashAccountType;
    coaAccountId: number;
    accountNumber?: string;
    bankName?: string;
    isDefault?: boolean;
  }) =>
    apiRequest<{ id: number; message: string }>('/api/finance/cash-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCashAccount: (
    id: number,
    payload: {
      name?: string;
      accountNumber?: string;
      bankName?: string;
      isDefault?: boolean;
      isActive?: boolean;
    },
  ) =>
    apiRequest<{ message: string }>(`/api/finance/cash-accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getJournals: (params?: {
    startDate?: string;
    endDate?: string;
    sourceType?: string;
    accountId?: number;
    search?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.startDate) query.set('startDate', params.startDate);
    if (params?.endDate) query.set('endDate', params.endDate);
    if (params?.sourceType && params.sourceType !== 'all') query.set('sourceType', params.sourceType);
    if (params?.accountId) query.set('accountId', String(params.accountId));
    if (params?.search) query.set('search', params.search);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return apiRequest<{
      journals: JournalEntryItem[];
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/finance/journals${qs ? `?${qs}` : ''}`);
  },
  postManualJournal: (payload: {
    entryDate: string;
    description: string;
    sourceRef?: string;
    lines: Array<{ accountId: number; debitIdr: number; creditIdr: number; description?: string }>;
  }) =>
    apiRequest<{ journal: JournalEntryItem; message: string }>('/api/finance/journals/manual', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reverseJournal: (id: number, payload: { reason: string; entryDate?: string }) =>
    apiRequest<{ journal: JournalEntryItem; message: string }>(`/api/finance/journals/${id}/reverse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  postQuickFinanceEntry: (payload: {
    entryType: 'expense' | 'income' | 'cash_transfer';
    entryDate: string;
    amountIdr: number;
    cashAccountId: number;
    targetCashAccountId?: number;
    coaAccountId?: number;
    description: string;
    reference?: string;
  }) =>
    apiRequest<{ journal: JournalEntryItem; message: string }>('/api/finance/quick-entry', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getGeneralLedgerReport: (params: { accountId?: number; startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    if (params.accountId) query.set('accountId', String(params.accountId));
    return apiRequest<GeneralLedgerReport>(`/api/reports/general-ledger?${query.toString()}`);
  },
  getTrialBalanceReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<TrialBalanceReport>(`/api/reports/trial-balance?${query.toString()}`);
  },
  getProfitLossReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<ProfitLossReport>(`/api/reports/profit-loss?${query.toString()}`);
  },
  getBalanceSheetReport: (params: { endDate: string }) => {
    const query = new URLSearchParams({ endDate: params.endDate });
    return apiRequest<BalanceSheetReport>(`/api/reports/balance-sheet?${query.toString()}`);
  },
  getCashFlowReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<CashFlowReport>(`/api/reports/cash-flow?${query.toString()}`);
  },
  getSalesSummaryReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<SalesSummaryReport>(`/api/reports/sales-summary?${query.toString()}`);
  },
  getInventorySummaryReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<InventorySummaryReport>(`/api/reports/inventory-summary?${query.toString()}`);
  },
  getPurchasingSummaryReport: (params: { startDate: string; endDate: string }) => {
    const query = new URLSearchParams({ startDate: params.startDate, endDate: params.endDate });
    return apiRequest<PurchasingSummaryReport>(`/api/reports/purchasing-summary?${query.toString()}`);
  },
};
