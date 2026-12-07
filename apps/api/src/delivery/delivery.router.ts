import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ctx } from '../infra/db/context.js';
import { OutboxService } from './outbox/outbox.service.js';
import { OutboxWorker, PermanentFailure, type InTransaction, type OutboxJob } from './outbox/outbox.worker.js';

/** Topics for each delivery route; email and post handlers arrive with the email/print module. */
export const ROUTE_TOPICS = { mer: 'mer.send', email: 'email.send', post: 'post.print' } as const;

/**
 * Turns "invoice issued" into delivery work on the customer's route (spec §5: MER for Croatian
 * e-invoices, email for international customers, post on request). The route is read when the
 * invoice is issued; a later change of the customer's route does not resend old invoices.
 */
@Injectable()
export class DeliveryRouter implements OnModuleInit {
  private readonly log = new Logger(DeliveryRouter.name);

  constructor(
    private readonly worker: OutboxWorker,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit(): void {
    this.worker.register('invoice.issued', (job, tx) => this.route(job, tx));
  }

  private async route(job: OutboxJob, tx: InTransaction): Promise<void> {
    await tx(async () => {
      const { trx, tenantId } = ctx();
      const inv = await trx
        .selectFrom('invoice')
        .innerJoin('customer', 'customer.id', 'invoice.customer_id')
        .select(['invoice.id', 'invoice.number', 'invoice.status', 'customer.delivery_route'])
        .where('invoice.id', '=', job.aggregateId)
        .executeTakeFirst();
      if (!inv || inv.status !== 'issued') throw new PermanentFailure(`Invoice ${job.aggregateId} is not issued`);
      const topic = ROUTE_TOPICS[inv.delivery_route];
      if (inv.delivery_route === 'mer') {
        await trx.insertInto('mer_document').values({ tenant_id: tenantId, invoice_id: inv.id }).onConflict((oc) => oc.columns(['tenant_id', 'invoice_id']).doNothing()).execute();
      }
      await this.outbox.enqueue(topic, { type: 'invoice', id: inv.id }, { number: inv.number });
      this.log.log({ msg: 'invoice routed', invoiceId: inv.id, number: inv.number, route: inv.delivery_route });
    });
  }
}
