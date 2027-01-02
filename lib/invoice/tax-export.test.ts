// All invoices here are invented.
import { describe, it, expect } from 'vitest';
import { buildTaxExport } from './tax-export';
import { InvoiceDocumentType, InvoiceStatus, type Invoice } from '@/lib/types/models';

let n = 0;
const inv = (x: Partial<Invoice> = {}, total = 1000): Invoice => ({
  id: `i${++n}`, created_at: '', updated_at: '', invoice_number: `INV-${n}`, status: InvoiceStatus.Paid,
  date: '2026-03-01', paid_date: '2026-03-20', recipient_name: 'Muster Film GmbH', recipient_country: 'Österreich', uid_recipient: 'ATU12345678',
  items: [{ id: 'x', invoice_id: 'i', sort_order: 0, description: '', quantity: 1, unit_price: total, tax_rate: 0, total }],
  aconto_applications: [], total, ...x,
});

describe('buildTaxExport', () => {
  it('uses the payment date, not the invoice date', () => {
    const file = buildTaxExport([
      inv({ date: '2025-12-20', paid_date: '2026-01-05' }),
      inv({ date: '2026-12-20', paid_date: '2027-01-05' }),
    ], 2026);
    expect(file.zahlungen.map(z => z.datum)).toEqual(['2026-01-05']);
    expect(file.offen).toEqual([]);
  });

  it('subtracts advance invoices so they count once', () => {
    const advance = inv({ is_aconto: true }, 300);
    const final = inv({ aconto_applications: [{ applied_amount: 300 } as never] }, 1000);
    expect(buildTaxExport([advance, final], 2026).zahlungen.reduce((s, z) => s + z.betrag, 0)).toBe(1000);
  });

  it('skips unpaid invoices and storno documents', () => {
    const rest = Object.values(InvoiceStatus).filter(s => s !== InvoiceStatus.Paid).map(status => inv({ status, paid_date: null }));
    const file = buildTaxExport([...rest, inv({ document_type: InvoiceDocumentType.StornoInvoice }, -1000)], 2026);
    expect(file.zahlungen).toEqual([]);
    expect(file.offen).toEqual([]);
  });

  it('lists what needs a check instead of dropping it silently', () => {
    const file = buildTaxExport([
      inv({ paid_date: null }),
      inv({ paid_date: null, date: '2027-01-02' }),
      inv({ status: InvoiceStatus.Cancelled }),
      inv({ status: InvoiceStatus.Corrected }),
      inv({ items: [] }),
    ], 2026);
    expect(file.zahlungen).toEqual([]);
    expect(file.offen.map(o => o.grund).sort()).toEqual(['cancelledAfterPayment', 'cancelledAfterPayment', 'missingDate', 'noAmount']);
  });

  it('lists the service periods of the year, unpaid work included', () => {
    const period = (from: string | null, to: string | null, x: Partial<Invoice> = {}) => inv({ service_period_start: from, service_period_end: to, ...x });
    const unpaid = { status: InvoiceStatus.Sent, paid_date: null };
    const file = buildTaxExport([
      period('2026-12-07', '2027-01-08', { ...unpaid, invoice_number: 'B' }),
      period('2026-03-02', '2026-03-13', { invoice_number: 'A' }),
      period('2026-05-04', null, { invoice_number: 'C' }),
      period('2025-11-03', '2025-11-07'), period(null, null), period('2026-04-09', '2026-04-01'),
      ...[InvoiceStatus.Draft, InvoiceStatus.RevisionDraft, InvoiceStatus.Cancelled, InvoiceStatus.Corrected].map(status => period('2026-06-01', '2026-06-05', { status, paid_date: null })),
      period('2026-06-01', '2026-06-05', { document_type: InvoiceDocumentType.StornoInvoice }),
    ], 2026);
    expect(file.einsaetze).toEqual([
      { nummer: 'A', kunde: 'Muster Film GmbH', von: '2026-03-02', bis: '2026-03-13' },
      { nummer: 'C', kunde: 'Muster Film GmbH', von: '2026-05-04', bis: '2026-05-04' },
      { nummer: 'B', kunde: 'Muster Film GmbH', von: '2026-12-07', bis: '2027-01-08' },
    ]);
  });

  it('exports cents exactly and no address or bank data', () => {
    const [z] = buildTaxExport([inv({ iban: 'SECRET', recipient_street: 'SECRET' }, 0.1 + 0.2)], 2026).zahlungen;
    expect(z.betrag).toBe(0.3);
    expect(JSON.stringify(z)).not.toContain('SECRET');
    expect(Object.keys(z).sort()).toEqual(['betrag', 'datum', 'id', 'kunde', 'land', 'mitUmsatzsteuer', 'nummer', 'ustIdKunde']);
  });
});
