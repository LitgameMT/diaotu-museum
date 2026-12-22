import React from 'react';

/** 朱砂方印（国博馆藏风 + 克制二次元反差文案） */
export const SealStamp: React.FC<{
  text: string;
  size?: number;
  variant?: 'solid' | 'outline';
  className?: string;
}> = ({ text, size = 34, variant = 'solid', className = '' }) => {
  const isTwo = text.length >= 2;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0, display: 'inline-block' }}
    >
      {variant === 'solid' ? (
        <>
          <rect x="3" y="3" width="58" height="58" rx="6" fill="var(--accent)" />
          <rect x="8" y="8" width="48" height="48" rx="3" stroke="var(--seal-ink)" strokeWidth="2.2" opacity="0.92" />
          <text
            x="32"
            y={isTwo ? '39' : '44'}
            textAnchor="middle"
            fontFamily="var(--font-display)"
            fontSize={isTwo ? '24' : '34'}
            fontWeight="700"
            fill="var(--seal-ink)"
          >
            {text}
          </text>
        </>
      ) : (
        <>
          <rect x="4" y="4" width="56" height="56" rx="5" stroke="var(--accent)" strokeWidth="3" />
          <rect x="9" y="9" width="46" height="46" rx="2.5" stroke="var(--accent)" strokeWidth="1.2" opacity="0.7" />
          <text
            x="32"
            y={isTwo ? '39' : '44'}
            textAnchor="middle"
            fontFamily="var(--font-display)"
            fontSize={isTwo ? '23' : '33'}
            fontWeight="700"
            fill="var(--accent)"
          >
            {text}
          </text>
        </>
      )}
    </svg>
  );
};

/** 二次元 Q 版小馆员导览徽记（戴小金簪与工作牌，极克制线条） */
export const CuratorChibi: React.FC<{ size?: number; mood?: 'calm' | 'happy' }> = ({
  size = 48,
  mood = 'calm',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 80 80"
    fill="none"
    aria-hidden="true"
    style={{ flexShrink: 0, display: 'inline-block' }}
  >
    {/* 背景宣纸圆盘 */}
    <circle cx="40" cy="40" r="36" fill="var(--surface)" stroke="var(--gold)" strokeWidth="1.8" />
    {/* 发后轮廓 */}
    <path
      d="M21 44 C20 26 28 18 40 18 C52 18 60 26 59 44 L61 57 C55 61 25 61 19 57 Z"
      fill="#2b2623"
    />
    {/* 小金簪 */}
    <line x1="51" y1="22" x2="65" y2="14" stroke="var(--gold)" strokeWidth="2.4" strokeLinecap="round" />
    <circle cx="65" cy="14" r="3.4" fill="var(--accent)" />
    {/* 披肩领口（博物馆制服风） */}
    <path d="M24 68 C26 55 33 52 40 52 C47 52 54 55 56 68" fill="var(--surface-card)" stroke="var(--ink)" strokeWidth="1.8" />
    <path d="M35 53 L40 60 L45 53" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    {/* 胸前小工牌 */}
    <rect x="44" y="59" width="7" height="6" rx="1" fill="var(--gold)" />
    {/* 脸部 */}
    <path
      d="M25 40 C25 30 31 24 40 24 C49 24 55 30 55 40 C55 49 48 54 40 54 C32 54 25 49 25 40 Z"
      fill="#fcead9"
      stroke="var(--ink)"
      strokeWidth="1.6"
    />
    {/* 刘海 */}
    <path
      d="M24 37 C27 26 35 23 41 23 C49 23 55 28 56 37 C52 33 49 30 46 33 C43 29 38 30 35 34 C32 30 27 32 24 37 Z"
      fill="#2b2623"
    />
    {/* 眼睛 */}
    {mood === 'happy' ? (
      <>
        <path d="M30 42 Q33.5 38 37 42" stroke="#2b2623" strokeWidth="2" strokeLinecap="round" fill="none" />
        <path d="M43 42 Q46.5 38 50 42" stroke="#2b2623" strokeWidth="2" strokeLinecap="round" fill="none" />
      </>
    ) : (
      <>
        <ellipse cx="33.5" cy="41.5" rx="2.6" ry="3.2" fill="#2b2623" />
        <circle cx="32.7" cy="40.2" r="0.9" fill="#ffffff" />
        <ellipse cx="46.5" cy="41.5" rx="2.6" ry="3.2" fill="#2b2623" />
        <circle cx="45.7" cy="40.2" r="0.9" fill="#ffffff" />
      </>
    )}
    {/* 腮红 */}
    <ellipse cx="29.5" cy="46" rx="3" ry="1.5" fill="var(--accent)" opacity="0.28" />
    <ellipse cx="50.5" cy="46" rx="3" ry="1.5" fill="var(--accent)" opacity="0.28" />
    {/* 嘴角 */}
    <path d="M37.5 47.5 Q40 50 42.5 47.5" stroke="#5c3d32" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    {/* 小圆眼镜框 */}
    <circle cx="33.5" cy="41.5" r="5.2" stroke="var(--gold)" strokeWidth="1.1" opacity="0.85" />
    <circle cx="46.5" cy="41.5" r="5.2" stroke="var(--gold)" strokeWidth="1.1" opacity="0.85" />
    <line x1="38.7" y1="41.5" x2="41.3" y2="41.5" stroke="var(--gold)" strokeWidth="1.1" opacity="0.85" />
  </svg>
);

/** 博物馆匾额边饰回纹角 */
export const CornerOrnament: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true" className={className}>
    <path d="M2 24V2H24" stroke="var(--gold)" strokeWidth="2" />
    <path d="M7 18V7H18" stroke="var(--gold)" strokeWidth="1" opacity="0.7" />
  </svg>
);
