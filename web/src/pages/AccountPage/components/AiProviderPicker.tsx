import { useId } from 'react';
import { AiProviderOptions } from '../../../components/AiProviderOptions/AiProviderOptions';
import type { AiProvidersSession } from '../../../lib/aiProvider/aiProviders';

interface AiProviderPickerProps {
  aiProviders: AiProvidersSession | null | undefined;
}

export function AiProviderPicker({
  aiProviders,
}: Readonly<AiProviderPickerProps>) {
  return <AiProviderOptions aiProviders={aiProviders} titleId={useId()} />;
}
