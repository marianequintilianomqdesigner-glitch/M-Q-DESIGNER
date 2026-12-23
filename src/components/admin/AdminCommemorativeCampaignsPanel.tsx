import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  EyeOff,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  adminDeleteCommemorativeCampaign,
  adminListCommemorativeCampaigns,
  adminUpsertCommemorativeCampaign,
  uploadCommemorativeVideo,
  type CommemorativeCampaignAdmin,
} from '../../services/commemorativeService';
import { formatDateBR } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';

const HOLIDAY_OPTIONS = [
  { value: 'natal_ano_novo', label: 'Natal e Ano Novo (combinada)' },
  { value: 'natal', label: 'Natal' },
  { value: 'ano_novo', label: 'Ano Novo' },
  { value: 'personalizado', label: 'Personalizada' },
] as const;

const PRESET_OPTIONS = [
  { value: 'natal_ano_novo_gala', label: 'Gala Natal e Ano Novo' },
  { value: 'natal_ouro_neve', label: 'Natal Ouro e Neve' },
  { value: 'ano_novo_fogos_dourados', label: 'Fogos Dourados de Ano Novo' },
] as const;

const inputClass =
  'h-10 w-full rounded-xl border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted focus:border-mq-gold/60 focus:outline-none';
const labelClass = 'mb-1.5 block text-[11px] font-semibold tracking-wide text-mq-muted uppercase';

function toLocalInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function AdminCommemorativeCampaignsPanel() {
  const [items, setItems] = useState<CommemorativeCampaignAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [holidayKey, setHolidayKey] = useState<string>('natal_ano_novo');
  const [presetId, setPresetId] = useState<string>('natal_ano_novo_gala');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [priority, setPriority] = useState('80');
  const [isActive, setIsActive] = useState(true);
  const [repeatYearly, setRepeatYearly] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [clearCustomVideo, setClearCustomVideo] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await adminListCommemorativeCampaigns());
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível carregar.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = useCallback(() => {
    setEditingId(null);
    setTitle('');
    setMessage('');
    setHolidayKey('natal_ano_novo');
    setPresetId('natal_ano_novo_gala');
    setStartsAt('');
    setEndsAt('');
    setPriority('80');
    setIsActive(true);
    setRepeatYearly(false);
    setVideoFile(null);
    setClearCustomVideo(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const startEdit = (campaign: CommemorativeCampaignAdmin) => {
    setEditingId(campaign.id);
    setTitle(campaign.title);
    setMessage(campaign.message);
    setHolidayKey(campaign.holiday_key);
    setPresetId(campaign.video_preset_id);
    setStartsAt(toLocalInputValue(campaign.starts_at));
    setEndsAt(toLocalInputValue(campaign.ends_at));
    setPriority(String(campaign.priority));
    setIsActive(campaign.is_active);
    setRepeatYearly(campaign.repeat_yearly);
    setVideoFile(null);
    setClearCustomVideo(false);
  };

  const handleToggleActive = async (campaign: CommemorativeCampaignAdmin) => {
    try {
      await adminUpsertCommemorativeCampaign({
        id: campaign.id,
        isActive: !campaign.is_active,
      });
      toast.success(
        campaign.is_active
          ? 'Campanha desativada.'
          : 'Campanha ativada.',
      );
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível atualizar.',
      );
    }
  };

  const handleResetDismissals = async (
    campaign: CommemorativeCampaignAdmin,
  ) => {
    try {
      await adminUpsertCommemorativeCampaign({
        id: campaign.id,
        isActive: campaign.is_active,
        resetDismissals: true,
      });
      toast.success('Clientes voltarão a ver esta campanha.');
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível restaurar.',
      );
    }
  };

  const handleDelete = async (campaign: CommemorativeCampaignAdmin) => {
    if (!window.confirm(`Excluir a campanha "${campaign.title}"?`)) return;
    try {
      await adminDeleteCommemorativeCampaign(campaign.id);
      toast.success('Campanha excluída.');
      if (editingId === campaign.id) resetForm();
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível excluir.',
      );
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!title.trim() || !message.trim() || !startsAt || !endsAt) {
      toast.error('Preencha título, mensagem e período completo.');
      return;
    }
    setSaving(true);
    try {
      let customUrl: string | null | undefined;
      let customPath: string | null | undefined;
      if (videoFile) {
        if (!/^video\/(mp4|webm)$/.test(videoFile.type)) {
          toast.error('O vídeo precisa ser MP4 ou WebM.');
          return;
        }
        if (videoFile.size > 15728640) {
          toast.error('O vídeo pode ter no máximo 15 MB.');
          return;
        }
        const uploaded = await uploadCommemorativeVideo(videoFile);
        customPath = uploaded.path;
        customUrl = uploaded.url;
      } else if (clearCustomVideo) {
        customPath = '';
        customUrl = '';
      }

      await adminUpsertCommemorativeCampaign({
        id: editingId,
        title: title.trim(),
        message: message.trim(),
        holidayKey,
        videoPresetId: presetId,
        customVideoUrl: customUrl,
        customVideoStoragePath: customPath,
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        isActive,
        priority: Number(priority) || 10,
        repeatYearly,
      });
      toast.success(
        editingId ? 'Campanha atualizada.' : 'Campanha criada.',
      );
      resetForm();
      await load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível salvar.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto pb-6">
      <div className="rounded-2xl border border-mq-border bg-mq-charcoal px-4 py-3.5">
        <div className="flex items-center gap-2">
          <Sparkles size={18} className="text-mq-gold" />
          <h2 className="font-display text-sm font-semibold text-mq-white sm:text-base">
            Datas Comemorativas
          </h2>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-mq-muted">
          Apresentação especial no portal da cliente em datas comemorativas.
          Ao tocar em “Não ver novamente”, aquela campanha nunca mais aparece
          para ela, mas a próxima data comemorativa surge normalmente.
        </p>
      </div>

      {errorMsg ? (
        <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="flex min-w-0 flex-col gap-2.5" aria-label="Campanhas cadastradas">
          {loading ? (
            <div className="flex items-center gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-6 text-sm text-mq-muted">
              <Loader2 size={16} className="animate-spin" /> Carregando campanhas…
            </div>
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-mq-border bg-mq-charcoal px-4 py-6 text-sm text-mq-muted">
              Nenhuma campanha cadastrada ainda.
            </p>
          ) : (
            items.map((campaign) => (
              <article
                key={campaign.id}
                className="rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-mq-white">
                      {campaign.title}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-mq-muted">
                      {campaign.slug ?? 'sem slug'} · prioridade{' '}
                      {campaign.priority}
                      {campaign.custom_video_url ? ' · vídeo próprio' : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {campaign.is_currently_running ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <Play size={10} /> No ar agora
                      </span>
                    ) : null}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        campaign.is_active
                          ? 'bg-mq-gold/15 text-mq-gold'
                          : 'bg-white/5 text-mq-muted'
                      }`}
                    >
                      {campaign.is_active ? 'Ativa' : 'Inativa'}
                    </span>
                  </div>
                </div>

                <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-mq-white/80">
                  {campaign.message}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-mq-muted">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock size={12} />
                    {formatDateBR(campaign.starts_at)} até{' '}
                    {formatDateBR(campaign.ends_at)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <EyeOff size={12} />
                    {campaign.dismissed_count ?? 0} não verão novamente
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleActive(campaign)}
                    className="inline-flex h-8 items-center rounded-lg border border-mq-border px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50"
                  >
                    {campaign.is_active ? 'Desativar' : 'Ativar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(campaign)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-border px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50"
                  >
                    <Pencil size={12} /> Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResetDismissals(campaign)}
                    disabled={!campaign.dismissed_count}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-border px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-40"
                  >
                    <RotateCcw size={12} /> Mostrar novamente
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(campaign)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-500/40 px-2.5 text-[11px] font-semibold text-red-300 transition-colors hover:bg-red-500/10"
                  >
                    <Trash2 size={12} /> Excluir
                  </button>
                </div>
              </article>
            ))
          )}
        </section>

        <form
          onSubmit={handleSubmit}
          className="h-fit rounded-2xl border border-mq-border bg-mq-charcoal px-4 py-4"
          aria-label="Nova ou edição de campanha"
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-mq-white">
            <Plus size={15} className="text-mq-gold" />
            {editingId ? 'Editar campanha' : 'Nova campanha'}
          </p>

          <div className="mt-3 flex flex-col gap-3">
            <div>
              <label className={labelClass} htmlFor="comm-title">Título</label>
              <input
                id="comm-title"
                className={inputClass}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Feliz Ano Novo"
                maxLength={120}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="comm-message">Mensagem</label>
              <textarea
                id="comm-message"
                className="w-full rounded-xl border border-mq-border bg-mq-black px-3 py-2.5 text-sm text-mq-white placeholder:text-mq-muted focus:border-mq-gold/60 focus:outline-none"
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Frase acolhedora que aparece para a cliente."
                maxLength={600}
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelClass} htmlFor="comm-holiday">Data</label>
                <select
                  id="comm-holiday"
                  className={inputClass}
                  value={holidayKey}
                  onChange={(e) => setHolidayKey(e.target.value)}
                >
                  {HOLIDAY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="comm-preset">Apresentação</label>
                <select
                  id="comm-preset"
                  className={inputClass}
                  value={presetId}
                  onChange={(e) => setPresetId(e.target.value)}
                >
                  {PRESET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelClass} htmlFor="comm-starts">Início</label>
                <input
                  id="comm-starts"
                  type="datetime-local"
                  className={inputClass}
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="comm-ends">Término</label>
                <input
                  id="comm-ends"
                  type="datetime-local"
                  className={inputClass}
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelClass} htmlFor="comm-priority">Prioridade</label>
                <input
                  id="comm-priority"
                  type="number"
                  min={0}
                  max={1000}
                  className={inputClass}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </div>
              <div className="flex flex-col justify-end gap-1.5 pb-0.5">
                <label className="inline-flex items-center gap-2 text-xs text-mq-white">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  Ativa
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-mq-white">
                  <input
                    type="checkbox"
                    checked={repeatYearly}
                    onChange={(e) => setRepeatYearly(e.target.checked)}
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  Repetir todo ano
                </label>
              </div>
            </div>

            <div>
              <span className={labelClass}>Vídeo próprio (opcional)</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm"
                className="hidden"
                onChange={(e) => {
                  setVideoFile(e.target.files?.[0] ?? null);
                  if (e.target.files?.[0]) setClearCustomVideo(false);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-mq-border px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/50"
              >
                <Upload size={13} />
                {videoFile ? videoFile.name : 'Enviar MP4 ou WebM (até 15 MB)'}
              </button>
              <p className="mt-1.5 text-[11px] leading-relaxed text-mq-muted">
                Se enviar um vídeo, ele substitui a apresentação animada no
                portal da cliente.
              </p>
              {editingId ? (
                <label className="mt-1.5 inline-flex items-center gap-2 text-xs text-mq-white">
                  <input
                    type="checkbox"
                    checked={clearCustomVideo}
                    onChange={(e) => setClearCustomVideo(e.target.checked)}
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  Remover vídeo próprio atual
                </label>
              ) : null}
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-mq-gold px-4 text-sm font-semibold text-mq-black transition-opacity disabled:opacity-60"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : null}
              {editingId ? 'Salvar alterações' : 'Criar campanha'}
            </button>
            {editingId ? (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-mq-border px-3 text-xs font-semibold text-mq-muted transition-colors hover:text-mq-white"
              >
                Cancelar
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>
  );
}
