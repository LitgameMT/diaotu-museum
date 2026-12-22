import React, { useEffect, useRef } from 'react';
import type { MuseumConfig, ThemeMode } from '../types';

interface Props {
  config: MuseumConfig;
  term: string;
  theme: ThemeMode;
}

export const GiscusPanel: React.FC<Props> = ({ config, term, theme }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const giscus = config.giscus;
  const giscusTheme = theme === 'dark' ? 'dark_dimmed' : 'light';

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !giscus?.repoId || !giscus?.categoryId) return;
    el.innerHTML = '';
    const script = document.createElement('script');
    script.src = 'https://giscus.app/client.js';
    script.setAttribute('data-repo', giscus.repo);
    script.setAttribute('data-repo-id', giscus.repoId);
    script.setAttribute('data-category', giscus.category);
    script.setAttribute('data-category-id', giscus.categoryId);
    script.setAttribute('data-mapping', 'specific');
    script.setAttribute('data-term', term);
    script.setAttribute('data-strict', '0');
    script.setAttribute('data-reactions-enabled', '1');
    script.setAttribute('data-emit-metadata', '0');
    script.setAttribute('data-input-position', 'top');
    script.setAttribute('data-theme', giscusTheme);
    script.setAttribute('data-lang', giscus.lang || 'zh-CN');
    script.crossOrigin = 'anonymous';
    script.async = true;
    el.appendChild(script);
  }, [giscus, term, giscusTheme]);

  if (!giscus?.repoId) return null;

  return (
    <div className="giscus-block">
      <h3 className="giscus-heading">观众留言簿</h3>
      <div ref={containerRef} />
    </div>
  );
};
