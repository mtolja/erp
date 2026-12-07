import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/auth';
import { ErrorNote } from '../../components/ErrorNote';
import { Field, inputStyle } from '../../components/Field';
import { StatusPill } from '../../components/StatusPill';
import { useI18n } from '../../i18n/i18n';

interface TaxRule {
  id: string;
  region: string;
  customerType: string;
  serviceClasses: '*' | string[];
  category: string;
  rate: string;
  requiresValidVatId?: boolean;
  wordingKeys: string[];
  rationale: string;
  legalBasis: string;
}
interface RuleSet {
  version: number;
  validFrom: string;
  rules: TaxRule[];
  note: string;
  approvalId: string | null;
}
interface ScenarioResult {
  name: string;
  passed: boolean;
  expected: unknown;
  actual: { status: string; category?: string; rate?: string; message?: string };
}

/**
 * Tax: the rule sets the in-house engine uses (spec §4.5.1). Rules are data; a change is a new
 * version that an organization owner approves after every approved scenario passes.
 */
export function TaxPage() {
  const { L } = useI18n();
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const sets = useQuery({ queryKey: ['tax', 'rule-sets'], queryFn: () => api.get<RuleSet[]>('/api/tax/rule-sets') });
  const scenarios = useQuery({ queryKey: ['tax', 'scenarios'], queryFn: () => api.get<{ ruleSetVersion: number | null; results: ScenarioResult[] }>('/api/tax/scenarios') });
  const pack = useQuery({ queryKey: ['tax', 'launch-pack'], queryFn: () => api.get<{ rules: TaxRule[]; scenarios: ScenarioResult[] }>('/api/tax/launch-pack') });
  const [f, setF] = useState({ validFrom: '', note: 'Launch rules (adviser draft)', reason: '' });
  const propose = useMutation({
    mutationFn: () => api.post('/api/tax/rule-sets', { ...f, rules: pack.data?.rules ?? [] }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['approvals'] }),
  });
  const current = sets.data?.[0];

  return (
    <>
      <div className="head"><div><h1>{L('Porezi', 'Tax')}</h1></div></div>
      <div className="note warn">
        {L('Pravila za lansiranje su nacrt. Porezni savjetnik i uprava ih moraju odobriti prije produkcije.', 'The launch rules are a draft. The tax adviser and management must approve them before production.')}
      </div>
      <ErrorNote error={sets.error ?? scenarios.error ?? pack.error} />

      <h2>{L('Skupovi pravila', 'Rule sets')}</h2>
      <div className="scroll">
        <table>
          <thead><tr><th>{L('Verzija', 'Version')}</th><th>{L('Vrijedi od', 'Valid from')}</th><th>{L('Pravila', 'Rules')}</th><th>{L('Napomena', 'Note')}</th><th>{L('Odobreno', 'Approved')}</th></tr></thead>
          <tbody>
            {sets.data?.map((s) => (
              <tr key={s.version}><td>v{s.version}</td><td>{s.validFrom}</td><td>{s.rules.length}</td><td>{s.note}</td><td>{s.approvalId ? <StatusPill status="approved" /> : <StatusPill status="draft" label={L('bez odobrenja (dev)', 'no approval (dev)')} />}</td></tr>
            ))}
            {sets.data?.length === 0 && <tr><td colSpan={5}>{L('Nema odobrenih pravila: svaki račun ide na poreznu provjeru.', 'No approved rules: every invoice goes to tax review.')}</td></tr>}
          </tbody>
        </table>
      </div>

      {current && <RuleTable title={L(`Pravila na snazi (v${current.version})`, `Rules in force (v${current.version})`)} rules={current.rules} />}

      <h2>{L('Scenariji', 'Scenarios')}{scenarios.data?.ruleSetVersion ? ` · v${scenarios.data.ruleSetVersion}` : ''}</h2>
      <ScenarioTable results={scenarios.data?.results ?? []} />

      {hasRole('tax_manager', 'org_owner') && pack.data && (
        <form className="card soft sec" onSubmit={(e) => { e.preventDefault(); propose.mutate(); }}>
          <h3>{L('Predloži pravila za lansiranje (na odobrenje)', 'Propose the launch rules (for approval)')}</h3>
          <p style={{ color: 'var(--mute)' }}>
            {L(`Svi scenariji: ${pack.data.scenarios.filter((s) => s.passed).length}/${pack.data.scenarios.length} prolaze. Odobrava vlasnik organizacije (CEO/CFO).`, `Scenarios: ${pack.data.scenarios.filter((s) => s.passed).length}/${pack.data.scenarios.length} pass. An organization owner (CEO/CFO) approves.`)}
          </p>
          <RuleTable rules={pack.data.rules} />
          <ErrorNote error={propose.error} />
          {propose.isSuccess && <div className="note ok">{L('Poslano na odobrenje.', 'Sent for approval.')}</div>}
          <div className="grid g3">
            <Field label={L('Vrijedi od', 'Valid from')}><input type="date" style={inputStyle} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} required /></Field>
            <Field label={L('Napomena', 'Note')}><input style={inputStyle} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} required minLength={3} /></Field>
            <Field label={L('Razlog', 'Reason')}><input style={inputStyle} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} /></Field>
          </div>
          <button className="btn p" type="submit">{L('Pošalji na odobrenje', 'Send for approval')}</button>
        </form>
      )}
    </>
  );
}

function RuleTable({ title, rules }: { title?: string; rules: TaxRule[] }) {
  const { L } = useI18n();
  return (
    <>
      {title && <h2>{title}</h2>}
      <div className="scroll">
        <table>
          <thead><tr><th>ID</th><th>{L('Regija', 'Region')}</th><th>{L('Kupac', 'Customer')}</th><th>{L('Kategorija', 'Category')}</th><th className="r">{L('Stopa', 'Rate')}</th><th>{L('Uvjet', 'Condition')}</th><th>{L('Pravna osnova', 'Legal basis')}</th></tr></thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id} title={r.rationale}>
                <td><code>{r.id}</code></td><td>{r.region}</td><td>{r.customerType}</td><td>{r.category}</td><td className="r">{r.rate} %</td>
                <td>{r.requiresValidVatId ? L('PDV ID potvrđen u VIES-u', 'VAT ID confirmed in VIES') : '—'}</td><td>{r.legalBasis}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** A one-line summary with failures listed first; the full table (about 80 rows) folds open. */
function ScenarioTable({ results }: { results: ScenarioResult[] }) {
  const { L } = useI18n();
  const passed = results.filter((s) => s.passed).length;
  if (results.length === 0) return <p>{L('Nema pravila na snazi.', 'No rules in force.')}</p>;
  return (
    <details open={passed < results.length}>
      <summary>{L(`${passed}/${results.length} scenarija prolazi`, `${passed}/${results.length} scenarios pass`)}</summary>
      <ScenarioRows results={[...results].sort((a, b) => Number(a.passed) - Number(b.passed))} />
    </details>
  );
}

function ScenarioRows({ results }: { results: ScenarioResult[] }) {
  const { L } = useI18n();
  return (
    <div className="scroll">
      <table>
        <thead><tr><th>{L('Scenarij', 'Scenario')}</th><th>{L('Rezultat', 'Result')}</th><th>{L('Odluka', 'Decision')}</th></tr></thead>
        <tbody>
          {results.map((s) => (
            <tr key={s.name}>
              <td>{s.name}</td>
              <td><StatusPill status={s.passed ? 'approved' : 'rejected'} label={s.passed ? L('prolazi', 'passes') : L('pada', 'fails')} /></td>
              <td>{s.actual.status === 'decided' ? `${s.actual.category} ${s.actual.rate} %` : L('porezna provjera', 'tax review')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
