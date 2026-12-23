import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Edit3,
  Eye,
  Film,
  Grid2x2,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  adminDeleteCommemorativeCampaign,
  adminListCommemorativeCampaigns,
  adminUpsertCommemorativeCampaign,
  resolveCampaignLifecycleStatus,
  uploadCommemorativeVideo,
  type CommemorativeCampaignAdmin,
  type CommemorativeCampaignDisplay,
} from '../../services/commemorativeService';
import { STUDIO_TIMEZONE } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import {
  BRAZILIAN_HOLIDAY_CATEGORY_LABELS,
  BRAZILIAN_HOLIDAY_PRESETS,
  buildSuggestedDateWindowForPreset,
  findBrazilianHolidayPreset,
  type BrazilianHolidayCategory,
  type BrazilianHolidayPreset,
} from '../commemorative/brazilianHolidayLibrary';
import { CommemorativeVideoStage } from '../commemorative/CommemorativeVideoStage';
import { CommemorativePresentationModal } from '../client/CommemorativePresentationModal';

interface CampaignFormState {
  readonly id: string | null;
  readonly title: string;
  readonly message: string;
  readonly holidayKey: string;
  readonly videoPresetId: string;
  readonly customVideoUrl: string | null;
  readonly customVideoStoragePath: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly isActive: boolean;
  readonly priority: number;
  readonly repeatYearly: boolean;
  readonly resetDismissals: boolean;
}

function toDatetimeLocalValue(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTimeStudioBR(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString('pt-BR');
  }
}

function createInitialForm(
  preset: BrazilianHolidayPreset = BRAZILIAN_HOLIDAY_PRESETS[0],
): CampaignFormState {
  const windowDates = buildSuggestedDateWindowForPreset(preset);
  return {
    id: null,
    title: preset.defaultTitle,
    message: preset.defaultMessage,
    holidayKey: preset.holidayKey,
    videoPresetId: preset.id,
    customVideoUrl: null,
    customVideoStoragePath: null,
    startsAt: windowDates.startsAt,
    endsAt: windowDates.endsAt,
    isActive: true,
    priority: 80,
    repeatYearly: true,
    resetDismissals: false,
  };
}

function renderStatusBadge(campaign: CommemorativeCampaignAdmin) {
  const status = resolveCampaignLifecycleStatus(campaign);
  if (status === 'active_now') {
    return (
      <span className="inline-flex shrink-0 items-center rounded-md border border-emerald-500/45 bg-emerald-950/45 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
        Ativa agora
      </span>
    );
  }
  if (status === 'scheduled') {
    return (
      <span className="inline-flex shrink-0 items-center rounded-md border border-[#D4AF55]/50 bg-[#D4AF55]/15 px-2 py-0.5 text-[10px] font-semibold text-[#E6C267]">
        Programada
      </span>
    );
  }
  if (status === 'ended') {
    return (
      <span className="inline-flex shrink-0 items-center rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-[#B8B8B2]">
        Encerrada
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-[#9A9A94]">
      Inativa
    </span>
  );
}

export function CommemorativeDatesCenter() {
  const [campaigns, setCampaigns] = useState<CommemorativeCampaignAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<CampaignFormState>(() => createInitialForm());
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryCategory, setGalleryCategory] = useState<
    'all' | BrazilianHolidayCategory
  >('all');
  const [galleryQuery, setGalleryQuery] = useState('');
  const [previewTarget, setPreviewTarget] =
    useState<CommemorativeCampaignDisplay | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadCampaigns = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const list = await adminListCommemorativeCampaigns();
      setCampaigns(list);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar as datas comemorativas.',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaigns(false);
  }, [loadCampaigns]);

  const filteredGalleryPresets = useMemo(() => {
    const q = galleryQuery.trim().toLowerCase();
    return BRAZILIAN_HOLIDAY_PRESETS.filter((preset) => {
      if (galleryCategory !== 'all' && preset.category !== galleryCategory) {
        return false;
      }
      if (!q) return true;
      const hay = `${preset.name} ${preset.dateHint} ${preset.defaultTitle} ${preset.ribbonLabel}`.toLowerCase();
      return hay.includes(q);
    });
  }, [galleryCategory, galleryQuery]);

  const activePreset = useMemo(
    () => findBrazilianHolidayPreset(form.videoPresetId),
    [form.videoPresetId],
  );

  const openCreateEditor = () => {
    setForm(createInitialForm(BRAZILIAN_HOLIDAY_PRESETS[0]));
    setEditorOpen(true);
  };

  const openEditEditor = (item: CommemorativeCampaignAdmin) => {
    setForm({
      id: item.id,
      title: item.title,
      message: item.message,
      holidayKey: item.holiday_key,
      videoPresetId: item.video_preset_id,
      customVideoUrl: item.custom_video_url,
      customVideoStoragePath: item.custom_video_storage_path,
      startsAt: toDatetimeLocalValue(item.starts_at),
      endsAt: toDatetimeLocalValue(item.ends_at),
      isActive: item.is_active,
      priority: item.priority,
      repeatYearly: item.repeat_yearly,
      resetDismissals: false,
    });
    setEditorOpen(true);
  };

  const applyPresetFromGallery = (
    preset: BrazilianHolidayPreset,
    applySuggestedCopy: boolean,
  ) => {
    const windowDates = buildSuggestedDateWindowForPreset(preset);
    setForm((prev) => ({
      ...prev,
      holidayKey: preset.holidayKey,
      videoPresetId: preset.id,
      customVideoUrl: null,
      customVideoStoragePath: null,
      title: applySuggestedCopy || !prev.id ? preset.defaultTitle : prev.title,
      message:
        applySuggestedCopy || !prev.id ? preset.defaultMessage : prev.message,
      startsAt: !prev.id ? windowDates.startsAt : prev.startsAt,
      endsAt: !prev.id ? windowDates.endsAt : prev.endsAt,
    }));
    setGalleryOpen(false);
    toast.success(`Apresentação "${preset.name}" selecionada.`);
  };

  const handleVideoFileUpload = async (file: File) => {
    setUploading(true);
    try {
      const uploaded = await uploadCommemorativeVideo(file);
      setForm((prev) => ({
        ...prev,
        customVideoUrl: uploaded.url,
        customVideoStoragePath: uploaded.storagePath,
      }));
      toast.success('Vídeo enviado com sucesso!');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Falha ao enviar o vídeo.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async () => {
    if (!form.title.trim() || !form.message.trim()) {
      toast.error('Preencha o título e a mensagem comemorativa.');
      return;
    }
    if (!form.startsAt || !form.endsAt) {
      toast.error('Defina a data de início e a data de término.');
      return;
    }
    const startIso = new Date(form.startsAt).toISOString();
    const endIso = new Date(form.endsAt).toISOString();
    if (Date.parse(endIso) <= Date.parse(startIso)) {
      toast.error('A data de término deve ser posterior à data de início.');
      return;
    }

    setSaving(true);
    try {
      await adminUpsertCommemorativeCampaign({
        id: form.id,
        title: form.title.trim(),
        message: form.message.trim(),
        holidayKey: form.holidayKey,
        videoPresetId: form.videoPresetId,
        customVideoUrl: form.customVideoUrl,
        customVideoStoragePath: form.customVideoStoragePath,
        startsAt: startIso,
        endsAt: endIso,
        isActive: form.isActive,
        priority: form.priority,
        repeatYearly: form.repeatYearly,
        resetDismissals: form.id ? form.resetDismissals : false,
      });
      toast.success(
        form.id
          ? 'Apresentação comemorativa atualizada!'
          : 'Nova apresentação comemorativa criada!',
      );
      setEditorOpen(false);
      await loadCampaigns(true);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a apresentação.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (item: CommemorativeCampaignAdmin) => {
    setBusyActionId(item.id);
    try {
      await adminUpsertCommemorativeCampaign({
        id: item.id,
        title: item.title,
        message: item.message,
        holidayKey: item.holiday_key,
        videoPresetId: item.video_preset_id,
        customVideoUrl: item.custom_video_url,
        customVideoStoragePath: item.custom_video_storage_path,
        startsAt: item.starts_at,
        endsAt: item.ends_at,
        isActive: !item.is_active,
        priority: item.priority,
        repeatYearly: item.repeat_yearly,
        resetDismissals: false,
      });
      toast.success(
        !item.is_active
          ? 'Apresentação ativada com sucesso.'
          : 'Apresentação desativada.',
      );
      await loadCampaigns(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao atualizar status.',
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmDelete = async (campaignId: string) => {
    setBusyActionId(campaignId);
    try {
      await adminDeleteCommemorativeCampaign(campaignId);
      setConfirmDeleteId(null);
      toast.success('Apresentação comemorativa excluída.');
      await loadCampaigns(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao excluir apresentação.',
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const openClientPreviewFromCampaign = (item: CommemorativeCampaignAdmin) => {
    setPreviewTarget({
      id: item.id,
      title: item.title,
      message: item.message,
      holiday_key: item.holiday_key,
      video_preset_id: item.video_preset_id,
      custom_video_url: item.custom_video_url,
      starts_at: item.starts_at,
      ends_at: item.ends_at,
    });
  };

  const openClientPreviewFromDraft = () => {
    setPreviewTarget({
      id: form.id ?? 'draft-preview',
      title: form.title.trim() || activePreset.defaultTitle,
      message: form.message.trim() || activePreset.defaultMessage,
      holiday_key: form.holidayKey,
      video_preset_id: form.videoPresetId,
      custom_video_url: form.customVideoUrl,
      starts_at: form.startsAt,
      ends_at: form.endsAt,
    });
  };

  return (
    <div
      data-testid="commemorative-dates-center"
      className="space-y-4 text-[#F7F7F5]"
    >
      {/* Cabeçalho executivo */}
      <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#242424] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-[#F7F7F5] sm:text-lg">
              Central de Datas Comemorativas
            </h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[#B8B8B2]">
            Programe apresentações em vídeo para o portal da cliente com nossa biblioteca de 18 datas do Brasil ou envie seu próprio vídeo em MP4 ou WebM.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="commemorative-open-library-btn"
            onClick={() => {
              if (!editorOpen) {
                setForm(createInitialForm(BRAZILIAN_HOLIDAY_PRESETS[0]));
                setEditorOpen(true);
              }
              setGalleryOpen(true);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#D4AF55]/50 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55] hover:text-[#1C1C1C] whitespace-nowrap"
          >
            <Grid2x2 size={14} aria-hidden="true" />
            <span>Biblioteca do Brasil (18)</span>
          </button>

          <button
            type="button"
            data-testid="commemorative-new-campaign-btn"
            onClick={openCreateEditor}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#D4AF55] px-3.5 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 whitespace-nowrap"
          >
            <Plus size={15} aria-hidden="true" />
            <span>Nova Apresentação</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadCampaigns(true);
            }}
            disabled={refreshing}
            aria-label="Atualizar lista de datas comemorativas"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-[#1C1C1C] text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55] disabled:opacity-50"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-[#D4AF55]' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* Editor Completo (quando aberto) */}
      {editorOpen && (
        <section
          data-testid="commemorative-editor-panel"
          className="space-y-4 rounded-2xl border border-[#D4AF55]/45 bg-[#242424] p-4 sm:p-5"
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
            <h3 className="font-display text-sm font-semibold text-[#F7F7F5] sm:text-base">
              {form.id ? 'Editar Apresentação Comemorativa' : 'Criar Apresentação Comemorativa'}
            </h3>
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              aria-label="Fechar editor"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-[#1C1C1C] text-[#B8B8B2] hover:border-[#D4AF55] hover:text-[#F7F7F5]"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Coluna de Preview ao vivo + Seleção de Vídeo */}
            <div className="space-y-3 lg:col-span-5">
              <div className="overflow-hidden rounded-xl border border-[#D4AF55]/35 bg-[#14120F]">
                <CommemorativeVideoStage
                  videoPresetId={form.videoPresetId}
                  customVideoUrl={form.customVideoUrl}
                  title={form.title || activePreset.defaultTitle}
                  showControls
                />
              </div>

              <div className="rounded-xl border border-white/10 bg-[#1C1C1C] p-3">
                <p className="text-[11px] font-medium text-[#B8B8B2]">
                  Apresentação selecionada
                </p>
                <p className="mt-0.5 text-xs font-semibold text-[#F7F7F5]">
                  {form.customVideoUrl
                    ? 'Vídeo próprio enviado (MP4/WebM)'
                    : activePreset.name}
                </p>

                <div className="mt-3 flex flex-col gap-2">
                  <button
                    type="button"
                    data-testid="commemorative-swap-library-btn"
                    onClick={() => setGalleryOpen(true)}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-[#D4AF55]/55 bg-[#2A2A2A] px-3 text-xs font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55] hover:text-[#1C1C1C]"
                  >
                    <Grid2x2 size={14} aria-hidden="true" />
                    <span>Trocar apresentação / Abrir Biblioteca do Brasil</span>
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/mp4,video/webm,.mp4,.webm"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) {
                        void handleVideoFileUpload(file);
                      }
                    }}
                  />

                  <button
                    type="button"
                    data-testid="commemorative-upload-video-btn"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#242424] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55] disabled:opacity-60"
                  >
                    {uploading ? (
                      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload size={14} aria-hidden="true" />
                    )}
                    <span>
                      {uploading
                        ? 'Enviando vídeo...'
                        : 'Enviar meu próprio vídeo (MP4 ou WebM até 15 MB)'}
                    </span>
                  </button>

                  {form.customVideoUrl && (
                    <button
                      type="button"
                      data-testid="commemorative-back-to-library-btn"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          customVideoUrl: null,
                          customVideoStoragePath: null,
                        }))
                      }
                      className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-950/30 px-3 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-950/50"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Voltar para vídeo da biblioteca</span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="commemorative-preview-draft-btn"
                    onClick={openClientPreviewFromDraft}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55]"
                  >
                    <Eye size={14} aria-hidden="true" />
                    <span>Pré-visualizar como cliente</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Coluna de Campos do Formulário */}
            <div className="space-y-3 lg:col-span-7">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Título da apresentação
                </span>
                <input
                  type="text"
                  data-testid="commemorative-title-input"
                  maxLength={120}
                  value={form.title}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                  placeholder="Ex.: Feliz Natal e um Próspero Ano Novo!"
                  className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Mensagem exibida para a cliente
                </span>
                <textarea
                  rows={4}
                  data-testid="commemorative-message-input"
                  maxLength={500}
                  value={form.message}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, message: e.target.value }))
                  }
                  placeholder="Escreva a mensagem comemorativa do estúdio..."
                  className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Início da exibição
                  </span>
                  <input
                    type="datetime-local"
                    value={form.startsAt}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, startsAt: e.target.value }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-xs text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Término da exibição
                  </span>
                  <input
                    type="datetime-local"
                    value={form.endsAt}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, endsAt: e.target.value }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-xs text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Prioridade (1 a 100)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={form.priority}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        priority: Math.max(
                          1,
                          Math.min(100, Number(e.target.value) || 50),
                        ),
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-xs text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-[#1C1C1C] px-3 py-2">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, isActive: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  <span className="text-xs font-medium text-[#F7F7F5]">
                    Campanha ativa
                  </span>
                </label>

                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-[#1C1C1C] px-3 py-2">
                  <input
                    type="checkbox"
                    checked={form.repeatYearly}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        repeatYearly: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  <span className="text-xs font-medium text-[#F7F7F5]">
                    Repetir todo ano
                  </span>
                </label>
              </div>

              {form.id && (
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-[#D4AF55]/30 bg-[#D4AF55]/8 px-3.5 py-2.5">
                  <input
                    type="checkbox"
                    data-testid="commemorative-reset-dismissals-checkbox"
                    checked={form.resetDismissals}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        resetDismissals: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                  <span className="text-xs font-medium text-[#F2D583]">
                    Exibir novamente para clientes que já dispensaram esta data
                  </span>
                </label>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="inline-flex min-h-[42px] items-center rounded-xl border border-white/15 bg-[#1C1C1C] px-4 text-xs font-semibold text-[#F7F7F5] hover:border-white/30"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  data-testid="commemorative-save-btn"
                  disabled={saving}
                  onClick={() => {
                    void handleSave();
                  }}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#D4AF55] px-5 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60"
                >
                  {saving ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save size={14} aria-hidden="true" />
                  )}
                  <span>{saving ? 'Salvando...' : 'Salvar Apresentação'}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Lista de Apresentações Cadastradas */}
      <section className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#242424] p-8 text-xs text-[#B8B8B2]">
            <Loader2 size={15} className="animate-spin text-[#D4AF55]" />
            <span>Carregando apresentações comemorativas...</span>
          </div>
        ) : campaigns.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/15 bg-[#242424] p-8 text-center">
            <Film size={24} className="mx-auto text-[#D4AF55]" aria-hidden="true" />
            <p className="mt-2 text-sm font-semibold text-[#F7F7F5]">
              Nenhuma apresentação cadastrada ainda
            </p>
            <p className="mt-1 text-xs text-[#B8B8B2]">
              Escolha uma das 18 datas comemorativas do Brasil ou envie um vídeo próprio do estúdio.
            </p>
          </div>
        ) : (
          campaigns.map((item) => {
            const preset = findBrazilianHolidayPreset(item.video_preset_id);
            const isDeleting = confirmDeleteId === item.id;
            const isBusy = busyActionId === item.id;
            return (
              <article
                key={item.id}
                data-testid={`commemorative-campaign-card-${item.id}`}
                className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#242424] p-4 transition-colors hover:border-[#D4AF55]/35"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#F7F7F5] sm:text-base">
                        {item.title}
                      </h3>
                      {renderStatusBadge(item)}
                      {item.repeat_yearly && (
                        <span className="inline-flex shrink-0 items-center rounded-md border border-white/10 bg-[#1C1C1C] px-2 py-0.5 text-[10px] font-medium text-[#B8B8B2]">
                          Repete todo ano
                        </span>
                      )}
                    </div>

                    <p className="line-clamp-2 text-xs leading-relaxed text-[#D0D0CA]">
                      {item.message}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px] text-[#B8B8B2]">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Calendar size={12} className="text-[#D4AF55]" aria-hidden="true" />
                        <span>
                          {formatDateTimeStudioBR(item.starts_at)} até{' '}
                          {formatDateTimeStudioBR(item.ends_at)}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Film size={12} className="text-[#D4AF55]" aria-hidden="true" />
                        <span>
                          {item.custom_video_url
                            ? 'Vídeo próprio enviado'
                            : preset.name}
                        </span>
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-[#B8B8B2]">
                        Dispensada por {item.dismissed_count}{' '}
                        {item.dismissed_count === 1 ? 'cliente' : 'clientes'}
                      </span>
                    </div>
                  </div>

                  {/* Botões de ação executivos */}
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`commemorative-preview-btn-${item.id}`}
                      onClick={() => openClientPreviewFromCampaign(item)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#D4AF55]/50 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55] hover:text-[#1C1C1C] whitespace-nowrap"
                    >
                      <Eye size={13} aria-hidden="true" />
                      <span>Pré-visualizar</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`commemorative-edit-btn-${item.id}`}
                      onClick={() => openEditEditor(item)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55] whitespace-nowrap"
                    >
                      <Edit3 size={13} aria-hidden="true" />
                      <span>Editar</span>
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        void handleToggleActive(item);
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Power size={13} aria-hidden="true" />
                      <span>{item.is_active ? 'Desativar' : 'Ativar'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        setConfirmDeleteId(isDeleting ? null : item.id)
                      }
                      aria-label={`Excluir ${item.title}`}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-red-400/35 bg-red-950/30 px-3 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Excluir</span>
                    </button>
                  </div>
                </div>

                {/* Confirmação inline segura (sem diálogo nativo do navegador) */}
                {isDeleting && (
                  <div className="flex flex-col gap-2 rounded-xl border border-red-400/45 bg-red-950/40 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-red-100">
                      Confirmar exclusão definitiva de "{item.title}"?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-white/20 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5]"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          void handleConfirmDelete(item.id);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-red-500 px-3 text-xs font-bold text-white hover:bg-red-600 disabled:opacity-60"
                      >
                        {isBusy && <Loader2 size={12} className="animate-spin" />}
                        <span>Excluir agora</span>
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </section>

      {/* Modal Galeria Visual — Biblioteca Brasileira de 18 Apresentações */}
      {galleryOpen && (
        <div
          data-testid="commemorative-brazil-gallery-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="commemorative-gallery-title"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-5"
          style={{
            paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
          }}
        >
          <div className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#D4AF55]/50 bg-[#1C1C1C] text-[#F7F7F5] shadow-2xl">
            <header className="flex shrink-0 flex-col gap-3 border-b border-white/10 bg-[#242424] px-4 py-3.5 sm:px-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3
                    id="commemorative-gallery-title"
                    className="font-display text-base font-semibold text-[#F7F7F5] sm:text-lg"
                  >
                    Biblioteca de Apresentações do Brasil ({BRAZILIAN_HOLIDAY_PRESETS.length})
                  </h3>
                  <p className="text-xs text-[#B8B8B2]">
                    Escolha qualquer data comemorativa com animação pronta e mensagem sugerida em 1 clique.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="commemorative-gallery-close-btn"
                  onClick={() => setGalleryOpen(false)}
                  aria-label="Fechar biblioteca"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#1C1C1C] text-[#F7F7F5] hover:border-[#D4AF55] hover:text-[#D4AF55]"
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search
                    size={14}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[#B8B8B2]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={galleryQuery}
                    onChange={(e) => setGalleryQuery(e.target.value)}
                    placeholder="Buscar data comemorativa (ex.: Natal, Mulher, Mães, Black Friday)..."
                    className="h-9 w-full rounded-xl border border-white/15 bg-[#1C1C1C] pr-3 pl-9 text-xs text-[#F7F7F5] placeholder:text-[#8E8E88] focus:border-[#D4AF55] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      { id: 'all' as const, label: `Todas (${BRAZILIAN_HOLIDAY_PRESETS.length})` },
                      ...(Object.entries(BRAZILIAN_HOLIDAY_CATEGORY_LABELS).map(
                        ([key, label]) => ({
                          id: key as BrazilianHolidayCategory,
                          label,
                        }),
                      )),
                    ]
                  ).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setGalleryCategory(cat.id)}
                      className={`min-h-[32px] rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        galleryCategory === cat.id
                          ? 'border-[#D4AF55] bg-[#D4AF55] text-[#1C1C1C]'
                          : 'border-white/15 bg-[#1C1C1C] text-[#B8B8B2] hover:border-[#D4AF55]/50 hover:text-[#F7F7F5]'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {filteredGalleryPresets.map((preset) => {
                  const isSelected =
                    !form.customVideoUrl && form.videoPresetId === preset.id;
                  return (
                    <div
                      key={preset.id}
                      data-testid={`commemorative-gallery-card-${preset.id}`}
                      className={`flex flex-col overflow-hidden rounded-2xl border bg-[#242424] transition-colors ${
                        isSelected
                          ? 'border-[#D4AF55] ring-1 ring-[#D4AF55]/50'
                          : 'border-white/10 hover:border-[#D4AF55]/45'
                      }`}
                    >
                      <CommemorativeVideoStage
                        videoPresetId={preset.id}
                        title={preset.defaultTitle}
                        compact
                        showControls={false}
                      />

                      <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="text-xs font-semibold text-[#F7F7F5]">
                              {preset.name}
                            </h4>
                            {isSelected && (
                              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#D4AF55] text-[#1C1C1C]">
                                <Check size={12} strokeWidth={3} />
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[10px] font-medium text-[#D4AF55]">
                            {preset.dateHint}
                          </p>
                          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[#B8B8B2]">
                            {preset.defaultMessage}
                          </p>
                        </div>

                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <button
                            type="button"
                            data-testid={`commemorative-select-preset-${preset.id}`}
                            onClick={() => applyPresetFromGallery(preset, true)}
                            className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-xl bg-[#D4AF55] px-2.5 text-[11px] font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 whitespace-nowrap"
                          >
                            Usar vídeo e texto
                          </button>
                          <button
                            type="button"
                            onClick={() => applyPresetFromGallery(preset, false)}
                            className="inline-flex min-h-[36px] items-center justify-center rounded-xl border border-white/15 bg-[#1C1C1C] px-2.5 text-[11px] font-semibold text-[#F7F7F5] hover:border-[#D4AF55] hover:text-[#D4AF55] whitespace-nowrap"
                          >
                            Só vídeo
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pré-visualização exata como cliente */}
      <CommemorativePresentationModal
        previewCampaign={previewTarget}
        onClosePreview={() => setPreviewTarget(null)}
      />
    </div>
  );
}
