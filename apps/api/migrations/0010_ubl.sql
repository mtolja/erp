-- 0010 Croatian e-invoice (UBL 2.1, HR CIUS 2025): the generated XML is kept like the PDF
-- (spec §4.8: store the original UBL; never replace an earlier version).
ALTER TABLE document_artifact DROP CONSTRAINT document_artifact_kind_check;
ALTER TABLE document_artifact ADD CONSTRAINT document_artifact_kind_check CHECK (kind IN ('pdf', 'ubl'));
