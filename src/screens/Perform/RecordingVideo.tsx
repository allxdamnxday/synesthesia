import { useEffect, useState } from 'react';
import { Button } from '../../ui/Button';
import styles from './SessionReviewScreen.module.css';

/** Own the object URL inside the effect: StrictMode can run setup/cleanup twice. */
export function RecordingVideo({ blob, autoPlay = false }: { blob: Blob; autoPlay?: boolean }) {
  const [source, setSource] = useState<{ blob: Blob; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError(null);
    if (!blob.size) { setSource(null); return; }
    const url = URL.createObjectURL(blob);
    setSource({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob, attempt]);
  if (!blob.size) return <p role="alert">This recording contains no video data. Please record again.</p>;
  if (!source || source.blob !== blob) return <p role="status">Preparing video preview…</p>;
  return <>
    <video key={source.url} className={styles.recordedVideo} src={source.url} controls playsInline preload="metadata" autoPlay={autoPlay}
      onError={(event) => {
        const code = event.currentTarget.error?.code;
        setError(code === 3 || code === 4 ? 'The browser could not decode this recording. Try downloading it or recording again.' : 'The video could not be loaded. Try reloading the preview.');
      }} onLoadedData={() => setError(null)} />
    {error && <div className={styles.previewError} role="alert"><p>{error}</p><Button onClick={() => { setError(null); setAttempt(n => n + 1); }}>Retry preview</Button></div>}
  </>;
}
