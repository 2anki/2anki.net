import { useTranslation } from 'react-i18next';
import sharedStyles from '../../styles/shared.module.css';
import { FieldHint } from '../FieldHint';
import { NoteTypeOption } from './useAvailableNoteTypes';

interface NoteTypePickerProps {
  label: string;
  name: string;
  value: string;
  placeholder: string;
  options: NoteTypeOption[];
  loading: boolean;
  onChange: (value: string) => void;
  hint?: string;
}

export function NoteTypePicker({
  label,
  name,
  value,
  placeholder,
  options,
  loading,
  onChange,
  hint,
}: Readonly<NoteTypePickerProps>) {
  const { t } = useTranslation(['chrome', 'tools']);
  const selectedIsCustom =
    value.length > 0 && !options.some((option) => option.value === value);

  const groups = [
    { origin: 'community', label: t('tools:templates.communityTemplates') },
    { origin: 'user', label: t('noteType.yourNoteTypes') },
    { origin: 'official', label: t('noteType.officialTemplates') },
    { origin: 'starter', label: t('noteType.starterNoteTypes') },
  ] as const;

  return (
    <div>
      <div className={sharedStyles.fieldHeader}>
        <label htmlFor={name} className={sharedStyles.fieldLabel}>
          {label}
        </label>
        {hint && <FieldHint text={hint} />}
      </div>
      <select
        id={name}
        name={name}
        className={sharedStyles.select}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={loading}
      >
        <option value="">{placeholder}</option>
        {groups.map(({ origin, label }) => {
          const items = options.filter((option) => option.origin === origin);
          if (!items.length) return null;
          return (
            <optgroup key={origin} label={label}>
              {items.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          );
        })}
        {selectedIsCustom && (
          <option value={value}>{t('noteType.custom', { value })}</option>
        )}
      </select>
    </div>
  );
}

export default NoteTypePicker;
