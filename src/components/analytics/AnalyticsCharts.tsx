import { useId, useState } from 'react';
import { formatCompactIdr, formatSignedIdr } from '../../lib/analytics.ts';

export interface MultiSeriesLine {
  key: string;
  label: string;
  color: string;
  fillColor?: string;
  values: number[];
  dashed?: boolean;
}

export function ChartEmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-h-[200px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      <p className="mt-1 max-w-sm text-xs text-slate-500">{description}</p>
    </div>
  );
}

function buildNiceTicks(minVal: number, maxVal: number, steps = 4): number[] {
  const safeMin = Math.min(0, minVal);
  const safeMax = Math.max(0, maxVal);
  const span = safeMax - safeMin;
  if (span === 0) {
    return [0, 1];
  }
  const rawStep = span / steps;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / pow;
  const niceFactor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceFactor * pow;
  const tickMin = Math.floor(safeMin / step) * step;
  const tickMax = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  for (let v = tickMin; v <= tickMax + step * 0.001; v += step) {
    ticks.push(Math.round(v));
  }
  return ticks;
}

export function TrendAreaChart({
  title,
  ariaLabel,
  labels,
  tooltipTitles,
  series,
  valueFormatter = formatSignedIdr,
  axisFormatter = formatCompactIdr,
  height = 240,
}: {
  title?: string;
  ariaLabel: string;
  labels: string[];
  tooltipTitles?: string[];
  series: MultiSeriesLine[];
  valueFormatter?: (v: number) => string;
  axisFormatter?: (v: number) => string;
  height?: number;
}) {
  const gradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const count = labels.length;
  const allValues = series.flatMap((s) => s.values);
  const hasAnyNonZero = allValues.some((v) => v !== 0);

  if (count === 0 || !hasAnyNonZero) {
    return (
      <ChartEmptyState
        title="Belum ada data pada periode ini"
        description="Coba perluas filter rentang tanggal atau lakukan transaksi untuk melihat pergerakan grafik aktual."
      />
    );
  }

  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(0, ...allValues);
  const ticks = buildNiceTicks(minVal, maxVal, 4);
  const yMin = ticks[0] ?? 0;
  const yMax = ticks[ticks.length - 1] ?? 1;
  const ySpan = Math.max(1, yMax - yMin);

  const width = 680;
  const padLeft = 64;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const getX = (idx: number) => (count === 1 ? padLeft + plotW / 2 : padLeft + (idx / (count - 1)) * plotW);
  const getY = (val: number) => padTop + ((yMax - val) / ySpan) * plotH;
  const baselineY = getY(0);

  const xLabelStride = count <= 7 ? 1 : count <= 14 ? 2 : count <= 31 ? Math.ceil(count / 6) : Math.ceil(count / 7);

  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count ? hoverIdx : null;
  const tooltipLeftPct = activeIdx !== null ? (getX(activeIdx) / width) * 100 : 0;

  return (
    <div className="space-y-3">
      {(title || series.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title ? <p className="text-xs font-medium text-slate-600">{title}</p> : <span />}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {series.map((s) => (
              <div key={s.key} className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span
                  className="inline-block h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: s.color }}
                  aria-hidden="true"
                />
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div
        className="relative w-full select-none"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full overflow-visible"
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            {series.map((s) =>
              s.fillColor ? (
                <linearGradient key={s.key} id={`${gradPrefix}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.fillColor} stopOpacity="0.22" />
                  <stop offset="100%" stopColor={s.fillColor} stopOpacity="0.02" />
                </linearGradient>
              ) : null,
            )}
          </defs>

          {/* Horizontal gridlines & Y-axis labels */}
          {ticks.map((tick) => {
            const y = getY(tick);
            const isZero = tick === 0;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={isZero ? '#cbd5e1' : '#e2e8f0'}
                  strokeWidth={isZero ? 1.2 : 1}
                  strokeDasharray={isZero ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px]"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {axisFormatter(tick)}
                </text>
              </g>
            );
          })}

          {/* Area fills */}
          {series.map((s) => {
            if (!s.fillColor || s.values.length === 0) return null;
            if (count === 1) {
              return null;
            }
            const linePath = s.values
              .map((v, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(v).toFixed(1)}`)
              .join(' ');
            const areaPath = `${linePath} L ${getX(count - 1).toFixed(1)} ${baselineY.toFixed(1)} L ${getX(0).toFixed(1)} ${baselineY.toFixed(1)} Z`;
            return <path key={`area-${s.key}`} d={areaPath} fill={`url(#${gradPrefix}-${s.key})`} />;
          })}

          {/* Lines */}
          {series.map((s) => {
            if (s.values.length === 0) return null;
            if (count === 1) {
              return (
                <circle
                  key={`pt-${s.key}`}
                  cx={getX(0)}
                  cy={getY(s.values[0] ?? 0)}
                  r={5}
                  fill={s.color}
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              );
            }
            const linePath = s.values
              .map((v, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(v).toFixed(1)}`)
              .join(' ');
            return (
              <path
                key={`line-${s.key}`}
                d={linePath}
                fill="none"
                stroke={s.color}
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={s.dashed ? '5 4' : undefined}
              />
            );
          })}

          {/* Active hover guide & markers */}
          {activeIdx !== null && (
            <g>
              <line
                x1={getX(activeIdx)}
                y1={padTop}
                x2={getX(activeIdx)}
                y2={padTop + plotH}
                stroke="#0f766e"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.55}
              />
              {series.map((s) => (
                <circle
                  key={`active-${s.key}`}
                  cx={getX(activeIdx)}
                  cy={getY(s.values[activeIdx] ?? 0)}
                  r={4.5}
                  fill={s.color}
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              ))}
            </g>
          )}

          {/* X-axis labels */}
          {labels.map((label, i) => {
            const shouldShow = i === 0 || i === count - 1 || i % xLabelStride === 0;
            if (!shouldShow) return null;
            return (
              <text
                key={`${label}-${i}`}
                x={getX(i)}
                y={height - 10}
                textAnchor={count > 1 && i === 0 ? 'start' : count > 1 && i === count - 1 ? 'end' : 'middle'}
                className="fill-slate-500 text-[10px]"
              >
                {label}
              </text>
            );
          })}

          {/* Invisible interactive hit columns */}
          {labels.map((label, i) => {
            const colW = count === 1 ? plotW : plotW / (count - 1);
            const x = count === 1 ? padLeft : Math.max(padLeft, getX(i) - colW / 2);
            const w = count === 1 ? plotW : Math.min(colW, width - padRight - x);
            return (
              <rect
                key={`hit-${label}-${i}`}
                x={x}
                y={padTop}
                width={Math.max(8, w)}
                height={plotH}
                fill="transparent"
                className="cursor-crosshair"
                onMouseEnter={() => setHoverIdx(i)}
                onFocus={() => setHoverIdx(i)}
                onBlur={() => setHoverIdx(null)}
                tabIndex={0}
                aria-label={`${tooltipTitles?.[i] ?? label}: ${series
                  .map((s) => `${s.label} ${valueFormatter(s.values[i] ?? 0)}`)
                  .join(', ')}`}
              />
            );
          })}
        </svg>

        {activeIdx !== null && (
          <div
            className="glass-tooltip pointer-events-none absolute top-2 z-20 min-w-[168px] rounded-2xl px-3 py-2 text-xs"
            style={{
              left: tooltipLeftPct > 65 ? undefined : `calc(${tooltipLeftPct}% + 10px)`,
              right: tooltipLeftPct > 65 ? `calc(${100 - tooltipLeftPct}% + 10px)` : undefined,
            }}
          >
            <p className="font-semibold text-slate-900">
              {tooltipTitles?.[activeIdx] ?? labels[activeIdx]}
            </p>
            <div className="mt-1.5 space-y-1">
              {series.map((s) => (
                <div key={s.key} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-slate-600">
                    <span
                      className="inline-block h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                      aria-hidden="true"
                    />
                    {s.label}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {valueFormatter(s.values[activeIdx] ?? 0)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function VerticalBarChart({
  ariaLabel,
  items,
  color = '#0f766e',
  valueLabel,
  valueFormatter = (v) => v.toLocaleString('id-ID'),
  secondaryFormatter,
  labelStride = 3,
  height = 200,
}: {
  ariaLabel: string;
  items: Array<{ label: string; value: number; secondary?: number }>;
  color?: string;
  valueLabel: string;
  valueFormatter?: (v: number) => string;
  secondaryFormatter?: (v: number) => string;
  labelStride?: number;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const maxVal = Math.max(0, ...items.map((it) => it.value));

  if (items.length === 0 || maxVal <= 0) {
    return (
      <ChartEmptyState
        title="Belum ada aktivitas pada jam transaksi"
        description="Grafik jam sibuk akan terisi otomatis ketika transaksi selesai tercatat."
      />
    );
  }

  const width = 620;
  const padLeft = 36;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const stepW = plotW / items.length;
  const barW = Math.max(4, stepW * 0.66);

  const activeItem = hoverIdx !== null ? items[hoverIdx] : null;
  const activeCenterPct =
    hoverIdx !== null ? ((padLeft + hoverIdx * stepW + stepW / 2) / width) * 100 : 0;

  const yMax = Math.ceil(maxVal);
  const midTick = yMax >= 2 ? Math.round(yMax / 2) : null;

  return (
    <div className="relative w-full select-none" onMouseLeave={() => setHoverIdx(null)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        {/* Gridlines */}
        {[0, ...(midTick !== null ? [midTick] : []), yMax].map((tick) => {
          const y = padTop + plotH - (tick / Math.max(1, yMax)) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke={tick === 0 ? '#cbd5e1' : '#e2e8f0'}
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 6}
                y={y + 3.5}
                textAnchor="end"
                className="fill-slate-500 text-[10px]"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Bars */}
        {items.map((it, idx) => {
          const barH = (Math.max(0, it.value) / Math.max(1, yMax)) * plotH;
          const x = padLeft + idx * stepW + (stepW - barW) / 2;
          const y = padTop + plotH - barH;
          const isHovered = hoverIdx === idx;
          return (
            <g key={it.label}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(barH, it.value > 0 ? 2 : 0)}
                rx={3}
                fill={it.value > 0 ? color : '#e2e8f0'}
                opacity={hoverIdx === null || isHovered ? (it.value > 0 ? 1 : 0.45) : 0.45}
              />
              <rect
                x={padLeft + idx * stepW}
                y={padTop}
                width={stepW}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoverIdx(idx)}
                onFocus={() => setHoverIdx(idx)}
                onBlur={() => setHoverIdx(null)}
                tabIndex={0}
                aria-label={`${it.label} WIB: ${valueFormatter(it.value)} ${valueLabel}`}
              />
              {idx % labelStride === 0 && (
                <text
                  x={padLeft + idx * stepW + stepW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-slate-500 text-[10px]"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {it.label.slice(0, 2)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {activeItem && (
        <div
          className="glass-tooltip pointer-events-none absolute top-1 z-20 min-w-[140px] rounded-2xl px-3 py-2 text-xs"
          style={{
            left: activeCenterPct > 65 ? undefined : `calc(${activeCenterPct}% + 6px)`,
            right: activeCenterPct > 65 ? `calc(${100 - activeCenterPct}% + 6px)` : undefined,
          }}
        >
          <p className="font-semibold text-slate-900">{activeItem.label} WIB</p>
          <p className="mt-1 font-mono text-slate-700 tabular-nums">
            {valueFormatter(activeItem.value)} {valueLabel}
          </p>
          {secondaryFormatter && typeof activeItem.secondary === 'number' && (
            <p className="mt-0.5 font-mono text-[11px] text-teal-800 tabular-nums">
              {secondaryFormatter(activeItem.secondary)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function StackedMovementChart({
  ariaLabel,
  labels,
  tooltipTitles,
  inCounts,
  saleCounts,
  outCounts,
  height = 220,
}: {
  ariaLabel: string;
  labels: string[];
  tooltipTitles: string[];
  inCounts: number[];
  saleCounts: number[];
  outCounts: number[];
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const count = labels.length;
  const totals = labels.map((_, i) => (inCounts[i] ?? 0) + (saleCounts[i] ?? 0) + (outCounts[i] ?? 0));
  const maxVal = Math.max(0, ...totals);

  if (count === 0 || maxVal <= 0) {
    return (
      <ChartEmptyState
        title="Belum ada pergerakan stok pada periode ini"
        description="Catat stok masuk, penerimaan PO, opname, atau transaksi POS untuk melihat grafik mutasi."
      />
    );
  }

  const width = 680;
  const padLeft = 38;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 32;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const stepW = plotW / count;
  const barW = Math.min(26, Math.max(4, stepW * 0.64));
  const yMax = Math.ceil(maxVal);
  const midTick = yMax >= 2 ? Math.round(yMax / 2) : null;
  const stride = count <= 7 ? 1 : count <= 14 ? 2 : Math.ceil(count / 6);

  const activeIdx = hoverIdx !== null && hoverIdx < count ? hoverIdx : null;
  const activePct = activeIdx !== null ? ((padLeft + activeIdx * stepW + stepW / 2) / width) * 100 : 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
          Masuk / Penerimaan
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-sky-600" aria-hidden="true" />
          Pemakaian POS
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
          Keluar / Penyesuaian
        </span>
      </div>

      <div className="relative w-full select-none" onMouseLeave={() => setHoverIdx(null)}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full overflow-visible"
          role="img"
          aria-label={ariaLabel}
        >
          {[0, ...(midTick !== null ? [midTick] : []), yMax].map((tick) => {
            const y = padTop + plotH - (tick / Math.max(1, yMax)) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={tick === 0 ? '#cbd5e1' : '#e2e8f0'}
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 6}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px]"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {labels.map((label, i) => {
            const inV = inCounts[i] ?? 0;
            const saleV = saleCounts[i] ?? 0;
            const outV = outCounts[i] ?? 0;
            const scale = plotH / Math.max(1, yMax);
            const hIn = inV * scale;
            const hSale = saleV * scale;
            const hOut = outV * scale;
            const x = padLeft + i * stepW + (stepW - barW) / 2;
            const yIn = padTop + plotH - hIn;
            const ySale = yIn - hSale;
            const yOut = ySale - hOut;
            const dimmed = hoverIdx !== null && hoverIdx !== i;

            return (
              <g key={`${label}-${i}`} opacity={dimmed ? 0.4 : 1}>
                {inV > 0 && <rect x={x} y={yIn} width={barW} height={hIn} rx={1.5} fill="#059669" />}
                {saleV > 0 && <rect x={x} y={ySale} width={barW} height={hSale} rx={1.5} fill="#0284c7" />}
                {outV > 0 && <rect x={x} y={yOut} width={barW} height={hOut} rx={1.5} fill="#f59e0b" />}
                <rect
                  x={padLeft + i * stepW}
                  y={padTop}
                  width={stepW}
                  height={plotH}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverIdx(i)}
                  onFocus={() => setHoverIdx(i)}
                  onBlur={() => setHoverIdx(null)}
                  tabIndex={0}
                  aria-label={`${tooltipTitles[i] ?? label}: Masuk ${inV}, POS ${saleV}, Keluar ${outV}`}
                />
                {(i === 0 || i === count - 1 || i % stride === 0) && (
                  <text
                    x={padLeft + i * stepW + stepW / 2}
                    y={height - 10}
                    textAnchor="middle"
                    className="fill-slate-500 text-[10px]"
                  >
                    {label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {activeIdx !== null && (
          <div
            className="glass-tooltip pointer-events-none absolute top-1 z-20 min-w-[164px] rounded-2xl px-3 py-2 text-xs"
            style={{
              left: activePct > 65 ? undefined : `calc(${activePct}% + 8px)`,
              right: activePct > 65 ? `calc(${100 - activePct}% + 8px)` : undefined,
            }}
          >
            <p className="font-semibold text-slate-900">{tooltipTitles[activeIdx]}</p>
            <div className="mt-1 space-y-0.5 font-mono text-[11px] tabular-nums">
              <div className="flex justify-between gap-3">
                <span className="font-sans text-slate-600">Masuk / PO</span>
                <span className="text-emerald-700">{inCounts[activeIdx] ?? 0}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="font-sans text-slate-600">Pemakaian POS</span>
                <span className="text-sky-700">{saleCounts[activeIdx] ?? 0}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="font-sans text-slate-600">Keluar / Adj</span>
                <span className="text-amber-700">{outCounts[activeIdx] ?? 0}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function RankedBarList({
  items,
  barColorClass = 'bg-teal-700',
  emptyTitle = 'Belum ada data peringkat',
  emptyDescription = 'Data akan muncul otomatis sesuai aktivitas pada periode yang dipilih.',
}: {
  items: Array<{
    key: string | number;
    label: string;
    subtitle?: string;
    valueText: string;
    sharePct: number;
    value: number;
  }>;
  barColorClass?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  if (items.length === 0) {
    return <ChartEmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const maxVal = Math.max(1, ...items.map((i) => Math.max(0, i.value)));

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const widthPct = Math.max(0, Math.min(100, (Math.max(0, item.value) / maxVal) * 100));
        return (
          <div key={item.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <div className="min-w-0 truncate">
                <span className="font-medium text-slate-900">{item.label}</span>
                {item.subtitle && <span className="ml-1.5 text-slate-500">{item.subtitle}</span>}
              </div>
              <div className="shrink-0 text-right font-mono tabular-nums">
                <span className="font-semibold text-slate-900">{item.valueText}</span>
                {item.sharePct > 0 && (
                  <span className="ml-1.5 text-[11px] text-slate-500">{item.sharePct.toFixed(1)}%</span>
                )}
              </div>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${barColorClass}`}
                style={{ width: `${widthPct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

const COMPOSITION_COLORS = [
  '#0f766e', // teal-700
  '#0284c7', // sky-600
  '#059669', // emerald-600
  '#d97706', // amber-600
  '#475569', // slate-600
  '#7c3aed', // violet-600
];

export function CompositionBar({
  items,
  emptyTitle = 'Belum ada komposisi data',
  emptyDescription = 'Belum ada rincian yang tercatat pada periode ini.',
}: {
  items: Array<{
    key: string;
    label: string;
    meta?: string;
    valueText: string;
    sharePct: number;
    amount: number;
  }>;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  if (items.length === 0) {
    return <ChartEmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const positiveTotal = items.reduce((acc, i) => acc + Math.max(0, i.amount), 0);

  return (
    <div className="space-y-4">
      {positiveTotal > 0 && (
        <div
          className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100"
          role="img"
          aria-label={items.map((i) => `${i.label} ${i.sharePct.toFixed(1)}%`).join(', ')}
        >
          {items.map((item, idx) => {
            const pct = (Math.max(0, item.amount) / positiveTotal) * 100;
            if (pct <= 0) return null;
            return (
              <div
                key={item.key}
                className="h-full first:rounded-l-full last:rounded-r-full"
                style={{
                  width: `${pct}%`,
                  backgroundColor: COMPOSITION_COLORS[idx % COMPOSITION_COLORS.length],
                }}
                title={`${item.label}: ${item.valueText} (${item.sharePct.toFixed(1)}%)`}
              />
            );
          })}
        </div>
      )}

      <div className="divide-y divide-slate-200/70">
        {items.map((item, idx) => (
          <div key={item.key} className="flex items-center justify-between gap-3 py-2 text-xs first:pt-0 last:pb-0">
            <div className="flex min-w-0 items-start gap-2">
              <span
                className="mt-1 h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: COMPOSITION_COLORS[idx % COMPOSITION_COLORS.length] }}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-medium leading-snug text-slate-900">{item.label}</p>
                {item.meta && <p className="mt-0.5 text-[11px] text-slate-500">{item.meta}</p>}
              </div>
            </div>
            <div className="shrink-0 text-right font-mono tabular-nums">
              <span className="font-semibold text-slate-900">{item.valueText}</span>
              <span className="ml-2 text-[11px] text-slate-500">{item.sharePct.toFixed(1)}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
