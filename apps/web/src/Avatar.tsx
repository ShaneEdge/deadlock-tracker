import { useState } from 'react';

/** Decorative: the player's name is always written next to it. */
export function Avatar({ url, name }: { url: string | null; name: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url === null || url === failedUrl) {
    return (
      <span className="avatar avatar-initial" aria-hidden="true">
        {[...name.trim()][0]?.toUpperCase() ?? '?'}
      </span>
    );
  }
  return <img className="avatar" src={url} alt="" loading="lazy" onError={() => setFailedUrl(url)} />;
}
