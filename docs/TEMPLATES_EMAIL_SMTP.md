# Templates Oficiais de E-mail SMTP — M&Q DESIGNER (Mariane Quintiliano)

Todos os templates abaixo seguem integralmente a identidade visual do sistema (**preto `#1C1C1C`**, **chumbo `#2A2A2A`**, **dourado `#D4AF55`** e **branco `#F7F7F5`**), exibem a **logo circular oficial**, corrigem a tag quebrada `</ a>` e apontam diretamente para as **telas dedicadas e protegidas por perguntas de segurança** já conectadas ao banco de dados.

## Configuração Obrigatória de URLs no Supabase

No painel do Supabase em **Authentication → URL Configuration**:

- **Site URL:** `https://m-q-designer.vercel.app`
- **Redirect URLs** (adicione todas):
  - `https://m-q-designer.vercel.app/auth/**`
  - `https://m-q-designer.vercel.app/gestao-mq-privado/**`
  - `http://localhost:3000/auth/**`

## Onde colar os códigos abaixo

No painel do Supabase, acesse **Authentication → Emails → Templates**, selecione cada tipo de e-mail abaixo, copie o **Assunto (Subject)** e cole o **HTML completo** no campo **Message Body**.

## 1. Confirm signup (Confirmação de Cadastro)

- **Assunto (Subject):** `Confirme seu cadastro — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/confirmar-cadastro`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Confirme sua Conta</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Confirme seu cadastro na plataforma Mariane Quintiliano — Nail Designer.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">NAIL DESIGNER · CONFIRMAÇÃO DE CADASTRO</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Confirme sua Conta</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Falta apenas um passo para ativar sua conta exclusiva e realizar agendamentos na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:18px 16px;">
                    <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">Código de confirmação</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">{{ .Token }}</p>
                  </td>
                </tr>
              </table>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Ou clique no botão abaixo para abrir nossa tela segura de confirmação:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="{{ .SiteURL }}/auth/confirmar-cadastro?token_hash={{ .TokenHash }}&type=signup" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">Confirmar minha conta</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Este link é pessoal, de uso único e expira em <strong style="color:#F7F7F5;">24 horas</strong>. Ao acessar, solicitaremos a validação dos seus dados de titularidade para garantir sua segurança.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## 2. Reset password (Redefinição de Senha — Cliente e Administrador)

- **Assunto (Subject):** `Redefinição de senha — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/redefinir-senha`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Criar Nova Senha</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Recebemos uma solicitação de redefinição de senha para sua conta.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">RECUPERAÇÃO DE ACESSO · SEGURANÇA</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Criar Nova Senha</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Identificamos um pedido de redefinição de senha para a sua conta na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Clique no botão abaixo para abrir a tela protegida de redefinição de credencial:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="{{ .SiteURL }}/auth/redefinir-senha?token_hash={{ .TokenHash }}&type=recovery" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">Criar nova senha</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Este link é de uso único e válido por <strong style="color:#F7F7F5;">1 hora</strong>. Para impedir acessos indevidos, nossa tela exigirá a confirmação de perguntas de segurança da sua conta antes de salvar a nova senha. Se você não solicitou esta alteração, ignore este e-mail.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## 3. Change email address (Alteração de E-mail — Cliente e Administrador)

- **Assunto (Subject):** `Confirme a alteração do seu e-mail — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/confirmar-email`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Confirmar Novo E-mail</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Confirme o novo endereço de e-mail vinculado à sua conta.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">ATUALIZAÇÃO CADASTRAL · SEGURANÇA</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Confirmar Novo E-mail</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Recebemos uma solicitação para atualizar o endereço de e-mail da sua conta para <strong style="color:#F2D27A;">{{ .NewEmail }}</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Clique no botão abaixo para validar sua identidade e concluir a atualização no sistema:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="{{ .SiteURL }}/auth/confirmar-email?token_hash={{ .TokenHash }}&type=email_change" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">Confirmar novo e-mail</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Por proteção contra invasões, será exigida a confirmação dos dados de titularidade antes da sincronização do novo e-mail no banco de dados. Se você não pediu esta mudança, desconsidere esta mensagem.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## 4. Magic link (Acesso Seguro por Link)

- **Assunto (Subject):** `Seu link seguro de acesso — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/acesso-magico`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Entrar na sua Conta</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Link exclusivo de acesso único à sua conta.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">ACESSO SEGURO · LINK EXCLUSIVO</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Entrar na sua Conta</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Utilize o código ou o link exclusivo abaixo para acessar sua conta com verificação de identidade:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:18px 16px;">
                    <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">Código de acesso</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">{{ .Token }}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="{{ .SiteURL }}/auth/acesso-magico?token_hash={{ .TokenHash }}&type=magiclink" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">Validar e acessar conta</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Este acesso é individual e expira automaticamente em poucos minutos. Nunca encaminhe este e-mail para terceiros.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## 5. Invite user (Convite de Nova Conta)

- **Assunto (Subject):** `Você foi convidada(o) — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/convite`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Ativar sua Conta</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Ative sua conta exclusiva na plataforma Mariane Quintiliano — Nail Designer.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">CONVITE EXCLUSIVO · ATIVAÇÃO</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Ativar sua Conta</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Sua conta foi pré-cadastrada na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>. Clique no botão abaixo para validar seus dados e definir sua senha pessoal:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="{{ .SiteURL }}/auth/convite?token_hash={{ .TokenHash }}&type=invite" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">Ativar minha conta</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Ao acessar o link, você passará pela verificação de titularidade e criará sua senha pessoal com criptografia segura.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## 6. Reauthentication (Código de Reautenticação)

- **Assunto (Subject):** `Código de confirmação de segurança — Mariane Quintiliano Nail Designer`
- **Tela de destino no sistema:** `/auth/redefinir-senha`

```html
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Confirme sua Identidade</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">Use o código de confirmação para autorizar uma ação sensível.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="https://m-q-designer.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">PROTEÇÃO DE CONTA · REAUTENTICAÇÃO</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">Confirme sua Identidade</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Para autorizar a alteração de segurança solicitada na sua conta, informe o código numérico abaixo:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:18px 16px;">
                    <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">Código de reautenticação</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">{{ .Token }}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">Este código tem validade curta e uso único. Se você não solicitou esta ação sensível, altere sua senha imediatamente.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
```

## Templates Automáticos via Backend Gmail SMTP

Os 3 e-mails administrativos e de segurança abaixo já são gerados e enviados automaticamente pelo servidor (`server/lib/emailTemplates.ts`) com a mesma logo oficial e identidade visual:

1. **Código 2FA Administrativo** (`/api/admin/send-login-code`) — validade de 10 minutos e limite de 3 tentativas.
2. **Convite Exclusivo de Nova Administradora** (`/api/admin/create-invite`) — direciona para `/gestao-mq-privado/aceitar-convite` com validação de CPF e telefone.
3. **Alerta de Segurança após Alteração Confirmada** (`/api/client/complete-auth-action`) — enviado automaticamente após redefinição de senha, alteração de e-mail ou ativação de conta verificada.
