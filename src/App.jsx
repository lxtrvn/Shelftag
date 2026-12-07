import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { useSyncedValue, useLocalStorage, useAssets, asset } from './project-shims';

// For shoppers auditing grocery receipts and reporting electronic shelf-tag price discrepancies. Clean, high-contrast, utility-focused receipt paper styling with trust blue accents and crimson surge alerts.
import {
  Camera,
  Upload,
  AlertTriangle,
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  Download,
  FileSpreadsheet,
  Plus,
  Trash2,
  ChevronRight,
  Database,
  Search,
  ArrowUpRight,
  ArrowDownRight,
  Sliders,
  Eye,
  Sparkles,
  Building2,
  Calendar,
  DollarSign,
  Barcode,
} from 'lucide-react';
import { createClient } from '@supabase/supabase-js';
import Tesseract, { createWorker } from 'tesseract.js';

// Default provided Supabase credentials (can also be customized in the in-app Backend Config panel)
const DEFAULT_SUPABASE_URL = 'https://tnuwibajcuskirbrbezk.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'sb_publishable_BVbFsckP7EFWuZL1pGM4LA_6Sy6OFwZ';

// Expose Card Data Spec & Canvas Generator (1080x1350 PNG)
export function formatUsd(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

export async function renderExposeCardPng(data) {
  const width = 1080;
  const height = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // 1. Receipt paper background
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, width, height);

  // Top trust accent bar
  ctx.fillStyle = '#1D4ED8';
  ctx.fillRect(0, 0, width, 18);

  // Outer card frame
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 4;
  ctx.strokeRect(56, 56, width - 112, height - 112);

  // Header badge & metadata
  ctx.fillStyle = '#1D4ED8';
  ctx.font = 'bold 28px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('PRICE & SHELF TAG AUDIT', 104, 140);

  ctx.fillStyle = '#475569';
  ctx.font = '600 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${data.storeName} • ${data.location}`, 104, 192);
  ctx.fillText(data.observedAt, 104, 234);

  // Divider
  ctx.strokeStyle = '#CBD5E1';
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.moveTo(104, 276);
  ctx.lineTo(width - 104, 276);
  ctx.stroke();
  ctx.setLineDash([]);

  // Item title
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 54px system-ui, -apple-system, sans-serif';
  const wrappedTitle = data.itemName.slice(0, 38);
  ctx.fillText(wrappedTitle, 104, 368);

  // Price comparison panel
  const hasDelta =
    data.shelfPriceCents !== null &&
    data.shelfPriceCents !== data.chargedPriceCents;
  const deltaCents =
    data.shelfPriceCents !== null
      ? data.chargedPriceCents - data.shelfPriceCents
      : 0;
  const panelFill = data.isMismatch || deltaCents > 0 ? '#FEF2F2' : '#ECFDF5';
  const panelStroke = data.isMismatch || deltaCents > 0 ? '#DC2626' : '#059669';

  ctx.fillStyle = panelFill;
  ctx.fillRect(104, 430, width - 208, 440);
  ctx.strokeStyle = panelStroke;
  ctx.lineWidth = 5;
  ctx.strokeRect(104, 430, width - 208, 440);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 30px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('CHARGED AT REGISTER', 148, 505);

  ctx.font = 'bold 112px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = deltaCents > 0 || data.isMismatch ? '#DC2626' : '#059669';
  ctx.fillText(formatUsd(data.chargedPriceCents), 148, 635);

  if (data.shelfPriceCents !== null) {
    ctx.fillStyle = '#475569';
    ctx.font = '600 36px ui-monospace, SFMono-Regular, Menlo, monospace';
    const deltaLabel = hasDelta
      ? ` (${deltaCents > 0 ? '+' : ''}${formatUsd(deltaCents)})`
      : ' (MATCH)';
    ctx.fillText(
      `SHELF / PRIOR: ${formatUsd(data.shelfPriceCents)}${deltaLabel}`,
      148,
      735
    );
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    data.isMismatch
      ? 'FLAGGED: SHELF VS. REGISTER MISMATCH'
      : 'LOGGED FOR HISTORICAL PRICE TRACKING',
    148,
    815
  );

  // Footer watermark
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 30px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(data.siteUrl || 'shelftag-audit.local', 104, height - 110);

  return canvas.toDataURL('image/png');
}
// Supabase client instance helper
function getSupabaseClient(config) {
  const url = config?.url?.trim() || DEFAULT_SUPABASE_URL;
  const key = config?.anonKey?.trim() || DEFAULT_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    return createClient(url, key);
  } catch (err) {
    console.warn('Failed to initialize Supabase client:', err);
    return null;
  }
}

async function pushSubmissionToSupabase(record, config) {
  const supabase = getSupabaseClient(config);
  if (!supabase) return false;

  const submissionsTable = config?.submissionsTable || 'submissions';
  const linesTable = config?.linesTable || 'price_observations';

  const submissionPayload = {
    id: record.id,
    store_name: record.storeName,
    location: record.location,
    observed_at: record.date || new Date().toISOString(),
  };

  // Upsert submission
  const { error: subError } = await supabase
    .from(submissionsTable)
    .upsert(submissionPayload, { onConflict: 'id' });

  if (subError) {
    // If table doesn't exist yet in user's DB, fallback gracefully or report
    console.warn('Supabase submission upsert error:', subError.message);
    throw new Error(subError.message);
  }

  const pricedLines = (record.items || []).filter(
    (l) => typeof l.price === 'number'
  );

  if (pricedLines.length > 0) {
    const linePayloads = pricedLines.map((line) => ({
      id: line.id,
      submission_id: record.id,
      raw_receipt_text: line.name,
      price_cents: Math.round(line.price * 100),
      shelf_price_cents:
        line.shelfPrice !== undefined && line.shelfPrice !== null
          ? Math.round(line.shelfPrice * 100)
          : null,
      is_mismatch: Boolean(line.isMismatch),
      upc: line.upc || null,
      observed_at: record.date || new Date().toISOString(),
    }));

    const { error: linesError } = await supabase
      .from(linesTable)
      .upsert(linePayloads, { onConflict: 'id' });

    if (linesError) {
      console.warn('Supabase line items upsert error:', linesError.message);
      throw new Error(linesError.message);
    }
  }

  return true;
}

const INITIAL_SUBMISSIONS = [
  {
    id: 'sub-1',
    storeName: 'Whole Foods Market',
    location: 'Austin, TX - Downtown',
    date: '2026-03-28 14:15',
    category: 'Grocery',
    proofImage: null,
    items: [
      {
        id: 'item-1',
        name: 'Oat Milk Barista 32oz',
        upc: '852643005012',
        price: 4.99,
        isMismatch: false,
        shelfPrice: 4.99,
      },
      {
        id: 'item-2',
        name: 'Organic Honeycrisp Apples (lb)',
        upc: '94173',
        price: 3.49,
        isMismatch: true,
        shelfPrice: 2.79,
      },
      {
        id: 'item-3',
        name: 'Sourdough Boule',
        upc: '028512001',
        price: 6.29,
        isMismatch: false,
        shelfPrice: 6.29,
      },
    ],
    notes:
      'Shelf tag in produce section clearly marked $2.79/lb on yellow promo tag, but POS scanned at $3.49.',
  },
  {
    id: 'sub-2',
    storeName: 'Kroger Supermarket',
    location: 'Columbus, OH - High St',
    date: '2026-03-29 09:40',
    category: 'Grocery',
    proofImage: null,
    items: [
      {
        id: 'item-4',
        name: 'Greek Yogurt 32oz Plain',
        upc: '011110823901',
        price: 4.49,
        isMismatch: true,
        shelfPrice: 3.79,
      },
      {
        id: 'item-5',
        name: 'Cage Free Large Eggs 12ct',
        upc: '011110850235',
        price: 3.29,
        isMismatch: false,
        shelfPrice: 3.29,
      },
    ],
    notes:
      'Digital electronic shelf label was updated to $3.79 but register scanned at old full price $4.49.',
  },
  {
    id: 'sub-3',
    storeName: 'Target Supercenter',
    location: 'Minneapolis, MN - Nicollet',
    date: '2026-03-30 17:05',
    category: 'Grocery',
    proofImage: null,
    items: [
      {
        id: 'item-6',
        name: 'Cold Brew Concentrate 32oz',
        upc: '085239031201',
        price: 8.99,
        isMismatch: true,
        shelfPrice: 7.49,
      },
      {
        id: 'item-7',
        name: 'Sea Salt Crackers 8oz',
        upc: '044000032145',
        price: 3.99,
        isMismatch: false,
        shelfPrice: 3.99,
      },
    ],
    notes:
      'Promotional discount on shelf label expired yesterday in backend, but physical tag was still displayed.',
  },
];

// CSV / JSON Export helpers
function generateCsv(submissions) {
  const rows = [
    [
      'Submission ID',
      'Store Name',
      'Location',
      'Date',
      'Item Name',
      'UPC',
      'Charged Price',
      'Is Mismatch',
      'Shelf Price',
      'Discrepancy',
    ],
  ];

  submissions.forEach((sub) => {
    sub.items.forEach((item) => {
      const diff =
        item.isMismatch && item.shelfPrice
          ? (item.price - item.shelfPrice).toFixed(2)
          : '0.00';
      rows.push([
        sub.id,
        `"${(sub.storeName || '').replace(/"/g, '""')}"`,
        `"${(sub.location || '').replace(/"/g, '""')}"`,
        sub.date,
        `"${(item.name || '').replace(/"/g, '""')}"`,
        `"${item.upc || ''}"`,
        item.price.toFixed(2),
        item.isMismatch ? 'YES' : 'NO',
        (item.shelfPrice || item.price).toFixed(2),
        diff,
      ]);
    });
  });

  return rows.map((r) => r.join(',')).join('\n');
}

function downloadCsv(submissions) {
  const csvContent = generateCsv(submissions);
  const blob = new Blob([csvContent], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `shelftag-audit-export-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  return csvContent;
}

function downloadJson(submissions) {
  const jsonStr = JSON.stringify(submissions, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `shelftag-audit-export-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  return jsonStr;
}

export default function App() {
  const [activeTab, setActiveTab] = useSyncedValue('active_tab', 'log'); // 'log' | 'feed'
  const [submissions, setSubmissions] = useSyncedValue(
    'submissions_v1',
    INITIAL_SUBMISSIONS
  );
  const [supabaseConfig, setSupabaseConfig] = useLocalStorage(
    'supabase_config',
    {
      url: DEFAULT_SUPABASE_URL,
      anonKey: DEFAULT_SUPABASE_ANON_KEY,
      enabled: true,
    }
  );
  const [showConfig, setShowConfig] = useState(false);
  const [selectedShareItem, setSelectedShareItem] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMismatchOnly, setFilterMismatchOnly] = useState(false);
  const [selectedStore, setSelectedStore] = useState('ALL');

  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');

  const handleExportCSV = () => downloadCsv(submissions);
  const handleExportJSON = () => downloadJson(submissions);

  const addSubmission = async (newSub) => {
    setSubmissions((prev) => [newSub, ...prev]);

    if (
      supabaseConfig.enabled &&
      supabaseConfig.url?.trim() &&
      supabaseConfig.anonKey?.trim()
    ) {
      setIsSyncing(true);
      setSyncStatus('Syncing to Supabase...');
      try {
        await pushSubmissionToSupabase(newSub, supabaseConfig);
        setSyncStatus('Synced to remote database!');
      } catch (err) {
        console.warn('Supabase sync error:', err);
        setSyncStatus('Remote sync failed, stored locally.');
      } finally {
        setIsSyncing(false);
        setTimeout(() => setSyncStatus(''), 4000);
      }
    }
  };

  const deleteSubmission = (id) => {
    setSubmissions((prev) => prev.filter((s) => s.id !== id));
  };
  // Compute feed statistics
  const stats = useMemo(() => {
    let totalItems = 0;
    let mismatchCount = 0;
    let totalOvercharge = 0;
    submissions.forEach((sub) => {
      sub.items.forEach((item) => {
        totalItems++;
        if (item.isMismatch && item.price > (item.shelfPrice || 0)) {
          mismatchCount++;
          totalOvercharge += item.price - (item.shelfPrice || 0);
        }
      });
    });
    return {
      totalReceipts: submissions.length,
      totalItems,
      mismatchCount,
      totalOvercharge: totalOvercharge.toFixed(2),
      mismatchRate:
        totalItems > 0 ? Math.round((mismatchCount / totalItems) * 100) : 0,
    };
  }, [submissions]);

  useExposeTools(
    [
      {
        name: 'get_app_summary',
        description:
          'Get total receipts, scanned items, mismatch count, current filters, and full submission records with their IDs',
        execute: () => ({
          stats,
          submissionCount: submissions.length,
          activeTab,
          searchQuery,
          selectedStore,
          filterMismatchOnly,
          submissions: submissions.map((s) => ({
            id: s.id,
            storeName: s.storeName,
            location: s.location,
            date: s.date,
            itemCount: s.items.length,
            hasMismatch: s.items.some((i) => i.isMismatch),
            items: s.items,
            notes: s.notes,
            proofImage: s.proofImage,
          })),
        }),
      },
      {
        name: 'scroll_to_section',
        description:
          'Scroll view to "scan" (Scan & Log Price card) or "feed" (Logged Prices list)',
        params: {
          section: { type: 'string', enum: ['scan', 'feed'], required: true },
        },
        execute: ({ section }) => {
          const el = document.getElementById(
            section === 'scan' ? 'scan-card' : 'logged-prices'
          );
          if (el) el.scrollIntoView({ behavior: 'smooth' });
          return { scrolledTo: section };
        },
      },
      {
        name: 'filter_feed',
        description:
          'Filter or search the public price feed by text query, store chain name, or mismatches-only',
        params: {
          query: {
            type: 'string',
            description: 'Search term for item, store, or UPC',
            required: false,
          },
          store: {
            type: 'string',
            description: 'Filter by store name, or "ALL" for all stores',
            required: false,
          },
          mismatchesOnly: {
            type: 'boolean',
            description: 'Show only items with flagged price mismatches',
            required: false,
          },
        },
        execute: ({ query, store, mismatchesOnly }) => {
          if (query !== undefined) setSearchQuery(query);
          if (store !== undefined) setSelectedStore(store);
          if (mismatchesOnly !== undefined)
            setFilterMismatchOnly(Boolean(mismatchesOnly));
          return {
            searchQuery: query !== undefined ? query : searchQuery,
            selectedStore: store !== undefined ? store : selectedStore,
            filterMismatchOnly:
              mismatchesOnly !== undefined
                ? Boolean(mismatchesOnly)
                : filterMismatchOnly,
          };
        },
      },
      {
        name: 'delete_submission',
        description: 'Delete a receipt submission by its ID',
        params: {
          id: {
            type: 'string',
            description: 'The submission ID to delete',
            required: true,
          },
        },
        execute: ({ id }) => {
          const found = submissions.some((s) => s.id === id);
          if (!found) return { error: `Submission with ID "${id}" not found` };
          deleteSubmission(id);
          return { success: true, deletedId: id };
        },
      },
      {
        name: 'export_csv',
        description:
          'Export all price submissions as CSV and trigger browser download',
        execute: () => {
          const csv = handleExportCSV();
          return { success: true, count: submissions.length, csv };
        },
      },
      {
        name: 'export_json',
        description:
          'Export all price submissions as JSON and trigger browser download',
        execute: () => {
          const json = handleExportJSON();
          return {
            success: true,
            count: submissions.length,
            json: submissions,
          };
        },
      },
      {
        name: 'export_data',
        description:
          'Export price ledger submissions as CSV or JSON formatted string and trigger download',
        params: {
          format: {
            type: 'string',
            enum: ['csv', 'json'],
            description: 'Export format',
            required: true,
          },
        },
        execute: ({ format }) => {
          if (format === 'csv') {
            const csv = handleExportCSV();
            return { format: 'csv', count: submissions.length, data: csv };
          }
          const jsonStr = handleExportJSON();
          return { format: 'json', count: submissions.length, data: jsonStr };
        },
      },
      {
        name: 'add_manual_mismatch_report',
        description: 'Quickly log a price mismatch report',
        params: {
          storeName: { type: 'string', required: true },
          location: { type: 'string', required: true },
          itemName: { type: 'string', required: true },
          scannedPrice: { type: 'number', required: true },
          shelfPrice: { type: 'number', required: true },
        },
        execute: ({
          storeName,
          location,
          itemName,
          scannedPrice,
          shelfPrice,
        }) => {
          const newSub = {
            id: 'sub-' + Date.now(),
            storeName,
            location,
            date: new Date().toISOString().replace('T', ' ').slice(0, 16),
            category: 'Grocery',
            proofImage: null,
            items: [
              {
                id: 'item-' + Date.now(),
                name: itemName,
                upc: '',
                price: Number(scannedPrice),
                isMismatch: true,
                shelfPrice: Number(shelfPrice),
              },
            ],
            notes: 'Agent generated report',
          };
          addSubmission(newSub);
          setSelectedShareItem({
            storeName,
            location,
            date: newSub.date,
            itemName,
            chargedPrice: Number(scannedPrice),
            shelfPrice: Number(shelfPrice),
            proofImage: null,
          });
          return { success: true, id: newSub.id, exposeCardTriggered: true };
        },
      },
      {
        name: 'open_expose_card',
        description:
          'Open the 1080x1350 viral Expose Card generator for an item discrepancy',
        params: {
          storeName: { type: 'string', required: true },
          location: { type: 'string', required: true },
          itemName: { type: 'string', required: true },
          chargedPrice: { type: 'number', required: true },
          shelfPrice: { type: 'number', required: true },
        },
        execute: ({
          storeName,
          location,
          itemName,
          chargedPrice,
          shelfPrice,
        }) => {
          setSelectedShareItem({
            storeName,
            location,
            date: new Date().toISOString().replace('T', ' ').slice(0, 16),
            itemName,
            chargedPrice: Number(chargedPrice),
            shelfPrice: Number(shelfPrice),
            proofImage: null,
          });
          return { success: true };
        },
      },
    ],
    []
  );

  return (
    <div className="min-h-dvh bg-[var(--color-receipt-paper,#FAF9F6)] text-[var(--color-ink-primary,#0F172A)] flex flex-col font-sans select-none antialiased">
      <style>{`
        :root {
          --color-receipt-paper: #FAF9F6;
          --color-receipt-card: #FFFFFF;
          --color-receipt-border: #E2E8F0;
          --color-ink-primary: #0F172A;
          --color-ink-muted: #475569;
          --color-trust-blue: #1D4ED8;
          --color-trust-blue-hover: #1E40AF;
          --color-alert-crimson: #DC2626;
          --color-alert-crimson-bg: #FEF2F2;
          --color-alert-crimson-border: #FECACA;
          --color-verified-emerald: #059669;
          --color-verified-emerald-bg: #ECFDF5;
          --color-verified-emerald-border: #A7F3D0;
        }
        .tabular-nums-strict {
          font-variant-numeric: tabular-nums;
        }
      `}</style>
      {/* Top Header: Minimal Status Bar with Title, Compact Sync Badge, and Quick Export Buttons */}
      <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-white shadow-xs px-4 py-2.5 shrink-0">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center font-bold text-sm shadow-xs">
              <DollarSign className="w-4 h-4" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-extrabold tracking-tight text-base sm:text-lg text-[#0F172A] leading-tight">
                Shelftag
              </span>
              <span className="text-[10px] text-[#475569] font-medium hidden sm:inline">
                Price Audit
              </span>
            </div>
          </div>

          {/* Right Tools: Compact Sync Badge + Quick Export */}
          <div className="flex items-center gap-2">
            {/* Compact Sync Badge (Tucked away, clickable to view/edit DB config) */}
            <button
              type="button"
              onClick={() => setShowConfig(!showConfig)}
              title="Click to view storage & Supabase sync settings"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#FAF9F6] border border-[#E2E8F0] hover:border-[#1D4ED8] text-[#475569] hover:text-[#0F172A] transition"
            >
              {isSyncing ? (
                <>
                  <RefreshCw className="w-3 h-3 text-[#1D4ED8] animate-spin" />
                  <span className="text-[11px] text-[#1D4ED8]">Syncing...</span>
                </>
              ) : supabaseConfig.enabled && supabaseConfig.url?.trim() ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-[#059669]" />
                  <span className="text-[11px] text-[#059669]">Synced</span>
                </>
              ) : (
                <>
                  <span className="w-2 h-2 rounded-full bg-[#475569]" />
                  <span className="text-[11px]">Local</span>
                </>
              )}
            </button>

            {/* Quick CSV/JSON export */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleExportCSV}
                title="Quick Export CSV"
                className="px-2.5 py-1 bg-white hover:bg-[#FAF9F6] text-[#0F172A] border border-[#E2E8F0] rounded-lg text-xs font-semibold flex items-center gap-1 transition shadow-xs"
              >
                <Download className="w-3 h-3 text-[#475569]" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={handleExportJSON}
                title="Quick Export JSON"
                className="px-2.5 py-1 bg-white hover:bg-[#FAF9F6] text-[#0F172A] border border-[#E2E8F0] rounded-lg text-xs font-semibold flex items-center gap-1 transition shadow-xs hidden sm:flex"
              >
                <Download className="w-3 h-3 text-[#475569]" />
                <span>JSON</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Supabase / Local Storage Config Drawer (Tucked away unless badge is clicked) */}
      {showConfig && (
        <div className="border-b border-[#E2E8F0] bg-white p-4 shadow-sm transition-all text-[#0F172A]">
          <div className="max-w-3xl mx-auto space-y-3">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#0F172A] flex items-center gap-1.5">
                <Database className="w-4 h-4 text-[#1D4ED8]" /> Storage &amp;
                Supabase Connection
              </span>
              <button
                onClick={() => setShowConfig(false)}
                className="text-xs font-medium text-[#475569] hover:text-[#0F172A] underline"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-[#475569] leading-relaxed">
              Submissions persist locally by default. Connect your Supabase
              project to broadcast price observations directly to your cloud
              PostgreSQL database.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  Supabase Project URL
                </label>
                <input
                  type="text"
                  placeholder="https://xyzproject.supabase.co"
                  value={supabaseConfig.url}
                  onChange={(e) =>
                    setSupabaseConfig({
                      ...supabaseConfig,
                      url: e.target.value,
                    })
                  }
                  className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-[#0F172A] font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  Supabase Anon Key
                </label>
                <input
                  type="password"
                  placeholder="eyJhbGciOiJIUzI1NiIsIn..."
                  value={supabaseConfig.anonKey}
                  onChange={(e) =>
                    setSupabaseConfig({
                      ...supabaseConfig,
                      anonKey: e.target.value,
                    })
                  }
                  className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-[#0F172A] font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                />
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-2 text-xs text-[#0F172A] font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={supabaseConfig.enabled}
                  onChange={(e) =>
                    setSupabaseConfig({
                      ...supabaseConfig,
                      enabled: e.target.checked,
                    })
                  }
                  className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                Sync submissions to Supabase
              </label>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[#475569]">
                  {syncStatus ||
                    (supabaseConfig.enabled && supabaseConfig.url
                      ? 'Connected'
                      : 'Local storage active')}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Single-Page Linear Flow */}
      <main className="flex-1 max-w-3xl w-full mx-auto p-4 pb-24 overflow-y-auto space-y-8">
        {/* Section 1: Primary Card — Scan & Log Price */}
        <section id="scan-card">
          <ReceiptUploaderAndOCR
            onSubmit={addSubmission}
            onOpenShareModal={(cardInfo) => setSelectedShareItem(cardInfo)}
          />
        </section>

        {/* Section 2: Below on Same Page — Logged Prices (Filterable List) */}
        <section id="logged-prices">
          <PriceFeedView
            submissions={submissions}
            stats={stats}
            onDelete={deleteSubmission}
            onOpenShareModal={(cardInfo) => setSelectedShareItem(cardInfo)}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            filterMismatchOnly={filterMismatchOnly}
            setFilterMismatchOnly={setFilterMismatchOnly}
            selectedStore={selectedStore}
            setSelectedStore={setSelectedStore}
            onExportCSV={handleExportCSV}
            onExportJSON={handleExportJSON}
          />
        </section>
      </main>
      {/* Modal for Viral "Expose Card" Generator */}
      {selectedShareItem && (
        <ExposeCardModal
          data={selectedShareItem}
          onClose={() => setSelectedShareItem(null)}
        />
      )}
    </div>
  );
}

// ==========================================
// COMPONENT 1: RECEIPT UPLOADER + CANVAS PREPROCESSING + PRIVACY CROP + TESSERACT OCR
// ==========================================
function ReceiptUploaderAndOCR({ onSubmit, onOpenShareModal }) {
  const { put } = useAssets();
  const [file, setFile] = useState(null);
  const [imageSrc, setImageSrc] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrStatusText, setOcrStatusText] = useState('');

  // Image preprocessing controls
  const [privacyCutoff, setPrivacyCutoff] = useState(55); // percentage from top (0-100)
  const [contrastThreshold, setContrastThreshold] = useState(165); // 0-255 adaptive binarization (165 optimal from ReceiptScanner)
  const [showPreprocessed, setShowPreprocessed] = useState(true);

  // Extracted Receipt Form State - no mock default values
  const [storeName, setStoreName] = useState('');
  const [location, setLocation] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => {
    const d = new Date();
    return d.toISOString().replace('T', ' ').slice(0, 16);
  });
  const [discoveredItems, setDiscoveredItems] = useState([]); // All detected line items from OCR/receipt
  const [items, setItems] = useState([]); // User's confirmed audit entries
  const [ocrCompleted, setOcrCompleted] = useState(false);
  const [notes, setNotes] = useState('');
  const [processedDataUrl, setProcessedDataUrl] = useState(null);

  const canvasRef = useRef(null);
  const imageObjRef = useRef(null);

  // Load image when file selected
  const handleFileChange = (e) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    setFile(selected);
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        imageObjRef.current = img;
        setImageSrc(event.target.result);
        setPrivacyCutoff(55);
        renderProcessedImage(img, 165, 55);
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(selected);
  };

  // Canvas Preprocessing: Grayscale, Adaptive Contrast / Thresholding, Privacy Cropping
  const renderProcessedImage = useCallback(
    (img, thresholdVal, cutoffPercent) => {
      if (!img) return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      // Scale to max width 1200px
      const maxW = 1200;
      const scale = Math.min(1, maxW / img.width);
      const targetW = Math.round(img.width * scale);
      const targetFullH = Math.round(img.height * scale);

      // Apply cutoff percentage (crops off bottom sensitive payment card/cashier data)
      const targetH = Math.max(
        80,
        Math.round(targetFullH * (cutoffPercent / 100))
      );

      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Draw base resized image
      ctx.drawImage(img, 0, 0, targetW, targetFullH);

      // Get pixel data for thermal receipt adaptive enhancement
      const imgData = ctx.getImageData(0, 0, targetW, targetH);
      const data = imgData.data;

      // High contrast thermal receipt binarization:
      // Convert to grayscale, boost local contrast, threshold faint inks
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        // Luminance weights
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;

        // Thresholding to make faded thermal dots pop crisply for OCR
        const val = gray < thresholdVal ? 0 : 255;
        data[i] = val;
        data[i + 1] = val;
        data[i + 2] = val;
      }

      ctx.putImageData(imgData, 0, 0);
      const finalUrl = canvas.toDataURL('image/jpeg', 0.85);
      setProcessedDataUrl(finalUrl);
    },
    []
  );

  // Update canvas whenever sliders move
  useEffect(() => {
    if (imageObjRef.current) {
      renderProcessedImage(
        imageObjRef.current,
        contrastThreshold,
        privacyCutoff
      );
    }
  }, [contrastThreshold, privacyCutoff, renderProcessedImage]);

  // Run In-Browser Tesseract OCR (with createWorker + robust logger) + Smart Regex Extraction
  const runOCR = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsProcessing(true);
    setOcrProgress(0);
    setOcrStatusText('Initializing Tesseract OCR worker...');

    try {
      const dataUrl = canvas.toDataURL('image/png');
      const worker = await createWorker('eng', 1, {
        logger: (m) => {
          if (
            m.status === 'recognizing text' &&
            typeof m.progress === 'number'
          ) {
            const pct = Math.round(m.progress * 100);
            setOcrProgress(pct);
            setOcrStatusText(`Recognizing receipt text... ${pct}%`);
          } else if (m.status) {
            setOcrStatusText(m.status);
          }
        },
      });

      const { data } = await worker.recognize(dataUrl);
      await worker.terminate();

      const text = data?.text || '';
      parseReceiptText(text);
      setOcrStatusText(`Extracted text successfully! Review and edit below.`);
      setOcrProgress(100);
    } catch (err) {
      console.warn('OCR processing error:', err);
      // Fallback direct recognize if worker creation encounters environment issues
      try {
        setOcrStatusText('Retrying with standard recognition...');
        const res = await Tesseract.recognize(canvas, 'eng');
        parseReceiptText(res.data.text || '');
        setOcrStatusText('Receipt parsing complete!');
        setOcrProgress(100);
      } catch (fallbackErr) {
        console.warn('Fallback OCR error:', fallbackErr);
        setOcrStatusText(
          'OCR had trouble reading image. Manual editing enabled.'
        );
      }
    } finally {
      setIsProcessing(false);
    }
  };

  // Line item parser matching [ITEM DESCRIPTION] ... [PRICE] and extracting metadata
  const parseReceiptLines = (text) => {
    const priceRegex = /(-?\$?\d{1,4}[.,]\d{2})\s*$/;
    const upcRegex = /\b(\d{8,14})\b/;
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length >= 3)
      .map((line, index) => {
        const match = line.match(priceRegex);
        if (!match) {
          return {
            id: `line-${index}-${Date.now()}`,
            rawText: line,
            name: line,
            upc: '',
            price: 0,
            isMismatch: false,
            shelfPrice: 0,
          };
        }
        const numeric = parseFloat(match[1].replace(/[^0-9.-]/g, ''));
        let rawItemName =
          line.slice(0, match.index).replace(/\s+$/, '').trim() || line;

        // Extract embedded UPC if present
        const upcMatch = rawItemName.match(upcRegex);
        let upc = '';
        if (upcMatch) {
          upc = upcMatch[1];
          rawItemName = rawItemName.replace(upc, '').trim();
        }
        const itemName = rawItemName
          .replace(/^[*#\-_|\.\s]+/, '')
          .replace(/[*#\-_|\.\s]+$/, '')
          .trim();
        const priceNum = Number.isFinite(numeric) ? numeric : 0;
        return {
          id: `line-${index}-${Date.now()}`,
          rawText: line,
          name: itemName,
          upc,
          price: priceNum,
          isMismatch: false,
          shelfPrice: priceNum,
        };
      });
  };

  // Heuristic & Regex Parser for Receipts / ESL labels
  const parseReceiptText = (rawText) => {
    const lines = rawText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return;

    // 1. Detect store name from top lines
    const topLines = lines.slice(0, 5);
    const storeCandidates = [
      'WALMART',
      'TARGET',
      'KROGER',
      'WHOLE FOODS',
      'TRADER JOE',
      'SAFEWAY',
      'ALDI',
      'COSTCO',
      'HEB',
      'PUBLIX',
      'WEGMANS',
      'STOP & SHOP',
    ];
    let detectedStore = '';
    for (const line of topLines) {
      const upper = line.toUpperCase();
      for (const known of storeCandidates) {
        if (upper.includes(known)) {
          detectedStore = line;
          break;
        }
      }
      if (detectedStore) break;
    }
    if (detectedStore) {
      setStoreName(detectedStore);
    } else if (lines[0]) {
      setStoreName(
        lines[0].replace(/[^a-zA-Z0-9\s]/g, '').trim() || 'Grocery Store'
      );
    }

    // 2. Detect City / State from address pattern
    const cityStateRegex = /([A-Za-z\s]+)[,\s]+([A-Z]{2})\s*(\d{5})?/i;
    for (const line of lines.slice(0, 8)) {
      const match = line.match(cityStateRegex);
      if (match && match[1].length > 3) {
        setLocation(`${match[1].trim()}, ${match[2].toUpperCase()}`);
        break;
      }
    }

    // 3. Detect Date / Time
    const dateRegex = /(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})/;
    const timeRegex = /(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)/i;
    let foundDate = '';
    let foundTime = '';
    for (const line of lines) {
      if (!foundDate) {
        const dMatch = line.match(dateRegex);
        if (dMatch) foundDate = dMatch[1];
      }
      if (!foundTime) {
        const tMatch = line.match(timeRegex);
        if (tMatch) foundTime = tMatch[1];
      }
      if (foundDate && foundTime) break;
    }
    if (foundDate) {
      setPurchaseDate(`${foundDate} ${foundTime}`.trim());
    }

    // 4. Line items matching
    const parsedLines = parseReceiptLines(rawText);
    const validPriced = parsedLines.filter((l) => {
      const lower = l.rawText.toLowerCase();
      const isHeaderOrFooter =
        lower.includes('subtotal') ||
        lower.includes('tax') ||
        lower.includes('total') ||
        lower.includes('balance') ||
        lower.includes('change') ||
        lower.includes('visa') ||
        lower.includes('mastercard') ||
        lower.includes('debit') ||
        lower.includes('cashier') ||
        lower.includes('thank you');
      return (
        !isHeaderOrFooter && l.price > 0 && l.price < 500 && l.name.length >= 2
      );
    });

    setOcrCompleted(true);
    setDiscoveredItems(validPriced);
    // If OCR found valid items, don't pre-populate with mock placeholders
    if (validPriced.length > 0) {
      setItems(validPriced);
    }
  };

  // Add custom manual row
  const handleAddItem = () => {
    setItems((prev) => [
      ...prev,
      {
        id: 'item-' + Math.random().toString(36).substring(2, 9),
        name: '',
        upc: '',
        price: '',
        isMismatch: false,
        shelfPrice: '',
      },
    ]);
  };

  const handleSelectDiscoveredItem = (discovered) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.id === discovered.id);
      if (existing) {
        // Toggle flag if already in list
        return prev.map((i) =>
          i.id === discovered.id ? { ...i, isMismatch: !i.isMismatch } : i
        );
      }
      return [
        ...prev,
        {
          id: discovered.id,
          name: discovered.name || '',
          upc: discovered.upc || '',
          price: discovered.price,
          isMismatch: true,
          shelfPrice: discovered.price,
        },
      ];
    });
  };

  const handleRemoveItem = (id) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
  };

  const handleItemChange = (id, field, val) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          return { ...item, [field]: val };
        }
        return item;
      })
    );
  };

  // Final submission to crowdsourced database
  const handleFormSubmit = async (e) => {
    e.preventDefault();

    // Validate that required items and non-empty values are entered
    if (!items.length) {
      alert('Please add or select at least one item from the receipt.');
      return;
    }

    const cleanedItems = [];
    for (const item of items) {
      const name = (item.name || '').trim();
      const priceNum =
        typeof item.price === 'number' ? item.price : parseFloat(item.price);
      const shelfNum =
        item.shelfPrice !== undefined &&
        item.shelfPrice !== '' &&
        item.shelfPrice !== null
          ? typeof item.shelfPrice === 'number'
            ? item.shelfPrice
            : parseFloat(item.shelfPrice)
          : priceNum;

      if (!name) {
        alert('All line items must have an Item Name.');
        return;
      }
      if (!Number.isFinite(priceNum) || priceNum <= 0) {
        alert(`Please enter a valid register price for "${name}".`);
        return;
      }
      if (!Number.isFinite(shelfNum) || shelfNum < 0) {
        alert(`Please enter a valid shelf price for "${name}".`);
        return;
      }

      cleanedItems.push({
        ...item,
        name,
        price: priceNum,
        shelfPrice: shelfNum,
      });
    }

    let proofImageKey = null;
    if (processedDataUrl) {
      try {
        const res = await put(processedDataUrl, { name: 'receipt.jpg' });
        if (res.ok) {
          proofImageKey = res.value.key;
        } else {
          console.warn('Failed to store receipt in assets:', res.error);
        }
      } catch (err) {
        console.warn('useAssets put error:', err);
      }
    }

    const newSub = {
      id: 'sub-' + Date.now(),
      storeName: storeName.trim(),
      location: location.trim(),
      date: purchaseDate || new Date().toLocaleString(),
      category: 'Grocery',
      proofImage: proofImageKey,
      items: cleanedItems,
      notes: notes.trim(),
    };
    onSubmit(newSub);

    // Prompt the 1080x1350 viral Expose Card whenever a user logs a mismatch or price hike
    const mismatchItem = items.find(
      (i) => i.isMismatch || (i.shelfPrice && i.price > i.shelfPrice)
    );
    if (mismatchItem) {
      onOpenShareModal({
        storeName: newSub.storeName,
        location: newSub.location,
        date: newSub.date,
        itemName: mismatchItem.name,
        chargedPrice: mismatchItem.price,
        shelfPrice: mismatchItem.shelfPrice || mismatchItem.price,
        proofImage: proofImageKey,
      });
    }
  };

  // Calculate total price difference right on the form
  const summaryDiff = useMemo(() => {
    let overcharge = 0;
    let undercharge = 0;
    let mismatchCount = 0;
    items.forEach((item) => {
      const shelf =
        item.shelfPrice !== undefined && item.shelfPrice !== null
          ? item.shelfPrice
          : item.price;
      const diff = item.price - shelf;
      if (item.isMismatch || Math.abs(diff) > 0.001) {
        mismatchCount++;
        if (diff > 0) overcharge += diff;
        else if (diff < 0) undercharge += Math.abs(diff);
      }
    });
    return { overcharge, undercharge, mismatchCount };
  }, [items]);

  return (
    <div className="space-y-6">
      {/* Primary Card — Scan & Log Price */}
      <div className="bg-white rounded-2xl border border-[#E2E8F0] shadow-sm overflow-hidden">
        {/* Card Header */}
        <div className="px-5 py-4 border-b border-[#E2E8F0] bg-[#FAF9F6] flex items-center justify-between">
          <div>
            <h1 className="text-base sm:text-lg font-bold text-[#0F172A] flex items-center gap-2">
              <Camera className="w-5 h-5 text-[#1D4ED8]" />
              Scan &amp; Log Price
            </h1>
            <p className="text-xs text-[#475569] mt-0.5">
              Follow steps 1 to 3 to verify prices and generate proof cards
            </p>
          </div>
          <span className="text-[11px] font-semibold text-[#059669] flex items-center gap-1 bg-[#ECFDF5] border border-[#A7F3D0] px-2.5 py-1 rounded-full">
            <ShieldCheck className="w-3.5 h-3.5" /> Client-Side
          </span>
        </div>

        <div className="p-4 sm:p-5 space-y-6">
          {/* STEP 1: Snap or upload a shelf tag / receipt (with crop + OCR/manual entry) */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#1D4ED8] text-white text-xs font-bold shrink-0">
                1
              </span>
              <h2 className="text-sm font-bold text-[#0F172A]">
                Snap or Upload Shelf Tag / Receipt
              </h2>
            </div>

            {/* Upload Box */}
            {!imageSrc ? (
              <label className="border-2 border-dashed border-[#CBD5E1] hover:border-[#1D4ED8] bg-[#FAF9F6] rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition group">
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="w-11 h-11 rounded-xl bg-white border border-[#E2E8F0] group-hover:bg-[#1D4ED8] group-hover:text-white text-[#1D4ED8] flex items-center justify-center transition mb-2.5 shadow-xs">
                  <Camera className="w-5 h-5" />
                </div>
                <p className="font-bold text-sm text-[#0F172A]">
                  Upload receipt or snap photo
                </p>
                <p className="text-xs text-[#475569] mt-1 max-w-sm">
                  Thermal receipts, yellow shelf promo tags, or electronic shelf
                  labels (ESL).
                </p>
              </label>
            ) : (
              <div className="bg-[#FAF9F6] p-4 rounded-xl border border-[#E2E8F0] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-[#E2E8F0] pb-2">
                  <span className="font-bold text-[#0F172A] flex items-center gap-1.5">
                    <Sliders className="w-4 h-4 text-[#1D4ED8]" />
                    Crop &amp; OCR Preprocessing
                  </span>
                  <label className="flex items-center gap-1.5 font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer">
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <RefreshCw className="w-3 h-3" /> Change Photo
                  </label>
                </div>

                {/* Privacy & Threshold Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-white p-3 rounded-lg border border-[#E2E8F0]">
                  <div>
                    <div className="flex justify-between text-[#0F172A] mb-1 font-medium">
                      <span className="flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#059669]" />
                        Privacy Cutoff (Bottom):
                      </span>
                      <span className="font-mono font-bold text-[#1D4ED8]">
                        {privacyCutoff}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="20"
                      max="100"
                      value={privacyCutoff}
                      onChange={(e) => setPrivacyCutoff(Number(e.target.value))}
                      className="w-full accent-[#1D4ED8] h-2 bg-[#E2E8F0] rounded-lg cursor-pointer"
                    />
                    <p className="text-[10px] text-[#475569] mt-1">
                      Cut off card digits, loyalty barcodes, and cashier info.
                    </p>
                  </div>

                  <div>
                    <div className="flex justify-between text-[#0F172A] mb-1 font-medium">
                      <span className="flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                        Thermal Contrast:
                      </span>
                      <span className="font-mono font-bold text-[#1D4ED8]">
                        {contrastThreshold}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="60"
                      max="220"
                      value={contrastThreshold}
                      onChange={(e) =>
                        setContrastThreshold(Number(e.target.value))
                      }
                      className="w-full accent-[#1D4ED8] h-2 bg-[#E2E8F0] rounded-lg cursor-pointer"
                    />
                    <p className="text-[10px] text-[#475569] mt-1">
                      Sharpens faint thermal text for in-browser OCR.
                    </p>
                  </div>
                </div>

                {/* Preprocessed Canvas Preview */}
                <div className="relative max-h-56 overflow-y-auto border border-[#CBD5E1] rounded-lg bg-black/5 flex justify-center p-2">
                  <canvas
                    ref={canvasRef}
                    className="max-w-full h-auto object-contain rounded shadow-xs"
                  />
                </div>

                {/* Run OCR Button */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={runOCR}
                    disabled={isProcessing}
                    className="w-full min-h-11 bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-95 text-white font-semibold rounded-xl px-5 flex items-center justify-center gap-2 text-xs sm:text-sm transition disabled:opacity-50 shadow-xs"
                  >
                    {isProcessing ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-white" />
                        <span>{ocrStatusText || 'Running OCR...'}</span>
                      </>
                    ) : (
                      <>
                        <Eye className="w-4 h-4" />
                        <span>Run OCR &amp; Auto-Fill Items</span>
                      </>
                    )}
                  </button>

                  {isProcessing && (
                    <div className="space-y-1 pt-2">
                      <div className="w-full bg-[#E2E8F0] h-1.5 rounded-full overflow-hidden">
                        <div
                          className="bg-[#1D4ED8] h-full transition-all duration-200"
                          style={{ width: `${ocrProgress}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[10px] font-mono text-[#475569]">
                        <span>{ocrStatusText}</span>
                        <span>{ocrProgress}%</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* STEP 2: Enter or confirm Store, Item, Shelf Price, and Register Price */}
          <form
            onSubmit={handleFormSubmit}
            className="space-y-4 pt-2 border-t border-[#E2E8F0]"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#1D4ED8] text-white text-xs font-bold shrink-0">
                  2
                </span>
                <h2 className="text-sm font-bold text-[#0F172A]">
                  Confirm Store, Item, Shelf Price &amp; Register Price
                </h2>
              </div>
              <button
                type="button"
                onClick={handleAddItem}
                className="text-xs font-semibold bg-[#FAF9F6] hover:bg-[#E2E8F0] text-[#0F172A] px-3 py-1.5 rounded-lg border border-[#E2E8F0] flex items-center gap-1 active:scale-95 transition shadow-xs"
              >
                <Plus className="w-3.5 h-3.5 text-[#1D4ED8]" /> Add Row
              </button>
            </div>

            {/* Store & Location Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#475569] mb-1 flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-[#1D4ED8]" /> Store
                  Chain *
                </label>
                <input
                  type="text"
                  required
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs font-medium text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#475569] mb-1 flex items-center gap-1">
                  City / State *
                </label>
                <input
                  type="text"
                  required
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs font-medium text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#475569] mb-1 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-[#1D4ED8]" /> Date &amp;
                  Time
                </label>
                <input
                  type="text"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs text-[#0F172A] font-mono focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                />
              </div>
            </div>

            {/* Selectable Items Discovered on Receipt */}
            {discoveredItems.length > 0 && (
              <div className="bg-[#FAF9F6] border border-[#E2E8F0] p-3 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#0F172A] flex items-center gap-1.5">
                    <Eye className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    Items Found on Receipt ({discoveredItems.length})
                  </span>
                  <span className="text-[10px] text-[#475569]">
                    Tap an item to select &amp; flag dishonest pricing
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pt-1">
                  {discoveredItems.map((disc) => {
                    const isSelected = items.some(
                      (i) => i.id === disc.id && i.isMismatch
                    );
                    return (
                      <button
                        key={disc.id}
                        type="button"
                        onClick={() => handleSelectDiscoveredItem(disc)}
                        className={`text-xs px-2.5 py-1 rounded-lg border font-medium flex items-center gap-1.5 transition ${
                          isSelected
                            ? 'bg-[#FEF2F2] border-[#DC2626] text-[#DC2626] font-bold'
                            : 'bg-white border-[#CBD5E1] text-[#0F172A] hover:border-[#1D4ED8]'
                        }`}
                      >
                        <span className="truncate max-w-[140px] sm:max-w-[200px]">
                          {disc.name || 'Unnamed Item'}
                        </span>
                        <span className="font-mono text-[11px] font-bold">
                          $
                          {typeof disc.price === 'number'
                            ? disc.price.toFixed(2)
                            : disc.price}
                        </span>
                        {isSelected && (
                          <span className="text-[9px] bg-[#DC2626] text-white px-1 rounded uppercase">
                            Flagged
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Line Items List with Forced Verification */}
            <div className="space-y-2.5">
              {items.length === 0 ? (
                <div className="bg-[#FAF9F6] border border-dashed border-[#CBD5E1] rounded-xl p-5 text-center space-y-2">
                  <p className="text-xs font-bold text-[#0F172A]">
                    No items in price audit list
                  </p>
                  <p className="text-[11px] text-[#475569] max-w-sm mx-auto">
                    {discoveredItems.length > 0
                      ? 'Select an item found on your receipt above, or click "+ Add Row" to enter an item manually.'
                      : 'Upload a receipt or snap a shelf tag to run OCR, or click "+ Add Row" to manually record prices.'}
                  </p>
                  <button
                    type="button"
                    onClick={handleAddItem}
                    className="mt-1 inline-flex items-center gap-1 px-3 py-1.5 bg-[#1D4ED8] text-white text-xs font-bold rounded-lg hover:bg-[#1E40AF]"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Manual Item
                  </button>
                </div>
              ) : (
                items.map((item) => {
                  const numPrice =
                    typeof item.price === 'number'
                      ? item.price
                      : parseFloat(item.price) || 0;
                  const numShelf =
                    item.shelfPrice !== undefined &&
                    item.shelfPrice !== '' &&
                    item.shelfPrice !== null
                      ? typeof item.shelfPrice === 'number'
                        ? item.shelfPrice
                        : parseFloat(item.shelfPrice) || 0
                      : numPrice;
                  const diff = numPrice - numShelf;
                  const hasDiff = item.isMismatch || Math.abs(diff) > 0.001;

                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border transition ${
                        hasDiff
                          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#0F172A]'
                          : 'bg-[#FAF9F6] border-[#E2E8F0]'
                      }`}
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                        {/* Item Description */}
                        <div className="sm:col-span-4">
                          <label className="block text-[10px] font-semibold text-[#475569] mb-0.5">
                            ITEM NAME *
                          </label>
                          <input
                            type="text"
                            required
                            value={item.name}
                            onChange={(e) =>
                              handleItemChange(item.id, 'name', e.target.value)
                            }
                            className="w-full bg-white border border-[#CBD5E1] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                          />
                        </div>

                        {/* Shelf Price */}
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] font-semibold text-[#475569] mb-0.5">
                            SHELF TAG *
                          </label>
                          <div className="relative">
                            <span className="absolute left-2.5 top-1.5 text-[#475569] text-xs font-mono">
                              $
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              required
                              value={item.shelfPrice ?? ''}
                              onChange={(e) => {
                                const val =
                                  e.target.value === ''
                                    ? ''
                                    : parseFloat(e.target.value);
                                handleItemChange(item.id, 'shelfPrice', val);
                                if (
                                  val !== '' &&
                                  !isNaN(val) &&
                                  val !== numPrice
                                ) {
                                  handleItemChange(item.id, 'isMismatch', true);
                                }
                              }}
                              className="w-full bg-white border border-[#CBD5E1] rounded-lg pl-6 pr-2 py-1.5 text-xs font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                            />
                          </div>
                        </div>

                        {/* Register Charged Price */}
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] font-semibold text-[#475569] mb-0.5">
                            REGISTER CHARGE *
                          </label>
                          <div className="relative">
                            <span className="absolute left-2.5 top-1.5 text-[#475569] text-xs font-mono">
                              $
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              required
                              value={item.price ?? ''}
                              onChange={(e) => {
                                const val =
                                  e.target.value === ''
                                    ? ''
                                    : parseFloat(e.target.value);
                                handleItemChange(item.id, 'price', val);
                              }}
                              className="w-full bg-white border border-[#CBD5E1] rounded-lg pl-6 pr-2 py-1.5 text-xs font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
                            />
                          </div>
                        </div>

                        {/* Auto-Calculated Difference Right On Form */}
                        <div className="sm:col-span-3 flex items-center justify-between sm:justify-start gap-2">
                          <div>
                            <span className="block text-[10px] font-semibold text-[#475569] mb-0.5">
                              DIFFERENCE
                            </span>
                            <div className="font-mono text-xs font-bold tabular-nums">
                              {diff > 0.001 ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#DC2626] text-white text-[11px]">
                                  +${diff.toFixed(2)} OVERCHARGE
                                </span>
                              ) : diff < -0.001 ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#059669] text-white text-[11px]">
                                  -${Math.abs(diff).toFixed(2)} SAVING
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#E2E8F0] text-[#475569] text-[11px]">
                                  $0.00 MATCH
                                </span>
                              )}
                            </div>
                          </div>

                          <label className="flex items-center gap-1 text-[11px] text-[#475569] cursor-pointer mt-3">
                            <input
                              type="checkbox"
                              checked={Boolean(item.isMismatch)}
                              onChange={(e) =>
                                handleItemChange(
                                  item.id,
                                  'isMismatch',
                                  e.target.checked
                                )
                              }
                              className="rounded border-[#CBD5E1] text-[#DC2626] focus:ring-[#DC2626]"
                            />
                            <span>Flag</span>
                          </label>
                        </div>

                        {/* Delete Row */}
                        <div className="sm:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.id)}
                            className="p-1.5 text-[#94A3B8] hover:text-[#DC2626] transition mt-2 sm:mt-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Optional Notes */}
            <div>
              <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                Shopper Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Shelf tag in aisle 4 marked $2.79, POS rung $3.49"
                className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
              />
            </div>

            {/* STEP 3: Save & Make Expose Card */}
            <div className="pt-3 border-t border-[#E2E8F0] flex flex-col sm:flex-row items-center justify-between gap-3 bg-[#FAF9F6] p-4 rounded-xl">
              <div>
                <div className="flex items-center gap-2">
                  <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#1D4ED8] text-white text-xs font-bold shrink-0">
                    3
                  </span>
                  <span className="font-bold text-sm text-[#0F172A]">
                    Save &amp; Make Expose Card
                  </span>
                </div>
                <p className="text-xs text-[#475569] mt-0.5 ml-8">
                  Updates the list below instantly and opens the 1080×1350 viral
                  proof card.
                </p>
              </div>

              <button
                type="submit"
                className="w-full sm:w-auto min-h-11 bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-95 text-white font-bold rounded-xl px-6 text-sm transition flex items-center justify-center gap-2 shadow-sm shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                <span>Save &amp; Make Expose Card</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// COMPONENT 2: PUBLIC PRICE FEED & SURGE TRACKER + CHARTS + CSV/JSON EXPORT
// ==========================================
function PriceFeedView({
  submissions,
  stats,
  onDelete,
  onOpenShareModal,
  searchQuery,
  setSearchQuery,
  filterMismatchOnly,
  setFilterMismatchOnly,
  selectedStore,
  setSelectedStore,
  onExportCSV,
  onExportJSON,
}) {
  // Stores for filter
  const stores = useMemo(() => {
    const list = Array.from(new Set(submissions.map((s) => s.storeName)));
    return ['ALL', ...list];
  }, [submissions]);

  // Filtered submissions
  const filtered = useMemo(() => {
    return submissions.filter((sub) => {
      if (selectedStore !== 'ALL' && sub.storeName !== selectedStore)
        return false;
      if (filterMismatchOnly && !sub.items.some((i) => i.isMismatch))
        return false;
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      const matchStore =
        sub.storeName.toLowerCase().includes(q) ||
        sub.location.toLowerCase().includes(q);
      const matchItem = sub.items.some(
        (i) => i.name.toLowerCase().includes(q) || (i.upc && i.upc.includes(q))
      );
      return matchStore || matchItem;
    });
  }, [submissions, selectedStore, filterMismatchOnly, searchQuery]);

  return (
    <div className="space-y-5">
      {/* Section Header: Logged Prices */}
      <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-[#0F172A] flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-[#1D4ED8]" />
            Logged Prices
          </h2>
          <p className="text-xs text-[#475569] mt-0.5">
            Filterable ledger of verified shelf tags and reported price surges
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs">
          <span className="px-2.5 py-1 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] font-bold">
            {stats.totalReceipts} submissions
          </span>
          {stats.mismatchCount > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-bold">
              {stats.mismatchCount} mismatches
            </span>
          )}
        </div>
      </div>

      {/* Metrics Banner */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-[#E2E8F0] p-3.5 shadow-xs">
          <span className="text-[11px] font-medium text-[#475569] block mb-1">
            Total Receipts
          </span>
          <span className="text-xl sm:text-2xl font-bold text-[#0F172A] font-mono">
            {stats.totalReceipts}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-[#E2E8F0] p-3.5 shadow-xs">
          <span className="text-[11px] font-medium text-[#475569] block mb-1">
            Scanned Items
          </span>
          <span className="text-xl sm:text-2xl font-bold text-[#0F172A] font-mono">
            {stats.totalItems}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-[#E2E8F0] p-3.5 shadow-xs">
          <span className="text-[11px] font-semibold text-[#DC2626] block mb-1">
            Mismatches Flagged
          </span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-xl sm:text-2xl font-bold text-[#DC2626] font-mono">
              {stats.mismatchCount}
            </span>
            <span className="text-xs font-mono text-[#475569] font-medium">
              ({stats.mismatchRate}%)
            </span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-[#E2E8F0] p-3.5 shadow-xs">
          <span className="text-[11px] font-medium text-[#0F172A] block mb-1">
            Total Overcharge
          </span>
          <span className="text-xl sm:text-2xl font-bold text-[#DC2626] font-mono">
            +${stats.totalOvercharge}
          </span>
        </div>
      </div>

      {/* Surge Tracker Mini Price Comparison Chart */}
      <SurgeTrendsSummary submissions={submissions} />
      {/* Controls: Search, Filter, Export */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-[#E2E8F0] shadow-xs">
        <div className="flex-1 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search store, item, UPC..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg pl-9 pr-3 py-2 text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
            />
          </div>

          <select
            value={selectedStore}
            onChange={(e) => setSelectedStore(e.target.value)}
            className="bg-[#FAF9F6] border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs font-semibold text-[#0F172A] focus:outline-none"
          >
            {stores.map((s) => (
              <option key={s} value={s}>
                {s === 'ALL' ? 'All Stores' : s}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilterMismatchOnly(!filterMismatchOnly)}
            className={`min-h-9 px-3.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
              filterMismatchOnly
                ? 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]'
                : 'bg-[#FAF9F6] text-[#475569] border border-[#E2E8F0] hover:text-[#0F172A]'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626]" />
            <span>Mismatches Only</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              onClick={onExportCSV}
              title="Download CSV"
              className="px-3 py-2 bg-white hover:bg-[#FAF9F6] text-[#0F172A] border border-[#E2E8F0] rounded-lg text-xs font-semibold flex items-center gap-1.5 transition shadow-xs"
            >
              <Download className="w-3.5 h-3.5 text-[#475569]" />
              <span className="hidden sm:inline">CSV</span>
            </button>
            <button
              onClick={onExportJSON}
              title="Download JSON"
              className="px-3 py-2 bg-white hover:bg-[#FAF9F6] text-[#0F172A] border border-[#E2E8F0] rounded-lg text-xs font-semibold flex items-center gap-1.5 transition shadow-xs"
            >
              <Download className="w-3.5 h-3.5 text-[#475569]" />
              <span className="hidden sm:inline">JSON</span>
            </button>
          </div>
        </div>
      </div>

      {/* Feed List */}
      <div className="space-y-4">
        {filtered.length === 0 ? (
          <div className="text-center py-12 bg-white rounded-2xl border border-dashed border-[#CBD5E1] p-6">
            <AlertTriangle className="w-8 h-8 text-[#94A3B8] mx-auto mb-2" />
            <p className="font-semibold text-sm text-[#0F172A]">
              No submissions match current filters
            </p>
            <p className="text-xs text-[#475569] mt-1">
              Try adjusting your query or upload a new grocery receipt.
            </p>
          </div>
        ) : (
          filtered.map((sub) => (
            <ReceiptFeedCard
              key={sub.id}
              sub={sub}
              onDelete={() => onDelete(sub.id)}
              onOpenShareModal={onOpenShareModal}
            />
          ))
        )}
      </div>
    </div>
  );
}

// Mini Bar / Price Spread visualizer
function SurgeTrendsSummary({ submissions }) {
  const mismatchedItems = useMemo(() => {
    const list = [];
    submissions.forEach((s) => {
      s.items.forEach((item) => {
        if (item.isMismatch && item.shelfPrice) {
          list.push({
            store: s.storeName,
            item: item.name,
            charged: item.price,
            shelf: item.shelfPrice,
            diff: item.price - item.shelfPrice,
            pct: Math.round(
              ((item.price - item.shelfPrice) / item.shelfPrice) * 100
            ),
          });
        }
      });
    });
    return list.slice(0, 4);
  }, [submissions]);

  if (!mismatchedItems.length) return null;

  return (
    <div className="bg-white rounded-xl border border-[#E2E8F0] p-4 space-y-3 shadow-xs">
      <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
        <span className="text-xs font-bold text-[#0F172A] flex items-center gap-1.5">
          <ArrowUpRight className="w-4 h-4 text-[#DC2626]" /> Recent Price Surge
          Alerts
        </span>
        <span className="text-[11px] text-[#475569]">
          Shelf Price vs. Register Charge
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {mismatchedItems.map((m, idx) => (
          <div
            key={idx}
            className="bg-[#FAF9F6] p-3 rounded-lg border border-[#E2E8F0] text-xs flex flex-col justify-between"
          >
            <div className="flex items-start justify-between gap-1 mb-2">
              <div>
                <p className="font-bold text-[#0F172A] line-clamp-1">
                  {m.item}
                </p>
                <p className="text-[11px] text-[#475569]">{m.store}</p>
              </div>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#DC2626] text-white font-bold shrink-0">
                +{m.pct}%
              </span>
            </div>

            {/* Simple Visual Price Bar */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs font-mono">
                <span className="text-[#059669] font-semibold">
                  Tag: ${m.shelf.toFixed(2)}
                </span>
                <span className="text-[#DC2626] font-bold">
                  Charged: ${m.charged.toFixed(2)}
                </span>
              </div>
              <div className="h-2 w-full bg-[#E2E8F0] rounded-full overflow-hidden flex">
                <div className="bg-[#059669] h-full" style={{ width: '50%' }} />
                <div className="bg-[#DC2626] h-full" style={{ width: '50%' }} />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Single submission card in the public feed
function ReceiptFeedCard({ sub, onDelete, onOpenShareModal }) {
  const hasMismatch = sub.items.some((i) => i.isMismatch);

  return (
    <div
      className={`bg-white rounded-2xl border p-4 sm:p-5 transition shadow-xs ${
        hasMismatch
          ? 'border-[#FECACA] ring-2 ring-[#DC2626]/10'
          : 'border-[#E2E8F0]'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E2E8F0] pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base sm:text-lg font-bold text-[#0F172A]">
              {sub.storeName}
            </h3>
            {hasMismatch && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#DC2626] text-white">
                <AlertTriangle className="w-3 h-3" /> MISMATCH DETECTED
              </span>
            )}
          </div>
          <p className="text-xs text-[#475569] mt-0.5">
            {sub.location} •{' '}
            <span className="font-mono tabular-nums">{sub.date}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onDelete}
            title="Delete submission"
            className="p-1.5 text-[#94A3B8] hover:text-[#DC2626] transition"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Items list */}
      <div className="py-3 space-y-2">
        {sub.items.map((item) => (
          <div
            key={item.id}
            className={`flex flex-wrap items-center justify-between text-xs p-3 rounded-xl border ${
              item.isMismatch
                ? 'bg-[#FEF2F2] border-[#FECACA] text-[#0F172A]'
                : 'bg-[#FAF9F6] border-[#E2E8F0] text-[#0F172A]'
            }`}
          >
            <div className="flex-1 min-w-[180px]">
              <span className="font-semibold text-[#0F172A]">{item.name}</span>
              {item.upc && (
                <span className="ml-2 font-mono text-[10px] text-[#475569]">
                  [{item.upc}]
                </span>
              )}
            </div>

            <div className="flex items-center gap-3 font-mono">
              {item.isMismatch ? (
                <>
                  <div className="text-right">
                    <span className="text-[11px] text-[#475569] block font-sans">
                      Shelf: ${item.shelfPrice?.toFixed(2)}
                    </span>
                    <span className="text-xs font-bold text-[#DC2626] tabular-nums">
                      Charged: ${item.price.toFixed(2)}
                    </span>
                  </div>
                  <button
                    onClick={() =>
                      onOpenShareModal({
                        storeName: sub.storeName,
                        location: sub.location,
                        date: sub.date,
                        itemName: item.name,
                        chargedPrice: item.price,
                        shelfPrice: item.shelfPrice,
                        proofImage: sub.proofImage
                          ? sub.proofImage.startsWith('data:')
                            ? sub.proofImage
                            : asset(sub.proofImage)
                          : null,
                      })
                    }
                    className="px-3 py-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg text-xs font-semibold flex items-center gap-1 active:scale-95 transition shadow-xs font-sans"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-white" />
                    <span>Expose Card</span>
                  </button>
                </>
              ) : (
                <span className="font-bold text-[#0F172A] tabular-nums">
                  ${item.price.toFixed(2)}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Auditor notes */}
      {sub.notes && (
        <div className="mt-1 pt-2 border-t border-[#E2E8F0] text-xs text-[#475569] italic">
          "{sub.notes}"
        </div>
      )}

      {/* Proof image if attached */}
      {sub.proofImage && (
        <div className="mt-2 pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#475569]">
          <span className="flex items-center gap-1.5 font-medium">
            <Camera className="w-3.5 h-3.5 text-[#1D4ED8]" />
            Receipt Photo Attached
          </span>
          <a
            href={
              sub.proofImage.startsWith('data:')
                ? sub.proofImage
                : asset(sub.proofImage)
            }
            target="_blank"
            rel="noreferrer"
            className="text-[11px] font-semibold text-[#1D4ED8] hover:underline"
          >
            View Photo
          </a>
        </div>
      )}
    </div>
  );
}

// ==========================================
// COMPONENT 3: VIRAL SHAREABLE "EXPOSE CARD" GENERATOR (1080x1350 Canvas)
// ==========================================
function ExposeCardModal({ data, onClose }) {
  const [pngUrl, setPngUrl] = useState(null);
  const [isRendering, setIsRendering] = useState(false);

  // Normalize data into ExposeCardData format
  const cardData = useMemo(() => {
    const chargedCents = Math.round((data.chargedPrice || 0) * 100);
    const shelfCents =
      data.shelfPrice !== null && data.shelfPrice !== undefined
        ? Math.round(Number(data.shelfPrice) * 100)
        : null;
    const isMismatch =
      data.isMismatch ?? (shelfCents !== null && chargedCents > shelfCents);

    return {
      storeName: data.storeName || 'Grocery Store',
      location: data.location || 'Local Area',
      observedAt: data.date || new Date().toLocaleString(),
      itemName: data.itemName || 'Audited Item',
      shelfPriceCents: shelfCents,
      chargedPriceCents: chargedCents,
      isMismatch,
      siteUrl: 'shelftag-audit.local',
    };
  }, [data]);

  useEffect(() => {
    let active = true;
    setIsRendering(true);
    renderExposeCardPng(cardData)
      .then((url) => {
        if (active) {
          setPngUrl(url);
          setIsRendering(false);
        }
      })
      .catch((err) => {
        console.warn('Expose card render error:', err);
        if (active) setIsRendering(false);
      });
    return () => {
      active = false;
    };
  }, [cardData]);

  const handleDownload = () => {
    if (!pngUrl) return;
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `price-audit-expose-card-${cardData.storeName.replace(/\s+/g, '-').toLowerCase()}-${Date.now()}.png`;
    a.click();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="rounded-xl border border-[var(--color-receipt-border)] bg-[var(--color-receipt-card)] p-5 text-[var(--color-ink-primary)] shadow-2xl max-w-md w-full space-y-4">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--color-receipt-border)] pb-3">
          <div>
            <span className="inline-block rounded bg-[var(--color-alert-crimson-bg)] px-2.5 py-0.5 text-xs font-bold tracking-wide text-[var(--color-alert-crimson)]">
              {cardData.isMismatch ? 'MISMATCH PROOF' : 'PRICE ENTRY'}
            </span>
            <h3 className="mt-1 text-lg font-bold tabular-nums-strict">
              {cardData.itemName} — {formatUsd(cardData.chargedPriceCents)}
            </h3>
            <p className="text-sm text-[var(--color-ink-muted)]">
              {cardData.storeName} · {cardData.location} · {cardData.observedAt}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-xs font-semibold text-[var(--color-ink-muted)] hover:text-[var(--color-ink-primary)] p-1"
          >
            ✕
          </button>
        </div>

        {/* 1080x1350 Rendered PNG Preview */}
        <div className="flex flex-col items-center justify-center min-h-64 bg-[var(--color-receipt-paper)] rounded-lg border border-[var(--color-receipt-border)] p-2">
          {isRendering ? (
            <div className="flex flex-col items-center gap-2 py-12 text-sm text-[var(--color-ink-muted)]">
              <RefreshCw className="w-5 h-5 animate-spin text-[var(--color-trust-blue)]" />
              <span>Rendering 1080×1350 Expose Card...</span>
            </div>
          ) : pngUrl ? (
            <img
              src={pngUrl}
              alt="Generated 1080x1350 price audit expose card"
              className="max-h-96 w-auto rounded-lg border border-[var(--color-receipt-border)] shadow-sm object-contain"
            />
          ) : (
            <p className="text-xs text-[var(--color-alert-crimson)]">
              Failed to generate preview
            </p>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            onClick={handleDownload}
            disabled={!pngUrl}
            className="flex-1 min-h-11 rounded-lg bg-[var(--color-verified-emerald)] hover:bg-emerald-700 active:scale-95 text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-sm transition disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>Download 1080x1350 PNG</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 px-4 rounded-lg bg-[var(--color-receipt-paper)] hover:bg-[#E2E8F0] text-[var(--color-ink-primary)] border border-[var(--color-receipt-border)] text-sm font-semibold transition"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}