import { describe, expect, it } from 'vitest';
import type { InvoiceDiscount } from '../contracts/discounts.js';
import { assembleInvoices, invoiceKindFor, type DraftLine } from './assemble.js';

const line = (code: string, whtType: string, net: string, category: DraftLine['category'] = 'S', rate = '25'): DraftLine & { code: string } => ({ code, whtType, net, category, rate, exemptionCode: null });
const discount = (over: Partial<InvoiceDiscount>): InvoiceDiscount => ({ id: 'd1', kind: 'fixed', value: '100.00', appliesTo: 'all', validFrom: '2026-01-01', validTo: null, label: 'Loyalty', ...over });

describe('invoice split', () => {
  it('sends licences to the licence invoice and everything else to services', () => {
    expect(invoiceKindFor('licence', 'wht_split')).toBe('licences');
    expect(invoiceKindFor('service', 'wht_split')).toBe('services');
    expect(invoiceKindFor('licence', 'combined')).toBe('combined');
  });

  it('builds two invoices for a split customer, each with its own totals', () => {
    const { invoices } = assembleInvoices([line('PLAT', 'service', '450.00', 'O', '0'), line('LIC-A', 'licence', '250.00', 'O', '0'), line('LIC-S', 'licence', '35.00', 'O', '0')], [], 'wht_split', 'EUR');
    expect(invoices.map((i) => [i.kind, i.lines.map((l) => l.line.code), i.totals.grandTotal.toFixed()])).toEqual([
      ['services', ['PLAT'], '450.00'],
      ['licences', ['LIC-A', 'LIC-S'], '285.00'],
    ]);
  });

  it('creates no empty invoice', () => {
    const { invoices } = assembleInvoices([line('PLAT', 'service', '450.00')], [], 'wht_split', 'EUR');
    expect(invoices.map((i) => i.kind)).toEqual(['services']);
  });
});

describe('invoice-level discounts', () => {
  it('spreads a discount over the lines and taxes the reduced base', () => {
    const { invoices } = assembleInvoices([line('A', 'service', '300.00'), line('B', 'licence', '100.00')], [discount({})], 'combined', 'EUR');
    const inv = invoices[0]!;
    expect(inv.lines.map((l) => [l.invoiceDiscount, l.taxableAmount])).toEqual([['75.00', '225.00'], ['25.00', '75.00']]);
    expect(inv.totals.lineNetTotal.toFixed()).toBe('300.00');
    expect(inv.totals.taxTotal.toFixed()).toBe('75.00');
    expect(inv.discounts).toEqual([{ discountId: 'd1', label: 'Loyalty', total: '100.00', capped: false }]);
  });

  it('applies a services discount only to the services invoice of a split', () => {
    const { invoices, problems } = assembleInvoices([line('A', 'service', '300.00'), line('B', 'licence', '100.00')], [discount({ appliesTo: 'services' })], 'wht_split', 'EUR');
    expect(invoices.find((i) => i.kind === 'services')!.totals.lineNetTotal.toFixed()).toBe('200.00');
    expect(invoices.find((i) => i.kind === 'licences')!.totals.lineNetTotal.toFixed()).toBe('100.00');
    expect(problems).toEqual([]);
  });

  it('on a combined invoice spreads a licence discount over licence lines only', () => {
    const { invoices } = assembleInvoices([line('A', 'service', '300.00'), line('B', 'licence', '100.00')], [discount({ appliesTo: 'licences', kind: 'percent', value: '10' })], 'combined', 'EUR');
    expect(invoices[0]!.lines.map((l) => l.invoiceDiscount)).toEqual(['0.00', '10.00']);
  });

  it('refuses a fixed "all" discount on a split customer and reports discounts with no invoice', () => {
    const { invoices, problems } = assembleInvoices([line('A', 'service', '300.00')], [discount({}), discount({ id: 'd2', appliesTo: 'licences', label: 'Licence promo' })], 'wht_split', 'EUR');
    expect(invoices[0]!.discounts).toEqual([]);
    expect(problems.map((p) => p.code)).toEqual(['discount_target_ambiguous', 'discount_without_invoice']);
  });

  it('caps a fixed discount larger than the invoice', () => {
    const { invoices, problems } = assembleInvoices([line('A', 'service', '50.00')], [discount({ value: '80.00' })], 'combined', 'EUR');
    expect(invoices[0]!.totals.lineNetTotal.toFixed()).toBe('0.00');
    expect(problems.map((p) => p.code)).toEqual(['discount_capped']);
  });
});
