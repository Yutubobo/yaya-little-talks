interface BrandProps {
  compact?: boolean;
}

export function SproutMark({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <circle cx="32" cy="36" r="23" fill="#F8F3DD" />
      <path d="M32 17C31 8 38 3 49 5c-1 9-7 14-17 12Z" fill="#A8CF70" />
      <path d="M32 17c-5-8-12-9-18-5 4 7 10 9 18 5Z" fill="#D8E69B" />
      <path d="M32 16v9" stroke="#22594B" strokeWidth="2.4" strokeLinecap="round" />
      <ellipse cx="24" cy="34" rx="2" ry="2.8" fill="#22594B" />
      <ellipse cx="40" cy="34" rx="2" ry="2.8" fill="#22594B" />
      <path d="M26 43c4 4 8 4 12 0" stroke="#22594B" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="19" cy="40" r="3" fill="#F2A18D" opacity=".75" />
      <circle cx="45" cy="40" r="3" fill="#F2A18D" opacity=".75" />
    </svg>
  );
}

export function Brand({ compact = false }: BrandProps) {
  return (
    <div className="brand">
      <SproutMark size={compact ? 38 : 46} />
      <div className="brand-copy">
        <div className="brand-name">芽芽</div>
        {!compact && <div className="brand-tagline">一起发现，一起说</div>}
      </div>
    </div>
  );
}
