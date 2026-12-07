-- 0013 Corrections (spec §4.4.2): storno (UBL 384/P10), credit note (381/P9) and
-- cancel-and-reissue. A correction is a new issued document linked to the original; the original
-- never changes. Correction documents take numbers from the shared yearly sequence.

ALTER TABLE invoice
  -- The invoice a storno or credit note corrects.
  ADD COLUMN corrects_invoice_id uuid REFERENCES invoice(id),
  -- Cancel-and-reissue: the invoice this one replaces (the original is reversed by a storno).
  ADD COLUMN replaces_invoice_id uuid REFERENCES invoice(id),
  ADD COLUMN correction_reason   text,
  ADD COLUMN correction_scope    text CHECK (correction_scope IN ('full', 'partial')),
  ADD CONSTRAINT correction_links_original CHECK ((document_type = 'invoice') = (corrects_invoice_id IS NULL)),
  ADD CONSTRAINT correction_has_reason CHECK (corrects_invoice_id IS NULL OR (correction_reason IS NOT NULL AND correction_scope IS NOT NULL)),
  ADD CONSTRAINT replacement_is_invoice CHECK (replaces_invoice_id IS NULL OR document_type = 'invoice');

CREATE INDEX invoice_corrects_idx ON invoice (tenant_id, corrects_invoice_id) WHERE corrects_invoice_id IS NOT NULL;
-- An invoice is replaced at most once.
CREATE UNIQUE INDEX invoice_replaced_once ON invoice (tenant_id, replaces_invoice_id) WHERE replaces_invoice_id IS NOT NULL;

-- Which original line a correction line reverses, so the remaining correctable amount per line is
-- a simple sum and over-corrections can be refused.
ALTER TABLE invoice_line ADD COLUMN corrects_line_id uuid REFERENCES invoice_line(id);
CREATE INDEX invoice_line_corrects_idx ON invoice_line (corrects_line_id) WHERE corrects_line_id IS NOT NULL;
