-- ============================================================================
-- 20261220170000_backup_bot_flows_aditivo.sql
-- Extensão 100% aditiva do CHECK de bot_flow em gmail_push_bot_queue: mantém
-- TODOS os valores existentes e acrescenta os dois fluxos de notificação do
-- sistema de backup agendado (sucesso/falha). Nenhuma linha existente é afetada;
-- nenhum comportamento atual muda.
-- ============================================================================

alter table public.gmail_push_bot_queue
  drop constraint if exists gmail_push_bot_queue_bot_flow_check;

alter table public.gmail_push_bot_queue
  add constraint gmail_push_bot_queue_bot_flow_check
  check (bot_flow = any (array[
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled',
    'booking_rescheduled', 'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder', 'renewal_requested',
    'renewal_decided', 'client_reschedule_requested', 'pendency_alert',
    'payment_overdue_reminder', 'payment_receipt', 'booking_completed_deferred',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened',
    'direct_message', 'account_moderation', 'missed_deadline_queue_booked',
    'admin_manual_booking', 'client_reactivation', 'loyalty_point_earned',
    'loyalty_reward_unlocked', 'review_invitation', 'review_received',
    'inventory_low_stock', 'monthly_goal_reached', 'admin_invite_accepted',
    'account_anonymized',
    'system_backup_success', 'system_backup_failure'
  ]));
