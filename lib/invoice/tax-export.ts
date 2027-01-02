import { InvoiceDocumentType, InvoiceStatus, type Invoice } from '@/lib/types/models';
import { calculateInvoiceTotals } from '@/lib/invoice/totals';

/**
 * Payments of one year for the owner's local tax app (income counts on the day it is
 * received, § 11 EStG). The keys are the file format that app reads: bump `v` when
 * changing them. Contains only what a tax return needs, no addresses or bank details.
 */
export interface TaxExportFile {
  format: 'crewbooklet-zahlungen';
  v: 1;
  jahr: number;
  zahlungen: TaxExportPayment[];
  /** Invoices that could belong to this year but were left out, for the user to check. */
  offen: { nummer: string; grund: TaxExportIssue }[];
  /** Service periods touching this year, unpaid invoices included. Optional for the reader, so `v` stays 1. */
  einsaetze: TaxExportServicePeriod[];
}

export interface TaxExportPayment {
  id: string;
  nummer: string;
  kunde: string;
  datum: string;
  betrag: number;
  /** Free text as entered on the invoice */
  land: string;
  ustIdKunde: string;
  mitUmsatzsteuer: boolean;
}

export interface TaxExportServicePeriod {
  nummer: string;
  kunde: string;
  von: string;
  bis: string;
}

export type TaxExportIssue = 'missingDate' | 'cancelledAfterPayment' | 'noAmount';

const NO_WORK = [InvoiceStatus.Draft, InvoiceStatus.RevisionDraft, InvoiceStatus.Cancelled, InvoiceStatus.Corrected];

const yearOf = (date: string | null | undefined) => Number((date ?? '').slice(0, 4));

function servicePeriods(invoices: Invoice[], year: number): TaxExportServicePeriod[] {
  return invoices.flatMap(inv => {
    // Periods are day strings. An invoice with one date only means that day
    const von = (inv.service_period_start ?? inv.service_period_end ?? '').slice(0, 10);
    const bis = (inv.service_period_end ?? inv.service_period_start ?? '').slice(0, 10);
    if (inv.document_type === InvoiceDocumentType.StornoInvoice || NO_WORK.includes(inv.status)) return [];
    if (!von || von > bis || yearOf(von) > year || yearOf(bis) < year) return [];
    return [{ nummer: inv.invoice_number, kunde: inv.recipient_name ?? '', von, bis }];
  }).sort((a, b) => a.von.localeCompare(b.von));
}

/** Needs invoices with `items` and `aconto_applications` loaded: `invoice.total` ignores deducted acontos. */
export function buildTaxExport(invoices: Invoice[], year: number): TaxExportFile {
  const file: TaxExportFile = { format: 'crewbooklet-zahlungen', v: 1, jahr: year, zahlungen: [], offen: [], einsaetze: servicePeriods(invoices, year) };

  for (const inv of [...invoices].sort((a, b) => (a.paid_date ?? '').localeCompare(b.paid_date ?? ''))) {
    if (inv.document_type === InvoiceDocumentType.StornoInvoice) continue;
    const skip = (grund: TaxExportIssue) => file.offen.push({ nummer: inv.invoice_number, grund });

    if (inv.status === InvoiceStatus.Cancelled || inv.status === InvoiceStatus.Corrected) {
      // Money arrived, then the invoice was reversed. Whether it was refunded or belongs
      // to the corrected invoice is not recorded, so counting it here could double it.
      if (yearOf(inv.paid_date) === year) skip('cancelledAfterPayment');
      continue;
    }
    if (inv.status !== InvoiceStatus.Paid) continue;
    if (!inv.paid_date) {
      // It cannot have been issued after the year it was paid in, apart from rare prepayments.
      if (!inv.date || yearOf(inv.date) <= year) skip('missingDate');
      continue;
    }
    if (yearOf(inv.paid_date) !== year) continue;

    const { total } = calculateInvoiceTotals(inv.items, inv.aconto_applications, inv.document_type);
    const betrag = Math.round(total * 100) / 100;
    if (!(betrag > 0)) {
      skip('noAmount');
      continue;
    }
    file.zahlungen.push({
      id: inv.id,
      nummer: inv.invoice_number,
      kunde: inv.recipient_name ?? '',
      datum: inv.paid_date,
      betrag,
      land: inv.recipient_country ?? '',
      ustIdKunde: inv.uid_recipient ?? '',
      mitUmsatzsteuer: (inv.items ?? []).some(it => it.tax_rate > 0),
    });
  }
  return file;
}
