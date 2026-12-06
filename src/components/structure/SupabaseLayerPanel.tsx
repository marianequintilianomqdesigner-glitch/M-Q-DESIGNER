const SUPABASE_MODULES = [
  {
    file: '.env.example',
    purpose:
      'Declara VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY para configuração segura no ambiente Vite.',
  },
  {
    file: 'src/config/env.ts',
    purpose:
      'Valida a URL HTTP(S) e a chave pública do Supabase em tempo de execução sem expor segredos no código.',
  },
  {
    file: 'src/lib/supabase/client.ts',
    purpose:
      'Inicializa o cliente @supabase/supabase-js tipado com Database e fluxo de autenticação PKCE.',
  },
  {
    file: 'src/types/database.ts',
    purpose:
      'Mantém a tipagem estrita das tabelas, inserts e updates gerados a partir do seu schema no Supabase.',
  },
  {
    file: 'src/services/base.service.ts',
    purpose:
      'Padroniza o retorno de consultas via ServiceResult<T> e isola erros brutos antes de chegarem à interface.',
  },
] as const;

export function SupabaseLayerPanel() {
  return (
    <div className="space-y-10">
      <section className="border-b border-mq-border pb-8">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium text-mq-ink-muted">
            @supabase/supabase-js · TypeScript estrito
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-mq-ink sm:text-3xl">
            Estrutura de integração preparada para o Supabase
          </h1>
          <p className="text-sm leading-relaxed text-mq-ink-muted sm:text-base">
            O SDK oficial já está instalado e encapsulado com tipagem estrita. Assim
            que você adicionar as credenciais do seu projeto Supabase nas variáveis
            de ambiente, os serviços passam a consultar o banco diretamente.
          </p>
        </div>
      </section>

      <section aria-labelledby="supabase-env-heading" className="space-y-4">
        <h2 id="supabase-env-heading" className="text-lg font-semibold text-mq-ink">
          Variáveis esperadas no ambiente
        </h2>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-mq-border bg-mq-surface p-5">
            <p className="font-mono text-xs font-medium text-mq-ink">
              VITE_SUPABASE_URL
            </p>
            <p className="mt-2 text-sm leading-relaxed text-mq-ink-muted">
              URL base do projeto no painel do Supabase (Settings &gt; API).
            </p>
          </div>
          <div className="rounded-xl border border-mq-border bg-mq-surface p-5">
            <p className="font-mono text-xs font-medium text-mq-ink">
              VITE_SUPABASE_ANON_KEY
            </p>
            <p className="mt-2 text-sm leading-relaxed text-mq-ink-muted">
              Chave pública anon/publishable utilizada pelo front-end com Row Level Security (RLS).
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="supabase-files-heading" className="space-y-4">
        <h2 id="supabase-files-heading" className="text-lg font-semibold text-mq-ink">
          Arquivos da camada de dados
        </h2>

        <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-surface">
          {SUPABASE_MODULES.map((item) => (
            <div
              key={item.file}
              className="grid grid-cols-1 gap-2 p-5 lg:grid-cols-12 lg:items-baseline lg:gap-6"
            >
              <p className="font-mono text-xs font-medium text-mq-ink break-all lg:col-span-4">
                {item.file}
              </p>
              <p className="text-sm leading-relaxed text-mq-ink-muted lg:col-span-8">
                {item.purpose}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
