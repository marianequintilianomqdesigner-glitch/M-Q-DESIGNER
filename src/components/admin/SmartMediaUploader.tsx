import { useRef, useState, type ChangeEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  CheckCircle2,
  Film,
  ImagePlus,
  Loader2,
  Trash2,
} from 'lucide-react';
import type { ServiceMediaItem } from '../../utils/catalog';
import {
  formatFileSize,
  prepareMediaFileForUpload,
  type PreparedMediaPayload,
} from '../../utils/imageCompression';

export interface QueuedMediaItem {
  readonly tempId: string;
  readonly payload: PreparedMediaPayload;
}

interface SmartMediaUploaderProps {
  readonly existingMedia: readonly ServiceMediaItem[];
  readonly queuedMedia: readonly QueuedMediaItem[];
  readonly uploading?: boolean;
  readonly onPreparedFile: (payload: PreparedMediaPayload) => Promise<void> | void;
  readonly onRemoveExisting: (mediaId: string) => Promise<void> | void;
  readonly onRemoveQueued: (tempId: string) => void;
}

export function SmartMediaUploader({
  existingMedia,
  queuedMedia,
  uploading = false,
  onPreparedFile,
  onRemoveExisting,
  onRemoveQueued,
}: SmartMediaUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [processing, setProcessing] = useState<boolean>(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<{
    readonly type: 'success' | 'error';
    readonly text: string;
  } | null>(null);

  useAutoDismiss(statusNote, () => setStatusNote(null));

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    setStatusNote(null);
    setProcessing(true);

    try {
      for (const file of files) {
        const prepared = await prepareMediaFileForUpload(file);
        await onPreparedFile(prepared);

        if (prepared.mediaType === 'image') {
          setStatusNote({
            type: 'success',
            text: `Imagem otimizada no navegador: ${formatFileSize(prepared.originalBytes)} → ${formatFileSize(prepared.finalBytes)}${
              prepared.savingsPercent > 0 ? ` (-${prepared.savingsPercent}%)` : ''
            }.`,
          });
        } else {
          setStatusNote({
            type: 'success',
            text: `Vídeo validado (${formatFileSize(prepared.finalBytes)}) dentro do limite de 5 MB.`,
          });
        }
      }
    } catch (err) {
      setStatusNote({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Não foi possível processar o arquivo selecionado.',
      });
    } finally {
      setProcessing(false);
    }
  };

  const handleDeleteExisting = async (mediaId: string) => {
    setRemovingId(mediaId);
    setStatusNote(null);
    try {
      await onRemoveExisting(mediaId);
    } catch (err) {
      setStatusNote({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Não foi possível remover a mídia.',
      });
    } finally {
      setRemovingId(null);
    }
  };

  const isBusy = processing || uploading;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-mq-white">
          Fotos e vídeos do serviço
        </span>
        <span className="font-mono text-[11px] text-mq-muted">
          Compressão automática &lt; 500 KB · Vídeos até 5 MB
        </span>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
        multiple
        onChange={(event) => {
          void handleFileChange(event);
        }}
        className="sr-only"
        aria-label="Selecionar fotos ou vídeos do serviço"
      />

      <button
        type="button"
        disabled={isBusy}
        onClick={() => inputRef.current?.click()}
        className="flex min-h-[76px] w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-mq-gold/50 bg-mq-black px-4 py-3 text-center transition-colors duration-150 hover:border-mq-gold hover:bg-mq-black/80 disabled:opacity-60"
      >
        {isBusy ? (
          <Loader2
            size={18}
            className="animate-spin text-mq-gold"
            aria-hidden="true"
          />
        ) : (
          <ImagePlus size={18} className="text-mq-gold" aria-hidden="true" />
        )}
        <span className="text-xs font-semibold text-mq-white">
          {processing
            ? 'Otimizando mídia no navegador...'
            : uploading
              ? 'Enviando mídia para o Storage...'
              : 'Adicionar fotos ou vídeo curto'}
        </span>
        <span className="text-[11px] text-mq-muted">
          JPG, PNG, WebP (reduzido via Canvas) ou MP4/WebM
        </span>
      </button>

      {statusNote && (
        <div
          role="status"
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-snug ${
            statusNote.type === 'error'
              ? 'border-red-400/50 bg-red-950/40 text-red-200'
              : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
          }`}
        >
          {statusNote.type === 'error' ? (
            <AlertCircle
              size={14}
              className="mt-0.5 shrink-0 text-red-300"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              size={14}
              className="mt-0.5 shrink-0 text-mq-gold"
              aria-hidden="true"
            />
          )}
          <span>{statusNote.text}</span>
        </div>
      )}

      {(existingMedia.length > 0 || queuedMedia.length > 0) && (
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
          {existingMedia.map((item) => (
            <div
              key={item.id}
              className="group relative aspect-[4/3] overflow-hidden rounded-lg border border-mq-border bg-mq-black"
            >
              {item.mediaType === 'video' ? (
                <div className="flex h-full w-full flex-col items-center justify-center bg-mq-black text-mq-gold">
                  <Film size={18} aria-hidden="true" />
                  <span className="mt-1 text-[10px]">Vídeo</span>
                </div>
              ) : (
                <img
                  src={item.mediaUrl}
                  alt="Mídia cadastrada do serviço"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              )}

              <button
                type="button"
                disabled={removingId === item.id}
                onClick={() => {
                  void handleDeleteExisting(item.id);
                }}
                aria-label="Remover mídia cadastrada"
                className="absolute top-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-mq-black/85 text-red-300 transition-colors hover:bg-red-950 hover:text-red-200 disabled:opacity-50"
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          ))}

          {queuedMedia.map((item) => (
            <div
              key={item.tempId}
              className="relative aspect-[4/3] overflow-hidden rounded-lg border border-mq-gold/60 bg-mq-black"
            >
              {item.payload.mediaType === 'video' ? (
                <div className="flex h-full w-full flex-col items-center justify-center bg-mq-black text-mq-gold">
                  <Film size={18} aria-hidden="true" />
                  <span className="mt-1 font-mono text-[10px]">
                    {formatFileSize(item.payload.finalBytes)}
                  </span>
                </div>
              ) : (
                <img
                  src={item.payload.previewUrl}
                  alt="Prévia da imagem otimizada"
                  className="h-full w-full object-cover"
                />
              )}

              <span className="absolute bottom-1 left-1 rounded bg-mq-black/85 px-1.5 py-0.5 font-mono text-[10px] text-mq-gold tabular-nums">
                {formatFileSize(item.payload.finalBytes)}
              </span>

              <button
                type="button"
                onClick={() => onRemoveQueued(item.tempId)}
                aria-label="Remover mídia da fila"
                className="absolute top-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-mq-black/85 text-red-300 transition-colors hover:bg-red-950"
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
