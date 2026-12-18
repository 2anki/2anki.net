import type { ReactNode } from 'react';
import styles from './AuthPageBackground.module.css';

interface Props {
  children: ReactNode;
  aside?: ReactNode;
}

export function AuthPageBackground({ children, aside }: Readonly<Props>) {
  return (
    <div className={styles.root}>
      <div
        className={
          aside == null ? `${styles.grid} ${styles.gridSingle}` : styles.grid
        }
      >
        <div className={styles.main}>{children}</div>
        {aside != null && <div className={styles.aside}>{aside}</div>}
      </div>
    </div>
  );
}
