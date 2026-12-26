export interface CategoryItem {
  id: number;
  name: string;
  slug: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductVariantItem {
  id: number;
  productId: number;
  sku: string;
  name: string;
  priceIdr: number;
  isAvailable: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModifierItem {
  id: number;
  name: string;
  groupName: string;
  priceDeltaIdr: number;
  isAvailable: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductItem {
  id: number;
  categoryId: number;
  categoryName: string;
  sku: string;
  name: string;
  description: string;
  sellingPriceIdr: number;
  isAvailable: boolean;
  isArchived: boolean;
  hasVariants: boolean;
  variants: ProductVariantItem[];
  modifierIds: number[];
  recipeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductPriceHistoryItem {
  id: number;
  productId: number;
  productName: string;
  productSku: string;
  variantId: number | null;
  variantName: string | null;
  oldPriceIdr: number | null;
  newPriceIdr: number;
  oldAvailable: boolean | null;
  newAvailable: boolean;
  oldArchived: boolean | null;
  newArchived: boolean;
  reason: string;
  changedByName: string;
  createdAt: string;
}

export type UnitCategory = 'weight' | 'volume' | 'count';

export interface UnitItem {
  id: number;
  code: string;
  name: string;
  category: UnitCategory;
  isBase: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UnitConversionItem {
  id: number;
  fromUnitId: number;
  fromUnitCode: string;
  fromUnitName: string;
  toUnitId: number;
  toUnitCode: string;
  toUnitName: string;
  multiplier: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IngredientItem {
  id: number;
  sku: string;
  name: string;
  category: string;
  baseUnitId: number;
  baseUnitCode: string;
  baseUnitName: string;
  currentStock: number;
  minimumStock: number;
  avgCostMilliIdr: number | null;
  isArchived: boolean;
  recipeUsageCount: number;
  totalRecipeRefCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierItem {
  id: number;
  code: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  paymentTerms: string;
  notes: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeItemDetail {
  id: number;
  recipeVersionId: number;
  ingredientId: number;
  ingredientName: string;
  ingredientSku: string;
  baseUnitId: number;
  baseUnitCode: string;
  quantity: number;
  unitId: number;
  unitCode: string;
  quantityInBaseUnit: number;
  avgCostMilliIdr: number;
  lineCostMilliIdr: number;
  notes: string;
}

export interface RecipeVersionItem {
  id: number;
  recipeId: number;
  versionNumber: number;
  effectiveFrom: string;
  notes: string;
  status: 'active' | 'scheduled' | 'superseded';
  createdByName: string;
  createdAt: string;
  estimatedCostIdr: number;
  items: RecipeItemDetail[];
}

export interface RecipeItem {
  id: number;
  productId: number;
  productName: string;
  productSku: string;
  sellingPriceIdr: number;
  variantId: number | null;
  variantName: string | null;
  variantPriceIdr: number | null;
  name: string;
  notes: string;
  isActive: boolean;
  activeVersion: RecipeVersionItem | null;
  versions: RecipeVersionItem[];
  createdAt: string;
  updatedAt: string;
}
