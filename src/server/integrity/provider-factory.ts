import { IntegrityDetectorProvider } from './types';
import { DesklibServiceProvider } from './providers/desklib-service-provider';
import { HuggingFaceProvider } from './providers/huggingface-provider';

export class IntegrityProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityProviderNotConfiguredError';
  }
}

export function createIntegrityProvider(): IntegrityDetectorProvider {
  const explicit = (process.env.INTEGRITY_PROVIDER || 'auto').toLowerCase();

  if (explicit === 'desklib') {
    if (!process.env.INTEGRITY_SERVICE_URL) {
      throw new IntegrityProviderNotConfiguredError(
        'INTEGRITY_PROVIDER=desklib requires INTEGRITY_SERVICE_URL'
      );
    }
    return new DesklibServiceProvider();
  }

  if (explicit === 'huggingface') {
    if (!process.env.HF_API_TOKEN) {
      throw new IntegrityProviderNotConfiguredError(
        'INTEGRITY_PROVIDER=huggingface requires HF_API_TOKEN'
      );
    }
    return new HuggingFaceProvider();
  }

  if (process.env.INTEGRITY_SERVICE_URL) {
    return new DesklibServiceProvider();
  }

  if (process.env.HF_API_TOKEN) {
    return new HuggingFaceProvider();
  }

  throw new IntegrityProviderNotConfiguredError(
    'No AI integrity detector configured. Set INTEGRITY_SERVICE_URL (local Desklib container) or HF_API_TOKEN.'
  );
}
