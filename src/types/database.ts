/**
 * Contrato de tipagem do banco de dados Supabase — Mariane Quintiliano | Nail Designer.
 * Alinhado às migrations:
 * - 20261207000000_infra_base_governanca.sql (Etapa 0)
 * - 20261207010000_etapa1_profiles_auth_rls.sql (Etapa 1)
 * - 20261207020000_etapa2_catalogo_servicos_storage.sql (Etapa 2)
 * - 20261207030000_etapa3_agendamentos.sql (Etapa 3)
 * - 20261208000000_etapa4_motor_agendamentos.sql (Etapa 4 — motor transacional)
 * - 20261217120000_seguranca_otp_caixa_exclusao_agendamento.sql
 *   (rate limit/OTP/2FA atômicos, bloqueio de fila, exclusão de agendamento,
 *    caixa blindado e cancelamentos)
 * - 20261218120000_fechamento_manual_controle_admin_robo.sql
 *   (client_experience_config, fidelização, avaliações, estoque, metas,
 *    reativação, LGPD e novos bot_flows do robô Gmail/Push)
 * - 20261229140000_dias_semana_atendimento_working_days.sql
 *   (working_days_config, get/admin_save_working_days_config, trava de
 *    dias fechados em disponibilidade, criacao e reagendamento)
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface TableSchema<
  Row extends Record<string, unknown> = Record<string, unknown>,
  Insert extends Record<string, unknown> = Partial<Row>,
  Update extends Record<string, unknown> = Partial<Row>,
> {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: {
    foreignKeyName: string;
    columns: string[];
    isOneToOne?: boolean;
    referencedRelation: string;
    referencedColumns: string[];
  }[];
}

export type UserRole = 'client' | 'admin' | 'owner';
export type InvitationStatus =
  | 'pending'
  | 'accepted'
  | 'cancelled'
  | 'expired'
  | 'revoked';
export type ServicePeriod = 'morning' | 'afternoon' | 'night';
export type AppointmentBookingOrigin =
  | 'standard'
  | 'rescheduled'
  | 'missed_deadline_queue'
  | 'admin_manual'
  | 'admin_pre_registered'
  | 'admin_for_registered'
  | 'admin_for_preregistered'
  | 'renewal_rescheduled';
export type PaymentMethod = 'cash' | 'pix' | 'card';
export type CompletionPaymentMethod = 'pix' | 'cash' | 'card' | 'deferred' | 'mixed';
export type BotHealthChannel = 'gmail_smtp' | 'push_pwa' | 'bot_queue';
export type AttendanceStatus =
  | 'pending'
  | 'confirmed_by_client'
  | 'reschedule_requested';
export type MaintenanceReminderStatus =
  | 'scheduled'
  | 'queued'
  | 'sent'
  | 'booked'
  | 'cancelled';
export type WaitlistPeriod = 'any' | 'morning' | 'afternoon' | 'night';
export type WaitlistStatus =
  | 'waiting'
  | 'notified'
  | 'booked'
  | 'expired'
  | 'cancelled';
export type PaymentType = 'full' | 'partial' | 'deposit' | 'deferred';
export type PaymentStatus = 'paid' | 'pending' | 'refunded';
export type AppointmentPaymentStatus =
  | 'unpaid'
  | 'paid'
  | 'partial'
  | 'deferred'
  | 'refunded'
  | 'not_applicable';
export type AdminPendencyType =
  | 'service_closure'
  | 'deferred_payment_due'
  | 'partial_payment_due'
  | 'copyright_contract_signature'
  | 'unresolved_past_appointment'
  | 'overdue_deferred_payment'
  | 'late_renewal_request'
  | 'missed_time_reschedule'
  | 'late_reschedule_request'
  | 'late_cancellation_request'
  | 'client_reschedule_request'
  | 'rescheduled_appointment_review';
export type AdminPendencyStatus =
  | 'open'
  | 'snoozed'
  | 'resolved'
  | 'dismissed'
  | 'acknowledged';
export type AdminPendencyChannel = 'registered' | 'whatsapp' | 'instagram';
export type BotFlow =
  | 'first_login_code'
  | 'admin_login_code'
  | 'password_reset_code'
  | 'booking_confirmed'
  | 'booking_reminder'
  | 'booking_cancelled'
  | 'booking_rescheduled'
  | 'booking_suspended_late'
  | 'booking_deadline_cancelled'
  | 'booking_missed_deadline'
  | 'appointment_reminder'
  | 'renewal_requested'
  | 'renewal_decided'
  | 'client_reschedule_requested'
  | 'pendency_alert'
  | 'payment_overdue_reminder'
  | 'payment_receipt'
  | 'booking_completed_deferred'
  | 'maintenance_reminder'
  | 'attendance_confirmation_24h'
  | 'waitlist_slot_opened'
  | 'direct_message'
  | 'account_moderation'
  | 'missed_deadline_queue_booked'
  | 'admin_manual_booking'
  | 'client_reactivation'
  | 'loyalty_point_earned'
  | 'loyalty_reward_unlocked'
  | 'review_invitation'
  | 'review_received'
  | 'inventory_low_stock'
  | 'monthly_goal_reached'
  | 'admin_invite_accepted'
  | 'account_anonymized';
export type LoyaltyTransactionType = 'earn' | 'redeem' | 'reversal';
export type InventoryMovementType = 'in' | 'out' | 'adjustment';
export type CashTransactionType = 'income' | 'expense';
export type AppointmentLifecycleStatus =
  | 'pending'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'suspended'
  | 'cancelled_after_suspension'
  | 'cancelled'
  | 'cancelled_in_time'
  | 'cancelled_by_admin'
  | 'rescheduled'
  | 'missed_deadline'
  | 'no_show';
export type WhatsappProviderMode = 'wa_me_business' | 'cloud_api';
export type PreRegistrationContactChannel = 'whatsapp' | 'instagram';
export type PreRegistrationStatus = 'pending' | 'converted' | 'cancelled';
export type RenewalRequestStatus =
  | 'pending'
  | 'approved_late_reschedule'
  | 'reschedule_late'
  | 'require_new_booking'
  | 'resolved_by_new_booking';
export type RescheduledByRole = 'client' | 'admin';

export interface Database {
  public: {
    Tables: {
      business_settings: TableSchema<
        {
          id: string;
          studio_name: string;
          phone_whatsapp: string | null;
          whatsapp_mode: WhatsappProviderMode | null;
          whatsapp_official_link: string | null;
          whatsapp_link_strategy: 'official_link_copy' | 'phone_prefill';
          whatsapp_bot_mode:
            | 'meta_cloud_free_window'
            | 'universal_bridge'
            | 'manual_assisted';
          whatsapp_bot_enabled: boolean;
          whatsapp_bot_monthly_cap: number;
          require_whatsapp_first_login: boolean;
          allow_whatsapp_password_reset: boolean;
          whatsapp_otp_dispatch_mode:
            | 'free_assisted'
            | 'selfhosted_webhook'
            | 'meta_cloud_api';
          whatsapp_otp_expiry_minutes: number;
          late_tolerance_minutes: number;
          cancellation_limit_hours: number;
          slot_interval_minutes: number;
          morning_start: string | null;
          morning_end: string | null;
          afternoon_start: string | null;
          afternoon_end: string | null;
          night_start: string | null;
          night_end: string | null;
          updated_at: string;
        },
        {
          id?: string;
          studio_name?: string;
          phone_whatsapp?: string | null;
          whatsapp_mode?: WhatsappProviderMode | null;
          whatsapp_official_link?: string | null;
          whatsapp_link_strategy?: 'official_link_copy' | 'phone_prefill';
          whatsapp_bot_mode?:
            | 'meta_cloud_free_window'
            | 'universal_bridge'
            | 'manual_assisted';
          whatsapp_bot_enabled?: boolean;
          whatsapp_bot_monthly_cap?: number;
          require_whatsapp_first_login?: boolean;
          allow_whatsapp_password_reset?: boolean;
          whatsapp_otp_dispatch_mode?:
            | 'free_assisted'
            | 'selfhosted_webhook'
            | 'meta_cloud_api';
          whatsapp_otp_expiry_minutes?: number;
          late_tolerance_minutes?: number;
          cancellation_limit_hours?: number;
          slot_interval_minutes?: number;
          morning_start?: string | null;
          morning_end?: string | null;
          afternoon_start?: string | null;
          afternoon_end?: string | null;
          night_start?: string | null;
          night_end?: string | null;
          updated_at?: string;
        }
      >;
      terms_versions: TableSchema<
        {
          id: string;
          version: string;
          content: string;
          is_current: boolean;
          published_at: string;
        },
        {
          id?: string;
          version: string;
          content: string;
          is_current?: boolean;
          published_at?: string;
        }
      >;
      audit_logs: TableSchema<
        {
          id: string;
          user_id: string | null;
          action: string;
          resource: string;
          details: Json | null;
          ip_address: string | null;
          created_at: string;
        },
        {
          id?: string;
          user_id?: string | null;
          action: string;
          resource: string;
          details?: Json | null;
          ip_address?: string | null;
          created_at?: string;
        }
      >;
      password_recovery_challenges: TableSchema<
        {
          id: string;
          user_id: string;
          user_role: 'client' | 'admin' | 'owner';
          recovery_token_hash: string;
          challenge_type: 'security_questions' | 'identity_fallback';
          verified: boolean;
          verified_at: string | null;
          reset_authorization_token_hash: string | null;
          attempts: number;
          max_attempts: number;
          expires_at: string;
          used_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          user_id: string;
          user_role: 'client' | 'admin' | 'owner';
          recovery_token_hash: string;
          challenge_type: 'security_questions' | 'identity_fallback';
          verified?: boolean;
          verified_at?: string | null;
          reset_authorization_token_hash?: string | null;
          attempts?: number;
          max_attempts?: number;
          expires_at?: string;
          used_at?: string | null;
          created_at?: string;
        }
      >;
      profiles: TableSchema<
        {
          id: string;
          role: UserRole;
          full_name: string;
          cpf: string;
          phone: string;
          email: string;
          is_active: boolean;
          account_status:
            | 'active'
            | 'blocked_temporary'
            | 'blocked_indefinite'
            | 'banned';
          blocked_until: string | null;
          blocked_clause_code: string | null;
          blocked_reason_note: string | null;
          blocked_at: string | null;
          blocked_by: string | null;
          whatsapp_verified: boolean;
          whatsapp_verified_at: string | null;
          first_login_completed_at: string | null;
          whatsapp_verified_phone: string | null;
          ios_preferred_channel: 'gmail' | 'pwa_push' | null;
          ios_channel_chosen_at: string | null;
          access_code_verified: boolean;
          access_code_verified_at: string | null;
          admin_access_level: 'owner' | 'full' | 'custom' | null;
          admin_permissions: Json;
          gender: 'M' | 'F' | null;
          created_at: string;
          updated_at: string;
        },
        {
          id: string;
          role?: UserRole;
          full_name: string;
          cpf: string;
          phone: string;
          email: string;
          is_active?: boolean;
          account_status?:
            | 'active'
            | 'blocked_temporary'
            | 'blocked_indefinite'
            | 'banned';
          blocked_until?: string | null;
          blocked_clause_code?: string | null;
          blocked_reason_note?: string | null;
          blocked_at?: string | null;
          blocked_by?: string | null;
          whatsapp_verified?: boolean;
          whatsapp_verified_at?: string | null;
          first_login_completed_at?: string | null;
          whatsapp_verified_phone?: string | null;
          ios_preferred_channel?: 'gmail' | 'pwa_push' | null;
          ios_channel_chosen_at?: string | null;
          access_code_verified?: boolean;
          access_code_verified_at?: string | null;
          admin_access_level?: 'owner' | 'full' | 'custom' | null;
          admin_permissions?: Json;
          gender?: 'M' | 'F' | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      client_whatsapp_verifications: TableSchema<
        {
          id: string;
          user_id: string;
          phone: string;
          phone_canonical: string | null;
          purpose: 'first_login' | 'password_reset';
          request_token: string | null;
          code_hash: string;
          encrypted_code: string | null;
          dispatch_mode:
            | 'free_assisted'
            | 'selfhosted_webhook'
            | 'meta_cloud_api';
          status:
            | 'pending'
            | 'sent_to_whatsapp'
            | 'verified'
            | 'expired'
            | 'revoked'
            | 'locked';
          attempts: number;
          max_attempts: number;
          expires_at: string;
          sent_at: string | null;
          auto_replied_at: string | null;
          wa_inbound_message_id: string | null;
          wa_outbound_message_id: string | null;
          verified_at: string | null;
          verified_by_admin_id: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          user_id: string;
          phone: string;
          phone_canonical?: string | null;
          purpose?: 'first_login' | 'password_reset';
          request_token?: string | null;
          code_hash: string;
          encrypted_code?: string | null;
          dispatch_mode?:
            | 'free_assisted'
            | 'selfhosted_webhook'
            | 'meta_cloud_api';
          status?:
            | 'pending'
            | 'sent_to_whatsapp'
            | 'verified'
            | 'expired'
            | 'revoked'
            | 'locked';
          attempts?: number;
          max_attempts?: number;
          expires_at?: string;
          sent_at?: string | null;
          auto_replied_at?: string | null;
          wa_inbound_message_id?: string | null;
          wa_outbound_message_id?: string | null;
          verified_at?: string | null;
          verified_by_admin_id?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      whatsapp_bot_outbox: TableSchema<
        {
          id: string;
          user_id: string;
          phone: string;
          phone_canonical: string;
          event_type:
            | 'new_booking'
            | 'cancelled_in_time'
            | 'rescheduled_booking'
            | 'missed_deadline_queue'
            | 'renewal_requested'
            | 'replacing_suspended'
            | 'payment_receipt'
            | 'general_confirmation';
          reference_code: string;
          related_entity_id: string | null;
          reply_text: string;
          status: 'pending' | 'sent' | 'expired';
          expires_at: string;
          sent_at: string | null;
          wa_inbound_message_id: string | null;
          wa_outbound_message_id: string | null;
          created_at: string;
        },
        {
          id?: string;
          user_id: string;
          phone: string;
          phone_canonical: string;
          event_type:
            | 'new_booking'
            | 'cancelled_in_time'
            | 'rescheduled_booking'
            | 'missed_deadline_queue'
            | 'renewal_requested'
            | 'replacing_suspended'
            | 'payment_receipt'
            | 'general_confirmation';
          reference_code: string;
          related_entity_id?: string | null;
          reply_text: string;
          status?: 'pending' | 'sent' | 'expired';
          expires_at?: string;
          sent_at?: string | null;
          wa_inbound_message_id?: string | null;
          wa_outbound_message_id?: string | null;
          created_at?: string;
        }
      >;
      whatsapp_bot_logs: TableSchema<
        {
          id: string;
          month_key: string;
          direction: 'inbound' | 'outbound';
          provider: 'meta_cloud_free_window' | 'universal_bridge';
          wa_message_id: string | null;
          sender_phone_canonical: string;
          matched_type: string | null;
          status: 'processed' | 'sent' | 'skipped_cap' | 'failed';
          error_detail: string | null;
          created_at: string;
        },
        {
          id?: string;
          month_key?: string;
          direction: 'inbound' | 'outbound';
          provider: 'meta_cloud_free_window' | 'universal_bridge';
          wa_message_id?: string | null;
          sender_phone_canonical: string;
          matched_type?: string | null;
          status: 'processed' | 'sent' | 'skipped_cap' | 'failed';
          error_detail?: string | null;
          created_at?: string;
        }
      >;
      consent_records: TableSchema<
        {
          id: string;
          user_id: string | null;
          terms_version_id: string | null;
          document_type: 'lgpd_terms' | 'privacy_policy' | string | null;
          document_id: string | null;
          consent_given: boolean;
          ip_hash: string | null;
          consented_at: string;
        },
        {
          id?: string;
          user_id?: string | null;
          terms_version_id?: string | null;
          document_type?: 'lgpd_terms' | 'privacy_policy' | string | null;
          document_id?: string | null;
          consent_given?: boolean;
          ip_hash?: string | null;
          consented_at?: string;
        }
      >;
      admin_invitations: TableSchema<
        {
          id: string;
          full_name: string;
          cpf: string;
          email: string;
          phone: string;
          token_hash: string;
          invited_by: string | null;
          expires_at: string;
          status: InvitationStatus;
          created_at: string;
          accepted_at: string | null;
          invite_code: string | null;
          access_level: 'full' | 'custom';
          permissions: Json;
          accepted_by: string | null;
          revoked_at: string | null;
          last_sent_at: string;
          invited_gender: 'M' | 'F' | null;
          auto_cancelled: boolean;
          cancelled_at: string | null;
          cancellation_reason: string | null;
          archived_at: string | null;
          archive_record_id: string | null;
          updated_at: string;
        },
        {
          id?: string;
          full_name: string;
          cpf: string;
          email: string;
          phone: string;
          token_hash: string;
          invited_by?: string | null;
          expires_at: string;
          status?: InvitationStatus;
          created_at?: string;
          accepted_at?: string | null;
          invite_code?: string | null;
          access_level?: 'full' | 'custom';
          permissions?: Json;
          accepted_by?: string | null;
          revoked_at?: string | null;
          last_sent_at?: string;
          invited_gender?: 'M' | 'F' | null;
          auto_cancelled?: boolean;
          cancelled_at?: string | null;
          cancellation_reason?: string | null;
          archived_at?: string | null;
          archive_record_id?: string | null;
          updated_at?: string;
        }
      >;
      admin_login_verifications: TableSchema<
        {
          id: string;
          user_id: string | null;
          code_hash: string;
          attempts: number;
          max_attempts: number;
          expires_at: string;
          verified_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          user_id?: string | null;
          code_hash: string;
          attempts?: number;
          max_attempts?: number;
          expires_at: string;
          verified_at?: string | null;
          created_at?: string;
        },
        {
          id?: string;
          user_id?: string | null;
          code_hash?: string;
          attempts?: number;
          max_attempts?: number;
          expires_at?: string;
          verified_at?: string | null;
          created_at?: string;
        }
      >;
      service_categories: TableSchema<
        {
          id: string;
          name: string;
          slug: string;
          sort_order: number | null;
          is_active: boolean | null;
        },
        {
          id?: string;
          name: string;
          slug: string;
          sort_order?: number | null;
          is_active?: boolean | null;
        }
      >;
      services: TableSchema<
        {
          id: string;
          category_id: string | null;
          name: string;
          description: string | null;
          price: number;
          duration_minutes: number;
          buffer_minutes: number | null;
          allowed_periods: string[] | null;
          is_published: boolean | null;
          is_featured: boolean | null;
          sort_order: number | null;
          maintenance_interval_days: number | null;
          created_at: string | null;
          updated_at: string | null;
        },
        {
          id?: string;
          category_id?: string | null;
          name: string;
          description?: string | null;
          price: number;
          duration_minutes: number;
          buffer_minutes?: number | null;
          allowed_periods?: string[] | null;
          is_published?: boolean | null;
          is_featured?: boolean | null;
          sort_order?: number | null;
          maintenance_interval_days?: number | null;
          created_at?: string | null;
          updated_at?: string | null;
        }
      >;
      service_media: TableSchema<
        {
          id: string;
          service_id: string | null;
          media_url: string;
          media_type: 'image' | 'video' | null;
          sort_order: number | null;
          created_at: string | null;
        },
        {
          id?: string;
          service_id?: string | null;
          media_url: string;
          media_type?: 'image' | 'video' | null;
          sort_order?: number | null;
          created_at?: string | null;
        }
      >;
      appointments: TableSchema<
        {
          id: string;
          client_id: string | null;
          pre_registered_client_id: string | null;
          service_id: string | null;
          service_name: string;
          price: number;
          duration_minutes: number;
          scheduled_date: string;
          start_time: string;
          end_time: string;
          status: AppointmentLifecycleStatus;
          notes: string | null;
          cancellation_reason: string | null;
          appointment_date: string;
          period: ServicePeriod;
          booking_origin: AppointmentBookingOrigin;
          rescheduled_from_id: string | null;
          previous_appointment_date: string | null;
          previous_start_time: string | null;
          rescheduled_at: string | null;
          rescheduled_by_role: RescheduledByRole | null;
          booking_code: string;
          price_snapshot: number;
          suspended_at: string | null;
          replaced_by_appointment_id: string | null;
          payment_status?: AppointmentPaymentStatus | null;
          payment_due_date?: string | null;
          attendance_status: AttendanceStatus;
          attendance_confirmed_at?: string | null;
          attendance_token_hash?: string | null;
          reminder_24h_sent_at?: string | null;
          actual_completion_date: string | null;
          completed_early: boolean;
          early_completion_note: string | null;
          completion_payment_method: CompletionPaymentMethod | null;
          completed_at: string | null;
          history_deleted_at?: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          client_id?: string | null;
          pre_registered_client_id?: string | null;
          service_id?: string | null;
          service_name: string;
          price: number;
          duration_minutes: number;
          scheduled_date: string;
          start_time: string;
          end_time: string;
          status?: AppointmentLifecycleStatus;
          notes?: string | null;
          cancellation_reason?: string | null;
          appointment_date?: string;
          period?: ServicePeriod;
          booking_origin?: AppointmentBookingOrigin;
          rescheduled_from_id?: string | null;
          previous_appointment_date?: string | null;
          previous_start_time?: string | null;
          rescheduled_at?: string | null;
          rescheduled_by_role?: RescheduledByRole | null;
          booking_code?: string;
          price_snapshot?: number;
          suspended_at?: string | null;
          replaced_by_appointment_id?: string | null;
          payment_status?: AppointmentPaymentStatus | null;
          payment_due_date?: string | null;
          attendance_status?: AttendanceStatus;
          attendance_confirmed_at?: string | null;
          attendance_token_hash?: string | null;
          reminder_24h_sent_at?: string | null;
          actual_completion_date?: string | null;
          completed_early?: boolean;
          early_completion_note?: string | null;
          completion_payment_method?: CompletionPaymentMethod | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      pre_registered_clients: TableSchema<
        {
          id: string;
          pre_client_code: string;
          first_name: string;
          phone: string | null;
          contact_channel: PreRegistrationContactChannel;
          status: PreRegistrationStatus;
          claimed_user_id: string | null;
          claimed_at: string | null;
          created_by: string | null;
          instagram_handle: string | null;
          notes: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          pre_client_code?: string;
          first_name: string;
          phone?: string | null;
          contact_channel?: PreRegistrationContactChannel;
          status?: PreRegistrationStatus;
          claimed_user_id?: string | null;
          claimed_at?: string | null;
          created_by?: string | null;
          instagram_handle?: string | null;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      pre_registration_tokens: TableSchema<
        {
          id: string;
          pre_registered_client_id: string;
          appointment_id: string | null;
          token_hash: string;
          encrypted_token: string | null;
          last_shared_at: string | null;
          status: 'active' | 'used' | 'expired' | 'revoked';
          expires_at: string;
          used_at: string | null;
          created_by: string | null;
          created_at: string;
        },
        {
          id?: string;
          pre_registered_client_id: string;
          appointment_id?: string | null;
          token_hash: string;
          encrypted_token?: string | null;
          last_shared_at?: string | null;
          status?: 'active' | 'used' | 'expired' | 'revoked';
          expires_at: string;
          used_at?: string | null;
          created_by?: string | null;
          created_at?: string;
        }
      >;
      appointment_renewal_requests: TableSchema<
        {
          id: string;
          appointment_id: string;
          client_id: string | null;
          pre_client_id: string | null;
          client_note: string | null;
          justification: string | null;
          status: RenewalRequestStatus;
          admin_decision_by: string | null;
          admin_decision_note: string | null;
          admin_note: string | null;
          decided_by: string | null;
          new_appointment_id: string | null;
          created_at: string;
          updated_at: string | null;
          decided_at: string | null;
        },
        {
          id?: string;
          appointment_id: string;
          client_id?: string | null;
          pre_client_id?: string | null;
          client_note?: string | null;
          justification?: string | null;
          status?: RenewalRequestStatus;
          admin_decision_by?: string | null;
          admin_decision_note?: string | null;
          admin_note?: string | null;
          decided_by?: string | null;
          new_appointment_id?: string | null;
          created_at?: string;
          updated_at?: string | null;
          decided_at?: string | null;
        }
      >;
      availability_periods: TableSchema<
        {
          id: string;
          day_of_week: number;
          period_name: ServicePeriod;
          start_time: string;
          end_time: string;
          is_active: boolean;
        },
        {
          id?: string;
          day_of_week: number;
          period_name: ServicePeriod;
          start_time: string;
          end_time: string;
          is_active?: boolean;
        }
      >;
      blocked_times: TableSchema<
        {
          id: string;
          block_type: 'full_day' | 'period' | 'custom_slot';
          start_date: string;
          end_date: string;
          period_name: ServicePeriod | null;
          start_time: string | null;
          end_time: string | null;
          reason: string | null;
          created_by: string | null;
        },
        {
          id?: string;
          block_type: 'full_day' | 'period' | 'custom_slot';
          start_date: string;
          end_date: string;
          period_name?: ServicePeriod | null;
          start_time?: string | null;
          end_time?: string | null;
          reason?: string | null;
          created_by?: string | null;
        }
      >;
      working_days_config: TableSchema<
        {
          day_of_week: number;
          day_label: string;
          is_open: boolean;
          open_time: string;
          close_time: string;
          updated_at: string;
          updated_by: string | null;
        },
        {
          day_of_week: number;
          day_label: string;
          is_open?: boolean;
          open_time?: string;
          close_time?: string;
          updated_at?: string;
          updated_by?: string | null;
        },
        {
          is_open?: boolean;
          open_time?: string;
          close_time?: string;
          updated_at?: string;
          updated_by?: string | null;
        }
      >;
      appointment_status_history: TableSchema<
        {
          id: string;
          appointment_id: string;
          old_status: string | null;
          new_status: string | null;
          changed_by: string | null;
          reason: string | null;
          created_at: string;
        },
        {
          id?: string;
          appointment_id: string;
          old_status?: string | null;
          new_status?: string | null;
          changed_by?: string | null;
          reason?: string | null;
          created_at?: string;
        }
      >;
      notification_events: TableSchema<
        {
          id: string;
          recipient_role: string;
          recipient_user_id: string | null;
          event_type: string;
          category: string;
          severity: string;
          title: string;
          message: string;
          summary_short: string | null;
          related_entity_type: string | null;
          related_entity_id: string | null;
          action_url: string | null;
          metadata: Json | null;
          is_read: boolean;
          push_dispatched_at: string | null;
          origin?: string | null;
          deduplication_key?: string | null;
          notification_code?: string | null;
          created_at: string;
        },
        {
          id?: string;
          recipient_role?: string;
          recipient_user_id?: string | null;
          event_type: string;
          category?: string;
          severity?: string;
          title: string;
          message: string;
          summary_short?: string | null;
          related_entity_type?: string | null;
          related_entity_id?: string | null;
          action_url?: string | null;
          metadata?: Json | null;
          is_read?: boolean;
          push_dispatched_at?: string | null;
          origin?: string | null;
          deduplication_key?: string | null;
          notification_code?: string | null;
          created_at?: string;
        }
      >;
      system_archives: TableSchema<
        {
          id: string;
          archive_category:
            | 'appointment_completed'
            | 'appointment_cancelled'
            | 'appointment_deleted'
            | 'deleted_appointment'
            | 'client_account_deleted'
            | 'payment_record'
            | 'system_record';
          source_table: string;
          source_record_id: string | null;
          owner_user_id: string | null;
          client_display_label: string;
          is_anonymized: boolean;
          title: string;
          subtitle: string | null;
          original_status: string | null;
          archive_reason: string | null;
          amount_snapshot: number | null;
          reference_date: string | null;
          payload: Json;
          archived_by: string | null;
          archived_at: string;
        },
        {
          id?: string;
          archive_category:
            | 'appointment_completed'
            | 'appointment_cancelled'
            | 'appointment_deleted'
            | 'deleted_appointment'
            | 'client_account_deleted'
            | 'payment_record'
            | 'system_record';
          source_table: string;
          source_record_id?: string | null;
          owner_user_id?: string | null;
          client_display_label: string;
          is_anonymized?: boolean;
          title: string;
          subtitle?: string | null;
          original_status?: string | null;
          archive_reason?: string | null;
          amount_snapshot?: number | null;
          reference_date?: string | null;
          payload?: Json;
          archived_by?: string | null;
          archived_at?: string;
        }
      >;
      notification_user_states: TableSchema<
        {
          notification_id: string;
          user_id: string;
          is_read: boolean;
          read_at: string | null;
          cleared_from_popover: boolean;
          cleared_from_popover_at: string | null;
        },
        {
          notification_id: string;
          user_id: string;
          is_read?: boolean;
          read_at?: string | null;
          cleared_from_popover?: boolean;
          cleared_from_popover_at?: string | null;
        }
      >;
      client_notes: TableSchema<
        {
          id: string;
          client_id: string;
          author_id: string | null;
          note_text: string;
          is_pinned: boolean;
          created_at: string;
        },
        {
          id?: string;
          client_id: string;
          author_id?: string | null;
          note_text: string;
          is_pinned?: boolean;
          created_at?: string;
        }
      >;
      payments: TableSchema<
        {
          id: string;
          appointment_id: string | null;
          client_id: string | null;
          pre_client_id?: string | null;
          method: CompletionPaymentMethod | null;
          payment_type: PaymentType;
          status: PaymentStatus;
          amount_paid: number;
          amount_pending: number;
          notes: string | null;
          paid_at: string | null;
          due_date: string | null;
        },
        {
          id?: string;
          appointment_id?: string | null;
          client_id?: string | null;
          pre_client_id?: string | null;
          method?: CompletionPaymentMethod | null;
          payment_type: PaymentType;
          status?: PaymentStatus;
          amount_paid: number;
          amount_pending?: number;
          notes?: string | null;
          paid_at?: string | null;
          due_date?: string | null;
        }
      >;
      admin_pendencies: TableSchema<
        {
          id: string;
          pendency_type: AdminPendencyType;
          appointment_id: string | null;
          payment_id: string | null;
          renewal_request_id: string | null;
          client_id: string | null;
          pre_client_id: string | null;
          title: string;
          description: string | null;
          amount_due: number;
          due_date: string | null;
          metadata: Json;
          status: AdminPendencyStatus;
          snoozed_until: string | null;
          snooze_count: number;
          last_snoozed_by: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          pendency_type: AdminPendencyType;
          appointment_id?: string | null;
          payment_id?: string | null;
          renewal_request_id?: string | null;
          client_id?: string | null;
          pre_client_id?: string | null;
          title: string;
          description?: string | null;
          amount_due?: number;
          due_date?: string | null;
          metadata?: Json;
          status?: AdminPendencyStatus;
          snoozed_until?: string | null;
          snooze_count?: number;
          last_snoozed_by?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      cash_transactions: TableSchema<
        {
          id: string;
          type: CashTransactionType;
          category: string;
          description: string;
          amount: number;
          transaction_date: string;
          created_by: string | null;
          payment_id: string | null;
          appointment_id: string | null;
          created_at: string;
        },
        {
          id?: string;
          type: CashTransactionType;
          category: string;
          description: string;
          amount: number;
          transaction_date?: string;
          created_by?: string | null;
          payment_id?: string | null;
          appointment_id?: string | null;
          created_at?: string;
        }
      >;
      payment_receipts: TableSchema<
        {
          id: string;
          receipt_number: string;
          payment_id: string;
          appointment_id: string | null;
          client_id: string | null;
          studio_name: string;
          studio_phone: string | null;
          client_name: string;
          client_cpf_masked: string | null;
          client_phone: string | null;
          client_contact_channel: string;
          service_name: string;
          appointment_date: string | null;
          appointment_time: string | null;
          payment_method: string;
          payment_type: string;
          payment_status: string;
          amount_paid: number;
          amount_pending: number;
          total_amount: number;
          notes: string | null;
          paid_at: string;
          issued_by: string | null;
          issued_at: string;
          created_at: string;
        },
        {
          id?: string;
          receipt_number: string;
          payment_id: string;
          appointment_id?: string | null;
          client_id?: string | null;
          studio_name?: string;
          studio_phone?: string | null;
          client_name: string;
          client_cpf_masked?: string | null;
          client_phone?: string | null;
          client_contact_channel?: string;
          service_name: string;
          appointment_date?: string | null;
          appointment_time?: string | null;
          payment_method: string;
          payment_type: string;
          payment_status?: string;
          amount_paid: number;
          amount_pending?: number;
          total_amount: number;
          notes?: string | null;
          paid_at: string;
          issued_by?: string | null;
          issued_at?: string;
          created_at?: string;
        }
      >;
      push_subscriptions: TableSchema<
        {
          id: string;
          user_id: string;
          role: string;
          audience_role: 'client' | 'admin';
          device_fingerprint: string;
          device_type: string;
          device_label: string;
          endpoint: string;
          p256dh: string;
          auth: string;
          is_enabled: boolean;
          sound_enabled: boolean;
          preferences: Json;
          user_agent: string | null;
          last_seen_at: string;
          last_push_success_at: string | null;
          last_push_error: string | null;
          verified_at: string;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          user_id: string;
          role?: string;
          audience_role?: 'client' | 'admin';
          device_fingerprint: string;
          device_type: string;
          device_label: string;
          endpoint: string;
          p256dh: string;
          auth: string;
          is_enabled?: boolean;
          sound_enabled?: boolean;
          preferences?: Json;
          user_agent?: string | null;
          last_seen_at?: string;
          verified_at?: string;
          last_push_success_at?: string | null;
          last_push_error?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      gmail_push_bot_queue: TableSchema<
        {
          id: string;
          bot_flow: BotFlow;
          target_scope: 'client_user' | 'admin_only' | 'both';
          recipient_user_id: string | null;
          recipient_email: string | null;
          recipient_name: string | null;
          subject: string;
          email_body_text: string;
          email_body_html: string | null;
          push_title: string;
          push_body: string;
          push_category: string;
          action_url: string | null;
          payload: Json;
          dedupe_key: string | null;
          status: 'queued' | 'processing' | 'sent' | 'failed' | 'cancelled';
          attempts: number;
          max_attempts: number;
          next_attempt_at: string;
          processed_at: string | null;
          last_error: string | null;
          created_at: string;
        },
        {
          id?: string;
          bot_flow: BotFlow;
          target_scope?: 'client_user' | 'admin_only' | 'both';
          recipient_user_id?: string | null;
          recipient_email?: string | null;
          recipient_name?: string | null;
          subject: string;
          email_body_text: string;
          email_body_html?: string | null;
          push_title: string;
          push_body: string;
          push_category?: string;
          action_url?: string | null;
          payload?: Json;
          dedupe_key?: string | null;
          status?: 'queued' | 'processing' | 'sent' | 'failed' | 'cancelled';
          attempts?: number;
          max_attempts?: number;
          next_attempt_at?: string;
          processed_at?: string | null;
          last_error?: string | null;
          created_at?: string;
        }
      >;
      gmail_push_bot_logs: TableSchema<
        {
          id: string;
          queue_id: string | null;
          bot_flow: string;
          channel: 'gmail' | 'push' | 'bot_engine';
          target_scope: string;
          recipient_label: string | null;
          status: 'sent' | 'skipped' | 'failed';
          detail: string | null;
          created_at: string;
        },
        {
          id?: string;
          queue_id?: string | null;
          bot_flow: string;
          channel: 'gmail' | 'push' | 'bot_engine';
          target_scope: string;
          recipient_label?: string | null;
          status: 'sent' | 'skipped' | 'failed';
          detail?: string | null;
          created_at?: string;
        }
      >;
      bot_automation_settings: TableSchema<
        {
          id: string;
          bot_enabled: boolean;
          sender_name: string;
          email_signature: string;
          send_access_codes: boolean;
          send_booking_confirmations: boolean;
          send_booking_reminders: boolean;
          reminder_hours_before: number;
          send_late_suspension_alerts: boolean;
          send_deadline_cancellation_alerts: boolean;
          send_direct_message_alerts: boolean;
          send_payment_receipt_alerts: boolean;
          template_reminder_title: string;
          template_reminder_body: string;
          template_suspended_title: string;
          template_suspended_body: string;
          template_deadline_cancelled_title: string;
          template_deadline_cancelled_body: string;
          updated_at: string;
          updated_by: string | null;
        },
        {
          id?: string;
          bot_enabled?: boolean;
          sender_name?: string;
          email_signature?: string;
          send_access_codes?: boolean;
          send_booking_confirmations?: boolean;
          send_booking_reminders?: boolean;
          reminder_hours_before?: number;
          send_late_suspension_alerts?: boolean;
          send_deadline_cancellation_alerts?: boolean;
          send_direct_message_alerts?: boolean;
          send_payment_receipt_alerts?: boolean;
          template_reminder_title?: string;
          template_reminder_body?: string;
          template_suspended_title?: string;
          template_suspended_body?: string;
          template_deadline_cancelled_title?: string;
          template_deadline_cancelled_body?: string;
          updated_at?: string;
          updated_by?: string | null;
        }
      >;
      client_access_codes: TableSchema<
        {
          id: string;
          user_id: string;
          purpose: 'first_login' | 'password_reset';
          code_hash: string;
          attempts: number;
          max_attempts: number;
          expires_at: string;
          verified_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          user_id: string;
          purpose: 'first_login' | 'password_reset';
          code_hash: string;
          attempts?: number;
          max_attempts?: number;
          expires_at: string;
          verified_at?: string | null;
          created_at?: string;
        }
      >;
      legal_documents: TableSchema<
        {
          id: string;
          doc_type: 'lgpd_terms' | 'privacy_policy' | string;
          version: string;
          title: string;
          content: string;
          is_current: boolean;
          published_at: string;
          created_at: string;
        },
        {
          id?: string;
          doc_type: string;
          version: string;
          title: string;
          content: string;
          is_current?: boolean;
          published_at?: string;
          created_at?: string;
        }
      >;
      privacy_policy_clauses: TableSchema<
        {
          id: string;
          clause_code: string;
          clause_number: number;
          title: string;
          summary: string;
          full_text: string;
          is_active: boolean;
          created_at: string;
        },
        {
          id?: string;
          clause_code: string;
          clause_number: number;
          title: string;
          summary: string;
          full_text: string;
          is_active?: boolean;
          created_at?: string;
        }
      >;
      direct_conversations: TableSchema<
        {
          id: string;
          client_id: string | null;
          admin_id: string;
          client_name_snapshot: string;
          client_account_deleted: boolean;
          client_deleted_at: string | null;
          last_message_preview: string | null;
          last_message_at: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          client_id?: string | null;
          admin_id: string;
          client_name_snapshot?: string;
          client_account_deleted?: boolean;
          client_deleted_at?: string | null;
          last_message_preview?: string | null;
          last_message_at?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      direct_messages: TableSchema<
        {
          id: string;
          conversation_id: string;
          sender_id: string | null;
          sender_role: 'client' | 'admin' | 'owner' | string;
          sender_name_snapshot: string;
          content: string;
          is_read_by_recipient: boolean;
          read_at: string | null;
          read_by_client_at: string | null;
          read_by_admin_at: string | null;
          deleted_for_client_at: string | null;
          deleted_for_admin_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          conversation_id: string;
          sender_id?: string | null;
          sender_role: string;
          sender_name_snapshot?: string;
          content: string;
          is_read_by_recipient?: boolean;
          read_at?: string | null;
          read_by_client_at?: string | null;
          read_by_admin_at?: string | null;
          deleted_for_client_at?: string | null;
          deleted_for_admin_at?: string | null;
          created_at?: string;
        }
      >;
      identity_restrictions: TableSchema<
        {
          id: string;
          restriction_type: 'banned' | 'blocked_temporary' | 'blocked_indefinite' | string;
          cpf_hash: string | null;
          phone_hash: string | null;
          email_hash: string | null;
          violated_clause_code: string | null;
          violated_clause_title: string | null;
          violated_clause_summary: string | null;
          clause_title_snapshot: string | null;
          clause_summary_snapshot: string | null;
          admin_note: string | null;
          created_by: string | null;
          restricted_by: string | null;
          source_profile_id: string | null;
          expires_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          restriction_type: string;
          cpf_hash?: string | null;
          phone_hash?: string | null;
          email_hash?: string | null;
          violated_clause_code?: string | null;
          violated_clause_title?: string | null;
          violated_clause_summary?: string | null;
          clause_title_snapshot?: string | null;
          clause_summary_snapshot?: string | null;
          admin_note?: string | null;
          created_by?: string | null;
          restricted_by?: string | null;
          source_profile_id?: string | null;
          expires_at?: string | null;
          created_at?: string;
        }
      >;
      maintenance_reminders: TableSchema<
        {
          id: string;
          appointment_id: string;
          client_id: string;
          service_id: string;
          due_date: string;
          status: MaintenanceReminderStatus;
          sent_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          appointment_id: string;
          client_id: string;
          service_id: string;
          due_date: string;
          status?: MaintenanceReminderStatus;
          sent_at?: string | null;
          created_at?: string;
        }
      >;
      waitlist_entries: TableSchema<
        {
          id: string;
          client_id: string;
          service_id: string;
          desired_date: string;
          desired_period: WaitlistPeriod;
          status: WaitlistStatus;
          notified_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          client_id: string;
          service_id: string;
          desired_date: string;
          desired_period?: WaitlistPeriod;
          status?: WaitlistStatus;
          notified_at?: string | null;
          created_at?: string;
        }
      >;
      client_technical_sheets: TableSchema<
        {
          id: string;
          client_id: string;
          preferred_shape: string | null;
          preferred_gel_brand: string | null;
          preferred_gel_shade: string | null;
          nail_plate_type: string | null;
          allergies_sensitivities: string | null;
          last_service_notes: string | null;
          updated_by: string | null;
          updated_at: string;
        },
        {
          id?: string;
          client_id: string;
          preferred_shape?: string | null;
          preferred_gel_brand?: string | null;
          preferred_gel_shade?: string | null;
          nail_plate_type?: string | null;
          allergies_sensitivities?: string | null;
          last_service_notes?: string | null;
          updated_by?: string | null;
          updated_at?: string;
        }
      >;
      bot_health_state: TableSchema<
        {
          channel: BotHealthChannel;
          consecutive_failures: number;
          alert_threshold: number;
          last_success_at: string | null;
          last_failure_at: string | null;
          last_error_message: string | null;
          alert_active: boolean;
          last_owner_alert_at: string | null;
          updated_at: string;
        },
        {
          channel: BotHealthChannel;
          consecutive_failures?: number;
          alert_threshold?: number;
          last_success_at?: string | null;
          last_failure_at?: string | null;
          last_error_message?: string | null;
          alert_active?: boolean;
          last_owner_alert_at?: string | null;
          updated_at?: string;
        }
      >;
      security_rate_limits: TableSchema<
        {
          bucket_key: string;
          action_name: string;
          hit_count: number;
          window_started_at: string;
          locked_until: string | null;
          consecutive_lockouts: number;
          updated_at: string;
        },
        {
          bucket_key: string;
          action_name: string;
          hit_count?: number;
          window_started_at?: string;
          locked_until?: string | null;
          consecutive_lockouts?: number;
          updated_at?: string;
        },
        {
          bucket_key?: string;
          action_name?: string;
          hit_count?: number;
          window_started_at?: string;
          locked_until?: string | null;
          consecutive_lockouts?: number;
          updated_at?: string;
        }
      >;
      client_experience_config: TableSchema<
        {
          id: string;
          singleton_key: 'default';
          loyalty_config: Json;
          retention_and_booking_config: Json;
          showcase_and_dashboard_config: Json;
          updated_by: string | null;
          updated_at: string;
        },
        {
          id?: string;
          singleton_key?: 'default';
          loyalty_config?: Json;
          retention_and_booking_config?: Json;
          showcase_and_dashboard_config?: Json;
          updated_by?: string | null;
          updated_at?: string;
        },
        {
          singleton_key?: 'default';
          loyalty_config?: Json;
          retention_and_booking_config?: Json;
          showcase_and_dashboard_config?: Json;
          updated_by?: string | null;
          updated_at?: string;
        }
      >;
      loyalty_programs: TableSchema<
        {
          id: string;
          title: string;
          target_appointments: number;
          reward_description: string;
          is_active: boolean;
          updated_at: string;
        },
        {
          id?: string;
          title?: string;
          target_appointments?: number;
          reward_description?: string;
          is_active?: boolean;
          updated_at?: string;
        },
        {
          title?: string;
          target_appointments?: number;
          reward_description?: string;
          is_active?: boolean;
          updated_at?: string;
        }
      >;
      loyalty_transactions: TableSchema<
        {
          id: string;
          client_id: string;
          appointment_id: string | null;
          points_earned: number;
          transaction_type: LoyaltyTransactionType;
          notes: string | null;
          created_at: string;
        },
        {
          id?: string;
          client_id: string;
          appointment_id?: string | null;
          points_earned?: number;
          transaction_type?: LoyaltyTransactionType;
          notes?: string | null;
          created_at?: string;
        },
        {
          client_id?: string;
          appointment_id?: string | null;
          points_earned?: number;
          transaction_type?: LoyaltyTransactionType;
          notes?: string | null;
          created_at?: string;
        }
      >;
      reviews: TableSchema<
        {
          id: string;
          appointment_id: string;
          client_id: string | null;
          rating: number;
          comment: string | null;
          is_published: boolean;
          created_at: string;
        },
        {
          id?: string;
          appointment_id: string;
          client_id?: string | null;
          rating: number;
          comment?: string | null;
          is_published?: boolean;
          created_at?: string;
        },
        {
          appointment_id?: string;
          client_id?: string | null;
          rating?: number;
          comment?: string | null;
          is_published?: boolean;
          created_at?: string;
        }
      >;
      inventory_items: TableSchema<
        {
          id: string;
          name: string;
          sku: string | null;
          unit: string;
          current_stock: number;
          min_stock: number;
          is_active: boolean;
          notes: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          name: string;
          sku?: string | null;
          unit?: string;
          current_stock?: number;
          min_stock?: number;
          is_active?: boolean;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
        },
        {
          name?: string;
          sku?: string | null;
          unit?: string;
          current_stock?: number;
          min_stock?: number;
          is_active?: boolean;
          notes?: string | null;
          created_at?: string;
          updated_at?: string;
        }
      >;
      inventory_movements: TableSchema<
        {
          id: string;
          item_id: string;
          movement_type: InventoryMovementType;
          quantity: number;
          notes: string | null;
          created_by: string | null;
          created_at: string;
        },
        {
          id?: string;
          item_id: string;
          movement_type?: InventoryMovementType;
          quantity?: number;
          notes?: string | null;
          created_by?: string | null;
          created_at?: string;
        },
        {
          item_id?: string;
          movement_type?: InventoryMovementType;
          quantity?: number;
          notes?: string | null;
          created_by?: string | null;
          created_at?: string;
        }
      >;
      business_goals: TableSchema<
        {
          month_key: string;
          revenue_goal: number;
          appointments_goal: number;
          notes: string;
          updated_at: string;
        },
        {
          month_key: string;
          revenue_goal?: number;
          appointments_goal?: number;
          notes?: string;
          updated_at?: string;
        },
        {
          month_key?: string;
          revenue_goal?: number;
          appointments_goal?: number;
          notes?: string;
          updated_at?: string;
        }
      >;
      system_backup_settings: TableSchema<
        {
          id: number;
          enabled: boolean;
          frequency: 'daily' | 'weekly' | 'monthly';
          scheduled_time: string;
          timezone: string;
          day_of_week: number | null;
          day_of_month: number | null;
          retention_count: number;
          notify_on_success: boolean;
          notify_on_failure: boolean;
          storage_provider?: string;
          last_run_at: string | null;
          next_run_at: string | null;
          last_status: 'success' | 'error' | 'running' | null;
          last_error: string | null;
          updated_by: string | null;
          updated_at: string;
        },
        {
          id?: number;
          enabled?: boolean;
          frequency?: 'daily' | 'weekly' | 'monthly';
          scheduled_time?: string;
          timezone?: string;
          day_of_week?: number | null;
          day_of_month?: number | null;
          retention_count?: number;
          notify_on_success?: boolean;
          notify_on_failure?: boolean;
          storage_provider?: string;
          last_run_at?: string | null;
          next_run_at?: string | null;
          last_status?: 'success' | 'error' | 'running' | null;
          last_error?: string | null;
          updated_by?: string | null;
          updated_at?: string;
        },
        {
          id?: number;
          enabled?: boolean;
          frequency?: 'daily' | 'weekly' | 'monthly';
          scheduled_time?: string;
          timezone?: string;
          day_of_week?: number | null;
          day_of_month?: number | null;
          retention_count?: number;
          notify_on_success?: boolean;
          notify_on_failure?: boolean;
          storage_provider?: string;
          last_run_at?: string | null;
          next_run_at?: string | null;
          last_status?: 'success' | 'error' | 'running' | null;
          last_error?: string | null;
          updated_by?: string | null;
          updated_at?: string;
        }
      >;
      system_backup_snapshots: TableSchema<
        {
          id: string;
          file_name: string;
          magic?: string;
          app_id?: string;
          origin: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          storage_provider?: string;
          format_version: number;
          file_size_bytes: number;
          checksum_sha256: string;
          hmac_signature: string;
          modules_included: Json;
          record_counts: Json;
          total_records: number;
          envelope_json?: string;
          backup_envelope?: Json;
          created_by: string | null;
          created_by_email: string | null;
          created_at: string;
        },
        {
          id?: string;
          file_name: string;
          magic?: string;
          app_id?: string;
          origin: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          storage_provider?: string;
          format_version?: number;
          file_size_bytes: number;
          checksum_sha256: string;
          hmac_signature: string;
          modules_included?: Json;
          record_counts?: Json;
          total_records?: number;
          envelope_json?: string;
          backup_envelope?: Json;
          created_by?: string | null;
          created_by_email?: string | null;
          created_at?: string;
        },
        {
          file_name?: string;
          magic?: string;
          app_id?: string;
          origin?: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          storage_provider?: string;
          format_version?: number;
          file_size_bytes?: number;
          checksum_sha256?: string;
          hmac_signature?: string;
          modules_included?: Json;
          record_counts?: Json;
          total_records?: number;
          envelope_json?: string;
          backup_envelope?: Json;
          created_by?: string | null;
          created_by_email?: string | null;
        }
      >;
      system_backup_logs: TableSchema<
        {
          id: string;
          operation_type: 'backup' | 'restore';
          origin: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          status: 'running' | 'success' | 'error';
          storage_provider?: string | null;
          snapshot_id?: string | null;
          file_name: string | null;
          file_size_bytes: number | null;
          format_version: number;
          checksum_sha256: string | null;
          modules_included: Json;
          record_counts: Json;
          total_records: number;
          pre_restore_snapshot_id?: string | null;
          error_message: string | null;
          executed_by: string | null;
          executed_by_email: string | null;
          created_at: string;
          completed_at: string | null;
        },
        {
          id?: string;
          operation_type: 'backup' | 'restore';
          origin: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          status: 'running' | 'success' | 'error';
          storage_provider?: string | null;
          snapshot_id?: string | null;
          file_name?: string | null;
          file_size_bytes?: number | null;
          format_version?: number;
          checksum_sha256?: string | null;
          modules_included?: Json;
          record_counts?: Json;
          total_records?: number;
          pre_restore_snapshot_id?: string | null;
          error_message?: string | null;
          executed_by?: string | null;
          executed_by_email?: string | null;
          created_at?: string;
          completed_at?: string | null;
        },
        {
          operation_type?: 'backup' | 'restore';
          origin?: 'manual' | 'scheduled' | 'pre_restore' | 'imported' | 'uploaded';
          status?: 'running' | 'success' | 'error';
          storage_provider?: string | null;
          snapshot_id?: string | null;
          file_name?: string | null;
          file_size_bytes?: number | null;
          format_version?: number;
          checksum_sha256?: string | null;
          modules_included?: Json;
          record_counts?: Json;
          total_records?: number;
          pre_restore_snapshot_id?: string | null;
          error_message?: string | null;
          executed_by?: string | null;
          executed_by_email?: string | null;
          completed_at?: string | null;
        }
      >;
    };
    Views: Record<string, never>;
    Functions: {
      compute_next_backup_run_at: {
        Args: {
          p_frequency: string;
          p_scheduled_time: string;
          p_timezone: string;
          p_day_of_week: number;
          p_day_of_month: number;
          p_from?: string;
        };
        Returns: string;
      };
      system_backup_module_map: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      system_backup_table_order: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      system_backup_normalize_row: {
        Args: { p_table: string; p_row: Json };
        Returns: Json;
      };
      admin_get_backup_config_and_logs: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      admin_save_backup_schedule: {
        Args: {
          p_enabled: boolean;
          p_frequency?: string;
          p_scheduled_time?: string;
          p_timezone?: string;
          p_day_of_week?: number | null;
          p_day_of_month?: number | null;
          p_retention_count?: number;
          p_notify_on_success?: boolean;
          p_notify_on_failure?: boolean;
        };
        Returns: Json;
      };
      admin_export_system_backup_snapshot: {
        Args: { p_modules?: string[] | null };
        Returns: Json;
      };
      admin_restore_system_backup_selective: {
        Args: {
          p_backup_data: Json;
          p_modules: string[];
          p_acting_admin_id?: string | null;
        };
        Returns: Json;
      };
      gatilho_backup_agendado: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_list_supabase_backups: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      admin_delete_supabase_backup: {
        Args: { p_snapshot_id: string };
        Returns: Json;
      };
      auto_resolve_related_notifications: {
        Args: {
          p_entity_type?: string | null;
          p_entity_id?: string | null;
          p_notification_code?: string | null;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      sync_resolved_notifications_for_user: {
        Args: { p_scope?: string };
        Returns: Json;
      };
      client_list_notifications_fast: {
        Args: { p_limit?: number };
        Returns: Json;
      };
      client_mark_notifications_read: {
        Args: { p_notification_id?: string | null };
        Returns: Json;
      };
      client_list_showcase_services_fast: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_public_whatsapp_config: {
        Args: Record<PropertyKey, never>;
        Returns: Record<string, unknown>;
      };
      enqueue_whatsapp_bot_reply: {
        Args: {
          p_event_type: string;
          p_reference_code: string;
          p_reply_text: string;
          p_related_entity_id?: string | null;
        };
        Returns: Record<string, unknown>;
      };
      bot_resolve_inbound_context: {
        Args: {
          p_sender_phone: string;
          p_inbound_text: string;
          p_wa_message_id?: string | null;
          p_provider?: string;
        };
        Returns: Record<string, unknown>;
      };
      admin_get_whatsapp_bot_dashboard: {
        Args: Record<PropertyKey, never>;
        Returns: Record<string, unknown>;
      };
      admin_save_whatsapp_full_config: {
        Args: {
          p_phone_whatsapp: string;
          p_whatsapp_official_link: string;
          p_whatsapp_link_strategy: string;
          p_whatsapp_bot_enabled: boolean;
          p_whatsapp_bot_mode: string;
          p_require_whatsapp_first_login: boolean;
          p_allow_whatsapp_password_reset: boolean;
          p_whatsapp_otp_expiry_minutes: number;
          p_instagram_handle?: string | null;
        };
        Returns: Record<string, unknown>;
      };
      get_or_prepare_preregistration_token: {
        Args: { p_pre_client_id: string };
        Returns: Record<string, unknown>;
      };
      admin_get_appointment_reminder_payload: {
        Args: { p_appointment_id: string };
        Returns: Record<string, unknown>;
      };
      jwt_role: {
        Args: Record<PropertyKey, never>;
        Returns: string | null;
      };
      current_profile_role: {
        Args: Record<PropertyKey, never>;
        Returns: string | null;
      };
      is_owner: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      is_owner_or_admin: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      is_admin_or_owner: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      derive_period: {
        Args: { p_start_time: string };
        Returns: ServicePeriod;
      };
      generate_booking_code: {
        Args: Record<PropertyKey, never>;
        Returns: string;
      };
      get_available_slots: {
        Args: { p_date: string; p_service_id: string };
        Returns: {
          start_time: string;
          end_time: string;
          period: ServicePeriod;
        }[];
      };
      create_appointment: {
        Args: {
          p_client_id: string;
          p_service_id: string;
          p_appointment_date: string;
          p_start_time: string;
          p_notes?: string | null;
          p_booking_origin?: AppointmentBookingOrigin;
          p_rescheduled_from_id?: string | null;
        };
        Returns: Json;
      };
      cancel_appointment_with_deadline_check: {
        Args: {
          p_appointment_id: string;
          p_client_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      admin_upsert_appointment: {
        Args: {
          p_appointment_id: string | null;
          p_client_id: string;
          p_service_id: string | null;
          p_service_name: string;
          p_price: number;
          p_duration_minutes: number;
          p_appointment_date: string;
          p_start_time: string;
          p_end_time?: string | null;
          p_status?: string;
          p_notes?: string | null;
          p_cancellation_reason?: string | null;
        };
        Returns: Json;
      };
      admin_update_business_settings: {
        Args: {
          p_studio_name?: string | null;
          p_phone_whatsapp?: string | null;
          p_whatsapp_mode?: string | null;
          p_late_tolerance_minutes?: number | null;
          p_cancellation_limit_hours?: number | null;
          p_slot_interval_minutes?: number | null;
          p_morning_start?: string | null;
          p_morning_end?: string | null;
          p_afternoon_start?: string | null;
          p_afternoon_end?: string | null;
          p_night_start?: string | null;
          p_night_end?: string | null;
        };
        Returns: Json;
      };
      sync_overdue_appointments: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      admin_create_appointment: {
        Args: {
          p_client_id?: string | null;
          p_pre_registered_client_id?: string | null;
          p_service_id?: string | null;
          p_service_name?: string | null;
          p_price?: number | null;
          p_duration_minutes?: number | null;
          p_appointment_date: string;
          p_start_time: string;
          p_end_time?: string | null;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      request_suspended_renewal: {
        Args: {
          p_appointment_id: string;
          p_justification?: string | null;
        };
        Returns: Json;
      };
      admin_decide_renewal: {
        Args: {
          p_renewal_request_id: string;
          p_decision: 'reschedule_late' | 'require_new_booking';
          p_new_date?: string | null;
          p_new_start_time?: string | null;
          p_admin_note?: string | null;
        };
        Returns: Json;
      };
      client_book_replacing_suspended: {
        Args: {
          p_service_id: string;
          p_client_id?: string;
          p_appointment_date?: string;
          p_start_time?: string;
          p_notes?: string | null;
          p_suspended_appointment_id?: string;
          p_new_date?: string;
          p_new_start_time?: string;
          p_new_period?: string;
        };
        Returns: Json;
      };
      client_reschedule_appointment: {
        Args: {
          p_appointment_id: string;
          p_new_date: string;
          p_new_start_time: string;
          p_new_period: string;
        };
        Returns: Json;
      };
      client_request_renewal: {
        Args: {
          p_appointment_id: string;
          p_note?: string | null;
        };
        Returns: Json;
      };
      admin_decide_renewal_request: {
        Args: {
          p_renewal_request_id: string;
          p_decision: string;
          p_new_date?: string | null;
          p_new_start_time?: string | null;
          p_new_period?: string | null;
          p_admin_note?: string | null;
        };
        Returns: Json;
      };
      admin_create_pre_registered_client: {
        Args: {
          p_first_name: string;
          p_contact_channel?: PreRegistrationContactChannel;
          p_phone?: string | null;
        };
        Returns: Json;
      };
      admin_create_pre_registered_client_safe: {
        Args: {
          p_full_name: string;
          p_channel: string;
          p_phone?: string | null;
          p_instagram_handle?: string | null;
          p_notes?: string | null;
          p_allow_banned_phone_override?: boolean | null;
        };
        Returns: Json;
      };
      admin_check_preregistration_phone_restriction: {
        Args: {
          p_phone: string;
        };
        Returns: Json;
      };
      check_client_login_moderation_status: {
        Args: {
          p_identifier: string;
        };
        Returns: Json;
      };
      validate_signup_identity_restrictions: {
        Args: {
          p_full_name: string;
          p_phone: string | null;
          p_email: string | null;
          p_cpf?: string | null;
        };
        Returns: Json;
      };
      claim_pre_registered_account: {
        Args: {
          p_token_hash: string;
          p_new_user_id: string;
        };
        Returns: Json;
      };
      complete_preregistration_conversion: {
        Args: {
          p_token: string;
          p_client_id?: string | null;
        };
        Returns: Json;
      };
      register_client_signup_notification: {
        Args: {
          p_client_id: string;
          p_origin?: string;
          p_pre_client_name?: string | null;
          p_migrated_appointments_count?: number;
        };
        Returns: Json;
      };
      admin_list_pre_registered_clients_fast: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_list_notifications_fast: {
        Args: {
          p_limit?: number;
        };
        Returns: Json;
      };
      admin_check_team_invite_email: {
        Args: {
          p_email: string;
        };
        Returns: Json;
      };
      sync_and_archive_admin_invites: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_create_team_invite: {
        Args: {
          p_actor_id: string;
          p_invited_name: string;
          p_invited_email: string;
          p_invited_phone?: string | null;
          p_access_level: string;
          p_permissions?: Json | null;
          p_expires_in_hours?: number;
        };
        Returns: Json;
      };
      admin_list_team_and_invites_fast: {
        Args: {
          p_actor_id?: string | null;
        };
        Returns: Json;
      };
      admin_update_invite_or_admin_permissions: {
        Args: {
          p_actor_id: string;
          p_target_type: string;
          p_target_id: string;
          p_access_level: string;
          p_permissions?: Json | null;
        };
        Returns: Json;
      };
      admin_revoke_team_invite: {
        Args: {
          p_actor_id: string;
          p_invite_id: string;
        };
        Returns: Json;
      };
      admin_set_team_member_status: {
        Args: {
          p_actor_id: string;
          p_member_id: string;
          p_active: boolean;
        };
        Returns: Json;
      };
      public_validate_admin_invite_token: {
        Args: {
          p_token: string;
        };
        Returns: Json;
      };
      normalize_admin_permissions: {
        Args: {
          p_access_level: string;
          p_permissions?: Json | null;
        };
        Returns: Json;
      };
      admin_has_permission: {
        Args: {
          p_module: string;
        };
        Returns: boolean;
      };
      admin_mark_notifications_read: {
        Args: {
          p_notification_id?: string | null;
        };
        Returns: Json;
      };
      is_valid_cpf: {
        Args: {
          p_cpf: string;
        };
        Returns: boolean;
      };
      book_from_missed_deadline_queue: {
        Args: {
          p_client_id: string;
          p_previous_appointment_id: string;
          p_service_id: string;
          p_appointment_date: string;
          p_start_time: string;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      get_dashboard_metrics: {
        Args: {
          p_start_date: string;
          p_end_date: string;
        };
        Returns: Json;
      };
      admin_reschedule_appointment: {
        Args: {
          p_appointment_id: string;
          p_new_date: string;
          p_new_start_time: string;
          p_new_period: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      admin_cancel_appointment: {
        Args: {
          p_appointment_id: string;
          p_cancel_type?: 'cancelled_by_admin' | 'no_show';
          p_reason?: string | null;
        };
        Returns: Json;
      };
      issue_payment_receipt: {
        Args: {
          p_payment_id: string;
        };
        Returns: Json;
      };
      upsert_push_subscription: {
        Args: {
          p_device_fingerprint: string;
          p_device_type: string;
          p_device_label: string;
          p_endpoint: string;
          p_p256dh: string;
          p_auth: string;
          p_preferences?: Json | null;
          p_sound_enabled?: boolean | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      update_device_notification_settings: {
        Args: {
          p_device_fingerprint: string;
          p_is_enabled?: boolean | null;
          p_sound_enabled?: boolean | null;
          p_preferences?: Json | null;
        };
        Returns: Json;
      };
      remove_push_subscription: {
        Args: {
          p_endpoint: string;
        };
        Returns: boolean;
      };
      bind_push_subscription_isolated: {
        Args: {
          p_endpoint: string;
          p_p256dh: string;
          p_auth: string;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      unbind_push_subscription_on_logout: {
        Args: {
          p_endpoint: string;
        };
        Returns: Json;
      };
      is_client_allowed_notification_event: {
        Args: {
          p_event_type: string;
        };
        Returns: boolean;
      };
      get_my_access_verification_status: {
        Args: {
          p_device_fingerprint?: string | null;
        };
        Returns: Json;
      };
      verify_device_push_ready: {
        Args: {
          p_device_fingerprint: string;
          p_endpoint?: string | null;
        };
        Returns: Json;
      };
      server_check_user_device_push_ready: {
        Args: {
          p_user_id: string;
          p_device_fingerprint: string;
        };
        Returns: boolean;
      };
      get_app_data_versions: {
        Args: Record<string, never>;
        Returns: Json;
      };
      update_my_account_identity: {
        Args: {
          p_cpf?: string | null;
          p_phone?: string | null;
          p_full_name?: string | null;
        };
        Returns: Json;
      };
      admin_update_own_profile: {
        Args: {
          p_full_name: string | null;
          p_phone: string | null;
          p_cpf: string | null;
          p_email: string | null;
        };
        Returns: Json;
      };
      list_system_archives: {
        Args: {
          p_category?: string;
          p_search?: string | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: Json;
      };
      admin_soft_delete_appointment: {
        Args: {
          p_appointment_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      archive_and_erase_client_account: {
        Args: {
          p_client_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      get_my_notifications: {
        Args: {
          p_scope?: string;
          p_filter?: string;
          p_category?: string;
          p_search?: string | null;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: Json;
      };
      clear_quick_notifications_panel: {
        Args: Record<string, never>;
        Returns: number;
      };
      mark_notification_read: {
        Args: {
          p_notification_id?: string | null;
          p_mark_all?: boolean;
        };
        Returns: boolean;
      };
      get_notification_detail: {
        Args: {
          p_notification_id: string;
        };
        Returns: Json;
      };
      staff_list_system_archives: {
        Args: {
          p_actor: string;
          p_category?: string;
          p_search?: string | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: Json;
      };
      staff_get_my_notifications: {
        Args: {
          p_actor: string;
          p_scope?: string;
          p_filter?: string;
          p_category?: string;
          p_search?: string | null;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: Json;
      };
      staff_clear_quick_notifications_panel: {
        Args: {
          p_actor: string;
        };
        Returns: number;
      };
      staff_mark_notification_read: {
        Args: {
          p_actor: string;
          p_notification_id?: string | null;
          p_mark_all?: boolean;
        };
        Returns: boolean;
      };
      staff_get_notification_detail: {
        Args: {
          p_actor: string;
          p_notification_id: string;
        };
        Returns: Json;
      };
      staff_admin_soft_delete_appointment: {
        Args: {
          p_actor: string;
          p_appointment_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      sync_and_get_admin_pendencies: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      sync_and_list_admin_pendencies: {
        Args: {
          p_include_snoozed?: boolean;
        };
        Returns: Json;
      };
      client_list_pendencies_fast: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      client_delete_expired_pendency: {
        Args: {
          p_appointment_id: string;
        };
        Returns: Json;
      };
      get_studio_schedule_policies: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      enqueue_bot_notification: {
        Args: {
          p_bot_flow: string;
          p_target_scope?: string;
          p_recipient_user_id?: string | null;
          p_recipient_email?: string | null;
          p_recipient_name?: string | null;
          p_subject?: string | null;
          p_email_body_text?: string | null;
          p_push_title?: string | null;
          p_push_body?: string | null;
          p_push_category?: string | null;
          p_action_url?: string | null;
          p_payload?: Json;
          p_dedupe_key?: string | null;
        };
        Returns: string;
      };
      admin_snooze_pendencies_24h: {
        Args: {
          p_pendency_ids?: string[] | null;
        };
        Returns: Json;
      };
      admin_get_copyright_contract: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_sign_copyright_contract: {
        Args: {
          p_signature_data_url: string;
          p_accepted_terms?: boolean | null;
          p_signer_ip?: string | null;
          p_signer_user_agent?: string | null;
        };
        Returns: Json;
      };
      admin_dismiss_or_ack_pendency: {
        Args: {
          p_pendency_id: string;
        };
        Returns: Json;
      };
      admin_send_overdue_payment_reminder: {
        Args: {
          p_payment_id: string;
        };
        Returns: Json;
      };
      admin_snooze_pendency: {
        Args: {
          p_pendency_id: string;
          p_hours?: number;
        };
        Returns: Json;
      };
      admin_resolve_service_pendency: {
        Args: {
          p_appointment_id: string;
          p_final_status: string;
          p_payment_mode?: string | null;
          p_payment_method?: string | null;
          p_payment_type?: string | null;
          p_amount_paid?: number | null;
          p_due_date?: string | null;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      admin_settle_deferred_payment: {
        Args: {
          p_payment_id: string;
          p_action?: string;
          p_payment_method?: string | null;
          p_amount_paid?: number | null;
          p_new_due_date?: string | null;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      admin_list_selectable_clients: {
        Args: {
          p_search?: string | null;
          p_include_blocked?: boolean;
        };
        Returns: Json;
      };
      list_available_admins_for_client: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      send_direct_message: {
        Args: {
          p_client_id?: string | null;
          p_admin_id?: string | null;
          p_conversation_id?: string | null;
          p_content: string;
        };
        Returns: Json;
      };
      list_my_conversations: {
        Args: {
          p_search?: string | null;
        };
        Returns: Json;
      };
      get_conversation_messages: {
        Args: {
          p_conversation_id: string;
          p_limit?: number;
        };
        Returns: Json;
      };
      delete_message_for_me: {
        Args: {
          p_message_id: string;
        };
        Returns: Json;
      };
      check_identity_access: {
        Args: {
          p_email?: string | null;
          p_cpf?: string | null;
          p_phone?: string | null;
          p_mode?: string;
        };
        Returns: Json;
      };
      admin_delete_pre_registered_client: {
        Args: {
          p_pre_client_id: string;
          p_reason: string;
          p_cancel_future_appointments: boolean;
        };
        Returns: Json;
      };
      admin_set_client_block_status: {
        Args: {
          p_client_id: string;
          p_action: 'block_temporary' | 'block_indefinite' | 'unblock';
          p_reason: string | null;
          p_violated_clause: string | null;
          p_blocked_until: string | null;
          p_cancel_future_appointments: boolean;
        };
        Returns: Json;
      };
      admin_ban_and_erase_client: {
        Args: {
          p_client_id: string;
          p_reason: string;
          p_violated_clause: string | null;
        };
        Returns: Json;
      };
      get_my_whatsapp_verification_status: {
        Args: Record<string, never>;
        Returns: Json;
      };
      client_update_unverified_phone: {
        Args: {
          p_new_phone: string;
        };
        Returns: Json;
      };
      admin_list_pending_whatsapp_verifications: {
        Args: {
          p_search?: string | null;
        };
        Returns: Json;
      };
      admin_approve_whatsapp_verification: {
        Args: {
          p_verification_id: string;
          p_note?: string | null;
        };
        Returns: Json;
      };
      admin_update_whatsapp_verification_settings: {
        Args: {
          p_require_whatsapp_first_login: boolean;
          p_dispatch_mode: string;
          p_expiry_minutes: number;
        };
        Returns: Json;
      };
      get_eligible_push_targets: {
        Args: {
          p_target_scope: string;
          p_target_user_id?: string | null;
          p_category?: string;
        };
        Returns: {
          subscription_id: string;
          user_id: string;
          audience_role: string;
          endpoint: string;
          p256dh: string;
          auth: string;
          sound_enabled: boolean;
        }[];
      };
      set_my_ios_channel_preference: {
        Args: {
          p_channel: string;
        };
        Returns: Json;
      };
      enqueue_gmail_push_bot_event: {
        Args: {
          p_bot_flow: string;
          p_target_scope?: string;
          p_recipient_user_id?: string | null;
          p_recipient_email?: string | null;
          p_recipient_name?: string | null;
          p_subject?: string | null;
          p_email_body_text?: string | null;
          p_email_body_html?: string | null;
          p_push_title?: string | null;
          p_push_body?: string | null;
          p_push_category?: string;
          p_action_url?: string | null;
          p_payload?: Json;
          p_dedupe_key?: string | null;
        };
        Returns: Json;
      };
      claim_gmail_push_bot_batch: {
        Args: {
          p_limit?: number;
        };
        Returns: Record<string, unknown>[];
      };
      mark_gmail_push_bot_result: {
        Args: {
          p_queue_id: string;
          p_status: string;
          p_last_error?: string | null;
        };
        Returns: Json;
      };
      admin_get_gmail_push_bot_status: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_get_bot_settings: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_update_bot_settings: {
        Args: {
          p_settings: Json;
        };
        Returns: Json;
      };
      enqueue_gmail_push_bot_appointment_status: {
        Args: {
          p_appointment_id: string;
          p_flow: string;
        };
        Returns: string | null;
      };
      sync_and_enqueue_maintenance_reminders: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      sync_and_enqueue_24h_reminders: {
        Args: Record<PropertyKey, never>;
        Returns: number;
      };
      client_respond_attendance_confirmation: {
        Args: {
          p_appointment_id: string;
          p_action: string;
        };
        Returns: Json;
      };
      join_waitlist: {
        Args: {
          p_service_id: string | null;
          p_desired_date: string;
          p_desired_period?: string;
        };
        Returns: Json;
      };
      leave_waitlist: {
        Args: {
          p_waitlist_id: string;
        };
        Returns: boolean;
      };
      notify_waitlist_on_slot_release: {
        Args: {
          p_date: string;
          p_period?: string | null;
        };
        Returns: number;
      };
      admin_upsert_client_technical_sheet: {
        Args: {
          p_client_id: string;
          p_data: Json;
        };
        Returns: Json;
      };
      admin_get_agenda_grid: {
        Args: {
          p_start_date: string;
          p_end_date: string;
        };
        Returns: Json;
      };
      admin_get_monthly_closing: {
        Args: {
          p_year: number;
          p_month: number;
        };
        Returns: Json;
      };
      admin_get_available_closing_years: {
        Args: Record<string, never>;
        Returns: Json;
      };
      client_record_portal_visit: {
        Args: {
          p_device_hint?: string | null;
        };
        Returns: Json;
      };
      admin_list_clients_with_visits_fast: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_list_schedule_blocks_fast: {
        Args: Record<string, never>;
        Returns: Json;
      };
      cleanup_expired_schedule_blocks: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_list_commemorative_campaigns: {
        Args: Record<string, never>;
        Returns: Json;
      };
      admin_upsert_commemorative_campaign: {
        Args: {
          p_id?: string | null;
          p_title?: string | null;
          p_message?: string | null;
          p_holiday_key?: string | null;
          p_video_preset_id?: string | null;
          p_custom_video_url?: string | null;
          p_custom_video_storage_path?: string | null;
          p_starts_at?: string | null;
          p_ends_at?: string | null;
          p_is_active?: boolean | null;
          p_priority?: number | null;
          p_repeat_yearly?: boolean | null;
          p_reset_dismissals?: boolean | null;
        };
        Returns: Json;
      };
      admin_delete_commemorative_campaign: {
        Args: {
          p_campaign_id: string;
        };
        Returns: Json;
      };
      client_get_active_commemorative_campaign: {
        Args: Record<string, never>;
        Returns: Json;
      };
      client_dismiss_commemorative_campaign: {
        Args: {
          p_campaign_id: string;
        };
        Returns: Json;
      };
      admin_complete_appointment_strict: {
        Args: {
          p_appointment_id: string;
          p_payment_method: string;
          p_amount_paid?: number | null;
          p_actual_completion_date?: string | null;
          p_confirm_early_completion?: boolean;
          p_payment_due_date?: string | null;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      admin_revert_accidental_completion: {
        Args: {
          p_appointment_id: string;
          p_reason?: string;
        };
        Returns: Json;
      };
      record_bot_channel_outcome: {
        Args: {
          p_channel: string;
          p_success: boolean;
          p_error_message?: string | null;
        };
        Returns: Json;
      };
      admin_get_bot_health_alerts: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      check_and_increment_rate_limit: {
        Args: {
          p_bucket_key: string;
          p_action_name: string;
          p_max_hits: number;
          p_window_seconds: number;
          p_lock_seconds?: number;
          p_progressive?: boolean;
        };
        Returns: Json;
      };
      reset_rate_limit_bucket: {
        Args: { p_bucket_key: string };
        Returns: void;
      };
      verify_client_access_code_atomic: {
        Args: {
          p_user_id: string;
          p_purpose: 'first_login' | 'password_reset';
          p_code_hash: string;
        };
        Returns: Json;
      };
      verify_admin_2fa_code_atomic: {
        Args: {
          p_verification_id: string;
          p_user_id: string;
          p_code_hash: string;
        };
        Returns: Json;
      };
      admin_delete_appointment: {
        Args: {
          p_appointment_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      admin_get_cash_overview: {
        Args: {
          p_start_date?: string | null;
          p_end_date?: string | null;
        };
        Returns: Json;
      };
      client_cancel_appointment: {
        Args: {
          p_appointment_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      get_public_client_experience_config: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_update_client_experience_config: {
        Args: {
          p_section: 'loyalty_config' | 'retention_and_booking_config' | 'showcase_and_dashboard_config' | 'all';
          p_payload: Json;
        };
        Returns: Json;
      };
      get_my_loyalty_summary: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_manage_loyalty_program: {
        Args: { p_config: Json };
        Returns: Json;
      };
      admin_redeem_client_loyalty_reward: {
        Args: {
          p_client_id: string;
          p_notes?: string | null;
        };
        Returns: Json;
      };
      client_submit_review: {
        Args: {
          p_appointment_id: string;
          p_rating: number;
          p_comment?: string | null;
          p_is_public?: boolean;
        };
        Returns: Json;
      };
      get_pending_review_appointments: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_public_reviews: {
        Args: { p_limit?: number | null };
        Returns: Json;
      };
      public_list_service_reviews_fast: {
        Args: {
          p_service_id?: string | null;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      client_list_own_history_fast: {
        Args: { p_limit?: number | null };
        Returns: Json;
      };
      client_delete_own_history_item: {
        Args: { p_appointment_id: string };
        Returns: Json;
      };
      admin_list_client_history_fast: {
        Args: {
          p_client_id: string;
          p_limit?: number | null;
        };
        Returns: Json;
      };
      admin_delete_client_history_item: {
        Args: {
          p_appointment_id: string;
          p_remove_financial_entry?: boolean;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      check_inventory_alerts: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_upsert_business_goal: {
        Args: {
          p_year: number;
          p_month: number;
          p_revenue_goal: number;
          p_appointments_goal: number;
        };
        Returns: Json;
      };
      admin_get_business_goal_progress: {
        Args: {
          p_year: number;
          p_month: number;
        };
        Returns: Json;
      };
      admin_send_client_reactivation: {
        Args: {
          p_client_id: string;
          p_custom_subject?: string | null;
          p_custom_message?: string | null;
        };
        Returns: Json;
      };
      export_user_data: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      anonymize_my_account: {
        Args: { p_confirm_text: string };
        Returns: Json;
      };
      owner_export_operational_backup: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_fast_boot_context: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_working_days_config: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_save_working_days_config: {
        Args: {
          p_days: Json;
        };
        Returns: Json;
      };
      assert_working_day_and_time: {
        Args: {
          p_date: string;
          p_start_time?: string | null;
          p_end_time?: string | null;
        };
        Returns: undefined;
      };
      get_public_studio_contact_links: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_client_code_delivery_policy: {
        Args: {
          p_user_id: string;
          p_device_fingerprint?: string | null;
          p_browser_supports_push?: boolean;
        };
        Returns: Json;
      };
      get_public_showcase_catalog: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      admin_update_service_visibility: {
        Args: {
          p_service_id: string;
          p_is_published?: boolean | null;
          p_is_featured?: boolean | null;
        };
        Returns: Json;
      };
      get_day_schedule_slots_detailed: {
        Args: {
          p_date: string;
          p_service_id?: string | null;
        };
        Returns: Json;
      };
      admin_list_archived_appointments: {
        Args: {
          p_limit?: number | null;
        };
        Returns: Json;
      };
      admin_list_active_appointments_fast: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      is_appointment_finalized_for_archive: {
        Args: {
          p_status: string | null;
        };
        Returns: boolean;
      };
      get_server_clock_context: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_help_center_topics: {
        Args: {
          p_scope?: string;
        };
        Returns: Json;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

export type PublicSchema = Database['public'];
export type TableName = keyof PublicSchema['Tables'];
export type TableRow<T extends TableName> = PublicSchema['Tables'][T]['Row'];
export type TableInsert<T extends TableName> = PublicSchema['Tables'][T]['Insert'];
export type TableUpdate<T extends TableName> = PublicSchema['Tables'][T]['Update'];
