import { useState } from 'react';

export const OFFICIAL_LOGO_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

interface BrandLogoProps {
  readonly size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  readonly className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  xs: 'h-8 w-8',
  sm: 'h-9 w-9',
  md: 'h-11 w-11',
  lg: 'h-20 w-20',
  xl: 'h-28 w-28 sm:h-32 sm:w-32',
};

export function BrandLogo({ size = 'md', className = '' }: BrandLogoProps) {
  const [hasError, setHasError] = useState(false);

  if (hasError) {
    return (
      <span
        aria-label="Mariane Quintiliano — Nail Designer"
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-mq-gold/70 bg-mq-black font-display font-bold tracking-wider text-mq-gold ${SIZE_CLASSES[size]} ${className}`}
      >
        MQ
      </span>
    );
  }

  return (
    <span
      className={`inline-flex shrink-0 overflow-hidden rounded-full border border-mq-gold/45 bg-mq-black ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src={OFFICIAL_LOGO_SRC}
        alt="Logotipo Mariane Quintiliano — Nail Designer"
        referrerPolicy="no-referrer"
        onError={() => setHasError(true)}
        className="h-full w-full object-cover"
      />
    </span>
  );
}
