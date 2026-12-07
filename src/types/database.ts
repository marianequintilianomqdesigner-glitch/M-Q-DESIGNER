/**
 * Contrato de tipagem do banco de dados Supabase — Mariane Quintiliano | Nail Designer.
 * Inclui as tabelas base da Etapa 0 (governança e auditoria) prontas para expansão nas etapas seguintes.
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

export interface Database {
  public: {
    Tables: {
      business_settings: TableSchema<
        {
          id: string;
          studio_name: string;
          phone_whatsapp: string | null;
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
      profiles: TableSchema<
        {
          id: string;
          role: 'client' | 'admin' | 'owner';
          full_name: string;
          cpf: string;
          phone: string;
          email: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        },
        {
          id: string;
          role?: 'client' | 'admin' | 'owner';
          full_name: string;
          cpf: string;
          phone: string;
          email: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        }
      >;
    };
    Views: Record<string, never>;
    Functions: {
      jwt_role: {
        Args: Record<PropertyKey, never>;
        Returns: string | null;
      };
      is_owner_or_admin: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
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
