"use client";

import * as React from "react";
import { Download, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CONTRACT_COLUMNS, type PurchaseRow } from "@/lib/contracts";

// A saved preset of chosen codes, so a new upload auto-selects the same items.
const PRESET_KEY = "yasmen.selectedCodes";

type Column = { id: string; name: string };
type CodeInfo = { code: string; product: string; price: number };

const num = (s: string | undefined): number => {
  const n = Number((s ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};

// Reverse a percent discount already baked into a value (e.g. peel back the
// إضافي/خاص discounts to recover سعر الصيدلي). No-op for 0 / out-of-range pct.
const undiscount = (v: number, pct: number) =>
  pct > 0 && pct < 100 ? v / (1 - pct / 100) : v;

const money = (v: number) =>
  v.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const qtyFmt = (v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: 2 });

type Quarter = "all" | 0 | 1 | 2 | 3;

// Whether a line falls in the calendar quarter (from تاريخ الحركة's month).
const inQuarter = (r: PurchaseRow, quarter: Quarter) => {
  if (quarter === "all") return true;
  const dm = /\d{4}\/(\d{2})\/\d{2}/.exec(r[CONTRACT_COLUMNS.date] ?? "");
  return dm !== null && Math.ceil(Number(dm[1]) / 3) - 1 === quarter;
};

// Received quantity (كمية الوارد) per code, per supplier, for one quarter.
const buildReceipts = (rows: PurchaseRow[], quarter: Quarter) => {
  const map = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const code = r[CONTRACT_COLUMNS.code];
    const supplier = (r[CONTRACT_COLUMNS.supplier] ?? "").trim();
    if (!code || !supplier) continue;
    // Ignore bonus/free lines (بونص — أساسي = 100%) so their quantity doesn't
    // inflate the summed كمية الوارد.
    if (num(r[CONTRACT_COLUMNS.basic]) === 100) continue;
    if (!inQuarter(r, quarter)) continue;
    let bySupplier = map.get(code);
    if (!bySupplier) {
      bySupplier = new Map();
      map.set(code, bySupplier);
    }
    bySupplier.set(
      supplier,
      (bySupplier.get(supplier) ?? 0) + num(r[CONTRACT_COLUMNS.qty]),
    );
  }
  return map;
};

// سعر الصيدلي of one purchase line: سعر الوحدة شامل الضريبة minus ض مبيعات
// الوحدة (no tax), with the إضافي and خاص percent discounts — already baked into
// the report's price — peeled back so only أساسي remains. 0 = unpriced line.
const pharmPrice = (r: PurchaseRow): number => {
  const incTax = num(r[CONTRACT_COLUMNS.priceIncTax]);
  if (incTax <= 0) return 0;
  return undiscount(
    undiscount(
      incTax - num(r[CONTRACT_COLUMNS.salesTax]),
      num(r[CONTRACT_COLUMNS.extra]),
    ),
    num(r[CONTRACT_COLUMNS.special]),
  );
};

// Value per code for one quarter, each line priced at its own سعر الصيدلي
// (same lines as buildReceipts). Unpriced lines fall back to `fallback(code)`.
const buildValues = (
  rows: PurchaseRow[],
  quarter: Quarter,
  fallback: (code: string) => number,
) => {
  const map = new Map<string, number>();
  for (const r of rows) {
    const code = r[CONTRACT_COLUMNS.code];
    const supplier = (r[CONTRACT_COLUMNS.supplier] ?? "").trim();
    if (!code || !supplier) continue;
    if (num(r[CONTRACT_COLUMNS.basic]) === 100) continue;
    if (!inQuarter(r, quarter)) continue;
    const price = pharmPrice(r) || fallback(code);
    map.set(code, (map.get(code) ?? 0) + num(r[CONTRACT_COLUMNS.qty]) * price);
  }
  return map;
};

// Hamouda mode: one sheet row per code per distinct سعر الصيدلي (rounded to the
// piaster), so an item bought at several prices shows each price on its own
// line instead of one averaged row. Same lines as buildReceipts; rows of a code
// run oldest price first. A code with no lines keeps one empty row.
type SplitRow = {
  key: string;
  code: string;
  price: number;
  bySupplier: Map<string, number>;
  qty: number;
  value: number;
};

const buildSplitRows = (
  rows: PurchaseRow[],
  quarter: Quarter,
  codes: string[],
  fallback: (code: string) => number,
): SplitRow[] => {
  type Group = SplitRow & { first: string };
  const byCode = new Map<string, Map<string, Group>>();
  for (const r of rows) {
    const code = r[CONTRACT_COLUMNS.code];
    const supplier = (r[CONTRACT_COLUMNS.supplier] ?? "").trim();
    if (!code || !supplier) continue;
    if (num(r[CONTRACT_COLUMNS.basic]) === 100) continue;
    if (!inQuarter(r, quarter)) continue;
    const price = pharmPrice(r) || fallback(code);
    const pk = price.toFixed(2);
    let groups = byCode.get(code);
    if (!groups) byCode.set(code, (groups = new Map()));
    let g = groups.get(pk);
    if (!g) {
      g = {
        key: `${code}@${pk}`,
        code,
        price,
        bySupplier: new Map(),
        qty: 0,
        value: 0,
        first: r[CONTRACT_COLUMNS.date] ?? "",
      };
      groups.set(pk, g);
    }
    const qty = num(r[CONTRACT_COLUMNS.qty]);
    g.qty += qty;
    g.value += qty * price;
    g.bySupplier.set(supplier, (g.bySupplier.get(supplier) ?? 0) + qty);
    const d = r[CONTRACT_COLUMNS.date] ?? "";
    if (d && (!g.first || d < g.first)) g.first = d;
  }
  const out: SplitRow[] = [];
  for (const code of codes) {
    const groups = byCode.get(code);
    if (!groups || groups.size === 0) {
      out.push({
        key: `${code}@`,
        code,
        price: fallback(code),
        bySupplier: new Map(),
        qty: 0,
        value: 0,
      });
      continue;
    }
    for (const g of [...groups.values()].sort((a, b) =>
      a.first.localeCompare(b.first),
    )) {
      out.push({
        key: g.key,
        code,
        price: g.qty !== 0 ? g.value / g.qty : g.price,
        bySupplier: g.bySupplier,
        qty: g.qty,
        value: g.value,
      });
    }
  }
  return out;
};

// Total received quantity of a code across its suppliers.
const receiptQty = (
  receipts: Map<string, Map<string, number>>,
  code: string,
) => {
  let q = 0;
  for (const v of receipts.get(code)?.values() ?? []) q += v;
  return q;
};

// State behind the code picker and the image-shaped distributor value sheet.
// The user multi-clicks the codes to include, fills a quantity per distributor,
// and the sheet totals each item's quantity, multiplies by سعر الصيدلي, and
// grand-totals the value. `scopedRows` hands the same picks to the rest of the
// Contracts page. `ignored` = codes the quarterly table's Ignore toggle removed
// from the Total buy: they stay in the sheet (struck through) but drop out of
// its grand total.
const NO_CODES: ReadonlySet<string> = new Set();

export function useYasmen(
  rows: PurchaseRow[],
  ignored: ReadonlySet<string> = NO_CODES,
) {
  // One catalog entry per code. Its price (سعر الصيدلي of the last priced line
  // seen, see pharmPrice) is only a fallback for unpriced lines / codes with no
  // quantity — the sheet values every line at its own price (buildValues).
  const catalog = React.useMemo<CodeInfo[]>(() => {
    const map = new Map<string, CodeInfo>();
    for (const r of rows) {
      const code = r[CONTRACT_COLUMNS.code];
      if (!code) continue;
      // Skip bonus/zero-price lines so they don't clobber the real price.
      const price = pharmPrice(r);
      if (price <= 0) continue;
      map.set(code, {
        code,
        product: r[CONTRACT_COLUMNS.product] || "",
        price,
      });
    }
    return [...map.values()].sort((a, b) =>
      a.product.localeCompare(b.product, "ar"),
    );
  }, [rows]);

  const infoByCode = React.useMemo(
    () => new Map(catalog.map((c) => [c.code, c])),
    [catalog],
  );

  // Which calendar quarter to sum (from تاريخ الحركة's month); "all" = whole
  // period. Lets the user tell Q1 buys apart from Q2, etc.
  const [quarter, setQuarter] = React.useState<Quarter>("all");

  // Received quantity (كمية الوارد) per code, per supplier — summed across the
  // item's purchase lines that fall in the selected quarter. Used to pre-fill
  // the distributor cells so a code with multiple buys shows its quantities.
  const receiptsByCode = React.useMemo(
    () => buildReceipts(rows, quarter),
    [rows, quarter],
  );

  // Value per code in the selected quarter, every line at its own سعر الصيدلي —
  // so the file's line order and price changes over the year don't matter.
  const valuesByCode = React.useMemo(
    () => buildValues(rows, quarter, (c) => infoByCode.get(c)?.price ?? 0),
    [rows, quarter, infoByCode],
  );

  // Distributor columns = every supplier in the rows, which the Contracts page
  // has already filtered (id = name so cell data stays stable when it changes).
  const columns = React.useMemo<Column[]>(() => {
    const set = new Set<string>();
    for (const r of rows) {
      const s = (r[CONTRACT_COLUMNS.supplier] ?? "").trim();
      if (s) set.add(s);
    }
    return [...set]
      .sort((a, b) => a.localeCompare(b, "ar"))
      .map((name) => ({ id: name, name }));
  }, [rows]);

  // The persistent master set of chosen codes (ordered) — the single source of
  // truth. Every pick is saved immediately (see updateSaved) and re-applied to
  // any new upload, so the sheet auto-builds for these codes with no manual
  // "save" step.
  const [savedCodes, setSavedCodes] = React.useState<string[]>([]);
  // code -> colId -> raw quantity string
  const [cells, setCells] = React.useState<
    Record<string, Record<string, string>>
  >({});
  // code -> سعر الصيدلي override (empty = use the catalog price)
  const [priceOverride, setPriceOverride] = React.useState<
    Record<string, string>
  >({});

  // Load the saved preset once on mount.
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(PRESET_KEY);
      if (raw) setSavedCodes(JSON.parse(raw) as string[]);
    } catch {
      // localStorage unavailable — presets just won't persist.
    }
  }, []);

  const catalogCodes = React.useMemo(
    () => new Set(catalog.map((c) => c.code)),
    [catalog],
  );

  // Rows to show = saved codes that exist in the current upload, in saved
  // order. Uploading new buy/stock files re-derives this automatically, so the
  // report regenerates for whichever saved codes the new files contain.
  const selected = React.useMemo(
    () => savedCodes.filter((c) => catalogCodes.has(c)),
    [savedCodes, catalogCodes],
  );

  // Lines for the picked codes in the picked quarter. No picks = every code.
  const scopedRows = React.useMemo(() => {
    const picked = new Set(selected);
    return rows.filter(
      (r) =>
        (picked.size === 0 || picked.has(r[CONTRACT_COLUMNS.code])) &&
        inQuarter(r, quarter),
    );
  }, [rows, selected, quarter]);

  // Mirror the master set to localStorage on every change — this is the "smart
  // save": picks persist instantly and survive uploads/reloads.
  const updateSaved = React.useCallback(
    (updater: (prev: string[]) => string[]) =>
      setSavedCodes((prev) => {
        const next = updater(prev);
        try {
          localStorage.setItem(PRESET_KEY, JSON.stringify(next));
        } catch {
          // localStorage unavailable — selection just won't persist.
        }
        return next;
      }),
    [],
  );

  const clearPreset = () => {
    try {
      localStorage.removeItem(PRESET_KEY);
    } catch {
      // ignore
    }
    setSavedCodes([]);
    toast.success("تم حذف كل الأصناف المحفوظة");
  };

  const toggleCode = (code: string) =>
    updateSaved((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );

  // Add every code in the current upload to the saved set (keeps already-saved
  // codes from other files).
  const selectAllShown = () =>
    updateSaved((prev) => [
      ...prev,
      ...catalog.map((c) => c.code).filter((c) => !prev.includes(c)),
    ]);

  // Deselect just the codes visible in this upload; saved codes from other
  // files stay put. Use "حذف المحفوظ" to wipe everything.
  const clearShown = () =>
    updateSaved((prev) => prev.filter((c) => !catalogCodes.has(c)));

  // One-tap "generate from new upload": the saved codes are already applied
  // (selected is derived), so this drops any leftover manual quantity/price
  // edits from the previous data set — the sheet then shows each saved code's
  // quantities and سعر الصيدلي straight from the file just uploaded.
  const loadFromUpload = () => {
    setCells({});
    setPriceOverride({});
    if (savedCodes.length === 0) {
      toast("لا توجد أصناف محفوظة بعد — اختر أصنافاً من القائمة أولاً");
      return;
    }
    const missing = savedCodes.length - selected.length;
    toast.success(
      `تم عرض ${selected.length} صنف ببيانات الملف الحالي` +
        (missing > 0 ? ` (${missing} صنف محفوظ غير موجود في هذا الملف)` : ""),
    );
  };

  const setCell = (code: string, colId: string, value: string) =>
    setCells((prev) => ({
      ...prev,
      [code]: { ...prev[code], [colId]: value },
    }));

  // Per-code helpers.
  const hasOverride = (code: string) => {
    const ov = priceOverride[code];
    return ov !== undefined && ov.trim() !== "";
  };
  // سعر الصيدلي shown for a code: the user's override, else the file's
  // quantity-weighted average of its lines' prices (value ÷ quantity).
  const priceFrom = (
    code: string,
    receipts: Map<string, Map<string, number>>,
    values: Map<string, number>,
  ): number => {
    if (hasOverride(code)) return num(priceOverride[code]);
    const q = receiptQty(receipts, code);
    return q > 0
      ? (values.get(code) ?? 0) / q
      : (infoByCode.get(code)?.price ?? 0);
  };
  const priceOf = (code: string): number =>
    priceFrom(code, receiptsByCode, valuesByCode);
  // A row the user typed into (a quantity or the price) is valued as
  // quantity × price; untouched rows keep the exact per-line value.
  const isEdited = (code: string) =>
    hasOverride(code) || Object.keys(cells[code] ?? {}).length > 0;
  // Effective cell string for a code/supplier: the user's edit if present,
  // otherwise the received quantity from the data (blank when there is none).
  const cellValue = (code: string, colId: string): string => {
    const ov = cells[code]?.[colId];
    if (ov !== undefined) return ov;
    const qty = receiptsByCode.get(code)?.get(colId) ?? 0;
    return qty ? String(qty) : "";
  };
  const qtyOf = (code: string): number =>
    columns.reduce((s, c) => s + num(cellValue(code, c.id)), 0);
  const valueOf = (code: string): number =>
    isEdited(code)
      ? qtyOf(code) * priceOf(code)
      : (valuesByCode.get(code) ?? 0);
  const isIgnored = (code: string) => ignored.has(code);

  // Hamouda mode: split each code into one row per سعر الصيدلي. Read-only — it
  // shows the file's quantities as they are (manual edits stay in the normal
  // view).
  const [hamouda, setHamouda] = React.useState(false);
  const splitRows = React.useMemo(
    () =>
      hamouda
        ? buildSplitRows(
            rows,
            quarter,
            selected,
            (c) => infoByCode.get(c)?.price ?? 0,
          )
        : [],
    [hamouda, rows, quarter, selected, infoByCode],
  );
  const splitTotal = React.useMemo(
    () =>
      splitRows.reduce((s, r) => (ignored.has(r.code) ? s : s + r.value), 0),
    [splitRows, ignored],
  );

  const grandTotal = React.useMemo(
    () =>
      selected.reduce(
        (s, code) => (ignored.has(code) ? s : s + valueOf(code)),
        0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      selected,
      columns,
      cells,
      priceOverride,
      infoByCode,
      receiptsByCode,
      valuesByCode,
      ignored,
    ],
  );

  // Export the value sheet exactly as shown: code, product, one column per
  // distributor, total quantity, سعر الصيدلي, total value, plus a grand-total
  // row at the bottom.
  const exportExcel = async () => {
    if (selected.length === 0) {
      toast.error("اختر صنفاً واحداً على الأقل قبل التصدير");
      return;
    }
    try {
      const XLSX = await import("xlsx");
      // One sheet per period: all quarters first, then Q1..Q4 (empty quarters
      // skipped). The period currently on screen keeps the user's manual cell
      // edits; the others use the file's quantities. سعر الصيدلي overrides
      // apply to every sheet; otherwise each line is priced on its own.
      // Hamouda mode exports its split rows (one per code per price).
      const buildSplitSheet = (q: Quarter) => {
        const split = buildSplitRows(
          rows,
          q,
          selected,
          (c) => infoByCode.get(c)?.price ?? 0,
        );
        let total = 0;
        let anyQty = false;
        const data = split.map((sr) => {
          const row: Record<string, string | number> = {
            الكود: sr.code,
            الصنف: infoByCode.get(sr.code)?.product || "",
          };
          for (const col of columns)
            row[col.name] = sr.bySupplier.get(col.id) ?? 0;
          if (sr.qty) anyQty = true;
          row["اجمالي الكمية"] = sr.qty;
          row["سعر الصيدلي"] = Math.round(sr.price * 100) / 100;
          row["اجمالي القيمة"] = sr.value;
          row["مستبعد"] = ignored.has(sr.code) ? "نعم" : "";
          if (!ignored.has(sr.code)) total += sr.value;
          return row;
        });
        return { data, total, anyQty };
      };
      const buildSheet = (q: Quarter) => {
        if (hamouda) return finishSheet(buildSplitSheet(q));
        const receipts = buildReceipts(rows, q);
        const values = buildValues(
          rows,
          q,
          (c) => infoByCode.get(c)?.price ?? 0,
        );
        const cell = (code: string, colId: string) =>
          q === quarter
            ? num(cellValue(code, colId))
            : (receipts.get(code)?.get(colId) ?? 0);
        let total = 0;
        let anyQty = false;
        const data = selected.map((code) => {
          const info = infoByCode.get(code);
          const row: Record<string, string | number> = {
            الكود: code,
            الصنف: info?.product || "",
          };
          let qty = 0;
          for (const col of columns) {
            const v = cell(code, col.id);
            row[col.name] = v;
            qty += v;
          }
          if (qty) anyQty = true;
          const onScreen = q === quarter;
          const price = onScreen
            ? priceOf(code)
            : priceFrom(code, receipts, values);
          const value = onScreen
            ? valueOf(code)
            : hasOverride(code)
              ? qty * price
              : (values.get(code) ?? 0);
          row["اجمالي الكمية"] = qty;
          row["سعر الصيدلي"] = Math.round(price * 100) / 100;
          row["اجمالي القيمة"] = value;
          row["مستبعد"] = ignored.has(code) ? "نعم" : "";
          if (!ignored.has(code)) total += value;
          return row;
        });
        return finishSheet({ data, total, anyQty });
      };
      // Grand-total row + column widths.
      function finishSheet({
        data,
        total,
        anyQty,
      }: {
        data: Record<string, string | number>[];
        total: number;
        anyQty: boolean;
      }) {
        // Grand-total row.
        const totalRow: Record<string, string | number> = {
          الكود: "",
          الصنف: "اجمالي قيمة المسحوبات من الاصناف",
        };
        for (const col of columns) totalRow[col.name] = "";
        totalRow["اجمالي الكمية"] = "";
        totalRow["سعر الصيدلي"] = "";
        totalRow["اجمالي القيمة"] = total;
        totalRow["مستبعد"] = "";
        data.push(totalRow);

        const ws = XLSX.utils.json_to_sheet(data);
        ws["!cols"] = Object.keys(data[0]).map((key) => {
          const width = data.reduce(
            (m, r) => Math.max(m, String(r[key] ?? "").length),
            key.length,
          );
          return { wch: Math.min(Math.max(width + 2, 8), 48) };
        });
        return { ws, anyQty };
      }

      const wb = XLSX.utils.book_new();
      const periods: [Quarter, string][] = [
        ["all", "الكل"],
        [0, "Q1"],
        [1, "Q2"],
        [2, "Q3"],
        [3, "Q4"],
      ];
      for (const [q, name] of periods) {
        const { ws, anyQty } = buildSheet(q);
        if (q !== "all" && !anyQty) continue;
        XLSX.utils.book_append_sheet(wb, ws, name);
      }
      XLSX.writeFile(wb, hamouda ? "yasmen-hamouda.xlsx" : "yasmen.xlsx");
    } catch {
      toast.error("تعذّر تصدير الملف");
    }
  };

  return {
    catalog,
    infoByCode,
    quarter,
    setQuarter,
    columns,
    savedCodes,
    selected,
    scopedRows,
    priceOverride,
    setPriceOverride,
    clearPreset,
    toggleCode,
    selectAllShown,
    clearShown,
    loadFromUpload,
    setCell,
    cellValue,
    qtyOf,
    priceOf,
    valueOf,
    isIgnored,
    grandTotal,
    hamouda,
    setHamouda,
    splitRows,
    splitTotal,
    exportExcel,
  };
}

type Yasmen = ReturnType<typeof useYasmen>;

// Quarter selector, one-tap regenerate and the code picker.
export function YasmenPicker({ yasmen }: { yasmen: Yasmen }) {
  const {
    catalog,
    quarter,
    setQuarter,
    savedCodes,
    selected,
    clearPreset,
    toggleCode,
    selectAllShown,
    clearShown,
    loadFromUpload,
  } = yasmen;
  const [query, setQuery] = React.useState("");

  const needle = query.trim().toLowerCase();
  const shown = needle
    ? catalog.filter(
        (c) =>
          c.product.toLowerCase().includes(needle) || c.code.includes(needle),
      )
    : catalog;

  return (
    <div className="space-y-4">
      {/* Quarter selector — the distributor cells pre-fill from this quarter's
          received quantities (or the whole period). */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-muted-foreground">
          الربع:
        </span>
        <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-sm">
          {(
            [
              ["all", "الكل"],
              [0, "Q1"],
              [1, "Q2"],
              [2, "Q3"],
              [3, "Q4"],
            ] as [Quarter, string][]
          ).map(([v, label]) => (
            <button
              key={label}
              type="button"
              onClick={() => setQuarter(v)}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors",
                quarter === v
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* One-tap regenerate: after uploading new buy/stock files, pull the
          saved codes and fill their data from the new upload. */}
      {savedCodes.length > 0 && catalog.length > 0 && (
        <Button
          onClick={loadFromUpload}
          className="w-full gap-2 sm:w-auto"
          title="جلب الأصناف المحفوظة وعرض كمياتها وأسعارها من الملف المرفوع حديثاً"
        >
          <RefreshCw className="size-4" />
          جلب الأصناف المحفوظة وعرض بياناتها من الملف الجديد
        </Button>
      )}

      {/* Code picker: multi-click the items to include in the sheet. */}
      <div className="rounded-xl border border-border bg-card p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">
            اختر الأصناف ({selected.length} محدد)
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={selectAllShown}
              disabled={
                catalog.length > 0 && selected.length === catalog.length
              }
            >
              تحديد الكل
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={clearShown}
              disabled={selected.length === 0}
            >
              مسح
            </Button>
          </div>
        </div>

        {savedCodes.length > 0 && (
          <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              {savedCodes.length} صنف محفوظ تلقائياً — يظهر منها{" "}
              {selected.length} في الملف الحالي، والباقي يظهر عند رفع ملفاته
            </span>
            <button
              type="button"
              onClick={clearPreset}
              className="inline-flex items-center gap-1 text-destructive hover:underline"
            >
              <Trash2 className="size-3.5" /> حذف المحفوظ
            </button>
          </div>
        )}

        <div className="relative mb-2">
          <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            dir="auto"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="بحث بالكود أو اسم الصنف…"
            className="h-9 w-full rounded-lg border border-border bg-background ps-8 pe-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          />
        </div>

        <div
          className="max-h-64 divide-y divide-border/60 overflow-auto rounded-lg border border-border"
          dir="rtl"
        >
          {shown.length === 0 ? (
            <div className="p-4 text-center text-sm text-muted-foreground">
              لا توجد أصناف مطابقة.
            </div>
          ) : (
            shown.map((c) => {
              const isOn = selected.includes(c.code);
              return (
                <label
                  key={c.code}
                  dir="ltr"
                  className={cn(
                    "flex cursor-pointer items-center gap-3 px-3 py-1.5 text-sm transition-colors hover:bg-muted/50",
                    isOn && "bg-primary/5",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isOn}
                    onChange={() => toggleCode(c.code)}
                    className="size-4 shrink-0 accent-primary"
                  />
                  <span className="w-20 shrink-0 tabular-nums text-muted-foreground">
                    {c.code}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate text-left"
                    dir="auto"
                  >
                    {c.product || "—"}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// The value sheet appears once at least one code is picked.
export function YasmenSheet({ yasmen }: { yasmen: Yasmen }) {
  const {
    infoByCode,
    columns,
    selected,
    priceOverride,
    setPriceOverride,
    setCell,
    cellValue,
    qtyOf,
    priceOf,
    valueOf,
    isIgnored,
    grandTotal,
    hamouda,
    setHamouda,
    splitRows,
    splitTotal,
    exportExcel,
  } = yasmen;

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold" dir="rtl">
        جدول المسحوبات
      </h2>

      {selected.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-muted/40 px-4 py-8 text-center text-sm text-muted-foreground">
          اختر صنفاً أو أكثر من القائمة أعلاه ليظهر جدول المسحوبات.
        </div>
      ) : (
        <>
          <div className="flex justify-end gap-2">
            <Button
              variant={hamouda ? "default" : "outline"}
              size="sm"
              onClick={() => setHamouda((v) => !v)}
              title="كل كود في سطر لكل سعر صيدلي"
            >
              Hamouda mode
            </Button>
            <Button variant="outline" size="sm" onClick={exportExcel}>
              <Download />
              انقر لتصدير الاكسيل
            </Button>
          </div>

          <div className="overflow-auto rounded-md border border-border shadow-sm">
            <table
              dir="ltr"
              className="w-full border-collapse text-sm [&_td]:border [&_td]:border-border [&_th]:border [&_th]:border-border"
            >
              <thead className="sticky top-0 z-10">
                <tr className="bg-primary/10 text-center">
                  <th className="w-[5rem] whitespace-nowrap px-2 py-2 font-semibold">
                    الكود
                  </th>
                  <th className="min-w-[14rem] whitespace-nowrap px-3 py-2 text-start font-semibold">
                    الصنف
                  </th>
                  {columns.map((col) => (
                    <th
                      key={col.id}
                      className="min-w-[5rem] px-1.5 py-2 text-xs font-semibold leading-tight text-muted-foreground"
                    >
                      <span dir="auto">{col.name}</span>
                    </th>
                  ))}
                  <th className="w-[5rem] px-2 py-2 font-semibold leading-tight">
                    اجمالي الكمية
                  </th>
                  <th className="w-[5rem] px-2 py-2 font-semibold leading-tight">
                    سعر الصيدلي
                  </th>
                  <th className="w-[7rem] px-2 py-2 font-semibold leading-tight">
                    اجمالي القيمة
                  </th>
                </tr>
              </thead>
              <tbody>
                {hamouda &&
                  splitRows.map((sr) => {
                    const off = isIgnored(sr.code);
                    return (
                      <tr
                        key={sr.key}
                        className={cn(
                          "bg-card even:bg-muted/30",
                          off &&
                            "text-muted-foreground line-through opacity-60",
                        )}
                        title={
                          off
                            ? "مستبعد (Ignore) — لا يدخل في الإجمالي"
                            : undefined
                        }
                      >
                        <td className="px-2 py-1 text-center tabular-nums text-muted-foreground">
                          {sr.code}
                        </td>
                        <td className="px-3 py-1 text-start" dir="auto">
                          {infoByCode.get(sr.code)?.product || "—"}
                        </td>
                        {columns.map((col) => {
                          const v = sr.bySupplier.get(col.id) ?? 0;
                          return (
                            <td
                              key={col.id}
                              className="px-2 py-1 text-center tabular-nums"
                            >
                              {v ? qtyFmt(v) : ""}
                            </td>
                          );
                        })}
                        <td className="px-2 py-1 text-center font-semibold tabular-nums">
                          {qtyFmt(sr.qty)}
                        </td>
                        <td className="px-2 py-1 text-center tabular-nums">
                          {money(sr.price)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-center font-semibold tabular-nums">
                          {money(sr.value)}
                        </td>
                      </tr>
                    );
                  })}
                {!hamouda &&
                  selected.map((code) => {
                    const info = infoByCode.get(code);
                    const qty = qtyOf(code);
                    const priceStr = priceOverride[code];
                    const off = isIgnored(code);
                    return (
                      <tr
                        key={code}
                        className={cn(
                          "bg-card even:bg-muted/30",
                          off &&
                            "text-muted-foreground line-through opacity-60",
                        )}
                        title={
                          off
                            ? "مستبعد (Ignore) — لا يدخل في الإجمالي"
                            : undefined
                        }
                      >
                        <td className="px-2 py-1 text-center tabular-nums text-muted-foreground">
                          {code}
                        </td>
                        <td className="px-3 py-1 text-start" dir="auto">
                          {info?.product || "—"}
                        </td>
                        {columns.map((col) => (
                          <td key={col.id} className="p-0 align-middle">
                            <input
                              value={cellValue(code, col.id)}
                              inputMode="numeric"
                              onChange={(e) =>
                                setCell(code, col.id, e.target.value)
                              }
                              className="h-8 w-full min-w-[4rem] border-0 bg-transparent px-2 text-center text-sm tabular-nums outline-none focus:bg-primary/5 focus:ring-2 focus:ring-inset focus:ring-ring"
                            />
                          </td>
                        ))}
                        <td className="px-2 py-1 text-center font-semibold tabular-nums">
                          {qtyFmt(qty)}
                        </td>
                        <td className="p-0 align-middle">
                          <input
                            value={
                              priceStr !== undefined
                                ? priceStr
                                : info
                                  ? String(Number(priceOf(code).toFixed(2)))
                                  : ""
                            }
                            inputMode="decimal"
                            onChange={(e) =>
                              setPriceOverride((prev) => ({
                                ...prev,
                                [code]: e.target.value,
                              }))
                            }
                            title="سعر الصيدلي بدون الضريبة — متوسط أسعار الفواتير (كل فاتورة بسعرها). التعديل يحسب الكمية × السعر"
                            className="h-8 w-full min-w-[4rem] border-0 bg-transparent px-2 text-center text-sm tabular-nums outline-none focus:bg-primary/5 focus:ring-2 focus:ring-inset focus:ring-ring"
                          />
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-center font-semibold tabular-nums">
                          {money(valueOf(code))}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
              <tfoot className="sticky bottom-0 z-10">
                <tr className="bg-muted font-semibold">
                  <td
                    className="px-3 py-2 text-start"
                    colSpan={columns.length + 4}
                  >
                    اجمالي قيمة المسحوبات من الاصناف
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-center tabular-nums text-primary">
                    {money(hamouda ? splitTotal : grandTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
