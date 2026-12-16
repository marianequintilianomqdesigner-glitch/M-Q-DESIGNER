/**
 * Re-export de compatibilidade: a implementação modular foi dividida em
 * `api/_modules/bot/{config,worker,diagnostics,router}.ts`.
 */
export {
  default,
  handleBotEnqueue,
  handleBotHealth,
  handleBotStatus,
  handleBotTest,
  handleBotWorker,
  processGmailPushBotBatch,
  type ProcessBotBatchResult,
} from '../../api/_modules/bot/router.ts';
