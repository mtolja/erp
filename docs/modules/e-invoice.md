# Croatian e-invoice (UBL 2.1, HR CIUS 2025)

Code: `apps/api/src/documents/ubl/` (`invoice-ubl.ts` builds the XML, `hr-checks.ts` the pre-checks, `xml.ts` the writer), `DocumentsService.invoiceUbl`. Migration `0010_ubl.sql`. Spec §4.8, acceptance 19, 23, 29; decisions of 7 Dec 2026 (storno 384/P10, credit note 381/P9).

## What it does

- Builds the structured e-invoice for an **issued** invoice, from its frozen snapshot only. Only buyers in Croatia need one; invoices to foreign buyers are outside the e-invoice duty and go by email.
- Embeds the issued PDF (BG-24), so the buyer sees exactly what we printed.
- Stores the XML once (`document_artifact`, kind `ubl`, version 1). Later requests return the same bytes. The SHA-256 is in the `X-Document-SHA256` header.
- MER sending comes in PR 13 and uses this same XML.

API:
- `GET /api/invoices/:id/ubl` returns the XML. If the pre-checks fail, it answers `422 e_invoice_invalid` with the problems in `details`.
- `GET /api/invoices/:id/e-invoice-check` returns the pre-check problems (an empty list means ready).

The invoice page shows an **e-Invoice (XML)** button, or the problems. Nothing is shown for foreign buyers.

## Mapping (snapshot → UBL)

| What | UBL | Notes |
|---|---|---|
| Specification | `cbc:CustomizationID` | `urn:cen.eu:en16931:2017#compliant#urn:mfin.gov.hr:cius-2025:1.0#conformant#urn:mfin.gov.hr:ext-2025:1.0` |
| Business process | `cbc:ProfileID` | invoice **P2** (periodic, contract based; GUESS), credit note **P9**, storno **P10** |
| Type | `InvoiceTypeCode` / `CreditNoteTypeCode` | 380 invoice, 384 storno, 381 credit note (`CreditNote` document) |
| Issue time | `cbc:IssueTime` | HR-BT-2, Europe/Zagreb local time of issue |
| Parties | `cbc:EndpointID schemeID="9934"` + `PartyIdentification 9934:<OIB>` | OIB is the e-invoice address |
| Operator | `cac:SellerContact` ID/Name | HR-BT-5/4. Name = the approver who issued the run; ID = the company's OIB (Fiscalisation Act Art. 8(4); GUESS). Frozen into the snapshot at issue. |
| KPD | `cac:CommodityClassification/cbc:ItemClassificationCode listID="CG"` | every line except on credit notes |
| VAT | `cac:TaxTotal` + `ClassifiedTaxCategory` | Category names like `HR:PDV25`. AE/E/O/Z carry the exemption code (VATEX) and the printed legal text as reason. |
| HR extension | `ext:UBLExtensions/…/hrextac:HRFISK20Data` | HR VAT breakdown and `OutOfScopeOfVATAmount`. Written always (GUESS: may only be needed when there is out-of-scope money). |
| Payment | `cac:PaymentMeans` 58 | `PaymentID` = `HR00 26-11-1`, our IBAN and BIC. Not written on credit notes or storno. |
| References | `OrderReference` (PO), `ContractDocumentReference`, `BillingReference` (original of a storno/credit note), `BuyerReference` (PO or customer number) | |
| Discounts | line `AllowanceCharge` (line discount); document `AllowanceCharge` per VAT category (invoice discounts) | Lines − document allowances = tax exclusive amount, exactly. |
| Proration | `Price/PriceAmount` = gross ÷ quantity, with as many decimals as needed | so quantity × price rounds back to the line amount; the explanation ("1 × 450.00 × 16/30") is in `Item/Description` |

## Pre-checks (before generating; MER's validator remains the final word)

`not_issued`, `seller_oib`, `buyer_oib`, `buyer_not_hr`, `operator_missing` (invoices issued before PR 12), `payment_reference`, `kpd_missing` / `kpd_invalid` per line (not on credit notes). KPD must look like `58.29.36` or `58.29.36.1`.

## To confirm with MER's demo validator (PR 13) and the tax adviser

- ProfileID P2 for subscription invoices (alternative P1).
- Operator OIB = company OIB, and the operator name.
- Whether `HRFISK20Data` is wanted on a plain 25 % invoice.
- HR category names for categories other than S.
- Whether storno lines carry KPD (spec: "follow the current validator"; currently they do).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `operator_missing` | The invoice was issued before PR 12. Its snapshot cannot change; it needs the MER portal or a cancel-and-reissue. |
| `kpd_missing` on line N | The catalogue item has no KPD for that date. Correct the catalogue for future invoices. Issued snapshots never change. |
| Amount mismatch reported by MER | Compare `LineExtensionAmount`, `AllowanceTotalAmount` and `TaxExclusiveAmount` with the invoice; the unit tests cover the reconciliation rules. |

Logs: `e-invoice generated` (number, bytes, sha256).
