/**
 * Compatibilidade: a implementacao oficial vive em
 * api/_modules/admin-invites (createAndSend). Este arquivo apenas
 * reexporta o handler para imports legados continuarem funcionando.
 */
export { adminInviteCreateAndSendHandler as default } from '../../../api/_modules/admin-invites/index.ts';
