'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { SupabaseService } from '@/lib/services/supabase-service';
import { buildTaxExport } from '@/lib/invoice/tax-export';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Invoice } from '@/lib/types/models';

interface TaxExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TaxExportDialog({ open, onOpenChange }: TaxExportDialogProps) {
  const t = useTranslations('invoices.taxExport');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {/* Mounted per opening, so every export starts from freshly loaded invoices */}
        {open && <TaxExportForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function TaxExportForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations('invoices.taxExport');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  // A tax return is almost always about the previous year
  const [year, setYear] = useState(() => new Date().getFullYear() - 1);

  useEffect(() => {
    let cancelled = false;
    SupabaseService.fetchInvoicesForTaxExport()
      .then(data => { if (!cancelled) setInvoices(data); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []);

  if (failed) return <p role="alert" className="text-sm text-destructive">{t('loadFailed')}</p>;
  if (!invoices) return <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>;

  const thisYear = new Date().getFullYear();
  const years = [...new Set([thisYear, thisYear - 1, ...invoices.map(i => Number((i.paid_date ?? '').slice(0, 4))).filter(Boolean)])].sort((a, b) => b - a);
  const file = buildTaxExport(invoices, year);
  const sum = file.zahlungen.reduce((s, z) => s + z.betrag, 0);

  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `crewbooklet-zahlungen-${year}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    onDone();
  };

  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="tax-export-year" className="text-xs text-muted-foreground mb-1 block">{t('year')}</Label>
        <Select value={String(year)} onValueChange={v => setYear(Number(v))}>
          <SelectTrigger id="tax-export-year" className="h-8 w-32 text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            {years.map(y => <SelectItem key={y} value={String(y)} className="text-sm">{y}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <p className="text-sm tabular-nums">
        {t('summary', { count: file.zahlungen.length, sum: format.number(sum, { style: 'currency', currency: 'EUR' }) })}
      </p>

      {file.offen.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <p className="font-semibold">{t('notIncluded')}</p>
          <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
            {file.offen.map(o => <li key={o.nummer}>{o.nummer}: {t(`issues.${o.grund}`)}</li>)}
          </ul>
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t('privacy')}</p>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>{tCommon('cancel')}</Button>
        <Button type="button" size="sm" onClick={download} disabled={file.zahlungen.length + file.offen.length + file.einsaetze.length === 0}>{t('download')}</Button>
      </div>
    </div>
  );
}
