"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  Boxes,
  Receipt,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  Gift,
  Loader2,
  PackageCheck,
  Save,
  Search,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DataTable } from "@/components/ui/data-table";
import type { Cell, DataRow } from "@/lib/dataset";
import {
  computeCodeBonus,
  computeCodeReceipts,
  computeInsights,
  computeQuarterlyTotals,
  applyInvoiceDates,
  PRICE_BASIS_LABEL,
  linkRunItems,
  linkRunTotals,
  type PriceBasis,
  CONTRACT_COLUMNS,
  CONTRACT_COLUMN_ORDER,
  extractStockCodeCompanies,
  parsePurchaseHtml,
  parseSalesHtml,
  type SalesReport,
  QUARTER_LABELS,
  QUARTER_TOTAL_LABEL,
  type CodeAggregate,
  type PurchaseRow,
} from "@/lib/contracts";
import type {
  ContractMeta,
  ContractSettings,
  ContractSlab,
} from "@/lib/contracts-store";
import {
  deleteContract,
  listContracts,
  loadAllContracts,
  loadContract,
  saveContract,
  type ContractKind,
} from "@/lib/server-contracts-store";
import { migrateContractsToServer } from "@/lib/migrate-to-server";
import { downloadJson } from "@/lib/backup";
import {
  useYasmen,
  YasmenPicker,
  YasmenSheet,
} from "@/components/contracts/yasmen-view";
import { MarginView } from "@/components/contracts/margin-view";
import { ContractsDashboard } from "@/components/contracts/contracts-dashboard";
import { InvoicesView } from "@/components/contracts/invoices-view";
import {
  ContractBreakdown,
  ContractOverview,
} from "@/components/contracts/contract-overview";

const HTML_ACCEPT = ".htm,.html";

type TargetMode = "year" | "quarter";
const EMPTY_QUARTERS = ["", "", "", ""];
const EMPTY_QUARTER_SLABS: ContractSlab[][] = [[], [], [], []];
// Sum of the quarter targets as a plain number string ("" when all empty).
const sumTargets = (q: string[]) => {
  const t = q.reduce((a, v) => a + (Number(v) || 0), 0);
  return t > 0 ? String(Math.round(t * 100) / 100) : "";
};

// Persisted across uploads/reloads: the last companies picked, and per
// company pick its year target + supplier/code exclusions (so reopening the
// same company restores them).
// Cosmo contracts keep their own copies (prefix "cosmo-contracts:").
const keyPrefix = (kind: ContractKind) =>
  kind === "cosmo" ? "cosmo-contracts" : "contracts";
const companiesKey = (kind: ContractKind) => `${keyPrefix(kind)}:companies`;
const companySettingsKey = (kind: ContractKind) =>
  `${keyPrefix(kind)}:companySettings`;

// Stable key for a company pick ("" = all companies).
const companyKey = (list: string[]) => [...list].sort().join("|");
const sameCompanies = (a: string[], b: string[]) =>
  companyKey(a) === companyKey(b);

function readCompanySettings(
  kind: ContractKind,
): Record<string, ContractSettings> {
  try {
    return JSON.parse(localStorage.getItem(companySettingsKey(kind)) ?? "{}");
  } catch {
    return {};
  }
}

// Loose Arabic match for the company search: unify alef/ya/ta-marbuta forms,
// drop diacritics and tatweel, lowercase.
const normName = (s: string) =>
  s
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const isHtml = (f: File) => /\.html?$/i.test(f.name);

// Order-independent fingerprint of a contract's name + settings, to tell
// whether there are changes that haven't been saved yet.
function settingsSnapshot(name: string, s: ContractSettings | undefined): string {
  const sorted = (a: string[] | undefined) => [...(a ?? [])].sort();
  return JSON.stringify({
    name: name.trim(),
    companies: sorted(s?.companies),
    target: s?.target ?? "",
    excludedSuppliers: sorted(s?.excludedSuppliers),
    excludedCodes: sorted(s?.excludedCodes),
    slabs: (s?.slabs ?? []).map((x) => [x.target, x.pct]),
    invoiceDates: Object.entries(s?.invoiceDates ?? {}).sort(),
    priceBasis: s?.priceBasis ?? "incTax",
    linkRuns: s?.linkRuns ?? false,
    targetMode: s?.targetMode ?? "year",
    quarterTargets: s?.quarterTargets ?? ["", "", "", ""],
    deduction: s?.deduction ?? "",
    targetPct: s?.targetPct ?? "",
    quarterSlabs: (s?.quarterSlabs ?? [[], [], [], []]).map((l) =>
      l.map((x) => [x.target, x.pct]),
    ),
  });
}

// Sanitize a contract name into a safe .xlsx filename stem.
const safeFileStem = (s: string) =>
  (s.trim().replace(/[^\w؀-ۿ.-]+/g, "_") || "contracts").slice(0, 60);

// Write an array of records to an .xlsx download. Column widths are derived
// from the header/value lengths so Arabic labels aren't clipped.
async function downloadSheet(
  rows: Record<string, string | number>[],
  sheetName: string,
  fileName: string,
) {
  const XLSX = await import("xlsx");
  const ws = XLSX.utils.json_to_sheet(rows);
  if (rows.length > 0) {
    ws["!cols"] = Object.keys(rows[0]).map((key) => {
      const width = rows.reduce(
        (m, r) => Math.max(m, String(r[key] ?? "").length),
        key.length,
      );
      return { wch: Math.min(Math.max(width + 2, 8), 48) };
    });
  }
  const wb = XLSX.utils.book_new();
  // Sheet names can't exceed 31 chars or contain []:*?/\\.
  XLSX.utils.book_append_sheet(
    wb,
    ws,
    sheetName.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Sheet1",
  );
  XLSX.writeFile(wb, fileName);
}

// The line table shows values exactly as parsed (no numeric rounding), so we
// pass an empty numeric-column set to DataTable.
const NO_NUMERIC = new Set<string>();

// Money columns carry an "(EGP)" header so it's clear the values are currency,
// while staying real numbers so DataTable keeps formatting and sorting them.
const CURRENCY = "EGP";

const UNITS = "units";

// Quarterly table headers for a unit of measure (currency or units).
const quarterlyTable = (unit: string) => {
  const quarters = QUARTER_LABELS.map((q) => `${q} (${unit})`);
  const total = `${QUARTER_TOTAL_LABEL} (${unit})`;
  return {
    unit,
    quarters,
    total,
    columns: [
      CONTRACT_COLUMNS.code,
      CONTRACT_COLUMNS.product,
      ...quarters,
      total,
    ],
    numeric: new Set<string>([...quarters, total]),
  };
};
const VALUE_TABLE = quarterlyTable(CURRENCY);
const UNITS_TABLE = quarterlyTable(UNITS);

type View = "lines" | "quarters" | "invoices" | "margin";

// Multi-select supplier filter (chips). Deselecting a supplier drops it from
// the aggregates below — same interaction as the Quarterly tab.
function SupplierChips({
  suppliers,
  excluded,
  onToggle,
  onSelectAll,
  onClear,
}: {
  suppliers: string[];
  excluded: Set<string>;
  onToggle: (name: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold">
          Suppliers ({suppliers.length - excluded.size} of {suppliers.length}{" "}
          selected)
        </div>
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={onSelectAll}
            disabled={excluded.size === 0}
          >
            Select all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClear}
            disabled={excluded.size === suppliers.length}
          >
            Clear
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2" dir="rtl">
        {suppliers.map((name) => {
          const isExcluded = excluded.has(name);
          return (
            <button
              key={name}
              type="button"
              onClick={() => onToggle(name)}
              aria-pressed={!isExcluded}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                isExcluded
                  ? "border-border text-muted-foreground line-through opacity-60 hover:opacity-100"
                  : "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/20",
              )}
            >
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type LineTab = "received" | "bonus";

// The "Purchase lines" view: after picking suppliers, show a per-code roll-up
// of received quantity (كمية الوارد) or bonus units (بونص). Clicking a code
// expands the individual purchase lines that make up its total.
function LinesView({
  rows,
  supplierFilter,
  onClear,
}: {
  rows: PurchaseRow[];
  supplierFilter: React.ReactNode;
  onClear: () => void;
}) {
  const [tab, setTab] = React.useState<LineTab>("received");
  const [openCode, setOpenCode] = React.useState<string | null>(null);

  const received = React.useMemo(() => computeCodeReceipts(rows), [rows]);
  const bonus = React.useMemo(() => computeCodeBonus(rows), [rows]);
  const aggregates: CodeAggregate[] = tab === "received" ? received : bonus;

  // Switching tabs / reloading data closes any expanded code.
  React.useEffect(() => setOpenCode(null), [tab, rows]);

  const keepForTab = React.useCallback(
    (r: PurchaseRow) =>
      tab === "received"
        ? Number(r[CONTRACT_COLUMNS.basic]) !== 100
        : Number(r[CONTRACT_COLUMNS.basic]) === 100,
    [tab],
  );

  const detailRows = React.useMemo<DataRow[]>(() => {
    if (!openCode) return [];
    return rows
      .filter((r) => r[CONTRACT_COLUMNS.code] === openCode && keepForTab(r))
      .map((r, i) => ({ ...r, __id: String(i) }));
  }, [openCode, rows, keepForTab]);

  const totalQty = React.useMemo(
    () => aggregates.reduce((a, b) => a + b.qty, 0),
    [aggregates],
  );

  const qtyLabel = tab === "received" ? "كمية الوارد" : "بونص (units)";
  const num = (v: number) =>
    v.toLocaleString(undefined, { maximumFractionDigits: 2 });

  const exportExcel = async () => {
    if (aggregates.length === 0) {
      toast.error("لا توجد بيانات للتصدير");
      return;
    }
    try {
      const data = aggregates.map((a) => ({
        "كود الصنف": a.code,
        "اسم الصنف": a.product || "",
        المورد: a.suppliers.join("، "),
        [qtyLabel]: a.qty,
        Lines: a.lines,
      }));
      await downloadSheet(
        data,
        tab === "received" ? "الوارد" : "بونص",
        `contracts-lines-${tab}.xlsx`,
      );
    } catch {
      toast.error("تعذّر تصدير الملف");
    }
  };

  return (
    <div className="space-y-4">
      {supplierFilter}

      {/* Sub-tab switch: received quantity vs. bonus units. */}
      <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-sm">
        {(
          [
            ["received", "الوارد (Received qty)", PackageCheck],
            ["bonus", "بونص (Bonus)", Gift],
          ] as [LineTab, string, typeof PackageCheck][]
        ).map(([v, label, Icon]) => (
          <button
            key={v}
            type="button"
            onClick={() => setTab(v)}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors",
              tab === v
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {aggregates.length.toLocaleString()} code
          {aggregates.length === 1 ? "" : "s"} · total {qtyLabel}:{" "}
          <b className="tabular-nums text-foreground">{num(totalQty)}</b>
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={exportExcel}>
            <Download /> Excel
          </Button>
          <Button variant="outline" size="sm" onClick={onClear}>
            <X /> Clear
          </Button>
        </div>
      </div>

      <div className="overflow-auto rounded-xl border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-card">
            <tr className="text-center">
              <th className="w-8 border-b border-border px-2 py-2" />
              <th className="border-b border-border px-3 py-2 font-semibold">
                كود الصنف
              </th>
              <th className="border-b border-border px-3 py-2 text-start font-semibold">
                اسم الصنف
              </th>
              <th className="border-b border-border px-3 py-2 text-start font-semibold">
                المورد
              </th>
              <th className="border-b border-border px-3 py-2 font-semibold">
                {qtyLabel}
              </th>
              <th className="border-b border-border px-3 py-2 font-semibold">
                Lines
              </th>
            </tr>
          </thead>
          <tbody>
            {aggregates.map((a) => {
              const open = openCode === a.code;
              return (
                <React.Fragment key={a.code}>
                  <tr
                    onClick={() => setOpenCode(open ? null : a.code)}
                    className={cn(
                      "cursor-pointer border-b border-border transition-colors",
                      open ? "bg-primary/5" : "hover:bg-muted/40",
                    )}
                  >
                    <td className="px-2 py-2 text-center align-top text-muted-foreground">
                      {open ? (
                        <ChevronDown className="size-4" />
                      ) : (
                        <ChevronRight className="size-4" />
                      )}
                    </td>
                    <td className="px-3 py-2 text-center align-top tabular-nums font-medium">
                      {a.code}
                    </td>
                    <td className="px-3 py-2 text-start align-top" dir="auto">
                      {a.product || "—"}
                    </td>
                    <td
                      className="px-3 py-2 text-start align-top text-muted-foreground"
                      dir="auto"
                    >
                      {a.suppliers.length === 0
                        ? "—"
                        : a.suppliers.length === 1
                          ? a.suppliers[0]
                          : `${a.suppliers[0]} +${a.suppliers.length - 1}`}
                    </td>
                    <td className="px-3 py-2 text-center align-top tabular-nums font-semibold">
                      {num(a.qty)}
                    </td>
                    <td className="px-3 py-2 text-center align-top tabular-nums text-muted-foreground">
                      {a.lines.toLocaleString()}
                    </td>
                  </tr>
                  {open && (
                    <tr className="border-b border-border bg-muted/20">
                      <td colSpan={6} className="p-3">
                        <div className="space-y-2">
                          <p className="text-xs font-medium text-muted-foreground">
                            Purchase lines for{" "}
                            <span className="text-foreground">{a.code}</span> —{" "}
                            {a.product}
                          </p>
                          <DataTable
                            key={`detail-${tab}-${a.code}`}
                            columns={CONTRACT_COLUMN_ORDER}
                            rows={detailRows}
                            numericColumns={NO_NUMERIC}
                          />
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {aggregates.length === 0 && (
              <tr>
                <td
                  colSpan={6}
                  className="px-3 py-10 text-center text-muted-foreground"
                >
                  {tab === "received"
                    ? "No received quantities for the selected suppliers."
                    : "No bonus (بونص) lines for the selected suppliers."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ContractsClient({
  kind = "normal",
}: {
  kind?: ContractKind;
} = {}) {
  // Live inputs
  const [purchaseRows, setPurchaseRows] = React.useState<PurchaseRow[]>([]);
  const [purchaseFiles, setPurchaseFiles] = React.useState<string[]>([]);
  const [stockCodes, setStockCodes] = React.useState<string[] | null>(null);
  // Item code → company (المورد) from the stock file; drives the company picker.
  const [stockCompanies, setStockCompanies] = React.useState<
    Map<string, string>
  >(new Map());
  const [stockFileName, setStockFileName] = React.useState<string | null>(null);

  const [name, setName] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  // Set when a saved contract is open, so re-saving updates it in place. A
  // freshly built (unsaved) result leaves this null.
  const [currentId, setCurrentId] = React.useState<string | null>(null);
  // "New contract" was pressed: the next company pick must NOT attach to an
  // already-saved contract with the same pick (or reuse its settings), so
  // Save creates a new contract instead of overwriting the old one.
  const [freshNew, setFreshNew] = React.useState(false);
  // Snapshot of the last saved/opened state (null = never saved), and whether
  // freshly uploaded lines have been saved — together they drive the
  // "unsaved changes" bar and the leave-page warning.
  const [baseline, setBaseline] = React.useState<string | null>(null);
  const [savedLive, setSavedLive] = React.useState(false);
  const [saved, setSaved] = React.useState<ContractMeta[]>([]);
  // True until the saved-contract list has first loaded (dashboard skeleton).
  const [loadingSaved, setLoadingSaved] = React.useState(true);
  // Preserved counts when viewing a saved contract (stock file is not re-run).
  const [savedInfo, setSavedInfo] =
    React.useState<Pick<ContractMeta, "stockCodeCount" | "totalLineCount"> | null>(
      null,
    );

  // Cosmo: sales report file(s) (مبيعات فرع من الأصناف خلال فترة) — only
  // each file's grand total (الإجمالي) is kept.
  const [salesFiles, setSalesFiles] = React.useState<
    (SalesReport & { name: string })[]
  >([]);
  const salesInputRef = React.useRef<HTMLInputElement>(null);

  const purchaseInputRef = React.useRef<HTMLInputElement>(null);
  const stockInputRef = React.useRef<HTMLInputElement>(null);

  const refreshSaved = React.useCallback(async () => {
    try {
      setSaved(await listContracts(kind));
    } catch {
      // Local storage unavailable — saving just won't be offered.
    }
  }, [kind]);

  React.useEffect(() => {
    let active = true;
    (async () => {
      // One-time, non-destructive copy of any old browser-local contracts up to
      // the server, so a PC change no longer loses them. Safe to run every load
      // (guarded internally); the local copy is never deleted.
      // (Normal contracts only — Cosmo never had browser-local contracts.)
      if (kind === "normal") try {
        const copied = await migrateContractsToServer();
        if (active && copied > 0) {
          toast.success(
            `Moved ${copied} saved contract${copied === 1 ? "" : "s"} to the cloud — safe now if you change PC.`,
          );
        }
      } catch {
        if (active) {
          toast.warning(
            "Couldn't sync local contracts to the cloud yet — will retry. Your local copy is safe.",
          );
        }
      }
      try {
        const list = await listContracts(kind);
        if (active) setSaved(list);
      } catch {
        // Server unavailable — saving/listing just won't be offered right now.
      } finally {
        if (active) setLoadingSaved(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [kind]);

  const stockSet = React.useMemo(
    () => (stockCodes ? new Set(stockCodes) : null),
    [stockCodes],
  );

  // Purchase lines whose item code exists in the stock file. Before a stock
  // file is uploaded, everything parsed is shown as-is.
  const matchedRows = React.useMemo(() => {
    if (!stockSet) return purchaseRows;
    return purchaseRows.filter((r) => stockSet.has(r[CONTRACT_COLUMNS.code]));
  }, [purchaseRows, stockSet]);

  const [view, setView] = React.useState<View>("quarters");

  // Supplier filter (applied before the quarterly totals): every supplier is
  // included until the user deselects it.
  const [excludedSuppliers, setExcludedSuppliers] = React.useState<Set<string>>(
    new Set(),
  );
  // Quarters stay hidden until the user has reviewed suppliers and clicks Show.
  const [showQuarters, setShowQuarters] = React.useState(false);
  // Item codes the user has removed from the Total buy (via the quarterly
  // table's Ignore toggle). Excluded codes still show in the table (struck
  // through) but drop out of the totals, target readout and insight charts.
  // How many quarterly-table rows show before it scrolls ("all" = no cap).
  const [quarterRowsShown, setQuarterRowsShown] = React.useState("5");
  const [excludedCodes, setExcludedCodes] = React.useState<Set<string>>(
    new Set(),
  );
  // Yearly buy target (as typed); drives the achieved/remaining readout.
  // Remembered per company pick and saved with each contract.
  const [target, setTarget] = React.useState("");
  // Target entry: one year figure, or one per quarter (target = their sum).
  const [targetMode, setTargetMode] = React.useState<TargetMode>("year");
  const [quarterTargets, setQuarterTargets] = React.useState<string[]>(
    EMPTY_QUARTERS,
  );
  // Rebate slabs per quarter (quarter mode): Q1..Q4, each its own tiers.
  const [quarterSlabs, setQuarterSlabs] = React.useState<ContractSlab[][]>(
    EMPTY_QUARTER_SLABS,
  );
  // Amount the user takes off the Total buy so far (Cosmo), as typed.
  const [deduction, setDeduction] = React.useState("");
  // Rebate % earned on reaching the year target (Cosmo), as typed.
  const [targetPct, setTargetPct] = React.useState("");
  const changeQuarterTargets = (q: string[]) => {
    setQuarterTargets(q);
    setTarget(sumTargets(q));
  };
  const changeTargetMode = (mode: TargetMode) => {
    setTargetMode(mode);
    if (mode === "quarter") setTarget(sumTargets(quarterTargets));
  };
  // Rebate slabs (target → % incentive), e.g. 12M @ 2%, 13M @ 2.5%, 14M @ 3%.
  const [slabs, setSlabs] = React.useState<ContractSlab[]>([]);
  // Invoices moved to another date (invoiceKey → "yyyy/mm/dd") so they count
  // in the right quarter.
  // Unit price the buy value is measured on (contract-dependent).
  const [priceBasis, setPriceBasis] = React.useState<PriceBasis>("incTax");
  // Show تشغيلات (code variants of one product) as one row.
  const [linkRuns, setLinkRuns] = React.useState(false);
  // Show the quarterly table in units instead of value. Target, slabs and
  // charts stay in value.
  const [showUnits, setShowUnits] = React.useState(false);
  const [invoiceDates, setInvoiceDates] = React.useState<
    Record<string, string>
  >({});

  // Company step: after upload the user searches companies (suppliers) by
  // name and checks one or more; only their lines are used. companies: null =
  // not chosen yet for this upload; [] = all companies.
  const [companySearch, setCompanySearch] = React.useState("");
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [companies, setCompanies] = React.useState<string[] | null>(null);

  React.useEffect(() => {
    try {
      const c = localStorage.getItem(companiesKey(kind));
      if (c) setPicked(new Set(JSON.parse(c) as string[]));
    } catch {
      // localStorage unavailable — values just won't persist.
    }
  }, [kind]);

  // Current view settings, saved with the contract and per company pick.
  const settings: ContractSettings = React.useMemo(
    () => ({
      companies: companies ?? [],
      target,
      excludedSuppliers: [...excludedSuppliers],
      excludedCodes: [...excludedCodes],
      slabs,
      invoiceDates,
      priceBasis,
      linkRuns,
      targetMode,
      quarterTargets,
      quarterSlabs,
      deduction,
      targetPct,
    }),
    [
      companies,
      target,
      excludedSuppliers,
      excludedCodes,
      slabs,
      invoiceDates,
      priceBasis,
      linkRuns,
      targetMode,
      quarterTargets,
      quarterSlabs,
      deduction,
      targetPct,
    ],
  );

  // Mirror the live (uploaded, not a reopened saved contract) settings into
  // localStorage under this company pick.
  React.useEffect(() => {
    if (companies === null || savedInfo !== null) return;
    try {
      const all = readCompanySettings(kind);
      all[companyKey(companies)] = settings;
      localStorage.setItem(companySettingsKey(kind), JSON.stringify(all));
    } catch {
      // ignore
    }
  }, [settings, companies, savedInfo, kind]);

  const restoreSettings = (s: ContractSettings | undefined) => {
    setTarget(s?.target ?? "");
    setTargetMode(s?.targetMode ?? "year");
    setQuarterTargets(s?.quarterTargets ?? EMPTY_QUARTERS);
    setQuarterSlabs(s?.quarterSlabs ?? EMPTY_QUARTER_SLABS);
    setDeduction(s?.deduction ?? "");
    setTargetPct(s?.targetPct ?? "");
    setSlabs(s?.slabs ?? []);
    setInvoiceDates(s?.invoiceDates ?? {});
    setPriceBasis(s?.priceBasis ?? "incTax");
    setLinkRuns(s?.linkRuns ?? false);
    setExcludedSuppliers(new Set(s?.excludedSuppliers ?? []));
    setExcludedCodes(new Set(s?.excludedCodes ?? []));
    // Suppliers were already reviewed for this pick — go straight to totals.
    setShowQuarters(Boolean(s));
  };

  // Companies = المورد from the stock file, for codes that have purchase lines.
  const allSuppliers = React.useMemo(() => {
    const set = new Set<string>();
    for (const r of matchedRows) {
      const s = stockCompanies.get(r[CONTRACT_COLUMNS.code]);
      if (s) set.add(s);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "ar"));
  }, [matchedRows, stockCompanies]);

  // Suppliers shown in the picker for the current search text.
  const searchedSuppliers = React.useMemo(() => {
    const q = normName(companySearch);
    return q ? allSuppliers.filter((s) => normName(s).includes(q)) : allSuppliers;
  }, [allSuppliers, companySearch]);

  // Checked companies that exist in this upload (saved picks from an older
  // upload may not).
  const pickedHere = allSuppliers.filter((s) => picked.has(s));

  const togglePicked = (name: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const applyCompanies = (all = false) => {
    if (!all && pickedHere.length === 0) {
      toast.error("Check at least one company");
      return;
    }
    if (!all) {
      try {
        localStorage.setItem(companiesKey(kind), JSON.stringify(pickedHere));
      } catch {
        // ignore
      }
    }
    const chosen = all ? [] : pickedHere;
    setCompanies(chosen);
    // Each company pick is its own contract: if one is already saved for this
    // exact pick, saving updates it; otherwise Save creates a new one.
    const existing = freshNew
      ? undefined
      : saved.find(
          (c) =>
            c.mine !== false &&
            c.settings &&
            sameCompanies(c.settings.companies, chosen),
        );
    setCurrentId(existing?.id ?? null);
    setName(existing?.name ?? (all ? "" : chosen.join("، ")));
    setBaseline(
      existing ? settingsSnapshot(existing.name, existing.settings) : null,
    );
    // Restore this pick's target + exclusions (this PC first, else the saved
    // contract's).
    restoreSettings(
      freshNew
        ? undefined
        : (readCompanySettings(kind)[companyKey(chosen)] ?? existing?.settings),
    );
  };

  // Purchase lines whose code belongs (per the stock file) to a chosen company.
  const companyRows = React.useMemo(() => {
    // Reopened saved contracts carry no stock map — their rows are final.
    if (!companies || companies.length === 0 || stockCompanies.size === 0)
      return matchedRows;
    const keep = new Set(companies);
    return matchedRows.filter((r) =>
      keep.has(stockCompanies.get(r[CONTRACT_COLUMNS.code]) ?? ""),
    );
  }, [matchedRows, companies, stockCompanies]);

  const suppliers = React.useMemo(() => {
    const set = new Set<string>();
    for (const r of companyRows) {
      const s = r[CONTRACT_COLUMNS.supplier];
      if (s) set.add(s);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "ar"));
  }, [companyRows]);

  const supplierFilteredRows = React.useMemo(
    () =>
      excludedSuppliers.size === 0
        ? companyRows
        : companyRows.filter(
            (r) => !excludedSuppliers.has(r[CONTRACT_COLUMNS.supplier]),
          ),
    [companyRows, excludedSuppliers],
  );

  // Same lines with moved invoices re-dated — feeds every quarter / month total.
  const datedRows = React.useMemo(
    () => applyInvoiceDates(supplierFilteredRows, invoiceDates),
    [supplierFilteredRows, invoiceDates],
  );

  // Code picker + value sheet. Its picked codes and quarter scope the target,
  // slabs, table and charts below.
  const yasmen = useYasmen(datedRows, excludedCodes);
  const scopedRows = yasmen.scopedRows;

  const toggleSupplier = (name: string) =>
    setExcludedSuppliers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  // Per-code buy totals split by quarter, bonus lines (أساسي = 100%) removed,
  // limited to the suppliers the user kept selected.
  const quarterly = React.useMemo(
    () => computeQuarterlyTotals(scopedRows, priceBasis),
    [scopedRows, priceBasis],
  );

  // Grand total per quarter (sum across all codes the user kept), for the bar
  // chart. Codes removed from the Total buy are skipped.
  const quarterTotals = React.useMemo(() => {
    const t = [0, 0, 0, 0];
    for (const row of quarterly.totals) {
      if (excludedCodes.has(row.code)) continue;
      for (let i = 0; i < 4; i++) t[i] += row.quarters[i];
    }
    return t.map((v) => Math.round(v * 100) / 100);
  }, [quarterly, excludedCodes]);

  // Total achieved so far = all four quarters combined.
  const achieved = React.useMemo(
    () => Math.round(quarterTotals.reduce((a, b) => a + b, 0) * 100) / 100,
    [quarterTotals],
  );

  // Spend by supplier / top items / monthly trend / bonus, from the same
  // supplier-filtered lines with any codes removed from the Total buy dropped.
  const activeRows = React.useMemo(
    () =>
      excludedCodes.size === 0
        ? scopedRows
        : scopedRows.filter(
            (r) => !excludedCodes.has(r[CONTRACT_COLUMNS.code]),
          ),
    [scopedRows, excludedCodes],
  );
  const insights = React.useMemo(
    () => computeInsights(activeRows, priceBasis),
    [activeRows, priceBasis],
  );

  // Table rows: per code, or one per product with its تشغيلات linked (codes
  // joined by "|", which is also the row id the Ignore toggle works on).
  const tableTotals = React.useMemo(() => {
    const totals = showUnits
      ? computeQuarterlyTotals(scopedRows, priceBasis, true).totals
      : quarterly.totals;
    return linkRuns ? linkRunTotals(totals) : totals;
  }, [quarterly, scopedRows, priceBasis, showUnits, linkRuns]);
  const table = showUnits ? UNITS_TABLE : VALUE_TABLE;
  const rowIgnored = (id: string) =>
    id.split("|").every((c) => excludedCodes.has(c));
  const toggleRowIgnored = (id: string) =>
    setExcludedCodes((prev) => {
      const codes = id.split("|");
      const next = new Set(prev);
      const all = codes.every((c) => next.has(c));
      for (const c of codes) {
        if (all) next.delete(c);
        else next.add(c);
      }
      return next;
    });

  const quarterlyRows = React.useMemo<DataRow[]>(
    () =>
      tableTotals.map((t) => ({
        __id: t.code,
        [CONTRACT_COLUMNS.code]: t.code.split("|").join(" · "),
        [CONTRACT_COLUMNS.product]: t.product,
        [table.quarters[0]]: t.quarters[0],
        [table.quarters[1]]: t.quarters[1],
        [table.quarters[2]]: t.quarters[2],
        [table.quarters[3]]: t.quarters[3],
        [table.total]: t.total,
      })),
    [tableTotals, table],
  );

  // Export the quarterly buy totals (one row per code) to an .xlsx. Codes the
  // user removed from the Total buy are flagged in a "مستبعد" column.
  const exportQuarterly = async () => {
    if (quarterly.totals.length === 0) {
      toast.error("لا توجد بيانات للتصدير");
      return;
    }
    try {
      const data = tableTotals.map((t) => ({
        "كود الصنف": t.code.split("|").join(" · "),
        "اسم الصنف": t.product,
        [QUARTER_LABELS[0]]: t.quarters[0],
        [QUARTER_LABELS[1]]: t.quarters[1],
        [QUARTER_LABELS[2]]: t.quarters[2],
        [QUARTER_LABELS[3]]: t.quarters[3],
        [table.total]: t.total,
        مستبعد: rowIgnored(t.code) ? "نعم" : "",
      }));
      await downloadSheet(
        data,
        "Quarterly",
        `contracts-quarterly-${safeFileStem(name)}${showUnits ? "-units" : ""}.xlsx`,
      );
    } catch {
      toast.error("تعذّر تصدير الملف");
    }
  };

  const addPurchaseFiles = React.useCallback(async (files: File[]) => {
    const htmls = files.filter(isHtml);
    if (htmls.length === 0) {
      setError("Please choose .htm or .html purchase files.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const parsed: PurchaseRow[] = [];
      const names: string[] = [];
      for (const file of htmls) {
        const rows = await parsePurchaseHtml(await file.text(), file.name);
        if (rows.length === 0) {
          toast.warning(`No purchase lines found in ${file.name}`);
        }
        for (const row of rows) parsed.push(row);
        names.push(file.name);
      }
      // A new upload REPLACES the previous purchase files (files picked
      // together in one go still combine) — starts a fresh, unsaved result.
      setPurchaseRows(parsed);
      setPurchaseFiles(names);
      setCurrentId(null);
      setSavedInfo(null);
      setSavedLive(false);
      setExcludedSuppliers(new Set());
      setExcludedCodes(new Set());
      setShowQuarters(false);
      setCompanies(null);
      toast.success(
        `Loaded ${parsed.length} purchase line${parsed.length === 1 ? "" : "s"} from ${htmls.length} file${htmls.length === 1 ? "" : "s"}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read a purchase file.");
    } finally {
      setBusy(false);
    }
  }, []);

  // Drop one uploaded purchase file and its lines (rows carry their file name
  // in the ملف المصدر column). Leaves an unsaved result, like a new upload.
  const removePurchaseFile = React.useCallback(
    (index: number) => {
      const name = purchaseFiles[index];
      if (name === undefined) return;
      const rest = purchaseFiles.filter((_, i) => i !== index);
      // Same name uploaded twice → its lines can't be told apart; keep them
      // until the last copy is removed.
      if (!rest.includes(name)) {
        setPurchaseRows((prev) =>
          prev.filter((r) => r[CONTRACT_COLUMNS.source] !== name),
        );
      }
      setPurchaseFiles(rest);
      setCurrentId(null);
      setSavedInfo(null);
      setSavedLive(false);
      toast.success(`Removed ${name}`);
    },
    [purchaseFiles],
  );

  const addSalesFiles = React.useCallback(async (files: File[]) => {
    const htmls = files.filter(isHtml);
    if (htmls.length === 0) {
      setError("Please choose .htm or .html sales files.");
      return;
    }
    setError(null);
    try {
      const added: (SalesReport & { name: string })[] = [];
      for (const file of htmls) {
        const r = parseSalesHtml(await file.text());
        if (r.found) added.push({ ...r, name: file.name });
        else toast.warning(`No total (الإجمالي) found in ${file.name}`);
      }
      if (added.length > 0) {
        setSalesFiles((prev) => [...prev, ...added]);
        const sum = added.reduce((a, f) => a + f.amount, 0);
        toast.success(
          `Sales total: ${Math.round(sum).toLocaleString("en-US")} EGP from ${added.length} file${added.length === 1 ? "" : "s"}`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read a sales file.");
    }
  }, []);

  const addStockFiles = React.useCallback(async (files: File[]) => {
    const htmls = files.filter(isHtml);
    if (htmls.length === 0) {
      setError("Please choose .htm or .html stock files.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const merged = new Map<string, string>();
      const names: string[] = [];
      for (const file of htmls) {
        const codes = extractStockCodeCompanies(await file.text());
        if (codes.size === 0) {
          toast.warning(`No item codes were detected in ${file.name}`);
        }
        for (const [c, company] of codes) {
          if (!merged.get(c)) merged.set(c, company);
        }
        names.push(file.name);
      }
      const allCodes = Array.from(merged.keys());
      setStockCodes(allCodes);
      setStockCompanies(merged);
      setStockFileName(
        names.length === 1 ? names[0] : `${names.length} files`,
      );
      setCurrentId(null);
      setSavedInfo(null);
      setSavedLive(false);
      setExcludedSuppliers(new Set());
      setExcludedCodes(new Set());
      setShowQuarters(false);
      setCompanies(null);
      if (allCodes.length === 0) {
        toast.warning("No item codes were detected in the stock file(s).");
      } else {
        toast.success(
          `Detected ${allCodes.length} stock codes from ${htmls.length} file${htmls.length === 1 ? "" : "s"}`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read a stock file.");
    } finally {
      setBusy(false);
    }
  }, []);

  // Others' contracts are view-only (unless you're a contract editor):
  // saving one makes your own copy.
  const currentMine =
    saved.find((c) => c.id === currentId)?.canEdit !== false;

  // Unsaved = new lines never saved, or settings/name changed since the last
  // save/open. Only once results are on screen (a company pick is made).
  const dirty =
    purchaseRows.length > 0 &&
    companies !== null &&
    ((savedInfo === null && !savedLive) ||
      baseline !== settingsSnapshot(name, settings));

  const confirmDiscard = () =>
    !dirty ||
    window.confirm(
      "You have unsaved changes (slabs, invoice moves, settings or new data). Discard them?",
    );

  // Browser warning when closing / reloading with unsaved changes.
  React.useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = async () => {
    setSaving(true);
    const snap = settingsSnapshot(name, settings);
    try {
      const rows: Cell[][] = companyRows.map((r) =>
        CONTRACT_COLUMN_ORDER.map((c) => r[c] ?? ""),
      );
      // The dashboard figure covers the whole contract: the picked codes and
      // quarter only scope what's on screen, and aren't saved with it.
      const wholeRows = datedRows.filter(
        (r) => !excludedCodes.has(r[CONTRACT_COLUMNS.code]),
      );
      const wholeTotal = computeQuarterlyTotals(wholeRows, priceBasis).totals
        .flatMap((t) => t.quarters)
        .reduce((a, b) => a + b, 0);
      const id = await saveContract({
        id: currentId && currentMine ? currentId : undefined,
        name,
        purchaseFileNames: purchaseFiles,
        stockFileName: stockFileName ?? "",
        stockCodeCount: stockCodes?.length ?? 0,
        totalLineCount: purchaseRows.length,
        columns: CONTRACT_COLUMN_ORDER,
        rows,
        settings,
        achieved:
          Math.round(
            Math.max(
              0,
              wholeTotal - (kind === "cosmo" ? Number(deduction) || 0 : 0),
            ) * 100,
          ) / 100,
        dataThrough: computeInsights(wholeRows, priceBasis).lastDate,
        salesFiles: salesFiles.map(({ name, amount, qty, profit, from, to }) => ({
          name,
          amount,
          qty,
          profit,
          from,
          to,
        })),
        kind,
      });
      setCurrentId(id);
      setFreshNew(false);
      setBaseline(snap);
      setSavedLive(true);
      await refreshSaved();
      toast.success("Saved to the cloud");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const openSaved = async (id: string) => {
    if (!confirmDiscard()) return;
    setBusy(true);
    setError(null);
    try {
      const c = await loadContract(id);
      if (!c) {
        toast.error("That contract is no longer saved");
        await refreshSaved();
        return;
      }
      // Rebuild records from stored values; the result is already filtered, so
      // clear the live stock filter and show the rows as-is.
      const rows: PurchaseRow[] = c.rows.map((values) =>
        Object.fromEntries(
          c.columns.map((col, ci) => [col, String(values[ci] ?? "")]),
        ),
      );
      setPurchaseRows(rows);
      setPurchaseFiles(c.purchaseFileNames);
      setStockCodes(null);
      setStockCompanies(new Map());
      setStockFileName(c.stockFileName || null);
      setSalesFiles((c.salesFiles ?? []).map((f) => ({ ...f, found: true })));
      setSavedInfo({
        stockCodeCount: c.stockCodeCount,
        totalLineCount: c.totalLineCount,
      });
      setName(c.name);
      setCurrentId(c.id);
      setFreshNew(false);
      // A saved contract is already filtered — skip the company step, but
      // keep its company list so re-saving keeps the pick.
      setCompanies(c.settings?.companies ?? []);
      restoreSettings(c.settings);
      setBaseline(settingsSnapshot(c.name, c.settings));
      setSavedLive(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open that contract");
    } finally {
      setBusy(false);
    }
  };

  // Download a full JSON backup of every saved contract (with rows), for an
  // offline copy independent of browser and server.
  const [backingUp, setBackingUp] = React.useState(false);
  const downloadBackup = async () => {
    setBackingUp(true);
    try {
      const contracts = await loadAllContracts(kind);
      downloadJson(`${keyPrefix(kind)}-backup`, {
        exportedAt: new Date().toISOString(),
        kind: "contracts",
        contracts,
      });
      toast.success(`Backed up ${contracts.length} contract(s) to a file.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't build the backup");
    } finally {
      setBackingUp(false);
    }
  };

  const removeSaved = async (id: string) => {
    try {
      await deleteContract(id);
      if (currentId === id) setCurrentId(null);
      await refreshSaved();
      toast.success("Deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete");
    }
  };

  const clearAll = (confirmed = false) => {
    if (confirmed !== true && !confirmDiscard()) return;
    setBaseline(null);
    setSavedLive(false);
    setPurchaseRows([]);
    setPurchaseFiles([]);
    setStockCodes(null);
    setStockCompanies(new Map());
    setStockFileName(null);
    setName("");
    setError(null);
    setCurrentId(null);
    setSavedInfo(null);
    setExcludedSuppliers(new Set());
    setShowQuarters(false);
    setCompanies(null);
    if (purchaseInputRef.current) purchaseInputRef.current.value = "";
    if (stockInputRef.current) stockInputRef.current.value = "";
    setSalesFiles([]);
    if (salesInputRef.current) salesInputRef.current.value = "";
  };

  // Start a brand-new contract: clear the files and every setting, and make
  // sure the next Save creates a new contract (never updates an old one).
  const newContract = () => {
    if (!confirmDiscard()) return;
    clearAll(true);
    restoreSettings(undefined);
    setFreshNew(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast.success("New contract — upload its files, then Save to cloud");
  };

  const salesTotal = salesFiles.reduce((a, f) => a + f.amount, 0);
  const hasStock = stockCodes !== null;
  const hasData = purchaseRows.length > 0;
  // Results are only shown once BOTH a purchase file and a stock file are in —
  // or when viewing a saved contract (which already had both).
  const bothReady = hasData && (hasStock || savedInfo !== null);

  // Cosmo has no company step: once both files are in, use every company and
  // go straight to the all-codes total buy.
  const isCosmo = kind === "cosmo";
  React.useEffect(() => {
    if (!isCosmo || !bothReady || companies !== null) return;
    applyCompanies(true);
    setShowQuarters(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCosmo, bothReady, companies]);

  const totalLines = savedInfo?.totalLineCount ?? purchaseRows.length;
  const stockCount = savedInfo?.stockCodeCount ?? stockCodes?.length ?? 0;

  return (
    <div className="space-y-5">
      {/* Saved contracts: target vs. achieved per contract. */}
      <ContractsDashboard
        saved={saved}
        currentId={currentId}
        onOpen={openSaved}
        onDelete={removeSaved}
        onBackup={downloadBackup}
        backingUp={backingUp}
        loading={loadingSaved}
      />

      <div className="flex flex-wrap items-center gap-2 pt-2">
        <h2 className="text-lg font-semibold">
          {freshNew
            ? "New contract"
            : currentId
              ? `Editing: ${saved.find((c) => c.id === currentId)?.name || "saved contract"}`
              : "Upload new data"}
        </h2>
        <Button className="ml-auto" onClick={newContract}>
          <FilePlus2 /> New contract
        </Button>
      </div>

      {/* Upload zones */}
      <div
        className={cn(
          "grid gap-4 md:grid-cols-2",
          kind === "cosmo" && "lg:grid-cols-3",
        )}
      >
        {/* Purchase files */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const files = Array.from(e.dataTransfer.files ?? []);
            if (files.length) addPurchaseFiles(files);
          }}
          onClick={() => purchaseInputRef.current?.click()}
          className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border p-6 text-center transition-colors hover:border-primary/50 hover:bg-muted/40"
        >
          <input
            ref={purchaseInputRef}
            type="file"
            accept={HTML_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              // Reset so the next pick (even the same file) still fires.
              e.target.value = "";
              if (files.length) addPurchaseFiles(files);
            }}
          />
          <div className="rounded-full bg-muted p-3">
            <FileText className="size-6 text-primary" />
          </div>
          <p className="font-medium">Purchase invoice files</p>
          <p className="text-sm text-muted-foreground">
            Click or drag one or more .htm / .html files
          </p>
          {purchaseFiles.length > 0 && (
            <p className="text-xs text-amber-600 dark:text-amber-400" dir="rtl">
              رفع ملف جديد هيستبدل الملفات الحالية
            </p>
          )}
          {purchaseFiles.length > 0 && (
            <div className="flex w-full flex-col items-center gap-2">
              <p className="text-xs text-muted-foreground">
                {purchaseFiles.length} file
                {purchaseFiles.length === 1 ? "" : "s"} ·{" "}
                {purchaseRows.length.toLocaleString()} lines
              </p>
              <p className="text-sm font-semibold text-foreground" dir="rtl">
                اسم الملف
              </p>
              <ul className="w-full max-w-md space-y-1">
                {purchaseFiles.map((n, i) => (
                  <li
                    key={`${n}-${i}`}
                    className="flex items-center gap-2 rounded-md bg-muted px-3 py-1.5 text-base font-medium text-foreground"
                  >
                    <span className="min-w-0 flex-1 truncate">{n}</span>
                    <button
                      type="button"
                      title={`Remove ${n}`}
                      aria-label={`Remove ${n}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removePurchaseFile(i);
                      }}
                      className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      <X className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Stock file */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const files = Array.from(e.dataTransfer.files ?? []);
            if (files.length) addStockFiles(files);
          }}
          onClick={() => stockInputRef.current?.click()}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors",
            hasStock
              ? "border-primary/50 bg-primary/5"
              : "border-border hover:border-primary/50 hover:bg-muted/40",
          )}
        >
          <input
            ref={stockInputRef}
            type="file"
            accept={HTML_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              // Reset so the next pick (even the same file) still fires.
              e.target.value = "";
              if (files.length) addStockFiles(files);
            }}
          />
          <div className="rounded-full bg-muted p-3">
            <Boxes className="size-6 text-primary" />
          </div>
          <p className="font-medium">Stock file(s)</p>
          <p className="text-sm text-muted-foreground">
            Click or drag one or more .htm / .html files of item codes
          </p>
          {stockFileName && (
            <p className="text-xs text-muted-foreground">
              {stockFileName} · {stockCount.toLocaleString()} codes
            </p>
          )}
        </div>

        {/* Sales file(s) — Cosmo only */}
        {kind === "cosmo" && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const files = Array.from(e.dataTransfer.files ?? []);
              if (files.length) addSalesFiles(files);
            }}
            onClick={() => salesInputRef.current?.click()}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors",
              salesFiles.length > 0
                ? "border-primary/50 bg-primary/5"
                : "border-border hover:border-primary/50 hover:bg-muted/40",
            )}
          >
            <input
              ref={salesInputRef}
              type="file"
              accept={HTML_ACCEPT}
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                // Reset so the next pick (even the same file) still fires.
                e.target.value = "";
                if (files.length) addSalesFiles(files);
              }}
            />
            <div className="rounded-full bg-muted p-3">
              <Receipt className="size-6 text-primary" />
            </div>
            <p className="font-medium">Sales file(s)</p>
            <p className="text-sm text-muted-foreground">
              Click or drag one or more .htm / .html sales reports
            </p>
            {salesFiles.length > 0 && (
              <div className="flex w-full flex-col items-center gap-1 text-xs text-muted-foreground">
                <p>
                  Sales total{" "}
                  <b className="text-sm font-semibold tabular-nums text-foreground">
                    {salesTotal.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </b>{" "}
                  EGP
                </p>
                <ul className="w-full max-w-md space-y-1">
                  {salesFiles.map((f, i) => (
                    <li
                      key={`${f.name}-${i}`}
                      className="truncate rounded-md bg-muted px-3 py-1.5 text-sm font-medium text-foreground"
                    >
                      {f.name}
                      <span className="ml-2 text-xs font-normal tabular-nums text-muted-foreground">
                        {f.amount.toLocaleString("en-US", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                        {f.from && <> · {f.from} → {f.to}</>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {busy && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Reading files…
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Waiting on one of the two inputs. */}
      {!bothReady && (hasData || hasStock) && !busy && (
        <div className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          {hasData
            ? "Purchase files loaded — now upload a stock file to see matched items."
            : "Stock file loaded — now upload one or more purchase invoice files."}
        </div>
      )}

      {/* Company step: pick which companies to analyse before any results. */}
      {bothReady && companies === null && !isCosmo && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="company-search" className="text-sm font-semibold">
              Companies ({pickedHere.length} of {allSuppliers.length} checked)
            </label>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setPicked((prev) => new Set([...prev, ...searchedSuppliers]))
                }
                disabled={searchedSuppliers.length === 0}
              >
                Check shown
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setPicked(new Set())}
                disabled={picked.size === 0}
              >
                Uncheck all
              </Button>
            </div>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              id="company-search"
              dir="rtl"
              autoFocus
              value={companySearch}
              onChange={(e) => setCompanySearch(e.target.value)}
              onKeyDown={(e) => {
                // Enter checks the single remaining match.
                if (e.key === "Enter" && searchedSuppliers.length === 1) {
                  e.preventDefault();
                  togglePicked(searchedSuppliers[0]);
                  setCompanySearch("");
                }
              }}
              placeholder="ابحث باسم الشركة…"
              className="h-9 w-full rounded-lg border border-border bg-background pr-9 pl-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>
          <ul
            dir="rtl"
            className="mt-2 max-h-72 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border"
          >
            {searchedSuppliers.length === 0 ? (
              <li className="px-3 py-2 text-sm text-muted-foreground">
                {allSuppliers.length === 0
                  ? "No المورد (company) found in the stock file for the bought codes."
                  : "No company matches"}
              </li>
            ) : (
              searchedSuppliers.map((s) => (
                <li key={s}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/50">
                    <input
                      type="checkbox"
                      checked={picked.has(s)}
                      onChange={() => togglePicked(s)}
                      className="size-4 accent-primary"
                    />
                    {s}
                  </label>
                </li>
              ))
            )}
          </ul>
          {pickedHere.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5" dir="rtl">
              {pickedHere.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => togglePicked(s)}
                  className="flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-xs font-medium hover:bg-primary/20"
                  title="Uncheck"
                >
                  {s}
                  <X className="size-3" />
                </button>
              ))}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              onClick={() => applyCompanies()}
              disabled={pickedHere.length === 0}
            >
              <Search />
              Get data
            </Button>
            <Button variant="ghost" onClick={() => applyCompanies(true)}>
              All companies ({allSuppliers.length})
            </Button>
          </div>
        </div>
      )}

      {bothReady && companies !== null && (
        <>
          {companies.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              Companies:
              <b className="text-foreground" dir="rtl">
                {companies.join("، ")}
              </b>
              {stockCompanies.size > 0 && (
                <button
                  type="button"
                  onClick={() => setCompanies(null)}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  change
                </button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name this contract"
              className="h-9 min-w-48 flex-1 rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <span className="flex items-center gap-1.5 px-1 text-sm text-muted-foreground">
              <CheckCircle2 className="size-4 text-primary" />
              {companyRows.length.toLocaleString()} of{" "}
              {totalLines.toLocaleString()} lines · {stockCount.toLocaleString()}{" "}
              stock codes
            </span>
            <Button onClick={save} disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              {currentId && currentMine
                ? "Update saved"
                : currentId
                  ? "Save as my copy"
                  : "Save to cloud"}
            </Button>
          </div>

          {/* View switch: quarterly buy totals per code, or the raw lines. */}
          <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-sm">
            {(
              [
                ["quarters", "Quarterly totals"],
                ["invoices", "تعديل كورترات"],
                // ["lines", "Purchase lines"], — hidden for now
                // ["margin", "Best supplier"], — hidden for now
              ] as [View, string][]
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={cn(
                  "rounded-md px-3 py-1.5 font-medium transition-colors",
                  view === v
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {view === "quarters" ? (
            <>
              {/* Supplier filter — deselect suppliers to drop them before the
                  quarterly totals are computed. */}
              <div className="rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold">
                    Suppliers ({suppliers.length - excludedSuppliers.size} of{" "}
                    {suppliers.length} selected)
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setExcludedSuppliers(new Set())}
                      disabled={excludedSuppliers.size === 0}
                    >
                      Select all
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setExcludedSuppliers(new Set(suppliers))}
                      disabled={excludedSuppliers.size === suppliers.length}
                    >
                      Clear
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2" dir="rtl">
                  {suppliers.map((name) => {
                    const excluded = excludedSuppliers.has(name);
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => toggleSupplier(name)}
                        aria-pressed={!excluded}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                          excluded
                            ? "border-border text-muted-foreground line-through opacity-60 hover:opacity-100"
                            : "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/20",
                        )}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>

                {!showQuarters && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3">
                    <Button
                      onClick={() => setShowQuarters(true)}
                      disabled={excludedSuppliers.size === suppliers.length}
                    >
                      Show quarterly totals
                    </Button>
                    <span className="text-sm text-muted-foreground">
                      Remove any suppliers you don&apos;t want, then show the
                      quarters.
                    </span>
                  </div>
                )}
              </div>

              {showQuarters && (
                <>
                  {/* Which unit price the contract target is measured on. */}
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
                    <span className="text-sm font-semibold">
                      Calculate buy on
                    </span>
                    <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-sm">
                      {(["incTax", "exTax"] as PriceBasis[]).map((b) => (
                        <button
                          key={b}
                          type="button"
                          onClick={() => setPriceBasis(b)}
                          aria-pressed={priceBasis === b}
                          className={cn(
                            "rounded-md px-3 py-1.5 font-medium transition-colors",
                            priceBasis === b
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {PRICE_BASIS_LABEL[b]}
                        </button>
                      ))}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      Pick the price the company measures the target on — saved
                      with the contract.
                    </span>
                  </div>

                  <YasmenPicker yasmen={yasmen} />

                  {/* Quarterly table: value (as measured above) or units. */}
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
                    <span className="text-sm font-semibold">Show table in</span>
                    <div className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-sm">
                      {(
                        [
                          [false, `Value (${CURRENCY})`],
                          [true, "Units"],
                        ] as [boolean, string][]
                      ).map(([v, label]) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => setShowUnits(v)}
                          aria-pressed={showUnits === v}
                          className={cn(
                            "rounded-md px-3 py-1.5 font-medium transition-colors",
                            showUnits === v
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      Target, slabs and charts stay in {CURRENCY}.
                    </span>
                  </div>

                  <p className="text-sm text-muted-foreground">
                    {showUnits ? (
                      <>Units = كمية الوارد, per calendar quarter. </>
                    ) : (
                      <>
                        Buy value = كمية الوارد ×{" "}
                        {PRICE_BASIS_LABEL[priceBasis]}, per calendar quarter.{" "}
                      </>
                    )}
                    {quarterly.totals.length.toLocaleString()} items ·{" "}
                    {quarterly.bonusExcluded.toLocaleString()} bonus line
                    {quarterly.bonusExcluded === 1 ? "" : "s"} (أساسي = 100%)
                    excluded.
                    {excludedCodes.size > 0 && (
                      <>
                        {" "}
                        <button
                          type="button"
                          onClick={() => setExcludedCodes(new Set())}
                          className="font-medium text-primary underline-offset-2 hover:underline"
                        >
                          {excludedCodes.size.toLocaleString()} item
                          {excludedCodes.size === 1 ? "" : "s"} removed from Total
                          buy — undo
                        </button>
                      </>
                    )}
                  </p>

                  <ContractOverview
                    achieved={achieved}
                    insights={insights}
                    quarterTotals={quarterTotals}
                    slabs={slabs}
                    onSlabsChange={setSlabs}
                    target={target}
                    onTargetChange={setTarget}
                    targetMode={targetMode}
                    onTargetModeChange={changeTargetMode}
                    quarterTargets={quarterTargets}
                    onQuarterTargetsChange={changeQuarterTargets}
                    quarterSlabs={quarterSlabs}
                    onQuarterSlabsChange={setQuarterSlabs}
                    deduction={deduction}
                    onDeductionChange={setDeduction}
                    targetPct={targetPct}
                    onTargetPctChange={setTargetPct}
                    salesTotal={isCosmo && salesFiles.length > 0 ? salesTotal : undefined}
                    targetCard={isCosmo}
                    contractName={name}
                    basisLabel={PRICE_BASIS_LABEL[priceBasis]}
                    topItems={
                      linkRuns
                        ? linkRunItems(insights.topItems)
                        : insights.topItems
                    }
                  />

                  <DataTable
                    key={`q-${currentId ?? "live"}-${table.unit}`}
                    columns={table.columns}
                    rows={quarterlyRows}
                    numericColumns={table.numeric}
                    ignorable={{
                      isIgnored: rowIgnored,
                      onToggle: toggleRowIgnored,
                    }}
                    maxRows={quarterRowsShown === "all" ? Infinity : Number(quarterRowsShown)}
                    rightToolbar={
                      <div className="flex gap-2">
                        <div
                          className="inline-flex rounded-lg border border-border bg-secondary p-0.5 text-xs"
                          title="تشغيلات: codes of one product that differ only by a price tag (ت.ق / ت.ج / ت.ج2 …)"
                        >
                          {(
                            [
                              [false, "By code"],
                              [true, "Link تشغيلات"],
                            ] as [boolean, string][]
                          ).map(([v, label]) => (
                            <button
                              key={label}
                              type="button"
                              onClick={() => setLinkRuns(v)}
                              aria-pressed={linkRuns === v}
                              className={cn(
                                "rounded-md px-2.5 py-1 font-medium transition-colors",
                                linkRuns === v
                                  ? "bg-background text-foreground shadow-sm"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <select
                          value={quarterRowsShown}
                          onChange={(e) => setQuarterRowsShown(e.target.value)}
                          className="h-8 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                          aria-label="Rows shown"
                          title="Rows shown"
                        >
                          {["5", "10", "15", "25", "all"].map((v) => (
                            <option key={v} value={v}>
                              {v === "all" ? "Show all" : `Show ${v}`}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={exportQuarterly}
                        >
                          <Download /> Excel
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => clearAll()}>
                          <X /> Clear
                        </Button>
                      </div>
                    }
                  />

                  {/* Distributor value sheet — same suppliers and invoice
                      moves as the quarterly totals above. */}
                  <YasmenSheet yasmen={yasmen} />

                  <ContractBreakdown
                    insights={insights}
                    linkRuns={linkRuns}
                    onLinkRunsChange={setLinkRuns}
                  />
                </>
              )}
            </>
          ) : view === "invoices" ? (
            <InvoicesView
              rows={supplierFilteredRows}
              moves={invoiceDates}
              onMovesChange={setInvoiceDates}
              basis={priceBasis}
            />
          ) : view === "lines" ? (
            <LinesView
              rows={supplierFilteredRows}
              onClear={() => clearAll()}
              supplierFilter={
                <SupplierChips
                  suppliers={suppliers}
                  excluded={excludedSuppliers}
                  onToggle={toggleSupplier}
                  onSelectAll={() => setExcludedSuppliers(new Set())}
                  onClear={() => setExcludedSuppliers(new Set(suppliers))}
                />
              }
            />
          ) : (
            <MarginView
              rows={supplierFilteredRows}
              onClear={() => clearAll()}
              supplierFilter={
                <SupplierChips
                  suppliers={suppliers}
                  excluded={excludedSuppliers}
                  onToggle={toggleSupplier}
                  onSelectAll={() => setExcludedSuppliers(new Set())}
                  onClear={() => setExcludedSuppliers(new Set(suppliers))}
                />
              }
            />
          )}
        </>
      )}

      {/* Floating "unsaved changes" bar. */}
      {dirty && (
        <div className="fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
          <div
            role="status"
            className="flex max-w-full items-center gap-3 rounded-2xl border border-viz-warn/50 bg-card/95 py-2 pl-4 pr-2 shadow-xl backdrop-blur"
          >
            <span className="relative flex size-2.5 shrink-0">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-viz-warn opacity-60" />
              <span className="relative inline-flex size-2.5 rounded-full bg-viz-warn" />
            </span>
            <span className="text-sm">
              <b className="font-semibold">Unsaved changes</b>
              <span className="hidden text-muted-foreground sm:inline">
                {" "}
                — save to keep them for everyone
              </span>
            </span>
            <Button size="sm" onClick={save} disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              {currentId && currentMine
                ? "Update saved"
                : currentId
                  ? "Save as my copy"
                  : "Save to cloud"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
