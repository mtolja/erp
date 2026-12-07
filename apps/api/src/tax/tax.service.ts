import { Injectable, type OnModuleInit } from '@nestjs/common';
import { determineTax, ruleSetOn, TAX_SCENARIOS, validateRuleSet, type TaxDecision, type TaxRule, type TaxRuleSet, type TaxScenario } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

export const TAX_RULE_SET_PUBLISH = 'tax.rule_set.publish';

/** Spec §4.5.1: CEO/CFO approve tax rules (they hold the organization-owner role). */
const RULE_APPROVERS = ['org_owner'];

type PublishPayload = { validFrom: string; note: string; rules: TaxRule[] };

export interface ScenarioResult {
  name: string;
  passed: boolean;
  expected: TaxScenario['expect'];
  actual: { status: string; category?: string; rate?: string; wordingKeys?: readonly string[]; message?: string };
}

/**
 * Stores approved tax rule sets and answers "how is this line taxed on this date".
 * The rules themselves are evaluated by the pure engine in packages/domain/src/tax.
 */
@Injectable()
export class TaxService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<PublishPayload>(TAX_RULE_SET_PUBLISH, {
      approverRoles: RULE_APPROVERS,
      validate: (p) => this.checkProposal(p),
      apply: async (p, req) => {
        await this.checkProposal(p);
        const c = ctx();
        const latest = await this.latestVersion();
        const version = latest + 1;
        await c.trx
          .insertInto('tax_rule_set')
          .values({ tenant_id: c.tenantId, version, valid_from: p.validFrom, rules: JSON.stringify(p.rules), note: p.note, approval_id: req.id })
          .execute();
        await this.audit.record({ action: 'tax.rule_set.published', entityType: 'tax_rule_set', entityId: String(version), after: { version, validFrom: p.validFrom, ruleIds: p.rules.map((r) => r.id) }, metadata: { approvalId: req.id } });
      },
    });
  }

  async ruleSets(): Promise<(TaxRuleSet & { note: string; approvalId: string | null; createdAt: Date })[]> {
    const rows = await ctx().trx.selectFrom('tax_rule_set').selectAll().orderBy('version', 'desc').execute();
    return rows.map((r) => ({ version: r.version, validFrom: r.valid_from, rules: r.rules as TaxRule[], note: r.note, approvalId: r.approval_id, createdAt: r.created_at }));
  }

  async ruleSetOn(date: string): Promise<TaxRuleSet | undefined> {
    return ruleSetOn(await this.ruleSets(), date);
  }

  /** Decide the tax for one catalogue item sold to one customer on a date (used by previews and the invoice run). */
  async decideFor(customerId: string, itemId: string, taxPointDate: string, ruleSets?: TaxRuleSet[]): Promise<TaxDecision> {
    const { trx } = ctx();
    const [seller, customer, item] = await Promise.all([
      trx.selectFrom('legal_entity').select('country').executeTakeFirstOrThrow(),
      trx.selectFrom('customer').select(['country', 'customer_type', 'vies_status']).where('id', '=', customerId).executeTakeFirst(),
      trx.selectFrom('catalog_item').select('service_class').where('id', '=', itemId).executeTakeFirst(),
    ]);
    if (!customer) throw new NotFoundError('Customer', customerId);
    if (!item) throw new NotFoundError('Catalogue item', itemId);
    const set = ruleSets ? ruleSetOn(ruleSets, taxPointDate) : await this.ruleSetOn(taxPointDate);
    return determineTax(set, {
      sellerCountry: seller.country,
      buyer: { country: customer.country, customerType: customer.customer_type, vatIdValid: customer.vies_status === 'valid' },
      serviceClass: item.service_class,
      taxPointDate,
    });
  }

  async requestPublish(input: PublishPayload & { reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    await this.checkProposal(payload);
    const current = await this.ruleSetOn(payload.validFrom);
    return this.approvals.request({
      kind: TAX_RULE_SET_PUBLISH,
      entityType: 'tax_rule_set',
      entityId: null,
      payload,
      currentValue: current ? { version: current.version, validFrom: current.validFrom, ruleIds: current.rules.map((r) => r.id) } : null,
      reason,
    });
  }

  /** Run the approved scenario table against a rule set (default: the one in force today). */
  runScenarios(rules: readonly TaxRule[]): ScenarioResult[] {
    const set: TaxRuleSet = { version: 0, validFrom: '1900-01-01', rules };
    return TAX_SCENARIOS.map((s) => {
      const d = determineTax(set, {
        sellerCountry: 'HR',
        buyer: { country: s.country, customerType: s.customerType, vatIdValid: s.vatIdValid },
        serviceClass: s.serviceClass,
        taxPointDate: '2100-01-01',
      });
      const passed =
        'reviewRequired' in s.expect
          ? d.status === 'review_required'
          : d.status === 'decided' && d.category === s.expect.category && d.rate === s.expect.rate && sameKeys(d.wordingKeys, s.expect.wordingKeys);
      const actual = d.status === 'decided' ? { status: d.status, category: d.category, rate: d.rate, wordingKeys: d.wordingKeys } : { status: d.status, message: d.message };
      return { name: s.name, passed, expected: s.expect, actual };
    });
  }

  private async checkProposal(p: PublishPayload): Promise<void> {
    const problems = validateRuleSet(p.rules);
    if (problems.length) throw new ValidationError('The rule set has errors', problems.map((message) => ({ message })), 'invalid_rule_set');
    const failed = this.runScenarios(p.rules).filter((r) => !r.passed);
    if (failed.length) {
      throw new ValidationError(
        `${failed.length} approved tax scenario(s) fail with these rules; change the scenario table in a reviewed release first if the law changed`,
        failed.map((f) => ({ message: `${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(f.actual)}` })),
        'scenarios_failed',
      );
    }
    const latest = await ctx().trx.selectFrom('tax_rule_set').select('valid_from').orderBy('valid_from', 'desc').executeTakeFirst();
    if (latest && p.validFrom <= latest.valid_from) {
      throw new ValidationError(`A new rule set must start after the latest one (${latest.valid_from}); past periods may already be invoiced`, undefined, 'version_order');
    }
  }

  private async latestVersion(): Promise<number> {
    const r = await ctx().trx.selectFrom('tax_rule_set').select('version').orderBy('version', 'desc').executeTakeFirst();
    return r?.version ?? 0;
  }
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}
