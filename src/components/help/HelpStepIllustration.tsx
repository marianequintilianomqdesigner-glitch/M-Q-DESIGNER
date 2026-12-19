import React from 'react';

export interface HelpStepIllustrationProps {
  readonly visualKey: string;
  readonly fallbackKey?: string;
  readonly title?: string;
  readonly className?: string;
}

const GOLD = '#D4AF55';
const GOLD_SOFT = 'rgba(212, 175, 85, 0.22)';
const BG = '#1C1C1C';
const SURFACE = '#2A2A2A';
const SURFACE_ALT = '#232323';
const INK = '#F7F7F5';
const MUTED = '#A8A8A0';
const RED = '#E05252';
const GREEN = '#4CAF7A';

/** Seta dourada discreta apontando para o controle destacado */
function PointerArrow({
  x,
  y,
}: {
  readonly x: number | string;
  readonly y: number | string;
}) {
  return (
    <g transform={`translate(${x}, ${y})`}>
      <circle cx="0" cy="0" r="10" fill={GOLD} fillOpacity="0.2" />
      <path
        d="M-2 -2 L10 3 L4 5 L2 11 Z"
        fill={GOLD}
        stroke={BG}
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </g>
  );
}

/** Moldura de aplicativo / janela do portal */
function AppFrame({
  headerTitle,
  badge,
  children,
}: {
  readonly headerTitle: string;
  readonly badge?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <g>
      <rect
        x="16"
        y="12"
        width="288"
        height="156"
        rx="14"
        fill={SURFACE}
        stroke={GOLD}
        strokeOpacity="0.28"
        strokeWidth="1.2"
      />
      <rect
        x="16"
        y="12"
        width="288"
        height="28"
        rx="14"
        fill={SURFACE_ALT}
      />
      <rect x="16" y="28" width="288" height="12" fill={SURFACE_ALT} />
      <line
        x1="16"
        y1="40"
        x2="304"
        y2="40"
        stroke={GOLD}
        strokeOpacity="0.18"
        strokeWidth="1"
      />
      <circle cx="30" cy="26" r="3" fill={GOLD} fillOpacity="0.7" />
      <circle cx="40" cy="26" r="3" fill={MUTED} fillOpacity="0.45" />
      <text
        x="52"
        y="29.5"
        fill={INK}
        fontSize="9.5"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        {headerTitle}
      </text>
      {badge && (
        <g>
          <rect
            x="228"
            y="18.5"
            width="66"
            height="15"
            rx="7.5"
            fill={GOLD_SOFT}
            stroke={GOLD}
            strokeOpacity="0.45"
            strokeWidth="0.9"
          />
          <text
            x="261"
            y="29"
            textAnchor="middle"
            fill={GOLD}
            fontSize="8"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            {badge}
          </text>
        </g>
      )}
      {children}
    </g>
  );
}

/** Moldura de celular vertical centralizado */
function PhoneFrame({
  headerTitle,
  children,
}: {
  readonly headerTitle: string;
  readonly children: React.ReactNode;
}) {
  return (
    <g>
      <rect
        x="96"
        y="8"
        width="128"
        height="164"
        rx="18"
        fill={SURFACE}
        stroke={GOLD}
        strokeOpacity="0.35"
        strokeWidth="1.4"
      />
      <rect x="144" y="14" width="32" height="3.5" rx="1.75" fill={MUTED} fillOpacity="0.45" />
      <text
        x="160"
        y="31"
        textAnchor="middle"
        fill={INK}
        fontSize="8.5"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        {headerTitle}
      </text>
      <line
        x1="104"
        y1="37"
        x2="216"
        y2="37"
        stroke={GOLD}
        strokeOpacity="0.18"
        strokeWidth="1"
      />
      {children}
    </g>
  );
}

function renderScene(key: string): React.ReactNode {
  switch (key) {
    // ====================== LOGIN & PWA ======================
    case 'push_permission':
    case 'push_button':
      return (
        <AppFrame headerTitle="Portal Mariane Quintiliano" badge="Push">
          <rect x="36" y="54" width="248" height="34" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.18" />
          <circle cx="54" cy="71" r="9" fill={GOLD_SOFT} />
          <path d="M54 65 a4 4 0 0 1 4 4 v3 l1.5 2 h-11 l1.5 -2 v-3 a4 4 0 0 1 4 -4" fill={GOLD} />
          <rect x="72" y="64" width="130" height="5" rx="2.5" fill={INK} fillOpacity="0.82" />
          <rect x="72" y="74" width="96" height="4" rx="2" fill={MUTED} fillOpacity="0.55" />
          <rect x="56" y="104" width="208" height="34" rx="10" fill={GOLD} />
          <text
            x="160"
            y="124.5"
            textAnchor="middle"
            fill={BG}
            fontSize="10.5"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Ativar Notificações Agora
          </text>
          <PointerArrow x="242" y="128" />
        </AppFrame>
      );

    case 'browser_allow':
      return (
        <AppFrame headerTitle="Permissão do Navegador" badge="Passo 2">
          <rect x="52" y="54" width="216" height="92" rx="12" fill={BG} stroke={GOLD} strokeOpacity="0.4" />
          <text x="68" y="75" fill={INK} fontSize="9.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Este site deseja enviar notificações
          </text>
          <rect x="68" y="84" width="150" height="4" rx="2" fill={MUTED} fillOpacity="0.55" />
          <rect x="68" y="93" width="115" height="4" rx="2" fill={MUTED} fillOpacity="0.4" />
          <rect x="116" y="112" width="62" height="22" rx="7" fill={SURFACE} stroke={MUTED} strokeOpacity="0.4" />
          <text x="147" y="126" textAnchor="middle" fill={MUTED} fontSize="8.5" fontWeight="600" fontFamily="system-ui, sans-serif">
            Bloquear
          </text>
          <rect x="186" y="112" width="68" height="22" rx="7" fill={GOLD} />
          <text x="220" y="126" textAnchor="middle" fill={BG} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Permitir
          </text>
          <PointerArrow x="240" y="128" />
        </AppFrame>
      );

    case 'ios_safari_note':
      return (
        <AppFrame headerTitle="iPhone (Safari)" badge="Push ou Gmail">
          <rect x="30" y="54" width="122" height="96" rx="10" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="91" y="74" textAnchor="middle" fill={GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Tela de Início
          </text>
          <rect x="74" y="84" width="34" height="34" rx="9" fill={GOLD_SOFT} stroke={GOLD} />
          <text x="91" y="105" textAnchor="middle" fill={GOLD} fontSize="11" fontWeight="700" fontFamily="serif">
            MQ
          </text>
          <text x="91" y="136" textAnchor="middle" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
            Ativa Push no iOS
          </text>

          <rect x="168" y="54" width="122" height="96" rx="10" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="229" y="74" textAnchor="middle" fill={INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Código no Gmail
          </text>
          <rect x="195" y="88" width="68" height="28" rx="6" fill={SURFACE} stroke={GOLD} strokeOpacity="0.5" />
          <path d="M197 90 L229 105 L261 90" fill="none" stroke={GOLD} strokeWidth="1.8" />
          <text x="229" y="136" textAnchor="middle" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
            1 toque para confirmar
          </text>
        </AppFrame>
      );

    case 'ios_install':
    case 'ios_share':
      return (
        <PhoneFrame headerTitle="Safari — iPhone">
          <rect x="108" y="48" width="104" height="72" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.2" />
          <text x="160" y="82" textAnchor="middle" fill={GOLD} fontSize="12" fontWeight="700" fontFamily="serif">
            Mariane Q.
          </text>
          <text x="160" y="96" textAnchor="middle" fill={MUTED} fontSize="7.5" fontFamily="system-ui, sans-serif">
            Portal Oficial
          </text>
          <rect x="106" y="132" width="108" height="28" rx="8" fill={SURFACE_ALT} />
          <rect x="147" y="137" width="26" height="20" rx="6" fill={GOLD} />
          <path d="M160 151 V141 M156 144 L160 140 L164 144" fill="none" stroke={BG} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <PointerArrow x="172" y="150" />
        </PhoneFrame>
      );

    case 'ios_add_home':
      return (
        <PhoneFrame headerTitle="Menu Compartilhar">
          <rect x="106" y="48" width="108" height="24" rx="6" fill={BG} />
          <rect x="114" y="57" width="64" height="5" rx="2.5" fill={MUTED} fillOpacity="0.5" />
          <rect x="106" y="78" width="108" height="32" rx="8" fill={GOLD_SOFT} stroke={GOLD} strokeWidth="1.4" />
          <rect x="114" y="86" width="16" height="16" rx="4" fill={GOLD} />
          <path d="M122 90 V98 M118 94 H126" stroke={BG} strokeWidth="1.8" strokeLinecap="round" />
          <text x="136" y="96.5" fill={INK} fontSize="7.6" fontWeight="700" fontFamily="system-ui, sans-serif">
            Tela de Início
          </text>
          <PointerArrow x="202" y="98" />
          <rect x="106" y="118" width="108" height="22" rx="6" fill={BG} />
          <rect x="114" y="126" width="52" height="5" rx="2.5" fill={MUTED} fillOpacity="0.4" />
        </PhoneFrame>
      );

    case 'ios_confirm':
    case 'android_install':
      return (
        <PhoneFrame headerTitle={key === 'android_install' ? 'Chrome — Android' : 'Adicionar App'}>
          <rect x="174" y="42" width="42" height="16" rx="5" fill={GOLD} />
          <text x="195" y="53" textAnchor="middle" fill={BG} fontSize="7.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'android_install' ? 'Instalar' : 'Adicionar'}
          </text>
          <PointerArrow x="206" y="54" />
          <rect x="136" y="74" width="48" height="48" rx="13" fill={BG} stroke={GOLD} strokeWidth="1.6" />
          <text x="160" y="103" textAnchor="middle" fill={GOLD} fontSize="15" fontWeight="700" fontFamily="serif">
            MQ
          </text>
          <text x="160" y="138" textAnchor="middle" fill={INK} fontSize="8" fontWeight="600" fontFamily="system-ui, sans-serif">
            Mariane Quintiliano
          </text>
          <text x="160" y="151" textAnchor="middle" fill={GREEN} fontSize="7.5" fontWeight="600" fontFamily="system-ui, sans-serif">
            Pronto na tela inicial
          </text>
        </PhoneFrame>
      );

    case 'login_form':
    case 'login_fields':
    case 'login_submit':
    case 'login_auto_enter':
      return (
        <AppFrame
          headerTitle="Acesso ao Portal"
          badge={key === 'login_auto_enter' ? 'Direto' : 'Entrar'}
        >
          <rect x="52" y="50" width="216" height="24" rx="7" fill={BG} stroke={key === 'login_fields' ? GOLD : 'rgba(212,175,85,0.25)'} strokeWidth={key === 'login_fields' ? 1.5 : 1} />
          <text x="64" y="65" fill={MUTED} fontSize="8.5" fontFamily="system-ui, sans-serif">
            cliente@email.com
          </text>
          <rect x="52" y="81" width="216" height="24" rx="7" fill={BG} stroke={key === 'login_fields' ? GOLD : 'rgba(212,175,85,0.25)'} strokeWidth={key === 'login_fields' ? 1.5 : 1} />
          <text x="64" y="96" fill={INK} fontSize="9.5" letterSpacing="2" fontFamily="system-ui, sans-serif">
            ••••••••
          </text>
          <rect x="52" y="116" width="216" height="30" rx="9" fill={key === 'login_auto_enter' ? GREEN : GOLD} />
          <text x="160" y="134.5" textAnchor="middle" fill={BG} fontSize="10" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'login_auto_enter' ? 'Conta Confirmada — Entrando' : 'Entrar no Portal'}
          </text>
          {key === 'login_fields' && <PointerArrow x="248" y="64" />}
          {key !== 'login_fields' && <PointerArrow x="242" y="134" />}
        </AppFrame>
      );

    case 'otp_auto':
    case 'otp_sent':
    case 'otp_autofill':
    case 'otp_expire':
      return (
        <AppFrame
          headerTitle="Código do 1º Acesso"
          badge={key === 'otp_expire' ? 'Validade 1h' : 'Automático'}
        >
          {key === 'otp_sent' && (
            <g>
              <rect x="46" y="48" width="228" height="26" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.45" />
              <circle cx="62" cy="61" r="6" fill={GOLD} />
              <text x="76" y="64" fill={INK} fontSize="8.5" fontWeight="600" fontFamily="system-ui, sans-serif">
                Robô Push e Gmail: Código enviado
              </text>
            </g>
          )}
          {key === 'otp_expire' && (
            <g>
              <rect x="92" y="48" width="136" height="24" rx="8" fill={GOLD_SOFT} stroke={GOLD} strokeOpacity="0.5" />
              <text x="160" y="63.5" textAnchor="middle" fill={GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
                Válido por 60 minutos
              </text>
            </g>
          )}
          <g transform="translate(46, 86)">
            {['4', '8', '2', '9', '1', '5'].map((digit, idx) => (
              <g key={idx} transform={`translate(${idx * 39}, 0)`}>
                <rect
                  x="0"
                  y="0"
                  width="32"
                  height="38"
                  rx="8"
                  fill={BG}
                  stroke={GOLD}
                  strokeWidth={key === 'otp_autofill' ? '1.6' : '1.1'}
                />
                <text
                  x="16"
                  y="24"
                  textAnchor="middle"
                  fill={GOLD}
                  fontSize="14"
                  fontWeight="700"
                  fontFamily="ui-monospace, monospace"
                >
                  {digit}
                </text>
              </g>
            ))}
          </g>
          <text x="160" y="148" textAnchor="middle" fill={key === 'otp_autofill' ? GREEN : MUTED} fontSize="8.8" fontWeight="600" fontFamily="system-ui, sans-serif">
            {key === 'otp_autofill'
              ? 'Preenchido e confirmado automaticamente'
              : key === 'otp_expire'
                ? 'Se expirar, entre novamente para gerar outro'
                : '6 dígitos recebidos por Push e Gmail'}
          </text>
        </AppFrame>
      );

    case 'password_reset':
    case 'forgot_link':
    case 'forgot_gmail':
    case 'new_password':
      return (
        <AppFrame headerTitle="Recuperação de Senha" badge="Segurança">
          {key === 'forgot_gmail' ? (
            <g>
              <rect x="64" y="54" width="192" height="72" rx="10" fill={BG} stroke={GOLD} strokeOpacity="0.45" />
              <path d="M74 64 L160 98 L246 64" fill="none" stroke={GOLD} strokeWidth="2" />
              <text x="160" y="114" textAnchor="middle" fill={INK} fontSize="9" fontWeight="600" fontFamily="system-ui, sans-serif">
                Instruções enviadas no Gmail
              </text>
              <text x="160" y="146" textAnchor="middle" fill={MUTED} fontSize="8.2" fontFamily="system-ui, sans-serif">
                Abra seu e-mail cadastrado para continuar
              </text>
            </g>
          ) : (
            <g>
              <rect x="52" y="54" width="216" height="26" rx="7" fill={BG} stroke={GOLD} strokeOpacity="0.3" />
              <text x="64" y="70.5" fill={INK} fontSize="8.8" fontFamily="system-ui, sans-serif">
                {key === 'new_password' ? 'Nova senha (mínimo 8 caracteres)' : 'E-mail ou CPF cadastrado'}
              </text>
              <rect x="52" y="92" width="216" height="28" rx="8" fill={key === 'forgot_link' ? GOLD_SOFT : GOLD} stroke={GOLD} />
              <text x="160" y="110" textAnchor="middle" fill={key === 'forgot_link' ? GOLD : BG} fontSize="9.5" fontWeight="700" fontFamily="system-ui, sans-serif">
                {key === 'new_password' ? 'Salvar Nova Senha' : 'Esqueci minha senha'}
              </text>
              <PointerArrow x="242" y="108" />
              <text x="160" y="144" textAnchor="middle" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
                Redefinição protegida pela conta oficial
              </text>
            </g>
          )}
        </AppFrame>
      );

    case 'signup_flow':
    case 'signup_entry':
    case 'signup_steps':
    case 'signup_finish':
      return (
        <AppFrame headerTitle="Cadastro da Cliente" badge="2 Passos">
          <g transform="translate(46, 52)">
            <circle cx="16" cy="14" r="11" fill={GOLD} />
            <text x="16" y="18" textAnchor="middle" fill={BG} fontSize="9.5" fontWeight="700">1</text>
            <line x1="30" y1="14" x2="100" y2="14" stroke={GOLD} strokeOpacity="0.5" strokeWidth="2" />
            <circle cx="114" cy="14" r="11" fill={key === 'signup_entry' ? SURFACE_ALT : GOLD} stroke={GOLD} />
            <text x="114" y="18" textAnchor="middle" fill={key === 'signup_entry' ? GOLD : BG} fontSize="9.5" fontWeight="700">2</text>
            <line x1="128" y1="14" x2="198" y2="14" stroke={GOLD} strokeOpacity="0.5" strokeWidth="2" />
            <circle cx="212" cy="14" r="11" fill={key === 'signup_finish' ? GREEN : SURFACE_ALT} stroke={key === 'signup_finish' ? GREEN : GOLD} />
            <text x="212" y="18" textAnchor="middle" fill={key === 'signup_finish' ? BG : GOLD} fontSize="9.5" fontWeight="700">✓</text>
          </g>
          <rect x="46" y="86" width="228" height="24" rx="7" fill={BG} stroke={GOLD} strokeOpacity="0.28" />
          <text x="58" y="101.5" fill={INK} fontSize="8.5" fontFamily="system-ui, sans-serif">
            {key === 'signup_entry'
              ? 'Link do estúdio ou botão Criar conta'
              : key === 'signup_steps'
                ? 'Nome, CPF, telefone, e-mail e senha'
                : 'Cadastro pronto — faça seu 1º login'}
          </text>
          <rect x="86" y="120" width="148" height="28" rx="8" fill={GOLD} />
          <text x="160" y="138" textAnchor="middle" fill={BG} fontSize="9.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'signup_finish' ? 'Entrar e Confirmar' : 'Continuar Cadastro'}
          </text>
          <PointerArrow x="218" y="138" />
        </AppFrame>
      );

    // ====================== CLIENT PORTAL ======================
    case 'client_booking':
    case 'client_service_pick':
    case 'client_confirm_bot':
      return (
        <AppFrame
          headerTitle="Agendar Atendimento"
          badge={key === 'client_confirm_bot' ? 'Confirmado' : 'Vitrine'}
        >
          <rect x="30" y="50" width="124" height="98" rx="10" fill={BG} stroke={GOLD} strokeWidth="1.4" />
          <rect x="38" y="58" width="108" height="40" rx="6" fill={GOLD_SOFT} />
          <text x="92" y="82" textAnchor="middle" fill={GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Alongamento em Gel
          </text>
          <text x="42" y="114" fill={INK} fontSize="8.5" fontWeight="600" fontFamily="system-ui, sans-serif">
            120 min · R$ 180,00
          </text>
          <rect x="38" y="124" width="108" height="17" rx="5" fill={GOLD} />
          <text x="92" y="135.5" textAnchor="middle" fill={BG} fontSize="8" fontWeight="700" fontFamily="system-ui, sans-serif">
            Selecionar
          </text>

          <rect x="166" y="50" width="124" height="98" rx="10" fill={BG} stroke={GOLD} strokeOpacity="0.25" />
          <text x="228" y="74" textAnchor="middle" fill={key === 'client_confirm_bot' ? GREEN : INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'client_confirm_bot' ? 'Robô Confirmou' : 'Horário Livre'}
          </text>
          <rect x="180" y="86" width="96" height="22" rx="6" fill={SURFACE} stroke={GOLD} strokeOpacity="0.4" />
          <text x="228" y="100.5" textAnchor="middle" fill={GOLD} fontSize="8.5" fontWeight="700" fontFamily="ui-monospace, monospace">
            14:30 · Confirmado
          </text>
          <text x="228" y="128" textAnchor="middle" fill={MUTED} fontSize="7.6" fontFamily="system-ui, sans-serif">
            Aviso enviado no Push e Gmail
          </text>
          <PointerArrow x={key === 'client_confirm_bot' ? 256 : 136} y={key === 'client_confirm_bot' ? 102 : 134} />
        </AppFrame>
      );

    case 'client_calendar':
    case 'admin_blocks':
    case 'admin_block_day':
    case 'admin_blocks_red':
      return (
        <AppFrame
          headerTitle="Calendário Inteligente"
          badge="Bloqueios"
        >
          <g transform="translate(36, 50)">
            {[10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21].map((day, idx) => {
              const col = idx % 6;
              const row = Math.floor(idx / 6);
              const isBlocked = day === 12 || day === 18;
              const isSelected = day === 15;
              return (
                <g key={day} transform={`translate(${col * 42}, ${row * 34})`}>
                  <rect
                    x="0"
                    y="0"
                    width="34"
                    height="26"
                    rx="6"
                    fill={isBlocked ? 'rgba(224,82,82,0.22)' : isSelected ? GOLD : BG}
                    stroke={isBlocked ? RED : isSelected ? GOLD : 'rgba(212,175,85,0.22)'}
                    strokeWidth={isBlocked || isSelected ? 1.4 : 1}
                  />
                  <text
                    x="17"
                    y="16.5"
                    textAnchor="middle"
                    fill={isBlocked ? RED : isSelected ? BG : INK}
                    fontSize="9"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                  >
                    {day}
                  </text>
                </g>
              );
            })}
          </g>
          <g transform="translate(36, 128)">
            <rect x="0" y="0" width="12" height="12" rx="3" fill="rgba(224,82,82,0.25)" stroke={RED} />
            <text x="18" y="9.5" fill={RED} fontSize="8.2" fontWeight="600" fontFamily="system-ui, sans-serif">
              Bloqueado
            </text>
            <rect x="92" y="0" width="12" height="12" rx="3" fill={GOLD} />
            <text x="110" y="9.5" fill={GOLD} fontSize="8.2" fontWeight="600" fontFamily="system-ui, sans-serif">
              Disponível
            </text>
          </g>
          <PointerArrow x={key === 'client_calendar' ? 260 : 138} y={key === 'client_calendar' ? 68 : 66} />
        </AppFrame>
      );

    case 'waitlist':
    case 'waitlist_shift':
    case 'waitlist_confirm':
    case 'waitlist_notify':
      return (
        <AppFrame headerTitle="Lista de Espera" badge="Prioridade">
          <g transform="translate(34, 54)">
            {['Manhã', 'Tarde', 'Noite'].map((shift, idx) => {
              const active = idx === 1;
              return (
                <g key={shift} transform={`translate(${idx * 86}, 0)`}>
                  <rect
                    x="0"
                    y="0"
                    width="78"
                    height="34"
                    rx="8"
                    fill={active ? GOLD : BG}
                    stroke={GOLD}
                    strokeOpacity={active ? 1 : 0.3}
                  />
                  <text
                    x="39"
                    y="20.5"
                    textAnchor="middle"
                    fill={active ? BG : INK}
                    fontSize="9.5"
                    fontWeight="700"
                    fontFamily="system-ui, sans-serif"
                  >
                    {shift}
                  </text>
                </g>
              );
            })}
          </g>
          <rect x="34" y="102" width="252" height="42" rx="9" fill={BG} stroke={key === 'waitlist_notify' ? GREEN : GOLD} strokeOpacity="0.45" />
          <text x="160" y="120" textAnchor="middle" fill={key === 'waitlist_notify' ? GREEN : INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'waitlist_notify'
              ? 'Vaga liberada — aviso imediato enviado'
              : 'Você tem prioridade quando abrir vaga'}
          </text>
          <text x="160" y="134" textAnchor="middle" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
            Robô Gmail e Push avisa automaticamente
          </text>
          <PointerArrow x="180" y="78" />
        </AppFrame>
      );

    case 'attendance_reschedule':
    case 'attendance_24h':
    case 'reschedule_deadline':
    case 'late_renewal':
      return (
        <AppFrame headerTitle="Presença e Reagendamento" badge="24h">
          <rect x="34" y="52" width="252" height="44" rx="9" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="48" y="70" fill={INK} fontSize="9.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Atendimento amanhã às 14:30
          </text>
          <text x="48" y="84" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
            {key === 'late_renewal'
              ? 'Atraso além da tolerância ou solicitação de renovação'
              : 'Confirme ou reagende até 24h antes do horário'}
          </text>
          <rect x="34" y="108" width="120" height="32" rx="8" fill={key === 'attendance_24h' ? GOLD : BG} stroke={GOLD} />
          <text x="94" y="127.5" textAnchor="middle" fill={key === 'attendance_24h' ? BG : GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Confirmar Presença
          </text>
          <rect x="166" y="108" width="120" height="32" rx="8" fill={key === 'attendance_24h' ? BG : GOLD} stroke={GOLD} />
          <text x="226" y="127.5" textAnchor="middle" fill={key === 'attendance_24h' ? GOLD : BG} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'late_renewal' ? 'Solicitar Renovação' : 'Reagendar'}
          </text>
          <PointerArrow x={key === 'attendance_24h' ? 136 : 264} y="128" />
        </AppFrame>
      );

    case 'receipt_png':
    case 'payments_list':
    case 'payment_status':
    case 'receipt_download':
      return (
        <AppFrame headerTitle="Meus Pagamentos e Recibo" badge="PNG Oficial">
          <rect x="32" y="52" width="256" height="36" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.25" />
          <text x="44" y="68" fill={INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Alongamento em Gel · R$ 180,00
          </text>
          <text x="44" y="80" fill={MUTED} fontSize="7.8" fontFamily="system-ui, sans-serif">
            PIX · Registrado pelo estúdio
          </text>
          <rect x="224" y="60" width="54" height="18" rx="6" fill="rgba(76,175,122,0.2)" stroke={GREEN} strokeOpacity="0.6" />
          <text x="251" y="72" textAnchor="middle" fill={GREEN} fontSize="8" fontWeight="700" fontFamily="system-ui, sans-serif">
            Pago
          </text>

          <rect x="32" y="100" width="256" height="44" rx="9" fill={BG} stroke={GOLD} strokeOpacity="0.45" />
          <text x="46" y="119" fill={GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Recibo Oficial Mariane Quintiliano
          </text>
          <text x="46" y="133" fill={MUTED} fontSize="7.8" fontFamily="system-ui, sans-serif">
            Imagem PNG pronta para salvar ou imprimir
          </text>
          <rect x="200" y="110" width="78" height="24" rx="7" fill={GOLD} />
          <text x="239" y="125" textAnchor="middle" fill={BG} fontSize="8.3" fontWeight="700" fontFamily="system-ui, sans-serif">
            Baixar PNG
          </text>
          <PointerArrow x="264" y="126" />
        </AppFrame>
      );

    case 'loyalty_card':
    case 'loyalty_earn':
    case 'loyalty_progress':
    case 'loyalty_reward':
    case 'admin_loyalty_button':
    case 'admin_loyalty_auth':
    case 'admin_loyalty_style':
      return (
        <AppFrame
          headerTitle="Cartão Fidelidade Digital"
          badge={key === 'admin_loyalty_auth' ? 'Autorização' : 'VIP'}
        >
          <rect x="34" y="52" width="252" height="96" rx="12" fill={BG} stroke={GOLD} strokeWidth="1.4" />
          <text x="48" y="70" fill={GOLD} fontSize="9.5" fontWeight="700" fontFamily="serif">
            Clube Fidelidade Mariane Quintiliano
          </text>
          {key === 'admin_loyalty_auth' ? (
            <g>
              <rect x="228" y="58" width="44" height="20" rx="10" fill={GOLD} />
              <circle cx="261" cy="68" r="7" fill={BG} />
              <PointerArrow x="262" y="74" />
            </g>
          ) : null}
          <g transform="translate(48, 84)">
            {[1, 2, 3, 4, 5, 6].map((n, idx) => {
              const filled = key === 'loyalty_reward' ? true : idx < 4;
              return (
                <g key={n} transform={`translate(${idx * 38}, 0)`}>
                  <circle
                    cx="14"
                    cy="14"
                    r="13"
                    fill={filled ? GOLD : SURFACE}
                    stroke={GOLD}
                    strokeOpacity={filled ? 1 : 0.4}
                  />
                  <text
                    x="14"
                    y="18"
                    textAnchor="middle"
                    fill={filled ? BG : MUTED}
                    fontSize="10"
                    fontWeight="700"
                    fontFamily="system-ui, sans-serif"
                  >
                    {filled ? '★' : n}
                  </text>
                </g>
              );
            })}
          </g>
          <text x="48" y="135" fill={key === 'loyalty_reward' ? GREEN : INK} fontSize="8.5" fontWeight="600" fontFamily="system-ui, sans-serif">
            {key === 'loyalty_reward'
              ? 'Meta concluída — Prêmio VIP liberado'
              : key === 'admin_loyalty_auth'
                ? 'Oculto até o Administrador autorizar'
                : '4 de 6 carimbos acumulados'}
          </text>
        </AppFrame>
      );

    case 'client_messages':
    case 'client_chat':
    case 'whatsapp_button':
    case 'instagram_button':
      return (
        <AppFrame headerTitle="Canais de Atendimento" badge="Oficial">
          <rect x="32" y="50" width="170" height="32" rx="9" fill={BG} stroke={GOLD} strokeOpacity="0.3" />
          <text x="44" y="69" fill={INK} fontSize="8.5" fontFamily="system-ui, sans-serif">
            Olá! Posso confirmar meu horário?
          </text>
          <rect x="114" y="88" width="174" height="24" rx="8" fill={GOLD_SOFT} stroke={GOLD} strokeOpacity="0.45" />
          <text x="124" y="103" fill={GOLD} fontSize="8.2" fontWeight="600" fontFamily="system-ui, sans-serif">
            Estúdio: Confirmado com carinho!
          </text>
          <rect
            x="32"
            y="122"
            width="122"
            height="28"
            rx="8"
            fill={key === 'whatsapp_button' ? GOLD : BG}
            stroke={GOLD}
          />
          <text x="93" y="139.5" textAnchor="middle" fill={key === 'whatsapp_button' ? BG : GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            WhatsApp Oficial
          </text>
          <rect
            x="166"
            y="122"
            width="122"
            height="28"
            rx="8"
            fill={key === 'instagram_button' ? GOLD : BG}
            stroke={GOLD}
          />
          <text x="227" y="139.5" textAnchor="middle" fill={key === 'instagram_button' ? BG : GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Instagram Oficial
          </text>
          <PointerArrow x={key === 'instagram_button' ? 268 : 138} y="140" />
        </AppFrame>
      );

    case 'alerts_settings':
      return (
        <AppFrame headerTitle="Configurações — Alertas" badge="Push PWA">
          {[
            { label: 'Notificações Push no dispositivo', on: true, y: 54 },
            { label: 'Avisos automáticos por Gmail', on: true, y: 88 },
            { label: 'Lembrete de presença 24h antes', on: true, y: 122 },
          ].map((item) => (
            <g key={item.label} transform={`translate(34, ${item.y})`}>
              <rect x="0" y="0" width="252" height="26" rx="7" fill={BG} stroke={GOLD} strokeOpacity="0.22" />
              <text x="12" y="16.5" fill={INK} fontSize="8.5" fontFamily="system-ui, sans-serif">
                {item.label}
              </text>
              <rect x="206" y="5" width="36" height="16" rx="8" fill={GOLD} />
              <circle cx="234" cy="13" r="6" fill={BG} />
            </g>
          ))}
          <PointerArrow x="266" y="70" />
        </AppFrame>
      );

    case 'account_lgpd':
    case 'account_edit':
    case 'lgpd_export':
    case 'lgpd_delete':
      return (
        <AppFrame headerTitle="Conta e Privacidade LGPD" badge="Protegido">
          <rect x="34" y="52" width="252" height="36" rx="8" fill={BG} stroke={key === 'account_edit' ? GOLD : 'rgba(212,175,85,0.25)'} />
          <text x="46" y="68" fill={INK} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
            CPF e Telefone atualizáveis
          </text>
          <text x="46" y="80" fill={MUTED} fontSize="7.6" fontFamily="system-ui, sans-serif">
            Dados criptografados na sua conta
          </text>
          <rect x="34" y="100" width="120" height="38" rx="8" fill={key === 'lgpd_export' ? GOLD : BG} stroke={GOLD} />
          <text x="94" y="122" textAnchor="middle" fill={key === 'lgpd_export' ? BG : GOLD} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
            Baixar JSON
          </text>
          <rect x="166" y="100" width="120" height="38" rx="8" fill={key === 'lgpd_delete' ? 'rgba(224,82,82,0.22)' : BG} stroke={RED} />
          <text x="226" y="122" textAnchor="middle" fill={RED} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
            Excluir Conta
          </text>
          <PointerArrow x={key === 'lgpd_delete' ? 268 : key === 'lgpd_export' ? 136 : 260} y={key === 'account_edit' ? 72 : 122} />
        </AppFrame>
      );

    // ====================== ADMIN PORTAL ======================
    case 'admin_dashboard':
    case 'admin_kpis':
    case 'admin_pendencies':
    case 'admin_bot_health':
      return (
        <AppFrame headerTitle="Dashboard Administrativo" badge="Ao Vivo">
          <g transform="translate(30, 50)">
            {[
              { label: 'Hoje', val: '8', x: 0 },
              { label: 'Receita', val: 'R$ 1,4k', x: 88 },
              { label: 'Pendências', val: '2', x: 176, alert: key === 'admin_pendencies' },
            ].map((card) => (
              <g key={card.label} transform={`translate(${card.x}, 0)`}>
                <rect
                  x="0"
                  y="0"
                  width="82"
                  height="44"
                  rx="8"
                  fill={BG}
                  stroke={card.alert ? RED : GOLD}
                  strokeOpacity={card.alert ? 0.85 : 0.35}
                />
                <text x="10" y="16" fill={MUTED} fontSize="7.5" fontFamily="system-ui, sans-serif">
                  {card.label}
                </text>
                <text x="10" y="34" fill={card.alert ? RED : GOLD} fontSize="12" fontWeight="700" fontFamily="ui-monospace, monospace">
                  {card.val}
                </text>
              </g>
            ))}
          </g>
          <rect x="30" y="104" width="258" height="44" rx="9" fill={BG} stroke={key === 'admin_bot_health' ? GREEN : GOLD} strokeOpacity="0.4" />
          <text x="44" y="122" fill={INK} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_pendencies'
              ? 'Pendências com opção "Adiar 24h"'
              : key === 'admin_bot_health'
                ? 'Saúde do Robô Gmail e Push: Monitorado'
                : 'Metas do mês e alertas em tempo real'}
          </text>
          <rect x="44" y="131" width="160" height="7" rx="3.5" fill={SURFACE} />
          <rect x="44" y="131" width="118" height="7" rx="3.5" fill={key === 'admin_bot_health' ? GREEN : GOLD} />
          <PointerArrow x={key === 'admin_pendencies' ? 270 : 254} y={key === 'admin_pendencies' ? 76 : 128} />
        </AppFrame>
      );

    case 'admin_agenda':
    case 'admin_agenda_views':
    case 'admin_complete_strict':
    case 'admin_archives':
    case 'admin_delete_sync':
      return (
        <AppFrame
          headerTitle="Gestão de Agendamentos"
          badge={key === 'admin_complete_strict' ? 'Rigoroso' : 'Agenda'}
        >
          <g transform="translate(32, 48)">
            <rect x="0" y="0" width="76" height="20" rx="6" fill={GOLD} />
            <text x="38" y="13" textAnchor="middle" fill={BG} fontSize="8" fontWeight="700" fontFamily="system-ui, sans-serif">
              Lista
            </text>
            <rect x="82" y="0" width="94" height="20" rx="6" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
            <text x="129" y="13" textAnchor="middle" fill={INK} fontSize="8" fontWeight="600" fontFamily="system-ui, sans-serif">
              Grade Semanal
            </text>
          </g>
          <rect x="32" y="76" width="256" height="72" rx="9" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="44" y="96" fill={INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_complete_strict'
              ? 'Forma de pagamento + Data real obrigatórias'
              : key === 'admin_archives'
                ? 'Concluídos arquivados automaticamente'
                : key === 'admin_delete_sync'
                  ? 'Exclusão sincronizada com o Caixa'
                  : '14:00 · Manutenção em Gel · Confirmado'}
          </text>
          <rect x="44" y="110" width="108" height="24" rx="7" fill={key === 'admin_delete_sync' ? 'rgba(224,82,82,0.2)' : GOLD} stroke={key === 'admin_delete_sync' ? RED : GOLD} />
          <text x="98" y="125.5" textAnchor="middle" fill={key === 'admin_delete_sync' ? RED : BG} fontSize="8.2" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_delete_sync' ? 'Excluir e Sincronizar' : 'Concluir Serviço'}
          </text>
          <PointerArrow x="142" y="126" />
        </AppFrame>
      );

    case 'admin_shifts':
      return (
        <AppFrame headerTitle="Turnos de Trabalho" badge="Horários">
          {[
            { name: 'Manhã', range: '08:00 — 12:00', y: 52 },
            { name: 'Tarde', range: '13:30 — 18:00', y: 86 },
            { name: 'Noite', range: '18:30 — 20:30', y: 120 },
          ].map((shift) => (
            <g key={shift.name} transform={`translate(34, ${shift.y})`}>
              <rect x="0" y="0" width="252" height="26" rx="7" fill={BG} stroke={GOLD} strokeOpacity="0.3" />
              <text x="12" y="16.5" fill={GOLD} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
                {shift.name}
              </text>
              <text x="180" y="16.5" fill={INK} fontSize="8.5" fontFamily="ui-monospace, monospace">
                {shift.range}
              </text>
            </g>
          ))}
          <PointerArrow x="268" y="68" />
        </AppFrame>
      );

    case 'admin_clients':
    case 'admin_invite_link':
    case 'admin_tech_sheet':
    case 'admin_block_ban':
    case 'admin_prereg_delete':
      return (
        <AppFrame headerTitle="Clientes e Ficha Técnica" badge="CRM">
          <rect x="32" y="50" width="256" height="44" rx="9" fill={BG} stroke={key === 'admin_tech_sheet' ? RED : GOLD} strokeOpacity="0.45" />
          <text x="44" y="68" fill={INK} fontSize="9.2" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_invite_link'
              ? 'Link único reutilizável de convite'
              : key === 'admin_tech_sheet'
                ? 'Alerta de Alergia em destaque'
                : key === 'admin_block_ban'
                  ? 'Bloqueio com cláusula ou banimento'
                  : 'Exclusão segura preserva Arquivos'}
          </text>
          <text x="44" y="82" fill={key === 'admin_tech_sheet' ? RED : MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
            {key === 'admin_tech_sheet'
              ? 'Exibido automaticamente em cada atendimento'
              : 'Histórico protegido sem perda de dados'}
          </text>
          <rect x="32" y="106" width="122" height="32" rx="8" fill={GOLD} />
          <text x="93" y="125.5" textAnchor="middle" fill={BG} fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_invite_link' ? 'Copiar Link' : 'Abrir Ficha'}
          </text>
          <rect x="166" y="106" width="122" height="32" rx="8" fill={BG} stroke={key === 'admin_block_ban' || key === 'admin_prereg_delete' ? RED : GOLD} />
          <text x="227" y="125.5" textAnchor="middle" fill={key === 'admin_block_ban' || key === 'admin_prereg_delete' ? RED : GOLD} fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_prereg_delete' ? 'Excluir Pré-cad.' : 'Moderação'}
          </text>
          <PointerArrow x={key === 'admin_block_ban' || key === 'admin_prereg_delete' ? 270 : 138} y="126" />
        </AppFrame>
      );

    case 'admin_flows':
    case 'admin_flows_button':
    case 'admin_flows_rules':
    case 'admin_flows_reactivate':
      return (
        <AppFrame headerTitle="Fluxo de Clientes" badge="Reativação">
          <g transform="translate(32, 54)">
            {[
              { title: 'Ativas', color: GREEN, x: 0 },
              { title: 'Perda de Prazo', color: GOLD, x: 88 },
              { title: 'Reativar', color: RED, x: 176 },
            ].map((col) => (
              <g key={col.title} transform={`translate(${col.x}, 0)`}>
                <rect x="0" y="0" width="80" height="50" rx="8" fill={BG} stroke={col.color} strokeOpacity="0.6" />
                <text x="40" y="20" textAnchor="middle" fill={col.color} fontSize="8" fontWeight="700" fontFamily="system-ui, sans-serif">
                  {col.title}
                </text>
                <rect x="12" y="30" width="56" height="6" rx="3" fill={SURFACE} />
              </g>
            ))}
          </g>
          <rect x="32" y="116" width="256" height="30" rx="8" fill={GOLD} />
          <text x="160" y="134.5" textAnchor="middle" fill={BG} fontSize="9.2" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_flows_rules'
              ? 'Personalizar dias e mensagens'
              : 'Enviar Reativação em 1 Toque'}
          </text>
          <PointerArrow x="260" y="134" />
        </AppFrame>
      );

    case 'admin_showcase':
    case 'admin_services':
    case 'admin_media':
    case 'admin_featured':
      return (
        <AppFrame headerTitle="Vitrine e Serviços" badge="Em Destaque">
          <rect x="32" y="50" width="122" height="98" rx="9" fill={BG} stroke={GOLD} strokeWidth="1.4" />
          <rect x="40" y="58" width="106" height="46" rx="6" fill={GOLD_SOFT} />
          <rect x="46" y="64" width="60" height="14" rx="5" fill={GOLD} />
          <text x="76" y="74" textAnchor="middle" fill={BG} fontSize="7.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Em Destaque
          </text>
          <text x="42" y="120" fill={INK} fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Banho em Gel
          </text>
          <text x="42" y="134" fill={MUTED} fontSize="7.5" fontFamily="system-ui, sans-serif">
            Retorno: 21 dias
          </text>
          <rect x="166" y="50" width="122" height="98" rx="9" fill={BG} stroke={GOLD} strokeOpacity="0.25" />
          <text x="227" y="78" textAnchor="middle" fill={GOLD} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            Fotos e Vídeos
          </text>
          <rect x="184" y="92" width="86" height="24" rx="7" fill={GOLD} />
          <text x="227" y="107.5" textAnchor="middle" fill={BG} fontSize="8.2" fontWeight="700" fontFamily="system-ui, sans-serif">
            Enviar Mídia
          </text>
          <PointerArrow x={key === 'admin_featured' ? 104 : 254} y={key === 'admin_featured' ? 76 : 108} />
        </AppFrame>
      );

    case 'admin_cash':
    case 'admin_cash_entries':
    case 'admin_cash_forecast':
    case 'admin_cash_delete':
    case 'admin_cash_export':
      return (
        <AppFrame
          headerTitle="Caixa e Fechamento Mensal"
          badge={key === 'admin_cash_export' ? 'PDF e CSV' : 'Financeiro'}
        >
          <g transform="translate(32, 50)">
            <rect x="0" y="0" width="124" height="44" rx="8" fill={BG} stroke={GREEN} strokeOpacity="0.5" />
            <text x="12" y="16" fill={MUTED} fontSize="7.6" fontFamily="system-ui, sans-serif">Entradas</text>
            <text x="12" y="34" fill={GREEN} fontSize="11.5" fontWeight="700" fontFamily="ui-monospace, monospace">R$ 6.420,00</text>

            <rect x="132" y="0" width="124" height="44" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.5" />
            <text x="144" y="16" fill={MUTED} fontSize="7.6" fontFamily="system-ui, sans-serif">Previsão Confirmada</text>
            <text x="144" y="34" fill={GOLD} fontSize="11.5" fontWeight="700" fontFamily="ui-monospace, monospace">R$ 2.180,00</text>
          </g>
          <rect x="32" y="106" width="256" height="40" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="44" y="129.5" fill={INK} fontSize="8.5" fontWeight="600" fontFamily="system-ui, sans-serif">
            {key === 'admin_cash_export'
              ? 'Exportar Fechamento Mensal'
              : key === 'admin_cash_delete'
                ? 'Exclusão conciliada automaticamente'
                : 'Lançamentos sem duplicidade'}
          </text>
          <rect x="196" y="114" width="82" height="24" rx="7" fill={GOLD} />
          <text x="237" y="129.5" textAnchor="middle" fill={BG} fontSize="8.2" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_cash_export' ? 'PDF e CSV' : 'Novo Lanç.'}
          </text>
          <PointerArrow x="264" y="130" />
        </AppFrame>
      );

    case 'admin_reports':
    case 'admin_inventory':
    case 'admin_charts':
    case 'admin_goals':
      return (
        <AppFrame
          headerTitle={key === 'admin_inventory' ? 'Estoque Crítico' : 'Relatórios e Metas'}
          badge={key === 'admin_inventory' ? 'Alerta' : 'Períodos'}
        >
          {key === 'admin_inventory' ? (
            <g>
              <rect x="34" y="54" width="252" height="40" rx="8" fill={BG} stroke={RED} strokeOpacity="0.65" />
              <text x="46" y="71" fill={INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
                Gel Construtor Nude · Estoque: 2 un
              </text>
              <text x="46" y="84" fill={RED} fontSize="7.8" fontWeight="600" fontFamily="system-ui, sans-serif">
                Abaixo do mínimo (5 un) — Robô avisou
              </text>
              <rect x="34" y="104" width="252" height="36" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.25" />
              <text x="46" y="125" fill={MUTED} fontSize="8.4" fontFamily="system-ui, sans-serif">
                Top Coat Brilho Intenso · Estoque: 9 un (OK)
              </text>
            </g>
          ) : (
            <g>
              <g transform="translate(46, 54)">
                {[38, 56, 48, 72, 64, 82].map((h, idx) => (
                  <rect
                    key={idx}
                    x={idx * 38}
                    y={86 - h}
                    width="24"
                    height={h}
                    rx="5"
                    fill={idx === 5 ? GOLD : GOLD_SOFT}
                    stroke={GOLD}
                    strokeOpacity="0.45"
                  />
                ))}
              </g>
              <text x="160" y="156" textAnchor="middle" fill={MUTED} fontSize="8" fontFamily="system-ui, sans-serif">
                {key === 'admin_goals'
                  ? 'Acompanhamento ao vivo das metas mensais'
                  : 'Análise mensal, trimestral e anual'}
              </text>
            </g>
          )}
        </AppFrame>
      );

    case 'admin_bot':
    case 'admin_bot_messages':
    case 'admin_bot_test':
    case 'admin_bot_devices':
      return (
        <AppFrame headerTitle="Robô Gmail e Push PWA" badge="Diagnóstico">
          <rect x="32" y="50" width="256" height="42" rx="8" fill={BG} stroke={GREEN} strokeOpacity="0.5" />
          <circle cx="48" cy="71" r="6" fill={GREEN} />
          <text x="62" y="68" fill={INK} fontSize="8.8" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_bot_devices'
              ? 'Dispositivos isolados por conta ativa'
              : key === 'admin_bot_messages'
                ? 'Modelos de confirmação e lembrete'
                : 'Teste real de entrega Gmail e Push'}
          </text>
          <text x="62" y="81" fill={MUTED} fontSize="7.6" fontFamily="system-ui, sans-serif">
            Monitoramento instantâneo de falhas
          </text>
          <rect x="32" y="106" width="122" height="32" rx="8" fill={GOLD} />
          <text x="93" y="125.5" textAnchor="middle" fill={BG} fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Testar Gmail
          </text>
          <rect x="166" y="106" width="122" height="32" rx="8" fill={BG} stroke={GOLD} />
          <text x="227" y="125.5" textAnchor="middle" fill={GOLD} fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
            Testar Push
          </text>
          <PointerArrow x={key === 'admin_bot_devices' ? 256 : 138} y="126" />
        </AppFrame>
      );

    case 'admin_team_backup':
    case 'admin_team':
    case 'admin_archives_revert':
    case 'admin_backup':
      return (
        <AppFrame headerTitle="Equipe, Arquivos e Backup" badge="Segurança">
          <rect x="32" y="50" width="256" height="42" rx="8" fill={BG} stroke={GOLD} strokeOpacity="0.35" />
          <text x="44" y="68" fill={INK} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_team'
              ? 'Convites temporários revogáveis'
              : key === 'admin_archives_revert'
                ? 'Reverter Conclusão com auditoria'
                : 'Backup JSON completo dos dados'}
          </text>
          <text x="44" y="81" fill={MUTED} fontSize="7.8" fontFamily="system-ui, sans-serif">
            Controle total de acessos e histórico do estúdio
          </text>
          <rect x="66" y="108" width="188" height="32" rx="8" fill={GOLD} />
          <text x="160" y="127.5" textAnchor="middle" fill={BG} fontSize="9" fontWeight="700" fontFamily="system-ui, sans-serif">
            {key === 'admin_team'
              ? 'Gerar Convite Temporário'
              : key === 'admin_archives_revert'
                ? 'Reverter Conclusão'
                : 'Baixar Backup JSON'}
          </text>
          <PointerArrow x="238" y="128" />
        </AppFrame>
      );

    default:
      return (
        <AppFrame headerTitle="Central de Ajuda" badge="Guia">
          <circle cx="160" cy="94" r="28" fill={GOLD_SOFT} stroke={GOLD} strokeWidth="1.5" />
          <text x="160" y="102" textAnchor="middle" fill={GOLD} fontSize="22" fontWeight="700" fontFamily="serif">
            ?
          </text>
          <text x="160" y="142" textAnchor="middle" fill={INK} fontSize="9" fontWeight="600" fontFamily="system-ui, sans-serif">
            Guia ilustrado passo a passo
          </text>
        </AppFrame>
      );
  }
}

export const HelpStepIllustration: React.FC<HelpStepIllustrationProps> = ({
  visualKey,
  fallbackKey,
  title,
  className = '',
}) => {
  const activeKey = visualKey || fallbackKey || 'generic_guide';

  return (
    <div
      className={`overflow-hidden rounded-xl border border-[#D4AF55]/20 bg-[#1C1C1C] ${className}`}
      data-testid={`help-illustration-${activeKey}`}
    >
      <svg
        viewBox="0 0 320 180"
        role="img"
        aria-label={title ? `Ilustração: ${title}` : 'Ilustração do passo'}
        className="block h-auto w-full select-none"
      >
        <rect x="0" y="0" width="320" height="180" fill={BG} />
        {renderScene(activeKey)}
      </svg>
    </div>
  );
};
