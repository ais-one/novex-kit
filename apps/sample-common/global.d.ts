/// <reference types="@common/node/global" />

declare namespace Express {
  interface Request {
    /** Set by `express/audit/audit-context.ts`'s `auditContext()` — see its README. */
    dbTransaction: <T>(callback: (trx: import('knex').Knex.Transaction) => Promise<T>) => Promise<T>;
  }
}
