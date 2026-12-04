import { useEffect, useState } from 'react';
import { RecordingVideo } from './RecordingVideo';
import { navigate } from '../../app/router';
import { downloadBlob, getMediaAsset, type StoredMediaAsset } from '../../library';
import { Button } from '../../ui/Button';
import styles from './SessionReviewScreen.module.css';

export function MediaAssetScreen({ assetId }: { assetId: string }) {
  const [asset, setAsset] = useState<StoredMediaAsset | null | undefined>(undefined);
  useEffect(() => { void getMediaAsset(assetId).then((value) => setAsset(value ?? null)); }, [assetId]);
  return <section className={styles.page}>
    <header><span>Library recording</span><h1>{asset?.kind === 'source-video' ? 'Original camera reference' : 'Generated performance'}</h1></header>
    {asset === undefined ? <p>Loading recording…</p> : asset === null ? <p>This recording is not available in browser storage.</p> : <div className={styles.preview}><RecordingVideo blob={asset.blob} autoPlay /></div>}
    <div className={styles.actions}>{asset ? <Button onClick={() => downloadBlob(asset.blob, asset.fileName)}>Download video</Button> : null}<Button variant="primary" onClick={() => navigate('/')}>Back to Library</Button></div>
  </section>;
}
