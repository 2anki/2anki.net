import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ArrowUpTrayIcon from '../../../components/icons/ArrowUpTrayIcon';
import styles from '../ImportPage.module.css';

interface ApkgDropZoneProps {
  file: File | null;
  onFileSelected: (file: File) => void;
  onFileRejected: (message: string) => void;
  disabled: boolean;
}

function isApkgFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.apkg');
}

export default function ApkgDropZone({
  file,
  onFileSelected,
  onFileRejected,
  disabled,
}: Readonly<ApkgDropZoneProps>) {
  const { t } = useTranslation('tools');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback(
    (f: File) => {
      if (isApkgFile(f)) {
        onFileSelected(f);
      } else {
        onFileRejected(t('import.notAnkiDeck'));
      }
    },
    [onFileSelected, onFileRejected, t]
  );

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      setDragOver(false);
      if (disabled) return;
      const droppedFile = event.dataTransfer.files[0];
      if (droppedFile) {
        handleFile(droppedFile);
      }
    },
    [disabled, handleFile]
  );

  const handleChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const selectedFile = event.target.files?.[0];
      if (selectedFile) {
        event.target.value = '';
        handleFile(selectedFile);
      }
    },
    [handleFile]
  );

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".apkg"
        onChange={handleChange}
        hidden
        disabled={disabled}
      />
      <button
        type="button"
        className={`${styles.dropZone} ${dragOver ? styles.dropZoneActive : ''} ${file ? styles.dropZoneHasFile : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
        aria-label={file ? undefined : t('import.dropAriaLabel')}
      >
        {file ? (
          <>
            <span className={styles.dropZoneFileName} data-hj-suppress>
              {file.name}
            </span>
            <span className={styles.changeFile}>
              {t('common:upload.form.networkChooseDifferent')}
            </span>
          </>
        ) : (
          <>
            <span aria-hidden="true">
              <ArrowUpTrayIcon width={28} height={28} />
            </span>
            <span className={styles.dropZoneTitle}>
              {t('import.dropTitle')}
            </span>
            <span className={styles.dropZoneSubtitle}>
              {t('import.dropSubtitle')}
            </span>
          </>
        )}
      </button>
    </>
  );
}
